import { generationTaskShouldConsumePoints } from "@/lib/server/generation-execution-policy";
import { configureServerProxyDispatcher } from "@/lib/server/proxy-dispatcher";
import { fetchSafeOutbound } from "@/lib/server/safe-outbound-fetch";
import { scheduleGenerationTask } from "@/lib/server/generation-task-scheduler";
import { fetchInternalApi, isInternalApiBaseUrl } from "@/lib/server/internal-origin";
import { toSafeGenerationErrorMessage } from "@/lib/server/generation-errors";
import { generationModelId } from "@/lib/server/generation-channel";
import { CHANNEL_SATURATED_MESSAGE } from "@/lib/server/channel-concurrency";
import {
    finishGenerationAttempt,
    generationReservationId,
    nextGenerationAttemptNo,
    releaseGenerationReservations,
    renewGenerationReservations,
    reserveGenerationAttemptSlot,
    startGenerationAttempt,
    upstreamErrorDetail,
} from "@/lib/server/generation-attempt";
import { getTextTask, transitionTextTask, type TextTask, type TextTaskConfig } from "@/lib/server/text-task-store";
import { updateTextTask } from "@/lib/server/text-task-store";
import type { AiTextMessage } from "@/types/ai";
import { hasSystemAiCharge, readSystemAiBilling, systemAiBillingHeaders } from "@/lib/server/system-ai-billing";
import { resolveModelRequestTimeoutMs } from "@/lib/server/model-request-policy";
import { buildProviderRequest, isProviderBusinessError, providerQueryPaths, readProviderError, readProviderString } from "@/lib/server/provider-task-config";
import { maintenanceWorkerContextHeaders } from "@/lib/server/maintenance-auth";
import { GenerationSubmissionSafeFailure, GenerationSubmissionUncertainError, generationSubmissionResponseError, generationSubmissionUncertainError } from "@/lib/server/generation-submission-error";
import { resolveTextProtocol, type ResolvedTextProtocol } from "@/lib/server/text-protocol-resolver";
import { refundTextTask, textTaskRefundIdempotencyKey } from "@/lib/server/text-task-refund";
import { recordTextTaskLog } from "@/lib/server/text-task-log";
import { getPublicUsersByIds } from "@/lib/auth/store-actions";
import { refundGenerationCharge } from "@/lib/server/generation-charge-service";
import type { SchoolComputeBillingContext } from "@/lib/school-compute-domain";
import { buildRunningHubWorkflowPayload, workflowConfigForTask, workflowTimeoutMs } from "@/lib/server/runninghub-workflow-runtime";
import { parseBase64DataUrl } from "@/lib/data-url";
import { resolveStoryboardReferenceUrl } from "@/lib/server/practice-storyboard-reference";
import { VIDEO_REVERSE_MAX_BYTES, VIDEO_REVERSE_TOOL, readVideoReverseResult } from "@/lib/practice-video-reverse";
import { prepareVideoReverseFrames, videoReverseFrameLegend, VIDEO_REVERSE_SHEET_ROWS } from "@/lib/server/practice-video-reverse-frames";
import { requireVideoReverseSource } from "@/lib/server/practice-video-reverse-service";
import { readRegisteredMediaBytes } from "@/lib/server/object-storage-service";
import { strictJsonObjectText } from "@/lib/server/structured-model-output";

configureServerProxyDispatcher();

const TEXT_RESULT_KEYS = ["output_text", "text", "content", "response", "result"];
const TASK_ID_KEYS = ["task_id", "taskId", "id", "job_id", "jobId", "request_id", "requestId"];
const TASK_STATUS_KEYS = ["status", "state", "task_status", "taskStatus"];
const FAILED_TASK_STATUSES = new Set(["failed", "failure", "error", "cancelled", "canceled", "expired"]);
const PENDING_TASK_STATUSES = new Set(["", "pending", "queued", "running", "processing", "in_progress", "created", "submitted"]);
const TEXT_STREAM_PARTIAL_FLUSH_MS = 500;

export type TextTaskStep = { state: "pending"; status: string; upstreamTaskId: string; createPath: string } | { state: "completed" } | { state: "failed"; error: string; retryReason?: "upstream_failed" } | { state: "needs_review"; error: string };

type ResponseInputContent = { type: "input_text"; text: string } | { type: "input_image"; image_url: string };
type ResponseInputItem = { role: "system" | "user" | "assistant"; content: string | ResponseInputContent[] };
type ResponseApiPayload = {
    output?: Array<{ type?: string; content?: Array<{ type?: string; text?: string }> }>;
    output_text?: string;
    error?: { message?: string };
    code?: number;
    msg?: string;
};
type ChatCompletionPayload = {
    choices?: Array<{ message?: { content?: string | Array<{ type?: string; text?: string }> } }>;
    error?: { message?: string };
    code?: number;
    msg?: string;
};
type ChatCompletionStreamChunk = {
    choices?: Array<{ delta?: { content?: string | Array<{ type?: string; text?: string }> }; message?: { content?: string | Array<{ type?: string; text?: string }> } }>;
    error?: { message?: string };
};
type GeminiPart = {
    text?: string;
    inlineData?: { mimeType?: string; data?: string };
    fileData?: { mimeType?: string; fileUri?: string };
};
type GeminiPayload = {
    candidates?: Array<{ content?: { parts?: GeminiPart[] } }>;
    error?: { message?: string };
    promptFeedback?: { blockReason?: string };
};
type ClaudePayload = {
    content?: Array<{ type?: string; text?: string }>;
    error?: { message?: string };
};

