import { GenerationSubmissionUncertainError } from "@/lib/server/generation-submission-error";
import { traceVideoSubmissionEnvelope } from "@/lib/server/media-task-trace";
import { isOfficialWorkflowQueryPath, queryRunningHubTask, submitRunningHubTask } from "./runninghub-provider";
import { resolveGlobalAiOpcPreset } from "@/lib/globalaiopc-catalog";
import { generationModelId, systemGenerationChannelId } from "@/lib/server/generation-channel";
import { CHANNEL_SATURATED_MESSAGE } from "@/lib/server/channel-concurrency";
import { finishGenerationAttempt, generationReservationId, nextGenerationAttemptNo, releaseGenerationReservations, renewGenerationReservations, reserveGenerationAttemptSlot, startGenerationAttempt } from "@/lib/server/generation-attempt";
import { generationMediaProxyHeaders } from "@/lib/server/generation-media-authorization";
import { fetchInternalApi } from "@/lib/server/internal-origin";
import { resolveModelRequestTimeoutMs } from "@/lib/server/model-request-policy";
import { buildProviderQueryRequest, isProviderResponseFailure, providerQueryPaths, readProviderError, readProviderString, videoPollingPolicy } from "@/lib/server/provider-task-config";
import { buildCustomVideoRequestPayload, usesFlatVideoTaskContract } from "@/lib/server/custom-video-request";
import { registerGenerationTaskAssetsForUser } from "@/lib/server/creative-runtime-service";
import { normalizeVideoResult } from "@/lib/server/video-result-normalizer";
import {
    VIDEO_PROVIDER_FAILED,
    VIDEO_PROVIDER_SUCCESS,
    isVideoProviderMediaUrl,
    parseVideoProviderJson,
    readVideoProviderHttpError,
    readVideoProviderId,
    readVideoProviderStatus,
    readVideoProviderUrl,
    readWcapisVideoUrl,
    videoProviderContentPath,
    videoProviderMediaUrl,
} from "@/lib/server/video-provider-response";
import { claimVideoTaskPoll, completeReconciledVideoTask, failReconciledVideoTask, getVideoTask, updateVideoTask, type VideoTask } from "@/lib/server/video-task-store";
import { writeVideoGenerationLog } from "@/lib/server/video-task-log";
import { maintenanceWorkerHeaders } from "@/lib/server/maintenance-auth";
import { systemAiBillingHeaders } from "@/lib/server/system-ai-billing";
import { refundVideoTask } from "@/lib/server/video-task-refund";
import { agnesVideoQueryPath, buildAgnesVideoRequest, isAgnesVideoChannel, readAgnesVideoId } from "@/lib/server/agnes-video-provider";
import { geminiVideoQueryPath, parseGeminiVideoOperation } from "@/lib/server/gemini-video-provider";
import { buildRunningHubWorkflowPayload, workflowConfigForTask, workflowTimeoutMs } from "@/lib/server/runninghub-workflow-runtime";

export type VideoUpstreamStep = { state: "pending"; status: string; upstreamTaskId?: string } | { state: "result_ready"; status: string; resultUrl: string } | { state: "failed"; status: string; error: string };

export class VideoQueryAuthError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "VideoQueryAuthError";
    }
}

