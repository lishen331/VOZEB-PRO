import { midjourneyPriceTier } from "@/lib/closed-model-pricing";
import { isOfficialWorkflowQueryPath, queryRunningHubTask } from "@/lib/server/runninghub-provider";
import type { ImageTask } from "@/lib/server/image-task-store";
import { GenerationSubmissionSafeFailure, GenerationSubmissionUncertainError } from "@/lib/server/generation-submission-error";
import { buildProviderQueryRequest, buildProviderRequest, isProviderResponseFailure, readProviderError, readProviderString, readProviderValue } from "@/lib/server/provider-task-config";
import { wcapisImageOptions } from "./wcapis-image-request";
import { imagePixelTier, imageQualityBillingKey, requestedImageResolution } from "@/lib/image-generation-params";
import { buildYumengImageRequest, resolveYumengImageResolution } from "@/lib/yumeng-model-center";
import { buildRunningHubWorkflowPayload, workflowConfigForTask, workflowTimeoutMs } from "@/lib/server/runninghub-workflow-runtime";

import { buildImageTaskPrompt } from "@/lib/image-reference-prompt";
import { supportsPracticeReferenceLocalEdit, supportsPracticeReferenceOutpainting } from "@/lib/server/practice-image-capabilities";
import { preparePracticeLocalEditGuide } from "@/lib/server/practice-local-edit-service";
import { outpaintingGeometry } from "@/lib/practice-outpainting";
import { prepareReferenceOutpainting } from "@/lib/server/practice-outpainting-service";

import { buildModelBayImageTaskRequest, buildTuziImageTaskFormData, buildTuziImageTaskJsonRequest, isAsyncImageTaskProtocol, type AsyncImageTaskProtocol } from "./image-task-async-request";
import { publicImageReferenceRequestUrl } from "./image-task-reference-urls";
import { IMAGE_TASK_POLL_INTERVAL_MS, type ImageApiResponse, type ImageTaskResult } from "./image-task-types";
import {
    findImageResults,
    imagePointsIdempotencyKey,
    imageSubmissionFetch,
    imageSubmissionResponseError,
    imageReferenceToDataUrl,
    imageReferenceToFile,
    imageTaskPollAttempts,
    imageTaskPollUrls,
    isPendingImageStatus,
    parseChargedImageResponse,
    readFetchError,
    readImageTaskId,
    parseImageSubmissionJson,
    imageRequestAspectRatio,
    resolveRequestSize,
    taskFetch,
    taskHeaders,
    taskUrl,
    withSystemPrompt,
    withImageOutputInstructions,
    ImageQueryContractError,
    ImageUpstreamTerminalError,
    imageTaskRequestTimeoutMs,
} from "./image-task-support";