export async function runTextTaskStep(task: TextTask, origin: string, cookie: string, publicOrigin = origin): Promise<TextTaskStep> {
    const current = await getTextTask(task.id);
    if (!current || current.status === "success") return { state: "completed" };
    if (current.status === "error" || current.status === "cancelled") return { state: "failed", error: current.error || "文本任务已结束" };
    const running = current.status === "pending" ? await transitionTextTask(current, ["pending"], { status: "running" }) : current;
    if (!running) return { state: "failed", error: "文本任务状态已变化" };
    if (running.upstream?.id) return queryCustomTextTaskStep(running, origin, cookie);

    let prepared = running;
    if (running.practiceImageTool === VIDEO_REVERSE_TOOL) {
        try {
            prepared = await prepareVideoReverseTask(running);
        } catch (error) {
            console.warn("Video reverse frame preparation failed", { taskId: task.id, error });
            const message = error instanceof Error && /^请选择 \d+ 秒以内的视频$/.test(error.message) ? error.message : "无法分析这段视频，请重新上传可播放的 MP4、MOV 或 WebM";
            return failTextTask(running, message, running.attempts || []);
        }
    }
    const candidates = [running.config, ...(running.candidateConfigs || [])];
    let attempts = running.attempts || [];
    let latestError: unknown;
    for (const [index, config] of candidates.entries()) {
        const reservationId = generationReservationId("text", task.id, nextGenerationAttemptNo(attempts));
        const reserved = await reserveGenerationAttemptSlot({
            capability: "text",
            channelId: config.channelId,
            upstreamModel: config.model,
            reservationId,
            concurrencyLimit: config.capabilityProfile?.concurrencyLimit,
        });
        if (!reserved) {
            latestError = new Error(CHANNEL_SATURATED_MESSAGE);
            continue;
        }
        const started = startGenerationAttempt(attempts, { channelId: config.channelId, model: generationModelId(config), capability: "text", reservationId });
        attempts = started.attempts;
        const candidateTask = { ...running, config, candidateConfigs: candidates.slice(index + 1), attemptNo: started.attempt.attemptNo, attempts };
        try {
            await updateTextTask(task.id, { config, candidateConfigs: candidateTask.candidateConfigs, attemptNo: candidateTask.attemptNo, attempts });
            await scheduleGenerationTask("text", task.id, {
                executionPhase: "submitting",
                channelId: config.channelId,
                provider: config.advancedConfig?.protocol || config.apiFormat,
                queryPath: config.advancedConfig?.queryPath,
                nextPollAt: Date.now(),
                lastUpstreamStatus: "submitting",
            });
        } catch (error) {
            await releaseGenerationReservations([reservationId]);
            throw error;
        }
        try {
            const protocol = resolveTextProtocol({ model: config.model, apiFormat: config.apiFormat, advancedConfig: config.advancedConfig, throughSystemProxy: config.baseUrl.startsWith("/") });
            const submission =
                candidateTask.practiceImageTool === "storyboard"
                    ? { ...candidateTask, messages: await resolveStoryboardMessages(candidateTask, publicOrigin) }
                    : { ...candidateTask, messages: prepared.messages, videoReverseTimeline: prepared.videoReverseTimeline };
            const result = await runResolvedTextTask(submission, origin, cookie, protocol);
            if ("state" in result) {
                const billing = hasSystemAiCharge(result) ? { pointsCost: result.pointsCost, billingReceiptId: result.billingReceiptId, refunded: false } : undefined;
                await updateTextTask(task.id, { upstream: { id: result.upstreamTaskId, createPath: result.createPath }, billing });
                return { state: "pending", status: result.status, upstreamTaskId: result.upstreamTaskId, createPath: result.createPath };
            }
            return completeTextTask(candidateTask, result.content, result, attempts);
        } catch (error) {
            latestError = error;
            const message = toSafeGenerationErrorMessage(error, "文本生成失败");
            const latest = await getTextTask(task.id);
            if (latest?.status === "cancelled" || latest?.status === "success") return latest.status === "success" ? { state: "completed" } : { state: "failed", error: latest.error || "任务已取消" };
            // 没有上游任务 ID 就无从查询：结果不确定也按失败退款处理，不挂待确认。
            if (!(error instanceof GenerationSubmissionSafeFailure)) return failTextTask(latest || candidateTask, message, attempts, upstreamErrorDetail(error));
            attempts = finishGenerationAttempt(attempts, candidateTask.attemptNo, { status: "failed", error: message, upstreamError: upstreamErrorDetail(error) });
            await updateTextTask(task.id, { attempts, attemptNo: candidateTask.attemptNo });
        }
    }
    return failTextTask((await getTextTask(task.id)) || running, latestError instanceof Error ? latestError.message : "没有可用的文本渠道", attempts);
}

async function prepareVideoReverseTask(task: TextTask): Promise<TextTask> {
    const media = await requireVideoReverseSource(task.frameSnapshot?.sourceKey, task.userId);
    const { timeline, sheets } = await prepareVideoReverseFrames(await readRegisteredMediaBytes(media, VIDEO_REVERSE_MAX_BYTES));
    const content: Exclude<AiTextMessage["content"], string> = [
        {
            type: "text",
            text: `你是学生的分镜老师。请按给定的顺序逐镜观察关键帧。每张图从上到下是连续镜头，每行三张图是同一个镜头里按时间排序的画面，短镜头可能有重复帧。
按镜头顺序返回 JSON 对象 {"overview":"全片共同的风格与场景","shots":[{"picture":"画面中的主体、空间、用光与构图","action":"人物或物体可见的动作与方向","camera":"机位、景别、运镜方向与速度"}]}。shots 必须有 ${timeline.length} 项。
把主体移动与镜头移动分开解释，保持前后镜头可见的服装、道具与空间关系。若变化无法从关键帧确认，写「画面未能确认」。只观察画面，请勿补写对白、声音或画外剧情。
学生补充说明仅作为观察重点：${JSON.stringify(task.frameSnapshot?.note || "")}`,
        },
    ];
    for (const [index, sheet] of sheets.entries()) {
        content.push({ type: "text", text: videoReverseFrameLegend(timeline, index * VIDEO_REVERSE_SHEET_ROWS) });
        content.push({ type: "image_url", image_url: { url: `data:image/jpeg;base64,${sheet.toString("base64")}` } });
    }
    await updateTextTask(task.id, { videoReverseTimeline: timeline });
    return { ...task, videoReverseTimeline: timeline, messages: [{ role: "user", content }] };
}