export async function createQueuedPracticeVideoTaskUpstreamStep(task: VideoTask, origin: string, cookie = "", workerUserId = ""): Promise<VideoUpstreamStep> {
    if (task.upstream.id) return queryVideoTaskUpstream(task, origin, cookie, workerUserId);
    const workflow = workflowConfigForTask(task);
    if (task.executionProfile !== "open-source-practice") return { state: "failed", status: "unsupported", error: "排队视频任务不是练习任务" };
    if (task.config.advancedConfig?.protocol !== "runninghub") return submitQueuedPracticeVideo(task, origin, cookie, workerUserId);
    if (!workflow) return { state: "failed", status: "unsupported", error: "排队视频任务缺少可恢复的 RunningHub 工作流配置" };
    const reservationId = generationReservationId("video", task.id, nextGenerationAttemptNo(task.attempts));
    const reserved = await reserveGenerationAttemptSlot({
        capability: "video",
        channelId: task.config.channelId,
        upstreamModel: task.config.model,
        reservationId,
        concurrencyLimit: task.config.capabilityProfile?.concurrencyLimit,
    });
    if (!reserved) return { state: "failed", error: CHANNEL_SATURATED_MESSAGE, status: "channel_saturated" };
    const started = startGenerationAttempt(task.attempts, { channelId: task.config.channelId, model: generationModelId(task.config), capability: "video", reservationId });
    try {
        await updateVideoTask(task.id, { attempts: started.attempts });
    } catch (error) {
        await releaseGenerationReservations([reservationId]);
        throw error;
    }
    try {
        const raw = { ...(task.workflowInput || {}), model: task.config.model, prompt: task.prompt || "" };
        const result = await submitRunningHubTask({
            baseUrl: new URL(task.config.baseUrl, origin).href,
            apiKey: task.config.apiKey,
            config: task.config.advancedConfig,
            payload: buildRunningHubWorkflowPayload({
                config: workflow,
                businessInput: raw,
                references: (task.references || []).map((reference) => ({ type: reference.type, url: reference.url, ...(reference.inputKey ? { inputKey: reference.inputKey } : {}) })),
            }),
            fetchImpl: (url, init = {}) => {
                const headers = new Headers(videoProxyHeaders(task, cookie, workerUserId));
                new Headers(init.headers).forEach((value, key) => headers.set(key, value));
                return fetchInternalApi(String(url), { ...init, headers });
            },
        });
        const attempts = finishGenerationAttempt(started.attempts, started.attempt.attemptNo, { status: "succeeded" });
        const upstream = { ...task.upstream, id: result.taskId, queryPath: workflow.queryPath };
        await updateVideoTask(task.id, { upstream, attempts });
        return { state: "pending", status: "submitted", upstreamTaskId: result.taskId };
    } catch (error) {
        const message = error instanceof Error ? error.message : "RunningHub 视频提交失败";
        const attempts = finishGenerationAttempt(started.attempts, started.attempt.attemptNo, { status: "failed", error: message });
        await updateVideoTask(task.id, { attempts });
        if (error instanceof GenerationSubmissionUncertainError) throw error;
        return { state: "failed", status: "submit_failed", error: message };
    }
}

/**
 * 非 RunningHub 的练习排队视频走普通提交：Agnes 视频必须带 mode 并按 video_id 查询，
 * 其余渠道沿用任务里已记录的创建路径。
 */