export async function runCustomImageTask(task: ImageTask, origin: string, publicOrigin: string, cookie: string, singleStep = false) {
    const config = task.config;
    const advanced = config.advancedConfig;
    const workflow = workflowConfigForTask(task);
    if (!advanced?.createPath || !advanced.resultField || (advanced.protocol === "runninghub" && (!advanced.taskIdField || !advanced.queryPath))) throw new GenerationSubmissionSafeFailure("图片异步协议缺少创建、查询或结果字段");
    if (advanced.protocol === "tuzi-midjourney") {
        if (task.mask || task.practiceOutpainting || config.outputMode === "layers" || config.outputBackground === "transparent") {
            throw new GenerationSubmissionSafeFailure("兔子 Midjourney 支持普通参考图，不支持蒙版、扩图、分层或透明背景编辑");
        }
        if (task.kind === "edit" && !task.references.length) throw new GenerationSubmissionSafeFailure("请添加参考图片");
        const context = { ownerUserId: task.userId, taskId: task.id };
        const references = await Promise.all(
            task.references.map(async (reference) => {
                const image = new URL(await publicImageReferenceRequestUrl(reference, origin, publicOrigin, context));
                if (image.protocol !== "https:" || image.username || image.password) throw new Error("参考图必须是可公开读取的 HTTPS 图片链接");
                return image.href;
            }),
        ).catch(() => {
            throw new GenerationSubmissionSafeFailure("兔子 Midjourney 参考图无法读取，请重新上传图片或使用可公开读取的 HTTPS 图片链接");
        });
        const url = taskUrl(config, advanced.createPath, origin);
        const headers = taskHeaders(config, cookie, imagePointsIdempotencyKey(task), task.billingContext, config.executionProfile === "open-source-practice" ? undefined : midjourneyPriceTier(config));
        headers.set("content-type", "application/json");
        const text = task.upstreamPrompt || buildImageTaskPrompt(task);
        const body = JSON.stringify({ prompt: references.length ? [...references, text].join(" ") : text });
        const response = await imageSubmissionFetch(config, url, { method: "POST", headers, body, cache: "no-store" });
        return parseDeclarativeSubmission(task, response, url, cookie, singleStep);
    }
    if (advanced.protocol === "agnes") {
        const references = [...task.references, ...(task.mask ? [task.mask] : [])];
        const images = await Promise.all(references.map((reference, index) => imageReferenceToDataUrl(reference, reference.name || `reference-${index + 1}.png`, origin, cookie)));
        const ratio = imageRequestAspectRatio(config.size || "auto");
        const resolution = requestedImageResolution(config)?.toUpperCase();
        const size = resolution || (/^\d+x\d+$/i.test(config.size || "") ? config.size : "1K");
        const payload = {
            model: config.model,
            prompt: task.upstreamPrompt || buildImageTaskPrompt(task),
            size,
            ...(ratio && ratio !== "auto" ? { ratio } : {}),
            ...(images.length ? { image: images } : {}),
            ...(config.advancedConfig?.imageResponseFormat === "b64_json" ? { return_base64: true } : {}),
        };
        const url = taskUrl(config, advanced.createPath, origin);
        const headers = taskHeaders(config, cookie, imagePointsIdempotencyKey(task), task.billingContext);
        headers.set("content-type", "application/json");
        const response = await imageSubmissionFetch(config, url, { method: "POST", headers, body: JSON.stringify(payload), cache: "no-store" });
        return parseDeclarativeSubmission(task, response, url, cookie, singleStep);
    }
    if (advanced.protocol === "wcapis-nano-image") {
        if (task.mask) throw new GenerationSubmissionSafeFailure("WCAPIS Nano Banana 不支持蒙版编辑");
        const { size, quality, aspectRatio } = wcapisImageOptions(config);
        const context = { ownerUserId: task.userId, taskId: task.id };
        const images = await Promise.all(task.references.map((reference) => publicImageReferenceRequestUrl(reference, origin, publicOrigin, context))).catch((error: unknown) => {
            throw new GenerationSubmissionSafeFailure(error instanceof Error ? error.message : "参考图无法读取");
        });
        if (images.some((url) => !/^https:\/\//i.test(url))) throw new GenerationSubmissionSafeFailure("WCAPIS 参考图必须是可访问的 HTTPS 地址");
        const url = taskUrl(config, advanced.createPath, origin);
        const headers = taskHeaders(config, cookie, imagePointsIdempotencyKey(task), task.billingContext);
        headers.set("content-type", "application/json");
        const payload = { model: config.model, prompt: task.upstreamPrompt || buildImageTaskPrompt(task), async: true, n: 1, response_format: "url", size, quality, aspect_ratio: aspectRatio, ...(images.length ? { images } : {}) };
        const response = await imageSubmissionFetch(config, url, { method: "POST", headers, body: JSON.stringify(payload), cache: "no-store" });
        return parseDeclarativeSubmission(task, response, url, cookie, singleStep);
    }
    const guided = task.executionProfile === "open-source-practice" && task.kind === "edit" && task.practiceImageTool === "local-edit" && supportsPracticeReferenceLocalEdit(config);
    const outpainting =
        task.executionProfile === "open-source-practice" && task.kind === "edit" && task.practiceImageTool === "ai-outpainting" && task.practiceOutpainting && supportsPracticeReferenceOutpainting(config) ? task.practiceOutpainting : undefined;
    const geometry = outpainting ? outpaintingGeometry(outpainting.width, outpainting.height, outpainting.selection) : null;
    if (outpainting && (!geometry || task.references.length !== 1 || !task.mask)) throw new GenerationSubmissionSafeFailure("扩图需要有效的画布和蒙版");
    const size = (geometry ? `${geometry.width}x${geometry.height}` : resolveDeclarativeImageSize(config)) || (guided && /^minimax-h3-image/i.test(config.model) ? "auto" : "");
    if (isAsyncImageTaskProtocol(advanced.protocol)) return runAsyncImageTask(task, advanced.protocol, size, origin, publicOrigin, cookie, singleStep);
    const [width, height] = /^\d+x\d+$/.test(size) ? size.split("x").map(Number) : [undefined, undefined];
    const context = { ownerUserId: task.userId, taskId: task.id };
    const inlineReferences = advanced.protocol === "stable-diffusion" || /\bbase64\b|data:image|\binline\b/i.test(advanced.referenceRule || "");
    let references = task.references;
    if (geometry) {
        const canvas = await imageReferenceToDataUrl(references[0], "canvas.png", origin, cookie);
        const { image, guide } = await prepareReferenceOutpainting(canvas, geometry);
        references = [{ dataUrl: image }, { dataUrl: guide }];
    } else if (guided) {
        if (references.length !== 1 || !task.mask) throw new GenerationSubmissionSafeFailure("局部修改需要一张原图和一个蒙版");
        const [source, mask] = await Promise.all([imageReferenceToDataUrl(references[0], "source.png", origin, cookie), imageReferenceToDataUrl(task.mask, "mask.png", origin, cookie)]);
        const guide = await preparePracticeLocalEditGuide(source, mask);
        references = [inlineReferences ? { dataUrl: source } : references[0], { dataUrl: guide }];
    }
    const images = (
        await Promise.all(
            references.map((reference, index) => (inlineReferences ? imageReferenceToDataUrl(reference, reference.name || `reference-${index + 1}.png`, origin, cookie) : publicImageReferenceRequestUrl(reference, origin, publicOrigin, context))),
        )
    ).filter(Boolean);
    const outputCount = config.outputMode === "layers" ? undefined : 1;
    // MiniMax 图片编辑只认 `images:[{image_url}]`；千问的 content 数组要 `{"image":url}` 且最后必须带文本项
    //（无参考图时上游会报 content list cannot be empty）；千问 `size` 还只认 `<宽>*<高>`。
    // 三个都按渠道配置的模板取用，未使用的渠道无副作用。
    const instruction = task.upstreamPrompt || withSystemPrompt(config, withImageOutputInstructions(config, task.prompt));
    const prompt = geometry
        ? `第一张图是已排好位置的扩图画布，第二张图是同尺寸黑白引导图，不是成品。将第一张图中白色引导对应的洋红占位全部替换为自然延续的场景。保持黑色引导对应的原图范围、位置和比例。不保留占位色，不绘制引导图。\n${instruction}`
        : guided
          ? `第一张图是待编辑原图，第二张图是位置引导，不是输出内容。只修改第二张图白色区域对应的内容；保留黑色区域对应的原图以及原图构图、宽高比。\n${instruction}`
          : instruction;
    const imageObjects = images.map((imageUrl) => ({ image_url: imageUrl }));
    const contentParts = [...images.map((imageUrl) => ({ image: imageUrl })), { text: prompt }];
    const values = {
        model: config.model,
        prompt,
        size,
        size_star: size ? size.replace(/\s*[x×]\s*/i, "*") : "",
        ratio: imageRequestAspectRatio(config.size || "auto"),
        aspect_ratio: imageRequestAspectRatio(config.size || "auto"),
        resolution: advanced.protocol === "yumeng" ? resolveYumengImageResolution(config.model, requestedImageResolution(config)) : requestedImageResolution(config)?.toUpperCase() || "auto",
        width,
        height,
        quality: config.quality || "auto",
        background: config.outputBackground || "opaque",
        output_format: config.outputBackground === "transparent" ? "png" : "",
        n: outputCount,
        count: outputCount,
        num_images: outputCount,
        batch_size: outputCount,
        image: images[0] || "",
        images,
        image_objects: imageObjects,
        image_content: contentParts,
    };
    // 编辑与生成报文不同的渠道（如 MiniMax 的 /images/edits）用 editRequestTemplate 覆盖。
    const requestTemplate = task.kind === "edit" ? advanced.editRequestTemplate || advanced.requestTemplate : advanced.requestTemplate;
    const path = task.kind === "edit" ? advanced.editPath || advanced.createPath : advanced.createPath;
    const payload = workflow
        ? buildRunningHubWorkflowPayload({
              config: workflow,
              // 工作流按其自身 inputSchema 声明取参：尺寸/比例等只能来自工作流声明的默认值与练习面板实际选择的 workflowInput，
              // 不注入按模型推导的通用尺寸（config.size 可能被 generationDefaults 解析成正方形，会覆盖工作流声明的竖图/全景比例）.
              businessInput: { prompt: values.prompt, image: images[0] || "", images, ...(task.workflowInput || {}) },
              references: task.references.map((reference, index) => ({ type: "image", url: images[index] || "", ...(reference.inputKey ? { inputKey: reference.inputKey } : {}) })).filter((reference) => reference.url),
          })
        : advanced.protocol === "yumeng"
          ? buildYumengImageRequest({ model: config.model, prompt: values.prompt, images, aspectRatio: values.aspect_ratio, resolution: values.resolution, size })
          : buildProviderRequest(requestTemplate, values, values);
    if (
        !workflow &&
        advanced.protocol === "custom" &&
        config.executionProfile !== "open-source-practice" &&
        config.baseUrl.startsWith("/api/ai/system/") &&
        config.model === "gpt-image-2" &&
        path === "/aiservice/images/tasks/submit" &&
        payload.quality == null
    ) {
        const quality = imageQualityBillingKey(config.quality);
        if (quality === "low" || quality === "medium" || quality === "high") payload.quality = quality;
    }
    if (!workflow && advanced.protocol === "custom" && !size && /^qwen-image-2\.1-(?:pro|turbo)$/i.test(config.model) && /^\/?(?:api\/v1\/)?services\/aigc\/multimodal-generation\/generation\/?$/i.test(path)) {
        omitDashScopeAutoSize(payload, requestTemplate);
    }
    const url = taskUrl(config, path, origin);
    const headers = taskHeaders(config, cookie, imagePointsIdempotencyKey(task), task.billingContext);
    headers.set("content-type", "application/json");
    const response = await imageSubmissionFetch(config, url, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        cache: "no-store",
        signal: workflow ? AbortSignal.timeout(workflowTimeoutMs(workflow, imageTaskRequestTimeoutMs(config))) : undefined,
    });
    return parseDeclarativeSubmission(task, response, url, cookie, singleStep);
}

function omitDashScopeAutoSize(payload: Record<string, unknown>, requestTemplate: string | undefined) {
    const parameters = payload.parameters as Record<string, unknown> | undefined;
    if (parameters?.size !== "" || !requestTemplate) return;
    // DashScope makes parameters.size optional; omit only the automatically rendered placeholder, not a configured literal.
    const sizeTemplate: unknown = JSON.parse(requestTemplate).parameters?.size;
    if (typeof sizeTemplate === "string" && /^\{\{\s*size_star\s*\}\}$/.test(sizeTemplate)) delete parameters.size;
}

async function runAsyncImageTask(task: ImageTask, protocol: AsyncImageTaskProtocol, size: string, origin: string, publicOrigin: string, cookie: string, singleStep: boolean) {
    const config = task.config;
    const advanced = config.advancedConfig!;
    const prompt = task.upstreamPrompt || buildImageTaskPrompt(task);
    const requestInput = { model: config.model, prompt, quality: config.quality, size, aspectRatio: imageRequestAspectRatio(config.size || "auto"), outputBackground: config.outputBackground };
    const url = taskUrl(config, task.kind === "edit" ? advanced.editPath || advanced.createPath : advanced.createPath, origin);
    const headers = taskHeaders(config, cookie, imagePointsIdempotencyKey(task), task.billingContext);
    let body: BodyInit;
    // 蒙版追加在参考图之后，与画布提示词“最后一张图片是编辑蒙版”一致。
    const references = [...task.references, ...(task.mask ? [task.mask] : [])];
    if (protocol === "modelbay-image-task") {
        const context = { ownerUserId: task.userId, taskId: task.id };
        const imageUrls = await Promise.all(references.map((reference) => publicImageReferenceRequestUrl(reference, origin, publicOrigin, context)));
        headers.set("content-type", "application/json");
        body = JSON.stringify(buildModelBayImageTaskRequest({ ...requestInput, imageUrls }));
    } else {
        if (references.length) {
            const files = await Promise.all(references.map((reference, index) => imageReferenceToFile(reference, reference.name || `reference-${index + 1}.png`, origin, cookie)));
            headers.delete("content-type");
            body = buildTuziImageTaskFormData({ ...requestInput, files });
        } else {
            headers.set("content-type", "application/json");
            body = JSON.stringify(buildTuziImageTaskJsonRequest(requestInput));
        }
    }
    const response = await imageSubmissionFetch(config, url, { method: "POST", headers, body, cache: "no-store" });
    return parseDeclarativeSubmission(task, response, url, cookie, singleStep);
}

async function parseDeclarativeSubmission(task: ImageTask, response: Response, url: string, cookie: string, singleStep: boolean) {
    const advanced = task.config.advancedConfig!;
    if (!response.ok) throw imageSubmissionResponseError(response.status, await readFetchError(response, "自定义图片接口调用失败"));
    const data = await parseImageSubmissionJson<ImageApiResponse>(task, response);
    return parseChargedImageResponse(task, response, async () => {
        const midjourney = advanced.protocol === "tuzi-midjourney";
        if (midjourney) {
            const code = readProviderString(data, "code", []);
            if (!code) throw new GenerationSubmissionUncertainError("兔子 Midjourney 缺少提交状态码，创建结果待确认");
            if (!advanced.successCodes?.includes(code)) {
                throw new ImageUpstreamTerminalError(readProviderError(data) || readProviderString(data, "description", []) || `兔子 Midjourney 提交失败（${code}）`);
            }
        } else if (isProviderResponseFailure(data, advanced.successCodes, advanced.protocol === "wcapis-nano-image")) {
            throw new ImageUpstreamTerminalError(readProviderError(data) || "自定义图片接口返回失败");
        }
        const mediaBaseUrl = response.headers.get("x-vozeb-pro-upstream-url") || url;
        const direct = !midjourney && configuredImageResult(data, mediaBaseUrl, task, usesExplicitImageDetail(task));
        if (direct) return direct;
        const taskId = readImageTaskId(data, advanced.taskIdField);
        if (!taskId || !advanced.queryPath) throw new GenerationSubmissionUncertainError("自定义图片接口没有返回图片或任务 ID，创建结果待确认");
        if (singleStep) return { dataUrl: "", pending: { id: taskId, mediaBaseUrl, pollBaseUrl: url } };
        return pollCustomImageTask(task, taskId, mediaBaseUrl, url, cookie);
    });
}

export function resolveDeclarativeImageSize(config: Pick<ImageTask["config"], "quality" | "size" | "advancedConfig"> & Partial<Pick<ImageTask["config"], "model" | "resolution">>) {
    const size = resolveRequestSize(imagePixelTier(config), config.size || "auto") || config.size || "";
    return !size || size.toLowerCase() === "auto" ? "" : size;
}

export async function pollCustomImageTask(task: ImageTask, taskId: string, mediaBaseUrl: string, pollBaseUrl: string, cookie: string, singleStep = false) {
    const config = task.config;
    if (config.advancedConfig?.protocol === "runninghub" && isOfficialWorkflowQueryPath(config.advancedConfig.queryPath || "")) {
        const workflow = workflowConfigForTask(task);
        const result = await queryRunningHubTask({
            baseUrl: new URL(config.baseUrl, pollBaseUrl).href.replace(/\/$/, ""),
            apiKey: config.apiKey,
            taskId,
            config: { ...config.advancedConfig, outputMappings: workflow?.outputMappings, timeoutSeconds: workflow?.timeoutSeconds },
            fetchImpl: (url, init = {}) => {
                const headers = taskHeaders(config, cookie, practiceImagePollRequestId(task), task.billingContext);
                headers.set("content-type", "application/json");
                return taskFetch(config, String(url), { ...init, headers });
            },
        });
        if (["failed", "failure", "error", "cancelled", "canceled"].includes(result.status.toLowerCase())) throw new ImageUpstreamTerminalError(result.querySummary?.upstreamError || readProviderError(result.raw) || "RunningHub 图片生成失败");
        const images = findImageResults(result.resultUrls || (result.resultUrl ? [result.resultUrl] : []), mediaBaseUrl, config);
        if (images.length) return { ...images[0], results: images };
        if (["success", "succeeded", "completed"].includes(result.status.toLowerCase())) throw new ImageUpstreamTerminalError("RunningHub 已完成，但输出节点未返回图片，请检查输出映射");
        return { dataUrl: "", pending: { id: taskId, mediaBaseUrl, pollBaseUrl } };
    }
    let lastError = "";
    // 渠道可声明 POST 查询：不声明时 query 为 GET 且无 body，与历史行为一致。
    const query = buildProviderQueryRequest(config.advancedConfig, taskId);
    const successCodes = config.advancedConfig?.successCodes;
    for (let attempt = 0; attempt < (singleStep ? 1 : imageTaskPollAttempts(config)); attempt += 1) {
        for (const url of imageTaskPollUrls(config, pollBaseUrl, taskId)) {
            const workflow = workflowConfigForTask(task);
            const queryHeaders = taskHeaders(config, cookie, practiceImagePollRequestId(task), task.billingContext);
            for (const [key, value] of Object.entries(query.headers)) queryHeaders.set(key, value);
            const response = await taskFetch(config, url, {
                ...(query.method === "POST" ? { method: "POST", body: query.body } : {}),
                headers: queryHeaders,
                cache: "no-store",
                signal: AbortSignal.timeout(workflowTimeoutMs(workflow, imageTaskRequestTimeoutMs(config))),
            });
            if (!response.ok) {
                lastError = await readFetchError(response, "自定义图片任务查询失败");
                continue;
            }
            const data = (await response.json().catch(() => null)) as ImageApiResponse | null;
            if (config.advancedConfig?.protocol === "tuzi-midjourney") {
                const status = readProviderString(data, config.advancedConfig.statusField, []).toUpperCase();
                if (status === "FAILURE") throw new ImageUpstreamTerminalError(readProviderError(data) || "兔子 Midjourney 生成失败");
                if (status === "SUCCESS") {
                    const imageUrl = readProviderString(data, config.advancedConfig.resultField, []);
                    const resultBaseUrl = response.headers.get("x-vozeb-pro-upstream-url") || mediaBaseUrl || url;
                    const images = /^https?:\/\//i.test(imageUrl) ? findImageResults({ url: imageUrl }, resultBaseUrl, config) : [];
                    if (images.length) return { ...images[0], results: images };
                    throw new ImageQueryContractError("兔子 Midjourney 已成功，但未返回有效的 imageUrl");
                }
                // IN_PROGRESS can already carry an imageUrl. Only SUCCESS owns the final image.
                if (!["NOT_START", "SUBMITTED", "IN_PROGRESS"].includes(status)) throw new ImageQueryContractError("兔子 Midjourney 查询未返回可识别的任务状态");
                lastError = "";
                break;
            }
            const explicitDetail = usesExplicitImageDetail(task);
            if (!data || isProviderResponseFailure(data, successCodes, config.advancedConfig?.protocol === "wcapis-nano-image")) {
                const error = readProviderError(data) || "自定义图片任务查询失败";
                if (explicitDetail) throw new ImageQueryContractError(error);
                throw new ImageUpstreamTerminalError(error);
            }
            const status = readProviderString(data, config.advancedConfig?.statusField, explicitDetail ? [] : STATUS_KEYS).toLowerCase();
            const resultBaseUrl = response.headers.get("x-vozeb-pro-upstream-url") || mediaBaseUrl || url;
            if (explicitDetail) {
                if (["success", "succeeded", "completed"].includes(status)) {
                    const result = configuredImageResult(data, resultBaseUrl, task, true);
                    if (result) return result;
                    throw new ImageQueryContractError("自定义图片任务已成功，但声明的结果字段没有返回图片");
                }
                if (["failed", "failure", "error", "canceled", "cancelled"].includes(status)) {
                    const detail = readProviderString(data, "result.errorMessage / result.error_message", []);
                    const error = detail || `自定义图片任务状态：${status}`;
                    if (status === "canceled" || status === "cancelled") throw new GenerationSubmissionSafeFailure(error);
                    throw new ImageUpstreamTerminalError(error);
                }
                if (!status || !isPendingImageStatus(status)) throw new ImageQueryContractError("自定义图片任务详情未返回可识别的状态");
            } else {
                const nano = config.advancedConfig?.protocol === "wcapis-nano-image";
                if (nano && ["failed", "failure", "error", "canceled", "cancelled", "expired"].includes(status)) {
                    throw new ImageUpstreamTerminalError(readProviderError(data) || `WCAPIS 图片任务状态：${status}`);
                }
                const result = configuredImageResult(data, resultBaseUrl, task);
                if (result && (!nano || ["completed", "succeeded", "success", "done"].includes(status))) return result;
                if (nano && (!status || !isPendingImageStatus(status))) throw new ImageQueryContractError("WCAPIS 图片任务已结束但没有可用结果，或没有返回有效状态");
                if (!isPendingImageStatus(status)) throw new ImageUpstreamTerminalError(readProviderError(data) || "自定义图片任务完成但没有返回图片");
            }
            lastError = "";
            break;
        }
        if (lastError) throw new Error(lastError);
        if (!singleStep) await new Promise((resolve) => setTimeout(resolve, IMAGE_TASK_POLL_INTERVAL_MS));
    }
    if (singleStep) return { dataUrl: "", pending: { id: taskId, mediaBaseUrl, pollBaseUrl } };
    throw new Error("自定义图片任务生成超时");
}

function practiceImagePollRequestId(task: ImageTask) {
    return task.executionProfile === "open-source-practice" ? `image-task:${task.id}:attempt:${task.attemptNo || 1}:poll` : undefined;
}

function usesExplicitImageDetail(task: ImageTask) {
    const advanced = task.config.advancedConfig;
    return advanced?.protocol === "custom" && advanced.queryMethod === "POST" && Boolean(advanced.statusField && advanced.resultField);
}

function configuredImageResult(data: ImageApiResponse, baseUrl: string, task: ImageTask, configuredOnly = false): ImageTaskResult | null {
    const value = readProviderValue(data, task.config.advancedConfig?.resultField);
    const nano = task.config.advancedConfig?.protocol === "wcapis-nano-image";
    const configured = findImageResults(nano && typeof value === "string" ? { url: value } : value, baseUrl, task.config);
    const discovered = configuredOnly || nano ? [] : findImageResults(data, baseUrl, task.config);
    const images = discovered.length > configured.length ? discovered : configured;
    return images.length ? { ...images[0], results: images } : null;
}

const STATUS_KEYS = ["status", "state", "task_status", "taskStatus"];