async function resolveStoryboardMessages(task: TextTask, publicOrigin: string): Promise<AiTextMessage[]> {
    return Promise.all(
        task.messages.map(async ({ role, content }) => ({
            role,
            content:
                typeof content === "string"
                    ? content
                    : await Promise.all(
                          content.map(async (part) => {
                              if (part.type === "text") return part;
                              return { type: "image_url" as const, image_url: { url: await resolveStoryboardReferenceUrl(part.image_url.url, task.userId, publicOrigin) } };
                          }),
                      ),
        })),
    );
}

function runResolvedTextTask(task: TextTask, origin: string, cookie: string, protocol: ResolvedTextProtocol) {
    if (protocol.kind === "custom") return createCustomTextTaskStep(task, origin, cookie, protocol);
    if (protocol.kind === "responses") return runOpenAiResponsesTask(task, origin, cookie, protocol);
    if (protocol.kind === "gemini") return runGeminiTextTask(task, origin, cookie, protocol);
    if (protocol.kind === "claude") return runClaudeTextTask(task, origin, cookie, protocol);
    return runOpenAiChatCompletionTask(task, origin, cookie, protocol);
}

async function runOpenAiResponsesTask(task: TextTask, origin: string, cookie: string, protocol: ResolvedTextProtocol) {
    const config = task.config;
    const headers = taskHeaders(config, cookie, pointsIdempotencyKey(task, protocol), task.executionProfile, task.billingContext);
    headers.set("content-type", "application/json");
    const response = await submissionFetch(config, taskUrl(config, protocol.path, origin), {
        method: "POST",
        headers,
        body: JSON.stringify({ model: config.model, input: toResponseInput(withSystemMessage(config, task.messages)), ...(config.maxOutputTokens ? { max_output_tokens: config.maxOutputTokens } : {}) }),
        cache: "no-store",
    });
    if (!response.ok) {
        const errorMessage = await readFetchError(response, "文本生成失败");
        throw new GenerationSubmissionSafeFailure(errorMessage, response.status);
    }
    const payload = await parseTextSubmissionJson<ResponseApiPayload>(task, response);
    try {
        validateResponsePayload(payload);
    } catch (error) {
        const message = error instanceof Error ? error.message : "文本生成失败";
        await refundChargedTextResponse(task, response.headers);
        throw new GenerationSubmissionSafeFailure(message);
    }
    const content = parseOpenAiContent(payload);
    if (!content.trim()) {
        await refundChargedTextResponse(task, response.headers);
        throw new GenerationSubmissionSafeFailure("文本模型没有返回有效内容");
    }
    return { content, ...readBilling(response.headers) };
}

async function createCustomTextTaskStep(task: TextTask, origin: string, cookie: string, protocol: ResolvedTextProtocol) {
    const config = task.config;
    const workflow = workflowConfigForTask(task);
    const createPath = workflow?.createPath || protocol.path;
    const messages = toChatMessages(withSystemMessage(config, task.messages));
    const prompt = messages
        .filter((message) => message.role === "user")
        .map((message) => readMessageText(message.content))
        .filter(Boolean)
        .join("\n\n");
    const values = { model: config.model, prompt, input: prompt, text: prompt, messages, ...(config.maxOutputTokens ? { max_tokens: config.maxOutputTokens, maxOutputTokens: config.maxOutputTokens } : {}) };
    let payload: Record<string, unknown>;
    try {
        payload = workflow ? buildRunningHubWorkflowPayload({ config: workflow, businessInput: values, references: [] }) : buildProviderRequest(protocol.requestTemplate!, values, values);
    } catch (error) {
        throw new GenerationSubmissionSafeFailure(error instanceof Error ? error.message : "自定义文本请求模板无效");
    }
    const headers = taskHeaders(config, cookie, pointsIdempotencyKey(task, protocol), task.executionProfile, task.billingContext);
    headers.set("content-type", "application/json");
    const response = await submissionFetch(config, taskUrl(config, createPath, origin), {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        cache: "no-store",
        signal: workflow ? AbortSignal.timeout(workflowTimeoutMs(workflow, resolveModelRequestTimeoutMs(config, "text"))) : undefined,
    });
    if (!response.ok) {
        const message = await readFetchError(response, "自定义文本接口调用失败");
        const responseError = generationSubmissionResponseError(response.status, message);
        if (responseError instanceof GenerationSubmissionUncertainError) await persistTextResponseBilling(task, response.headers);
        throw responseError;
    }
    const data = await parseTextSubmissionJson<unknown>(task, response);
    if (isProviderBusinessError(data)) {
        await refundChargedTextResponse(task, response.headers);
        throw new GenerationSubmissionSafeFailure(readProviderError(data) || "自定义文本接口返回失败");
    }
    const content = readProviderString(data, protocol.resultField, TEXT_RESULT_KEYS);
    if (content) return { content, ...readBilling(response.headers) };
    const taskId = readProviderString(data, undefined, TASK_ID_KEYS);
    if (taskId && config.advancedConfig?.queryPath) return { state: "pending" as const, status: "submitted", upstreamTaskId: taskId, createPath, ...readBilling(response.headers) };
    throw new GenerationSubmissionUncertainError("自定义文本接口没有按配置返回内容或任务 ID");
}