async function submitQueuedPracticeVideo(task: VideoTask, origin: string, cookie: string, workerUserId: string): Promise<VideoUpstreamStep> {
    const agnes = isAgnesVideoChannel(task.config.baseUrl, task.config.model, task.config.advancedConfig?.protocol);
    const path = agnes ? "/videos" : task.upstream.pollPath || task.config.advancedConfig?.createPath || "";
    if (!path) return { state: "failed", status: "unsupported", error: "排队视频任务缺少创建接口路径" };
    const reservationId = generationReservationId("video", task.id, nextGenerationAttemptNo(task.attempts));
    const reserved = await reserveGenerationAttemptSlot({
        capability: "video",
        channelId: task.config.channelId,
        upstreamModel: task.config.model,
        reservationId,
        concurrencyLimit: task.config.capabilityProfile?.concurrencyLimit,
    });
    if (!reserved) return { state: "failed", error: CHANNEL_SATURATED_MESSAGE, status: "channel_saturated" };
    const started = startGenerationAttempt(task.attempts, { channelId: task.config.channelId, model: generationModelId(task.config), capability: "video", reservationId });
    try {
        await updateVideoTask(task.id, { attempts: started.attempts });
    } catch (error) {
        await releaseGenerationReservations([reservationId]);
        throw error;
    }
    try {
        const payload = agnes
            ? buildAgnesVideoRequest({ model: task.config.model, prompt: task.prompt || "", seconds: task.requestedDurationSeconds, aspectRatio: task.workflowInput?.size, resolution: task.workflowInput?.vquality, references: task.references })
            : buildCustomVideoRequestPayload({
                  channel: task.config,
                  prompt: task.prompt || "",
                  // The queued task stores the request parameters in `workflowInput`.
                  raw: { ...(task.workflowInput || {}), ...(task.requestedDurationSeconds ? { videoSeconds: task.requestedDurationSeconds } : {}) },
                  references: task.references || [],
              });
        const response = await fetchInternalApi(`${origin}${task.config.baseUrl.replace(/\/+$/, "")}${path.startsWith("/") ? path : `/${path}`}`, {
            method: "POST",
            headers: { ...videoProxyHeaders(task, cookie, workerUserId), "content-type": "application/json" },
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(resolveModelRequestTimeoutMs(task.config, "video")),
        });
        const text = await response.text();
        if (!response.ok) throw new Error(readVideoProviderHttpError(text, response.status));
        const data = parseVideoProviderJson(text);
        const providerError = readProviderError(data);
        const config = task.config.advancedConfig;
        const flatContract = usesFlatVideoTaskContract(config);
        const wcapis = config?.protocol === "wcapis-seedance";
        const failed = isProviderResponseFailure(data, config?.successCodes, flatContract || wcapis);
        const upstreamId = agnes ? readAgnesVideoId(data) : readVideoProviderId(data, config?.taskIdField || (flatContract ? "result.taskId" : undefined), flatContract);
        await traceVideoSubmissionEnvelope(data, upstreamId, failed, task.prompt || "", task.config.apiKey);
        if (failed) throw new Error(providerError || "视频接口请求失败");
        if (!upstreamId && (flatContract || wcapis)) throw new GenerationSubmissionUncertainError("视频接口已响应，但未返回配置的任务 ID");
        if (!upstreamId) throw new Error(providerError || "视频接口没有返回任务 ID");
        const attempts = finishGenerationAttempt(started.attempts, started.attempt.attemptNo, { status: "succeeded" });
        const upstream = { ...task.upstream, id: upstreamId, ...(agnes ? { queryPath: agnesVideoQueryPath(task.config.model) } : {}) };
        await updateVideoTask(task.id, { upstream, attempts });
        return { state: "pending", status: "submitted", upstreamTaskId: upstreamId };
    } catch (error) {
        const message = error instanceof Error ? error.message : "视频提交失败";
        const attempts = finishGenerationAttempt(started.attempts, started.attempt.attemptNo, { status: "failed", error: message });
        await updateVideoTask(task.id, { attempts });
        return { state: "failed", status: "submit_failed", error: message };
    }
}

export async function refreshVideoTaskFromUpstream(task: VideoTask, origin: string, cookie: string) {
    const polling = taskPollingPolicy(task);
    const claimed = await claimVideoTaskPoll(task.id, polling.intervalMs);
    if (!claimed) return getVideoTask(task.id);

    const step = await queryVideoTaskUpstream(claimed, origin, cookie);
    if (step.state === "failed") return failVideoTask(claimed, step.error);
    if (step.state === "result_ready") return persistVideoTaskResult(claimed, step.resultUrl, origin, cookie);
    return getVideoTask(claimed.id);
}

