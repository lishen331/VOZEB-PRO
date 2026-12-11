import { withMediaDiagnosticScope } from "@/lib/server/media-task-trace";
import { IMAGE_LIGHTING_TOOL } from "@/lib/practice-image-lighting";
import { wcapisImageOptions } from "./wcapis-image-request";
import { imagePixelTier, requestedImageResolution, upstreamImageQuality } from "@/lib/image-generation-params";
import { after, NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth/session";
import { getAuthSettings, refundUserPoints } from "@/lib/auth/store";
import { buildImageReferencePromptText, buildImageTaskPrompt } from "@/lib/image-reference-prompt";
import { configureServerProxyDispatcher } from "@/lib/server/proxy-dispatcher";
import { fetchInternalApi, isInternalApiBaseUrl, resolveInternalOrigin } from "@/lib/server/internal-origin";
import { resolveGeneratedMediaUrl } from "@/lib/media-url";
import { buildGlobalAiOpcImageRequest } from "@/lib/globalaiopc-catalog";
import { toSafeGenerationErrorMessage } from "@/lib/server/generation-errors";
import { generationModelId, toSystemGenerationChannel } from "@/lib/server/generation-channel";
import { finishGenerationAttempt, startGenerationAttempt } from "@/lib/server/generation-attempt";
import { resolveLogicalModelCandidates } from "@/lib/server/logical-model-router";
import { assertReferenceCapabilities } from "@/lib/server/provider-task-config";
import { countActiveImageTasksForUser, createImageTask, getImageTask, touchImageTask, transitionImageTask, type ImageTask, type ImageTaskConfig, type ImageTaskReference, updateImageTask } from "@/lib/server/image-task-store";
import { isGenerationSource, recordGenerationLog } from "@/lib/server/generation-log-store";
import { writeReferenceImageDataUrl } from "@/lib/server/reference-asset-store";
import { resolveImageTaskOptions } from "@/lib/server/image-task-config";
import { linkStoredGenerationTask, type GenerationTaskContext } from "@/lib/server/generation-task-store";
import { registerGenerationTaskAssetsForUser } from "@/lib/server/creative-runtime-service";
import { createSignedReferenceAssetUrl, signReferenceAssetInputUrl } from "@/lib/server/reference-asset-access";
import { assertCapabilityConstraints } from "@/lib/server/capability-constraints";
import { GenerationSubmissionSafeFailure } from "@/lib/server/generation-submission-error";

import {
    type CreateImageTaskBody,
    type ImageApiResponse,
    type ImageTaskResult,
    type ImageTaskRunResult,
    type GeminiPart,
    type GeminiPayload,
    QUALITY_BASE,
    QUALITY_ALIASES,
    DEFAULT_IMAGE_SHORT_SIDE,
    IMAGE_SIZE_STEP,
    IMAGE_MIN_PIXELS,
    IMAGE_OUTPUT_FORMAT,
    TASK_HEARTBEAT_MS,
    MODEL_REQUEST_TIMEOUT_MS,
    IMAGE_TASK_POLL_INTERVAL_MS,
    IMAGE_TASK_POLL_ATTEMPTS,
    MAX_INLINE_IMAGE_BYTES,
    INLINE_IMAGE_TIMEOUT_MS,
    IMAGE_RESPONSE_FORMATS,
    IMAGE_URL_KEYS,
    IMAGE_BASE64_KEYS,
    IMAGE_CONTAINER_KEYS,
    IMAGE_TASK_ID_KEYS,
    IMAGE_STATUS_KEYS,
    IMAGE_POLL_URL_KEYS,
    type ImageEditReferenceMode,
} from "./image-task-types";
import {
    publicTask,
    sanitizeConfigs,
    sanitizeAdvancedConfig,
    textOrEmpty,
    preferredImageResponseFormat,
    explicitImageResponseFormat,
    openAiImageTaskPath,
    shouldUseJsonImageEdit,
    configuredImageEditReferenceMode,
    resolveConfiguredApiBaseUrl,
    readSystemChannelId,
    shouldUseSub2ApiImageEdit,
    isCode2AlitaApiBase,
    matchesApiHost,
    taskUrl,
    normalizeApiBaseUrl,
    isInternalSystemProxyBase,
    taskHeaders,
    imagePointsIdempotencyKey,
    imageSubmissionFetch,
    imageSubmissionResponseError,
    parseImageSubmissionJson,
    geminiHeaders,
    geminiApiUrl,
    withSystemPrompt,
    withImageOutputInstructions,
    parseImagePayloadOrPoll,
    pollOpenAiImageTask,
    parseImagePayloadCompat,
    findImageResult,
    resolveImageUrlLike,
    resolveImageBase64Like,
    isLikelyImageUrl,
    readImagePayloadError,
    readImageTaskId,
    readImageTaskStatus,
    readImagePollUrl,
    findStringByKeys,
    isPendingImageStatus,
    imageTaskPollUrls,
    resolveTaskMediaUrl,
    shouldRetryInternalImageUrlAsBase64,
    isInternalGeneratedImageUrl,
    inlineRemoteImageResult,
    directRemoteImageResult,
    resolveProxiedMediaSource,
    shouldFallbackToJsonImageEdit,
    shouldTryNextImageResponseFormat,
    shouldRetryJsonImageEditPayload,
    shouldFallbackToResponsesImage,
    allowsImageProtocolFallback,
    allowsImageResponseFormatFallback,
    stringField,
    delay,
    parseGeminiImagePayload,
    toGeminiImagePart,
    buildImageEditFormData,
    imageReferenceToFile,
    dataUrlToFile,
    readFetchError,
    readPointsRemaining,
    readBilling,
    parseChargedImageResponse,
    refundChargedImageResponse,
    imageUnits,
    isRemoteMediaUrl,
    normalizeQuality,
    resolveRequestSize,
    imageRequestAspectRatio,
    resolveSize,
    parseImageRatio,
    parseImageDimensions,
    validateImageSize,
    globalAiOpcImagePreset,
} from "./image-task-support";

export async function runOpenAiImageTask(task: ImageTask, origin: string, publicOrigin: string, cookie: string, singleStep = false): Promise<ImageTaskRunResult> {
    return withMediaDiagnosticScope("image", task, "provider", () => runObservedOpenAiImageTask(task, origin, publicOrigin, cookie, singleStep));
}

async function runObservedOpenAiImageTask(task: ImageTask, origin: string, publicOrigin: string, cookie: string, singleStep = false): Promise<ImageTaskRunResult> {
    const config = task.config;
    const wcapis = config.advancedConfig?.protocol === "wcapis-gpt-image";
    const options = wcapis ? wcapisImageOptions(config) : undefined;
    const quality = options ? options.quality : upstreamImageQuality(config);
    const requestSize = options ? options.size : task.practiceOutpainting ? config.size : resolveRequestSize(imagePixelTier(config), config.size || "auto");
    const globalPreset = globalAiOpcImagePreset(config);
    if (globalPreset) return runGlobalAiOpcImageTask(task, origin, publicOrigin, cookie, quality, requestSize, singleStep);
    const path = await openAiImageTaskPath(config, task.kind);
    const url = taskUrl(config, path, origin);
    const headers = taskHeaders(config, cookie, imagePointsIdempotencyKey(task), task.billingContext);
    const responseFormat = await preferredImageResponseFormat(config);
    // Do not substitute a JSON or Responses request for a native practice mask.
    const nativePracticeMask = task.mask && (task.practiceOutpainting || task.practiceImageTool === "local-edit");
    const allowProtocolFallback = !wcapis && !nativePracticeMask && allowsImageProtocolFallback(config);
    const allowFormatFallback = !wcapis && !nativePracticeMask && task.practiceImageTool !== IMAGE_LIGHTING_TOOL && allowsImageResponseFormatFallback(config);
    const sendResponseFormat = !wcapis && (allowProtocolFallback || Boolean(explicitImageResponseFormat(config)) || responseFormat !== "url");
    const useJsonImageEdit = task.kind === "edit" && !wcapis && !nativePracticeMask && (await shouldUseJsonImageEdit(config));
    if (useJsonImageEdit) return runOpenAiJsonImageEditTask(task, url, origin, publicOrigin, quality, requestSize, cookie, responseFormat, singleStep);
    let response: Response;

    if (task.kind === "edit") {
        let formData: FormData;
        try {
            formData = await buildImageEditFormData(task, quality, requestSize, origin, cookie, responseFormat, sendResponseFormat);
        } catch (error) {
            throw new GenerationSubmissionSafeFailure(error instanceof Error ? error.message : "参考图读取失败，请重新上传参考图");
        }
        response = await imageSubmissionFetch(config, url, { method: "POST", headers, body: formData, cache: "no-store" });
        if (!response.ok) {
            const message = await readFetchError(response, "图片生成失败");
            if (allowProtocolFallback && shouldFallbackToJsonImageEdit(response.status, message)) return runOpenAiJsonImageEditTask(task, url, origin, publicOrigin, quality, requestSize, cookie, responseFormat, singleStep, "json-edit");
            if (allowFormatFallback && shouldTryNextImageResponseFormat("url", response.status, message)) return runOpenAiImageTaskWithBase64Response(task, origin, publicOrigin, cookie, singleStep, "base64");
            if (allowFormatFallback && shouldFallbackToResponsesImage(response.status, message)) return runOpenAiResponsesImageTask(task, origin, cookie, singleStep, "responses");
            throw imageSubmissionResponseError(response.status, message);
        }
    } else {
        headers.set("content-type", "application/json");
        const generationBody = {
            model: config.model,
            prompt: task.upstreamPrompt || withSystemPrompt(config, withImageOutputInstructions(config, task.prompt)),
            ...(config.outputMode === "layers" ? {} : { n: 1 }),
            ...(quality ? { quality } : {}),
            ...(requestSize ? { size: requestSize } : {}),
            ...(wcapis ? { output_format: IMAGE_OUTPUT_FORMAT, ...(config.outputBackground === "transparent" ? { background: "transparent" } : {}) } : sendResponseFormat ? { response_format: responseFormat, output_format: IMAGE_OUTPUT_FORMAT } : {}),
        };
        response = await imageSubmissionFetch(config, url, {
            method: "POST",
            headers,
            body: JSON.stringify(generationBody),
            cache: "no-store",
        });
        if (!response.ok) {
            const message = await readFetchError(response, "图片生成失败");
            if (allowFormatFallback && shouldTryNextImageResponseFormat(responseFormat, response.status, message)) return runOpenAiImageTaskWithBase64Response(task, origin, publicOrigin, cookie, singleStep, "base64");
            if (allowFormatFallback && shouldFallbackToResponsesImage(response.status, message)) return runOpenAiResponsesImageTask(task, origin, cookie, singleStep, "responses");
            throw imageSubmissionResponseError(response.status, message);
        }
    }

    if (!response.ok) throw imageSubmissionResponseError(response.status, await readFetchError(response, "图片生成失败"));
    const payload = await parseImageSubmissionJson<ImageApiResponse>(task, response);
    const resultBaseUrl = response.headers.get("x-vozeb-pro-upstream-url") || url;
    const result = await parseChargedImageResponse(task, response, () => parseImagePayloadOrPoll(config, payload, resultBaseUrl, cookie, url, singleStep, task.billingContext, response.headers));
    if (allowFormatFallback && responseFormat === "url" && shouldRetryInternalImageUrlAsBase64(result)) {
        await refundChargedImageResponse(task, response.headers);
        return runOpenAiImageTaskWithBase64Response(task, origin, publicOrigin, cookie, singleStep, "base64");
    }
    return result;
}

async function runGlobalAiOpcImageTask(task: ImageTask, origin: string, publicOrigin: string, cookie: string, quality: string | undefined, requestSize: string | undefined, singleStep: boolean): Promise<ImageTaskRunResult> {
    const config = task.config;
    const preset = globalAiOpcImagePreset(config);
    if (!preset) throw new GenerationSubmissionSafeFailure("GlobalAiOpc 图片预设未配置");
    const path = preset.createPath;
    const url = taskUrl(config, path, origin);
    const headers = taskHeaders(config, cookie, imagePointsIdempotencyKey(task), task.billingContext);
    headers.set("content-type", "application/json");
    const referenceContext = { ownerUserId: task.userId, taskId: task.id };
    const imageUrls = (await Promise.all(task.references.map((reference) => publicImageReferenceRequestUrl(reference, origin, publicOrigin, referenceContext)))).filter(Boolean);
    const ratio = imageRequestAspectRatio(config.size || "");
    const response = await imageSubmissionFetch(config, url, {
        method: "POST",
        headers,
        body: JSON.stringify({
            ...buildGlobalAiOpcImageRequest(preset, {
                model: config.model,
                prompt: task.upstreamPrompt || buildImageTaskPrompt(task),
                quality,
                size: requestSize,
                ratio,
                resolution: requestedImageResolution(task.config),
                imageUrls,
            }),
            ...(config.outputBackground === "transparent" ? { background: "transparent", output_format: IMAGE_OUTPUT_FORMAT } : {}),
        }),
        cache: "no-store",
    });
    if (!response.ok) throw imageSubmissionResponseError(response.status, await readFetchError(response, "图片生成失败"));
    const payload = await parseImageSubmissionJson<ImageApiResponse>(task, response);
    const resultBaseUrl = response.headers.get("x-vozeb-pro-upstream-url") || url;
    return parseChargedImageResponse(task, response, () => parseImagePayloadOrPoll(config, payload, resultBaseUrl, cookie, url, singleStep, task.billingContext, response.headers));
}

export async function runOpenAiJsonImageEditTask(
    task: ImageTask,
    url: string,
    origin: string,
    publicOrigin: string,
    quality: string | undefined,
    requestSize: string | undefined,
    cookie: string,
    responseFormat: (typeof IMAGE_RESPONSE_FORMATS)[number] = "b64_json",
    singleStep = false,
    billingVariant = "primary",
): Promise<ImageTaskRunResult> {
    const config = task.config;
    const headers = taskHeaders(config, cookie, imagePointsIdempotencyKey(task), task.billingContext);
    headers.set("content-type", "application/json");
    let lastMessage = "";
    const apiBase = await resolveConfiguredApiBaseUrl(task.config.baseUrl).catch(() => task.config.baseUrl);
    const referenceMode = configuredImageEditReferenceMode(config);
    const imageUrlObjectOnlyMode = shouldUseSub2ApiImageEdit(config, apiBase);
    const allowProtocolFallback = allowsImageProtocolFallback(config);
    const allowFormatFallback = task.practiceImageTool !== IMAGE_LIGHTING_TOOL && allowsImageResponseFormatFallback(config);
    const publicUrlReferenceMode = imageUrlObjectOnlyMode || referenceMode === "public-url";
    for (const [index, body] of (
        await buildJsonImageEditBodies(task, quality, requestSize, responseFormat, origin, publicOrigin, publicUrlReferenceMode, imageUrlObjectOnlyMode, allowProtocolFallback || Boolean(explicitImageResponseFormat(config)))
    ).entries()) {
        const headers = taskHeaders(config, cookie, imagePointsIdempotencyKey(task, index === 0 ? billingVariant : `${billingVariant}-${index + 1}`));
        headers.set("content-type", "application/json");
        const response = await imageSubmissionFetch(config, url, { method: "POST", headers, body: JSON.stringify(body), cache: "no-store" });
        if (!response.ok) {
            const message = await readFetchError(response, "图片生成失败");
            lastMessage = message;
            if (imageUrlObjectOnlyMode) throw imageSubmissionResponseError(response.status, message);
            if (allowProtocolFallback && shouldRetryJsonImageEditPayload(response.status, message)) continue;
            if (allowFormatFallback && shouldTryNextImageResponseFormat(responseFormat, response.status, message)) {
                if (responseFormat === "url") return runOpenAiJsonImageEditTask(task, url, origin, publicOrigin, quality, requestSize, cookie, "b64_json", singleStep, "base64");
                return runOpenAiResponsesImageTask(task, origin, cookie, singleStep, "responses");
            }
            if (allowFormatFallback && shouldFallbackToResponsesImage(response.status, message)) return runOpenAiResponsesImageTask(task, origin, cookie, singleStep, "responses");
            throw imageSubmissionResponseError(response.status, message);
        }
        const payload = await parseImageSubmissionJson<ImageApiResponse>(task, response);
        const resultBaseUrl = response.headers.get("x-vozeb-pro-upstream-url") || url;
        const result = await parseChargedImageResponse(task, response, () => parseImagePayloadOrPoll(config, payload, resultBaseUrl, cookie, url, singleStep, task.billingContext, response.headers));
        if (allowFormatFallback && responseFormat === "url" && shouldRetryInternalImageUrlAsBase64(result)) {
            await refundChargedImageResponse(task, response.headers);
            return runOpenAiJsonImageEditTask(task, url, origin, publicOrigin, quality, requestSize, cookie, "b64_json", singleStep, "base64");
        }
        return result;
    }
    if (allowFormatFallback && shouldTryNextImageResponseFormat(responseFormat, 400, lastMessage)) {
        if (responseFormat === "url") return runOpenAiJsonImageEditTask(task, url, origin, publicOrigin, quality, requestSize, cookie, "b64_json", singleStep, "base64");
        return runOpenAiResponsesImageTask(task, origin, cookie, singleStep, "responses");
    }
    throw new GenerationSubmissionSafeFailure(lastMessage || "图片生成失败");
}

export async function runOpenAiImageTaskWithBase64Response(task: ImageTask, origin: string, publicOrigin: string, cookie: string, singleStep = false, billingVariant = "base64"): Promise<ImageTaskRunResult> {
    const config = task.config;
    const quality = upstreamImageQuality(config);
    const requestSize = resolveRequestSize(imagePixelTier(config), config.size || "auto");
    const path = await openAiImageTaskPath(config, task.kind);
    const url = taskUrl(config, path, origin);
    const allowProtocolFallback = allowsImageProtocolFallback(config);
    const allowFormatFallback = allowsImageResponseFormatFallback(config);
    const headers = taskHeaders(config, cookie, imagePointsIdempotencyKey(task, billingVariant), task.billingContext);

    if (task.kind === "edit") {
        let formData: FormData;
        try {
            formData = await buildImageEditFormData(task, quality, requestSize, origin, cookie, "b64_json", allowProtocolFallback);
        } catch (error) {
            throw new GenerationSubmissionSafeFailure(error instanceof Error ? error.message : "参考图读取失败，请重新上传参考图");
        }
        const response = await imageSubmissionFetch(config, url, { method: "POST", headers, body: formData, cache: "no-store" });
        if (!response.ok) {
            const message = await readFetchError(response, "图片生成失败");
            if (allowProtocolFallback && shouldFallbackToJsonImageEdit(response.status, message)) return runOpenAiJsonImageEditTask(task, url, origin, publicOrigin, quality, requestSize, cookie, "b64_json", singleStep, `${billingVariant}-json-edit`);
            if (allowFormatFallback && shouldFallbackToResponsesImage(response.status, message)) return runOpenAiResponsesImageTask(task, origin, cookie, singleStep, `${billingVariant}-responses`);
            throw imageSubmissionResponseError(response.status, message);
        }
        const payload = await parseImageSubmissionJson<ImageApiResponse>(task, response);
        const resultBaseUrl = response.headers.get("x-vozeb-pro-upstream-url") || url;
        return parseChargedImageResponse(task, response, () => parseImagePayloadOrPoll(config, payload, resultBaseUrl, cookie, url, singleStep, task.billingContext, response.headers));
    }

    headers.set("content-type", "application/json");
    const response = await imageSubmissionFetch(config, url, {
        method: "POST",
        headers,
        body: JSON.stringify({
            model: config.model,
            prompt: task.upstreamPrompt || withSystemPrompt(config, task.prompt),
            ...(config.outputMode === "layers" ? {} : { n: 1 }),
            ...(quality ? { quality } : {}),
            ...(requestSize ? { size: requestSize } : {}),
            response_format: "b64_json",
            output_format: IMAGE_OUTPUT_FORMAT,
        }),
        cache: "no-store",
    });
    if (!response.ok) {
        const message = await readFetchError(response, "图片生成失败");
        if (allowFormatFallback && shouldFallbackToResponsesImage(response.status, message)) return runOpenAiResponsesImageTask(task, origin, cookie, singleStep, `${billingVariant}-responses`);
        throw imageSubmissionResponseError(response.status, message);
    }
    const payload = await parseImageSubmissionJson<ImageApiResponse>(task, response);
    const resultBaseUrl = response.headers.get("x-vozeb-pro-upstream-url") || url;
    return parseChargedImageResponse(task, response, () => parseImagePayloadOrPoll(config, payload, resultBaseUrl, cookie, url, singleStep, task.billingContext, response.headers));
}

export async function runOpenAiResponsesImageTask(task: ImageTask, origin: string, cookie: string, singleStep = false, billingVariant = "responses"): Promise<ImageTaskRunResult> {
    const config = task.config;
    const url = taskUrl(config, "/responses", origin);
    const headers = taskHeaders(config, cookie, imagePointsIdempotencyKey(task), task.billingContext);
    headers.set("content-type", "application/json");
    let lastError = "";

    const bodies = allowsImageProtocolFallback(config) ? buildResponsesImageBodies(task, origin) : [buildResponsesImageBodies(task, origin)[0]];
    for (const [index, body] of bodies.entries()) {
        const headers = taskHeaders(config, cookie, imagePointsIdempotencyKey(task, index === 0 ? billingVariant : `${billingVariant}-${index + 1}`));
        headers.set("content-type", "application/json");
        const response = await imageSubmissionFetch(config, url, { method: "POST", headers, body: JSON.stringify(body), cache: "no-store" });
        if (!response.ok) {
            lastError = await readFetchError(response, "图片生成失败");
            if (response.status === 400 || response.status === 422) continue;
            throw imageSubmissionResponseError(response.status, lastError);
        }
        const payload = await parseImageSubmissionJson<ImageApiResponse>(task, response);
        const resultBaseUrl = response.headers.get("x-vozeb-pro-upstream-url") || url;
        return parseChargedImageResponse(task, response, () => parseImagePayloadOrPoll(config, payload, resultBaseUrl, cookie, url, singleStep, task.billingContext, response.headers));
    }

    throw new GenerationSubmissionSafeFailure(lastError || "图片生成失败");
}

export function buildResponsesImageBodies(task: ImageTask, origin: string) {
    const prompt = task.upstreamPrompt || buildImageTaskPrompt(task);
    const imageContent = task.references.map((reference) => ({ type: "input_image", image_url: referenceRequestUrl(reference, origin) }));
    const content = [{ type: "input_text", text: prompt }, ...imageContent];
    return [
        {
            model: task.config.model,
            input: [{ role: "user", content }],
            tools: [{ type: "image_generation", ...(task.config.outputBackground === "transparent" ? { background: "transparent", output_format: IMAGE_OUTPUT_FORMAT } : {}) }],
        },
        {
            model: task.config.model,
            input: [{ role: "user", content }],
        },
        {
            model: task.config.model,
            input: prompt,
            tools: [{ type: "image_generation", ...(task.config.outputBackground === "transparent" ? { background: "transparent", output_format: IMAGE_OUTPUT_FORMAT } : {}) }],
        },
        {
            model: task.config.model,
            input: prompt,
        },
    ];
}

export async function buildJsonImageEditBodies(
    task: ImageTask,
    quality: string | undefined,
    requestSize: string | undefined,
    responseFormat: (typeof IMAGE_RESPONSE_FORMATS)[number],
    origin: string,
    publicOrigin: string,
    publicUrlReferenceMode = false,
    imageUrlObjectOnlyMode = false,
    includeCompatibilityFields = true,
) {
    const referenceContext = { ownerUserId: task.userId, taskId: task.id };
    const resolvedReferenceUrls = await Promise.all(
        task.references.map((reference) => (publicUrlReferenceMode ? publicImageReferenceRequestUrl(reference, origin, publicOrigin, referenceContext) : Promise.resolve(jsonImageReferenceRequestUrl(reference, origin)))),
    );
    const images = resolvedReferenceUrls.filter(Boolean);
    // 参考图必须全部解析出可用 URL 才能提交:上游是凭 URL 回来取图的，少一张就等于模型少看一张脸，
    // 人物一致性会崩。jsonImageReferenceRequestUrl 在无可用候选时返回空串，历史实现直接被 filter 静默丢弃，
    // 导致"用户传 3 张、上游只收到 2 张"且全程无报错。这里改为提交前显式失败，避免静默降级。
    if (images.length !== task.references.length) {
        const missingIndexes = resolvedReferenceUrls.flatMap((url, index) => (url ? [] : [index + 1]));
        throw new GenerationSubmissionSafeFailure(`参考图未全部就绪(第 ${missingIndexes.join("、")} 张缺少可用图片地址)，请重新上传参考图后再生成`);
    }
    const mask = task.mask ? (publicUrlReferenceMode ? await publicImageReferenceRequestUrl(task.mask, origin, publicOrigin, referenceContext) : jsonImageReferenceRequestUrl(task.mask, origin)) : "";
    const prompt =
        task.upstreamPrompt || withSystemPrompt(task.config, withImageOutputInstructions(task.config, imageUrlObjectOnlyMode ? buildSub2ApiImageEditPrompt(task.prompt, task.references) : buildImageReferencePromptText(task.prompt, task.references)));
    const base = {
        model: task.config.model,
        prompt,
        ...(task.config.outputMode === "layers" ? {} : { n: 1 }),
        ...(quality ? { quality } : {}),
        ...(requestSize ? { size: requestSize } : {}),
        ...(includeCompatibilityFields ? { output_format: IMAGE_OUTPUT_FORMAT } : {}),
        ...(includeCompatibilityFields && task.practiceImageTool !== IMAGE_LIGHTING_TOOL ? { response_format: responseFormat } : {}),
        ...(task.config.outputBackground === "transparent" ? { background: "transparent" } : {}),
        ...(mask ? { mask } : {}),
    };
    if (!images.length) return [base];
    const first = images[0];
    const imageUrlObjects = images.map((item) => ({ image_url: item }));
    const imageObjects = images.map((item) => ({ url: item }));
    if (imageUrlObjectOnlyMode) {
        return [
            {
                model: task.config.model,
                prompt,
                ...(task.config.outputMode === "layers" ? {} : { n: 1 }),
                ...(quality ? { quality } : {}),
                ...(requestSize ? { size: requestSize } : {}),
                ...(task.config.outputBackground === "transparent" ? { background: "transparent", output_format: IMAGE_OUTPUT_FORMAT } : {}),
                ...(mask ? { mask } : {}),
                image_urls: images,
            },
        ];
    }
    return [
        { ...base, images: imageUrlObjects, ref_assets: imageUrlObjects, image_urls: imageUrlObjects },
        { ...base, ...(images.length === 1 ? { image: first } : {}), images, ref_assets: images, image_urls: images },
        { ...base, image_url: first },
        { ...base, input_image: first },
        { ...base, image: first },
        { ...base, images: imageObjects, ref_assets: imageObjects, image_urls: imageObjects },
    ];
}

export function buildSub2ApiImageEditPrompt(prompt: string, references: readonly unknown[]) {
    const text = prompt.trim();
    if (!references.length) return text;
    const fieldHint = references.length === 1 ? "image_urls[0]" : "image_urls";
    return [
        `Use the actual reference image supplied in the JSON field ${fieldHint} as visual input, not as a text-only hint.`,
        "The first reference image, image_urls[0], is the primary identity and character reference. Keep the same person or character, face proportions, hairstyle, body shape, clothing, and main pose as much as possible.",
        "Only apply the user's requested edit to the existing referenced subject. Do not replace the referenced person or character with a new unrelated person.",
        "",
        `User request: ${text}`,
    ].join("\n");
}

import {
    referenceRequestUrl,
    jsonImageReferenceRequestUrl,
    publicImageReferenceRequestUrl,
    referenceRequestUrlCandidates,
    rawReferenceRequestUrlCandidates,
    uniqueStrings,
    normalizeReferenceRequestUrl,
    requestPublicOrigin,
    normalizePublicOrigin,
    isExternalPublicOrigin,
    isExternalPublicMediaUrl,
    isExternalPublicHost,
} from "./image-task-reference-urls";
export {
    referenceRequestUrl,
    jsonImageReferenceRequestUrl,
    publicImageReferenceRequestUrl,
    referenceRequestUrlCandidates,
    rawReferenceRequestUrlCandidates,
    uniqueStrings,
    normalizeReferenceRequestUrl,
    requestPublicOrigin,
    normalizePublicOrigin,
    isExternalPublicOrigin,
    isExternalPublicMediaUrl,
    isExternalPublicHost,
} from "./image-task-reference-urls";