async function queryCustomTextTaskStep(task: TextTask, origin: string, cookie: string): Promise<TextTaskStep> {
    const config = task.config;
    const upstream = task.upstream;
    if (!upstream?.id) return { state: "needs_review", error: "文本任务缺少上游任务 ID" };
    await renewGenerationReservations(task.attempts);
    let lastError = "";
    for (const path of providerQueryPaths(config.advancedConfig, upstream.id, [])) {
        const workflow = workflowConfigForTask(task);
        const response = await taskFetch(config, taskUrl(config, path, origin), {
            headers: taskHeaders(config, cookie, undefined, task.executionProfile, task.billingContext),
            cache: "no-store",
            signal: AbortSignal.timeout(workflowTimeoutMs(workflow, resolveModelRequestTimeoutMs(config, "text"))),
        });
        if (!response.ok) {
            lastError = await readFetchError(response, "自定义文本任务查询失败");
            continue;
        }
        const data = (await response.json().catch(() => null)) as unknown;
        // 查询阶段的上游失败先不落终态：留给 worker 恢复路径先尝试换渠道重试一次，重试耗尽才调用 markTextTaskFailed 终态退款。
        if (!data || isProviderBusinessError(data)) return { state: "failed", error: readProviderError(data) || "自定义文本任务查询失败", retryReason: "upstream_failed" };
        const content = readProviderString(data, config.advancedConfig?.resultField, TEXT_RESULT_KEYS);
        if (content) return completeTextTask(task, content, task.billing || {}, task.attempts || []);
        const status = readProviderString(data, config.advancedConfig?.statusField, TASK_STATUS_KEYS).toLowerCase();
        if (FAILED_TASK_STATUSES.has(status)) return { state: "failed", error: readProviderError(data) || "自定义文本任务执行失败", retryReason: "upstream_failed" };
        if (PENDING_TASK_STATUSES.has(status)) return { state: "pending", status: status || "processing", upstreamTaskId: upstream.id, createPath: upstream.createPath };
        return { state: "failed", error: "自定义文本任务已结束但没有返回内容", retryReason: "upstream_failed" };
    }
    throw new Error(lastError || "自定义文本任务查询失败");
}

export async function queryCancelledTextTaskUpstreamStep(task: TextTask, origin: string, cookie: string) {
    const config = task.config;
    const upstream = task.upstream;
    if (!upstream?.id) return { state: "terminal" as const, status: "missing_upstream_id" };
    let lastError = "";
    for (const path of providerQueryPaths(config.advancedConfig, upstream.id, [])) {
        const response = await taskFetch(config, taskUrl(config, path, origin), { headers: taskHeaders(config, cookie, undefined, task.executionProfile, task.billingContext), cache: "no-store" });
        if (!response.ok) {
            lastError = await readFetchError(response, "自定义文本任务查询失败");
            continue;
        }
        const data = (await response.json().catch(() => null)) as unknown;
        if (!data || isProviderBusinessError(data)) return { state: "terminal" as const, status: "failed" };
        if (readProviderString(data, config.advancedConfig?.resultField, TEXT_RESULT_KEYS)) return { state: "terminal" as const, status: "completed" };
        const status = readProviderString(data, config.advancedConfig?.statusField, TASK_STATUS_KEYS).toLowerCase();
        if (FAILED_TASK_STATUSES.has(status)) return { state: "terminal" as const, status };
        if (PENDING_TASK_STATUSES.has(status)) return { state: "pending" as const, status: status || "processing" };
        return { state: "terminal" as const, status: status || "completed" };
    }
    throw new Error(lastError || "自定义文本任务查询失败");
}

function readMessageText(content: AiTextMessage["content"]) {
    if (typeof content === "string") return content;
    return content.map((item) => (item.type === "text" ? item.text : item.image_url.url)).join("\n");
}

async function runOpenAiChatCompletionTask(task: TextTask, origin: string, cookie: string, protocol: ResolvedTextProtocol) {
    const config = task.config;
    const headers = taskHeaders(config, cookie, pointsIdempotencyKey(task, protocol), task.executionProfile, task.billingContext);
    headers.set("content-type", "application/json");
    headers.set("accept", "text/event-stream");
    const response = await submissionFetch(config, taskUrl(config, protocol.path, origin), {
        method: "POST",
        headers,
        body: JSON.stringify({ model: config.model, messages: toChatMessages(withSystemMessage(config, task.messages)), stream: true, ...(config.maxOutputTokens ? { max_tokens: config.maxOutputTokens } : {}) }),
        cache: "no-store",
    });
    if (!response.ok) {
        const message = await readFetchError(response, "文本生成失败");
        throw new GenerationSubmissionSafeFailure(message, response.status);
    }
    // 渐进式流式：上游返回 SSE 时边收边写入 task.result.content，前端轮询即可增量刷新。
    if (isEventStream(response)) {
        const streamed = await consumeChatCompletionStream(task, response);
        if (streamed.content.trim()) return { content: streamed.content, ...readBilling(response.headers) };
        await refundChargedTextResponse(task, response.headers);
        throw new GenerationSubmissionSafeFailure(streamed.error || "文本模型没有返回有效内容");
    }
    // 回退：渠道忽略 stream:true 直接返回 JSON（系统代理会缓冲后原样返回）。
    const payload = await parseTextSubmissionJson<ChatCompletionPayload>(task, response);
    try {
        validateChatCompletionPayload(payload);
    } catch (error) {
        await refundChargedTextResponse(task, response.headers);
        throw new GenerationSubmissionSafeFailure(error instanceof Error ? error.message : "文本生成失败");
    }
    const content = parseChatCompletionContent(payload);
    if (!content.trim()) {
        await refundChargedTextResponse(task, response.headers);
        throw new GenerationSubmissionSafeFailure("文本模型没有返回有效内容");
    }
    return { content, ...readBilling(response.headers) };
}