export async function queryVideoTaskUpstream(task: VideoTask, origin: string, cookie = "", workerUserId = ""): Promise<VideoUpstreamStep> {
    await renewGenerationReservations(task.attempts);
    const cachedResultUrl = typeof task.upstream.resultUrl === "string" ? task.upstream.resultUrl.trim() : "";
    if (isVideoProviderMediaUrl(cachedResultUrl)) return { state: "result_ready", status: "completed", resultUrl: cachedResultUrl };
    if (isGeminiVideoTask(task)) return queryGeminiVideoUpstream(task, origin, cookie, workerUserId);
    if (task.config.advancedConfig?.protocol === "runninghub" && isOfficialWorkflowQueryPath(task.config.advancedConfig.queryPath || "")) {
        const workflow = workflowConfigForTask(task);
        const result = await queryRunningHubTask({
            baseUrl: new URL(task.config.baseUrl, origin).href,
            apiKey: task.config.apiKey,
            taskId: task.upstream.id,
            config: { ...task.config.advancedConfig, outputMappings: workflow?.outputMappings, timeoutSeconds: workflow?.timeoutSeconds },
            fetchImpl: (url, init = {}) => {
                const headers = new Headers(videoProxyHeaders(task, cookie, workerUserId));
                headers.set("content-type", "application/json");
                return fetchInternalApi(String(url), { ...init, headers });
            },
        });
        if (VIDEO_PROVIDER_FAILED.has(result.status.toLowerCase())) return { state: "failed", status: result.status, error: result.querySummary?.upstreamError || readProviderError(result.raw) || "RunningHub 视频生成失败" };
        if (result.resultUrl) return { state: "result_ready", status: result.status, resultUrl: result.resultUrl };
        if (VIDEO_PROVIDER_SUCCESS.has(result.status.toLowerCase())) return { state: "failed", status: result.status, error: "RunningHub 已完成，但输出节点未返回视频" };
        return { state: "pending", status: result.status };
    }
    const data = await queryVideoUpstream(task, origin, cookie, workerUserId);
    const status = readVideoProviderStatus(data, task.config.advancedConfig?.statusField);
    const flatContract = usesFlatVideoTaskContract(task.config.advancedConfig);
    const wcapis = task.config.advancedConfig?.protocol === "wcapis-seedance";
    const configuredResult = flatContract ? readProviderString(data, task.config.advancedConfig?.resultField || "result.result.videoUrl", []) : "";
    const resultUrl = flatContract
        ? VIDEO_PROVIDER_SUCCESS.has(status) && isVideoProviderMediaUrl(configuredResult)
            ? configuredResult
            : ""
        : wcapis
          ? VIDEO_PROVIDER_SUCCESS.has(status)
              ? readWcapisVideoUrl(data)
              : ""
          : readVideoProviderUrl(data, task.config.advancedConfig?.resultField);
    if (isProviderResponseFailure(data, task.config.advancedConfig?.successCodes, flatContract || wcapis) || VIDEO_PROVIDER_FAILED.has(status)) {
        const detailError = flatContract ? readProviderString(data, "result.errorMessage", []) : "";
        return { state: "failed", status: status || "failed", error: detailError || readProviderError(data) || "视频生成失败" };
    }
    const contentPath = !resultUrl && (wcapis ? status === "completed" : VIDEO_PROVIDER_SUCCESS.has(status)) ? videoProviderContentPath(task.config.advancedConfig?.resultField, task.upstream.id) : "";
    if (resultUrl || contentPath) return { state: "result_ready", status: status || "completed", resultUrl: resultUrl || contentPath };
    if (VIDEO_PROVIDER_SUCCESS.has(status)) return { state: "failed", status: status || "completed", error: "视频任务已完成但没有返回有效视频地址" };
    return { state: "pending", status: status || "processing" };
}

async function queryGeminiVideoUpstream(task: VideoTask, origin: string, cookie: string, workerUserId: string): Promise<VideoUpstreamStep> {
    const path = task.upstream.queryPath || geminiVideoQueryPath(task.config.model, task.upstream.id);
    const url = `${origin}${task.config.baseUrl.replace(/\/+$/, "")}${path.startsWith("/") ? path : `/${path}`}`;
    const response = await fetchInternalApi(url, {
        headers: videoProxyHeaders(task, cookie, workerUserId),
        cache: "no-store",
        signal: AbortSignal.timeout(Math.min(resolveModelRequestTimeoutMs(task.config, "video"), 60_000)),
    });
    const text = await response.text();
    if (!response.ok) throw new Error(readVideoProviderHttpError(text, response.status));
    let data: unknown;
    try {
        data = parseVideoProviderJson(text);
    } catch (error) {
        throw error instanceof Error ? error : new Error("Gemini Veo 查询接口返回了无效 JSON");
    }
    const operation = parseGeminiVideoOperation(data);
    if (operation.state === "pending") return { state: "pending", status: operation.status };
    if (operation.state === "failed") return { state: "failed", status: operation.status, error: operation.error };
    return { state: "result_ready", status: operation.status, resultUrl: operation.resultUrl };
}

export async function persistVideoTaskResult(task: VideoTask, resultUrl: string, origin: string, cookie = "", workerUserId = "") {
    return completeVideoTask(task, resultUrl, origin, cookie, workerUserId);
}

export async function failVideoTaskFromWorker(task: VideoTask, error: string, retryable = false) {
    return failVideoTask(task, error, retryable);
}

function taskPollingPolicy(task: VideoTask) {
    return videoPollingPolicy(Boolean(globalAiOpcPreset(task)));
}

async function completeVideoTask(task: VideoTask, resultUrl: string, origin: string, cookie: string, workerUserId = "") {
    const beforePersistence = await getVideoTask(task.id);
    if (!beforePersistence || beforePersistence.status === "cancelled") {
        if (beforePersistence?.status === "cancelled") await refundVideoTask(beforePersistence);
        return beforePersistence;
    }
    task = beforePersistence;
    resultUrl = await recoverNewApiVideoUrl(task, resultUrl, origin, cookie, workerUserId);
    const attempts = finishGenerationAttempt(task.attempts || [], task.attempts?.at(-1)?.attemptNo || 1, {
        status: "succeeded",
        pointsCost: task.upstream.pointsCost,
        billingReceiptId: task.upstream.billingReceiptId,
    });
    await updateVideoTask(task.id, { attempts });
    const channelId = task.config.channelId || systemGenerationChannelId(task.config.baseUrl);
    const workerHeaders = new Headers(workerUserId ? maintenanceWorkerHeaders(workerUserId) : undefined);
    if (task.config.baseUrl.startsWith("/")) {
        Object.entries(systemAiBillingHeaders(generationModelId(task.config), undefined, task.config.model, task.executionProfile, task.billingContext)).forEach(([key, value]) => workerHeaders.set(key, value));
    }
    if (/^https?:\/\//i.test(resultUrl) && channelId) {
        Object.entries(generationMediaProxyHeaders({ userId: task.userId, taskType: "video", taskId: task.id, channelId, upstreamModel: task.config.model, url: resultUrl })).forEach(([key, value]) => workerHeaders.set(key, value));
    }
    const result = task.result?.url
        ? task.result
        : await normalizeVideoResult({
              url: videoProviderMediaUrl(task.config.baseUrl, resultUrl),
              origin,
              cookie,
              internalHeaders: workerHeaders,
              requestedDurationSeconds: task.requestedDurationSeconds,
              mimeType: "video/mp4",
              ownerUserId: task.userId,
              source: task.source,
              conversationId: task.conversationId,
              runId: task.runId,
              taskId: task.id,
              projectId: task.projectId,
          });
    const completed = await completeReconciledVideoTask(task.id, result);
    if (!completed) {
        const latest = await getVideoTask(task.id);
        if (latest?.status === "cancelled") await refundVideoTask(latest);
        return latest;
    }
    await writeVideoGenerationLog(completed, "success");
    await registerVideoAsset(completed);
    return completed;
}