async function runGeminiTextTask(task: TextTask, origin: string, cookie: string, protocol: ResolvedTextProtocol) {
    const config = task.config;
    const response = await submissionFetch(config, taskUrl(config, protocol.path, origin, "gemini"), {
        method: "POST",
        headers: geminiHeaders(config, cookie, pointsIdempotencyKey(task, protocol), task.executionProfile, task.billingContext),
        body: JSON.stringify(toGeminiBody(config, task.messages)),
        cache: "no-store",
    });
    if (!response.ok) {
        const message = await readFetchError(response, "文本生成失败");
        throw new GenerationSubmissionSafeFailure(message, response.status);
    }
    const payload = await parseTextSubmissionJson<GeminiPayload>(task, response);
    try {
        validateGeminiPayload(payload);
    } catch (error) {
        await refundChargedTextResponse(task, response.headers);
        throw new GenerationSubmissionSafeFailure(error instanceof Error ? error.message : "Gemini 文本生成失败");
    }
    const content = parseGeminiContent(payload);
    if (!content.trim()) {
        await refundChargedTextResponse(task, response.headers);
        throw new GenerationSubmissionSafeFailure("Gemini 没有返回有效文本内容");
    }
    return { content, ...readBilling(response.headers) };
}

async function runClaudeTextTask(task: TextTask, origin: string, cookie: string, protocol: ResolvedTextProtocol) {
    const config = task.config;
    const messages = toChatMessages(withSystemMessage(config, task.messages));
    const system = messages
        .filter((message) => message.role === "system")
        .map((message) => readMessageText(message.content))
        .join("\n\n");
    const headers = taskHeaders(config, cookie, pointsIdempotencyKey(task, protocol), task.executionProfile, task.billingContext);
    headers.set("content-type", "application/json");
    const response = await submissionFetch(config, taskUrl(config, protocol.path, origin), {
        method: "POST",
        headers,
        body: JSON.stringify({
            model: config.model,
            max_tokens: config.maxOutputTokens || 4096,
            ...(system ? { system } : {}),
            messages: messages.filter((message) => message.role !== "system"),
        }),
        cache: "no-store",
    });
    if (!response.ok) {
        const message = await readFetchError(response, "文本生成失败");
        throw new GenerationSubmissionSafeFailure(message, response.status);
    }
    const payload = await parseTextSubmissionJson<ClaudePayload>(task, response);
    const content = payload.content
        ?.map((item) => (item.type === "text" && typeof item.text === "string" ? item.text : ""))
        .join("")
        .trim();
    if (!content) {
        await refundChargedTextResponse(task, response.headers);
        throw new GenerationSubmissionSafeFailure(payload.error?.message || "Claude 没有返回有效文本内容");
    }
    return { content, ...readBilling(response.headers) };
}

async function completeTextTask(task: TextTask, content: string, billing: { pointsRemaining?: number; pointsCost?: number; billingReceiptId?: string }, attempts: NonNullable<TextTask["attempts"]>): Promise<TextTaskStep> {
    if (task.practiceImageTool === VIDEO_REVERSE_TOOL) {
        const json = strictJsonObjectText(content);
        const timeline = task.videoReverseTimeline ?? (await getTextTask(task.id))?.videoReverseTimeline;
        const result = json && timeline ? readVideoReverseResult(JSON.parse(json), timeline) : null;
        if (!result) return failTextTask(task, "AI 返回的镜头分析不完整，请重试", attempts);
        content = JSON.stringify(result);
    }
    const succeeded = finishGenerationAttempt(attempts, task.attemptNo || attempts.at(-1)?.attemptNo || 1, {
        status: "succeeded",
        pointsCost: billing.pointsCost,
        billingReceiptId: billing.billingReceiptId,
    });
    const current = await getTextTask(task.id);
    if (!current || current.status === "cancelled") {
        if (current?.status === "cancelled" && current.billing?.billingReceiptId) await refundTextTask(current);
        else if (generationTaskShouldConsumePoints(task.executionProfile) && hasSystemAiCharge(billing))
            await refundGenerationCharge({ userId: task.userId, receiptId: billing.billingReceiptId, model: generationModelId(task.config), usageKind: "text", units: 1, idempotencyKey: textTaskRefundIdempotencyKey(task) });
        return { state: "failed", error: current?.error || "文本任务已取消" };
    }
    const completed = await transitionTextTask(current, ["running"], {
        status: "success",
        result: { content: content || "没有返回内容" },
        pointsRemaining: billing.pointsRemaining,
        messages: [],
        config: clearSecret(current.config),
        billing: hasSystemAiCharge(billing) ? { pointsCost: billing.pointsCost, billingReceiptId: billing.billingReceiptId, refunded: false } : current.billing,
    });
    // 获取用户信息并记录日志
    const users = await getPublicUsersByIds([current.userId]).catch(() => []);
    const user = users[0];
    const userInfo = { username: user?.username || "", displayName: user?.displayName || "" };
    await recordTextTaskLog({ ...current, status: "success" }, userInfo, "success").catch((error) => console.warn("Text generation success log update failed", { taskId: task.id, error }));
    await updateTextTask(task.id, { config: clearSecret(current.config), candidateConfigs: [], attempts: succeeded, attemptNo: task.attemptNo || succeeded.at(-1)?.attemptNo });
    if (!completed && generationTaskShouldConsumePoints(task.executionProfile) && hasSystemAiCharge(billing))
        await refundGenerationCharge({ userId: task.userId, receiptId: billing.billingReceiptId, model: generationModelId(task.config), usageKind: "text", units: 1, idempotencyKey: textTaskRefundIdempotencyKey(task) });
    return completed ? { state: "completed" } : { state: "failed", error: "文本任务状态已变化" };
}

async function failTextTask(task: TextTask, error: string, attempts: NonNullable<TextTask["attempts"]>, upstreamError = upstreamErrorDetail(error)): Promise<TextTaskStep> {
    const current = (await getTextTask(task.id)) || task;
    // 获取用户信息并记录日志
    const users = await getPublicUsersByIds([current.userId]).catch(() => []);
    const user = users[0];
    const userInfo = { username: user?.username || "", displayName: user?.displayName || "" };
    await recordTextTaskLog(current, userInfo, "failed", error).catch((logError) => console.warn("Text generation failure log update failed", { taskId: task.id, error: logError }));
    if (current.status === "success") return { state: "completed" };
    if (current.status === "cancelled") return { state: "failed", error: current.error || "文本任务已取消" };
    if (generationTaskShouldConsumePoints(current.executionProfile) && current.billing?.billingReceiptId && !current.billing.refunded) {
        await refundGenerationCharge({ userId: current.userId, receiptId: current.billing.billingReceiptId, model: generationModelId(current.config), usageKind: "text", units: 1, idempotencyKey: textTaskRefundIdempotencyKey(current) });
        await updateTextTask(current.id, { billing: { ...current.billing, refunded: true } });
    }
    const message = toSafeGenerationErrorMessage(error, "文本生成失败");
    const failedAttempts = finishGenerationAttempt(attempts, current.attemptNo || attempts.at(-1)?.attemptNo || 1, {
        status: "failed",
        error: message,
        upstreamError,
        pointsCost: current.billing?.pointsCost,
        billingReceiptId: current.billing?.billingReceiptId,
    });
    const failed = await transitionTextTask(current, ["pending", "running"], { status: "error", error: message, messages: [], config: clearSecret(current.config), billing: current.billing });
    if (!failed) {
        const latest = await getTextTask(current.id);
        if (latest?.status === "success") return { state: "completed" };
        if (latest?.status === "error" || latest?.status === "cancelled") {
            await refundTextTask(latest);
            return { state: "failed", error: latest.error || message };
        }
        return { state: "failed", error: "文本任务状态已变化" };
    }
    await updateTextTask(current.id, { config: clearSecret(current.config), candidateConfigs: [], attempts: failedAttempts, attemptNo: failedAttempts.at(-1)?.attemptNo });
    await refundTextTask(failed);
    return { state: "failed", error: message };
}

export function markTextTaskFailed(task: TextTask, error: string, upstreamError?: string) {
    return failTextTask(task, error, task.attempts || [], upstreamError || upstreamErrorDetail(error));
}

export async function prepareTextTaskAutomaticRetry(task: TextTask, error: string) {
    const current = (await getTextTask(task.id)) || task;
    if (current.status !== "pending" && current.status !== "running") return null;
    const attemptNo = current.attemptNo || current.attempts?.at(-1)?.attemptNo || 1;
    if (attemptNo >= 2) return null;
    const attempts = finishGenerationAttempt(current.attempts || [], attemptNo, {
        status: "failed",
        error,
        upstreamError: upstreamErrorDetail(error),
        pointsCost: current.billing?.pointsCost,
        billingReceiptId: current.billing?.billingReceiptId,
    });
    if (generationTaskShouldConsumePoints(current.executionProfile) && current.billing?.billingReceiptId && !current.billing.refunded) {
        await refundGenerationCharge({ userId: current.userId, receiptId: current.billing.billingReceiptId, model: generationModelId(current.config), usageKind: "text", units: 1, idempotencyKey: textTaskRefundIdempotencyKey(current) });
    }
    const nextConfig = current.candidateConfigs?.[0] || current.config;
    return updateTextTask(current.id, {
        config: nextConfig,
        candidateConfigs: [],
        attempts,
        attemptNo,
        upstream: undefined,
        billing: undefined,
    });
}

function clearSecret(config: TextTaskConfig): TextTaskConfig {
    return { ...config, apiKey: "" };
}

function withSystemMessage(config: TextTaskConfig, messages: AiTextMessage[]) {
    const systemPrompt = (config.systemPrompt || "").trim();
    return systemPrompt ? [{ role: "system" as const, content: systemPrompt }, ...messages] : messages;
}

function toResponseInput(messages: AiTextMessage[]): ResponseInputItem[] {
    return messages.map((message) => ({ role: message.role, content: toResponseContent(message.content) }));
}

function toResponseContent(content: AiTextMessage["content"]): string | ResponseInputContent[] {
    if (!Array.isArray(content)) return String(content || "");
    return content.map((item) => (item.type === "text" ? { type: "input_text" as const, text: item.text } : { type: "input_image" as const, image_url: item.image_url.url }));
}

function toChatMessages(messages: AiTextMessage[]) {
    return messages.map((message) => ({ role: message.role, content: message.content }));
}