async function recoverNewApiVideoUrl(task: VideoTask, resultUrl: string, origin: string, cookie: string, workerUserId: string) {
    if (!isLegacyVideoContentUrl(resultUrl) || !isNewApiVideoTask(task)) return resultUrl;
    try {
        const data = await queryVideoUpstream(task, origin, cookie, workerUserId);
        const recovered = readVideoProviderUrl(data, task.config.advancedConfig?.resultField);
        if (recovered && recovered !== resultUrl && !isLegacyVideoContentUrl(recovered)) return recovered;
    } catch (error) {
        console.warn("New API video URL recovery deferred", { taskId: task.id, error: error instanceof Error ? error.message : String(error) });
    }
    return resultUrl;
}

function isNewApiVideoTask(task: VideoTask) {
    const advanced = task.config.advancedConfig;
    return advanced?.protocol === "newapi" && (task.upstream.pollPath === "/video/generations" || advanced.createPath === "/video/generations");
}

function isLegacyVideoContentUrl(value: string) {
    return /\/(?:v1\/)?videos\/[^/?#]+\/content(?:[?#]|$)/i.test(value.trim());
}

async function failVideoTask(task: VideoTask, error: string, retryable = true) {
    const attempts = finishGenerationAttempt(task.attempts || [], task.attempts?.at(-1)?.attemptNo || 1, { status: "failed", error });
    await updateVideoTask(task.id, { attempts });
    const failed = await failReconciledVideoTask(task.id, error, retryable);
    if (failed) {
        await writeVideoGenerationLog({ ...failed, attempts }, "failed", error, retryable);
        if (task.status === "running") await refundVideoTask(failed);
    }
    return failed || getVideoTask(task.id);
}

async function registerVideoAsset(task: VideoTask) {
    const url = task.result?.remoteUrl || task.result?.url;
    if (!url) return;
    await registerGenerationTaskAssetsForUser(task.userId, {
        ...task,
        taskId: task.id,
        title: task.prompt?.slice(0, 80) || "生成视频",
        assets: [{ type: "video", url, mimeType: task.result?.mimeType || "video/mp4", durationMs: task.result?.durationMs }],
    }).catch((error) => console.error("Creative video asset registration failed", error));
}

async function queryVideoUpstream(task: VideoTask, origin: string, cookie: string, workerUserId = "") {
    const createPath = task.upstream.pollPath || "/video/generations";
    const preset = globalAiOpcPreset(task);
    const seedanceSpecial = task.config.advancedConfig?.protocol === "seedance-special";
    const query = buildProviderQueryRequest(task.config.advancedConfig, task.upstream.id);
    const paths = preset?.queryPath
        ? [preset.queryPath.replace(/:(?:task_id|taskId|id)\b/g, encodeURIComponent(task.upstream.id))]
        : providerQueryPaths(
              task.upstream.queryPath ? (task.config.advancedConfig ? { ...task.config.advancedConfig, queryPath: task.upstream.queryPath } : undefined) : task.config.advancedConfig,
              task.upstream.id,
              [
                  `${createPath.replace(/\/+$/, "")}/${encodeURIComponent(task.upstream.id)}`,
                  `/videos/${encodeURIComponent(task.upstream.id)}`,
                  `/video/generations/${encodeURIComponent(task.upstream.id)}`,
                  `/videos/generations/${encodeURIComponent(task.upstream.id)}`,
                  `/result?id=${encodeURIComponent(task.upstream.id)}`,
              ],
              query.method === "POST",
          );
    let lastError = "";
    let authErrorDetected = false;
    // 固定 POST 查询在正文传 ID；GET 及显式路径占位符保持原有行为。
    for (const path of paths) {
        const queryHeaders = new Headers(videoProxyHeaders(task, cookie, workerUserId));
        for (const [key, value] of Object.entries(query.headers)) queryHeaders.set(key, value);
        const response = await fetchInternalApi(`${origin}${task.config.baseUrl.replace(/\/+$/, "")}${path.startsWith("/") ? path : `/${path}`}`, {
            ...(query.method === "POST" ? { method: "POST", body: query.body } : {}),
            headers: queryHeaders,
            cache: "no-store",
            signal: AbortSignal.timeout(workflowTimeoutMs(workflowConfigForTask(task), Math.min(resolveModelRequestTimeoutMs(task.config, "video"), 60_000))),
        });
        if (seedanceSpecial && videoContentReady(response)) {
            await response.body?.cancel().catch(() => undefined);
            return { status: "completed", video_url: path };
        }
        const text = await response.text();
        if (!response.ok) {
            lastError = readVideoProviderHttpError(text, response.status);
            // 检测鉴权错误
            if (response.status === 401 || /请先登录|未登录|unauthorized|authentication/i.test(lastError)) {
                authErrorDetected = true;
            }
            continue;
        }
        try {
            return parseVideoProviderJson(text);
        } catch (error) {
            if (!seedanceSpecial) throw error;
            lastError = "视频查询接口返回了非 JSON 内容";
        }
    }
    const contentPath = seedanceSpecial ? await readyVideoContentPath(task, origin, cookie, workerUserId) : "";
    if (contentPath) return { status: "completed", video_url: contentPath };
    // 如果是鉴权错误，抛出特定的错误类型
    if (authErrorDetected && !cookie && !workerUserId) {
        throw new VideoQueryAuthError(lastError || "视频任务查询需要鉴权");
    }
    throw new Error(lastError || "视频任务查询失败");
}

async function readyVideoContentPath(task: VideoTask, origin: string, cookie: string, workerUserId: string) {
    const id = encodeURIComponent(task.upstream.id);
    const paths = [`/v1/videos/${id}/content`, `/videos/${id}/content`];
    const contentProbeTimeoutMs = workflowTimeoutMs(workflowConfigForTask(task), 60_000);
    for (const path of paths) {
        const url = `${origin}${task.config.baseUrl.replace(/\/+$/, "")}${path}`;
        const headers = videoProxyHeaders(task, cookie, workerUserId);
        const head = await fetchInternalApi(url, { method: "HEAD", headers, cache: "no-store", signal: AbortSignal.timeout(contentProbeTimeoutMs) }).catch(() => null);
        if (head && videoContentReady(head)) return path;
        if (head && ![405, 501].includes(head.status)) continue;
        const rangeHeaders = new Headers(headers);
        rangeHeaders.set("range", "bytes=0-0");
        const probe = await fetchInternalApi(url, { headers: rangeHeaders, cache: "no-store", signal: AbortSignal.timeout(contentProbeTimeoutMs) }).catch(() => null);
        if (!probe) continue;
        const ready = videoContentReady(probe);
        await probe.body?.cancel().catch(() => undefined);
        if (ready) return path;
    }
    return "";
}

function videoContentReady(response: Response) {
    if (!response.ok) return false;
    const contentType = response.headers.get("content-type")?.toLowerCase() || "";
    const disposition = response.headers.get("content-disposition")?.toLowerCase() || "";
    return contentType.startsWith("video/") || contentType === "application/octet-stream" || /filename[^;]*\.(?:mp4|webm|mov|m4v)\b/.test(disposition);
}

function videoProxyHeaders(task: VideoTask, cookie: string, workerUserId: string) {
    const practiceRequestId = task.executionProfile === "open-source-practice" ? `video-task:${task.id}:attempt:${task.attemptNo || 1}:poll` : undefined;
    return {
        ...(workerUserId ? maintenanceWorkerHeaders(workerUserId) : cookie ? { cookie } : {}),
        ...systemAiBillingHeaders(generationModelId(task.config), practiceRequestId, task.config.model, task.executionProfile, task.billingContext),
    };
}

function globalAiOpcPreset(task: VideoTask) {
    const preset = resolveGlobalAiOpcPreset(task.config.advancedConfig, task.config.model);
    return preset?.capability === "video" ? preset : undefined;
}

function isGeminiVideoTask(task: VideoTask) {
    return task.config.apiFormat === "gemini" && task.config.advancedConfig?.protocol !== "globalaiopc";
}