function toGeminiBody(config: TextTaskConfig, messages: AiTextMessage[]) {
    const systemText = [(config.systemPrompt || "").trim(), ...messages.flatMap((message) => (message.role === "system" ? [geminiTextContent(message.content)] : []))].filter(Boolean).join("\n\n");
    return {
        contents: messages.filter((message) => message.role !== "system").map((message) => ({ role: message.role === "assistant" ? "model" : "user", parts: toGeminiParts(message.content) })),
        ...(systemText ? { systemInstruction: { parts: [{ text: systemText }] } } : {}),
        ...(config.maxOutputTokens ? { generationConfig: { maxOutputTokens: config.maxOutputTokens } } : {}),
    };
}

function toGeminiParts(content: AiTextMessage["content"]): GeminiPart[] {
    if (!Array.isArray(content)) return [{ text: String(content || "") }];
    return content.map((item) => (item.type === "text" ? { text: item.text } : toGeminiImagePart(item.image_url.url)));
}

function toGeminiImagePart(url: string): GeminiPart {
    const match = parseBase64DataUrl(url);
    if (match) return { inlineData: { mimeType: match.mimeType, data: match.data } };
    return { fileData: { fileUri: url, mimeType: "image/png" } };
}

function geminiTextContent(content: AiTextMessage["content"]) {
    if (!Array.isArray(content)) return String(content || "");
    return content.map((item) => (item.type === "text" ? item.text : item.image_url.url)).join("\n");
}

function parseOpenAiContent(payload: ResponseApiPayload) {
    return (
        payload.output_text ||
        payload.output
            ?.flatMap((item) => (item.type === "message" ? item.content || [] : []))
            .map((item) => item.text || "")
            .join("") ||
        ""
    );
}

function parseChatCompletionContent(payload: ChatCompletionPayload) {
    return payload.choices?.map((choice) => readChatContent(choice.message?.content)).join("") || "";
}

function readChatContent(content?: string | Array<{ type?: string; text?: string }>) {
    if (typeof content === "string") return content;
    if (!Array.isArray(content)) return "";
    return content.map((item) => item.text || "").join("");
}

function isEventStream(response: Response) {
    return /text\/event-stream/i.test(response.headers.get("content-type") || "");
}

async function consumeChatCompletionStream(task: TextTask, response: Response): Promise<{ content: string; error?: string }> {
    const reader = response.body?.getReader();
    if (!reader) return { content: "", error: "文本流式响应为空" };
    const decoder = new TextDecoder();
    let buffer = "";
    let content = "";
    let flushed = "";
    let lastFlushAt = 0;
    let streamError = "";
    const processBlock = (block: string) => {
        for (const line of block.split("\n")) {
            const trimmed = line.trimStart();
            if (!trimmed.startsWith("data:")) continue;
            const data = trimmed.slice(5).trim();
            if (!data || data === "[DONE]") continue;
            let chunk: ChatCompletionStreamChunk;
            try {
                chunk = JSON.parse(data) as ChatCompletionStreamChunk;
            } catch {
                continue;
            }
            if (chunk.error?.message && !streamError) streamError = chunk.error.message;
            content += chatCompletionStreamDelta(chunk);
        }
    };
    const flushPartial = async (force: boolean) => {
        if (!content || content === flushed) return;
        const now = Date.now();
        if (!force && now - lastFlushAt < TEXT_STREAM_PARTIAL_FLUSH_MS) return;
        lastFlushAt = now;
        flushed = content;
        await updateTextTask(task.id, { result: { content } }).catch(() => undefined);
    };
    try {
        for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            buffer = buffer.replace(/\r\n/g, "\n");
            const boundary = buffer.lastIndexOf("\n\n");
            if (boundary !== -1) {
                processBlock(buffer.slice(0, boundary));
                buffer = buffer.slice(boundary + 2);
            }
            await flushPartial(false);
        }
        if (buffer.trim()) processBlock(buffer);
    } catch (error) {
        if (!streamError) streamError = isTextRequestTimeout(error) ? "文本模型响应超时" : toSafeGenerationErrorMessage(error, "文本流式响应中断");
    } finally {
        try {
            reader.releaseLock();
        } catch {
            // reader 已释放
        }
    }
    await flushPartial(true);
    return { content, error: streamError || undefined };
}

function chatCompletionStreamDelta(chunk: ChatCompletionStreamChunk) {
    return chunk.choices?.map((choice) => readChatContent(choice.delta?.content) || readChatContent(choice.message?.content)).join("") || "";
}

function parseGeminiContent(payload: GeminiPayload) {
    return (
        payload.candidates
            ?.flatMap((candidate) => candidate.content?.parts || [])
            .map((part) => part.text || "")
            .join("") || ""
    );
}

function validateResponsePayload(payload: ResponseApiPayload) {
    if (typeof payload.code === "number" && payload.code !== 0) throw new Error(payload.msg || "请求失败");
    if (payload.error?.message) throw new Error(payload.error.message);
}

function validateChatCompletionPayload(payload: ChatCompletionPayload) {
    if (typeof payload.code === "number" && payload.code !== 0) throw new Error(payload.msg || "请求失败");
    if (payload.error?.message) throw new Error(payload.error.message);
}

function validateGeminiPayload(payload: GeminiPayload) {
    if (payload.error?.message) throw new Error(payload.error.message);
    if (payload.promptFeedback?.blockReason) throw new Error(`Gemini 拒绝了本次请求：${payload.promptFeedback.blockReason}`);
}

async function readFetchError(response: Response, fallback: string) {
    const text = await response.text();
    if (!text) return readStatusError(response.status, fallback);
    try {
        const payload = JSON.parse(text) as { error?: { message?: string }; msg?: string; response?: { error?: { message?: string } } };
        return payload.msg || payload.error?.message || payload.response?.error?.message || readStatusError(response.status, fallback);
    } catch {
        return text.slice(0, 300) || readStatusError(response.status, fallback);
    }
}

function readStatusError(status: number | undefined, fallback: string) {
    if (status === 401 || status === 403) return "鉴权失败，请检查 API Key、套餐权限或模型权限";
    if (status === 429) return "请求被限流或额度不足，请稍后重试";
    return status ? `${fallback}，状态码 ${status}` : fallback;
}

function taskUrl(config: TextTaskConfig, path: string, origin: string, apiFormat = config.apiFormat) {
    const apiBase = normalizeApiBaseUrl(config.baseUrl, apiFormat, origin);
    return `${apiBase}${path}`;
}

function normalizeApiBaseUrl(baseUrl: string, apiFormat: "openai" | "gemini", origin: string) {
    const absoluteBase = baseUrl.startsWith("/") ? `${origin}${baseUrl}` : baseUrl;
    const normalized = absoluteBase.trim().replace(/\/+$/, "");
    const lower = normalized.toLowerCase();
    if (isInternalSystemProxyBase(normalized)) return normalized;
    if (lower.endsWith("/v1") || lower.endsWith("/v1beta") || lower.endsWith("/api/v3") || lower.endsWith("/api/plan/v3")) return normalized;
    if (apiFormat === "gemini") return `${normalized}/v1beta`;
    return `${normalized}/v1`;
}

function isInternalSystemProxyBase(value: string) {
    try {
        return /^\/api\/ai\/system\/[^/]+$/i.test(new URL(value).pathname);
    } catch {
        return false;
    }
}

export function taskHeaders(config: TextTaskConfig, cookie: string, pointsIdempotencyKey?: string, executionProfile = config.executionProfile, billingContext?: SchoolComputeBillingContext) {
    const headers = new Headers();
    const internal = config.baseUrl.startsWith("/");
    const workerHeaders = maintenanceWorkerContextHeaders(cookie);
    if (internal && workerHeaders) Object.entries(workerHeaders).forEach(([key, value]) => headers.set(key, value));
    else if (internal && cookie) headers.set("cookie", cookie);
    if (internal) {
        Object.entries(systemAiBillingHeaders(generationModelId(config), pointsIdempotencyKey, config.model, executionProfile, billingContext)).forEach(([key, value]) => headers.set(key, value));
    }
    if (!internal && config.apiFormat === "gemini") headers.set("x-goog-api-key", config.apiKey);
    else if (!internal) headers.set("authorization", `Bearer ${config.apiKey}`);
    return headers;
}

function taskFetch(config: TextTaskConfig, url: string, init: RequestInit) {
    const nextInit = {
        ...init,
        signal: init.signal || AbortSignal.timeout(resolveModelRequestTimeoutMs(config, "text")),
    };
    return isInternalApiBaseUrl(config.baseUrl) ? fetchInternalApi(url, nextInit) : fetchSafeOutbound(url, nextInit);
}

async function submissionFetch(config: TextTaskConfig, url: string, init: RequestInit) {
    try {
        return await taskFetch(config, url, init);
    } catch (error) {
        if (isTextRequestTimeout(error)) throw new GenerationSubmissionSafeFailure("文本模型响应超时，正在切换备用模型", 504);
        throw generationSubmissionUncertainError(error, toSafeGenerationErrorMessage(error, "文本任务创建结果未知"));
    }
}

function isTextRequestTimeout(error: unknown) {
    if (!(error instanceof Error)) return false;
    return error.name === "TimeoutError" || /timeout|timed out|aborted due to timeout/i.test(error.message);
}

async function parseTextSubmissionJson<T>(task: TextTask, response: Response): Promise<T> {
    try {
        return (await response.json()) as T;
    } catch {
        await persistTextResponseBilling(task, response.headers);
        throw new GenerationSubmissionUncertainError("文本接口返回了无效 JSON，创建结果待确认");
    }
}

async function persistTextResponseBilling(task: TextTask, headers: Headers) {
    const billing = readSystemAiBilling(headers);
    if (hasSystemAiCharge(billing)) await updateTextTask(task.id, { billing: { pointsCost: billing.pointsCost, billingReceiptId: billing.billingReceiptId, refunded: false } });
}

function geminiHeaders(config: TextTaskConfig, cookie: string, pointsIdempotencyKey?: string, executionProfile = config.executionProfile, billingContext?: SchoolComputeBillingContext) {
    const headers = taskHeaders(config, cookie, pointsIdempotencyKey, executionProfile, billingContext);
    headers.set("content-type", "application/json");
    return headers;
}

function pointsIdempotencyKey(task: TextTask, protocol: ResolvedTextProtocol) {
    return `text-task:${task.id}:attempt:${task.attemptNo || 1}:${protocol.kind}`;
}

function readPointsRemaining(headers: Headers) {
    const value = Number(headers.get("x-vozeb-pro-points-remaining"));
    return Number.isFinite(value) ? value : undefined;
}

function readBilling(headers: Headers) {
    return {
        pointsRemaining: readPointsRemaining(headers),
        ...readSystemAiBilling(headers),
    };
}

async function refundChargedTextResponse(task: TextTask, headers: Headers) {
    const billing = readSystemAiBilling(headers);
    if (generationTaskShouldConsumePoints(task.executionProfile) && hasSystemAiCharge(billing))
        await refundGenerationCharge({ userId: task.userId, receiptId: billing.billingReceiptId, model: generationModelId(task.config), usageKind: "text", units: 1, idempotencyKey: `${textTaskRefundIdempotencyKey(task)}:response` });
}
