import { OUTPAINTING_TITLE, readOutpaintingSnapshot } from "@/lib/practice-outpainting";
import { IMAGE_LIGHTING_TOOL, readLightingSettings, type LightingSnapshot } from "@/lib/practice-image-lighting";
import { supportsOutpaintingOutput } from "@/lib/server/practice-image-capabilities";
import { readExpressionSelection } from "@/lib/practice-expression-learning";
import { requestPublicOrigin } from "./image-task-reference-urls";
import { after, NextResponse } from "next/server";
import { createHash } from "node:crypto";

import { readJsonBody } from "@/lib/auth/request";
import { getCurrentUser } from "@/lib/auth/session";
import { getAuthSettings, isAuthInputError, refundUserPoints } from "@/lib/auth/store";
import { configureServerProxyDispatcher } from "@/lib/server/proxy-dispatcher";
import { fetchInternalApi, isInternalApiBaseUrl, resolveInternalOrigin } from "@/lib/server/internal-origin";
import { resolvePublicRequestOrigin } from "@/lib/server/public-request-origin";
import { resolveGeneratedMediaUrl } from "@/lib/media-url";
import { toSafeGenerationErrorMessage } from "@/lib/server/generation-errors";
import { generationModelId, toSystemGenerationChannel } from "@/lib/server/generation-channel";
import { finishGenerationAttempt, startGenerationAttempt } from "@/lib/server/generation-attempt";
import { hasHealthyRuntimeCandidate, isChannelRuntimeCooling } from "@/lib/server/channel-runtime-health";
import { assertReferenceCapabilities } from "@/lib/server/provider-task-config";
import { createImageTask, getImageTask, touchImageTask, transitionImageTask, type ImageTask, type ImageTaskConfig, type ImageTaskReference, updateImageTask } from "@/lib/server/image-task-store";
import { isGenerationSource, recordGenerationLog } from "@/lib/server/generation-log-store";
import { writeReferenceImageDataUrl } from "@/lib/server/reference-asset-store";
import { resolveImageTaskOptions } from "@/lib/server/image-task-config";
import { generationCapacityRetryAfterSeconds, getStoredGenerationTaskByRequest, linkStoredGenerationTask, withGenerationConcurrencyLimit, type GenerationTaskContext } from "@/lib/server/generation-task-store";
import { verifyCanvasImageLayerGrant } from "@/lib/server/canvas-image-layer-grant";
import { registerGenerationTaskAssetsForUser } from "@/lib/server/creative-runtime-service";
import { createSignedReferenceAssetUrl, signReferenceAssetInputUrl } from "@/lib/server/reference-asset-access";
import { assertCapabilityConstraints } from "@/lib/server/capability-constraints";
import { hasUntrustedExecutionProfile, hasUntrustedWorkflowContext, isTrustedPracticeTaskRequest, sanitizeGenerationContext } from "@/lib/server/generation-execution-policy";
import { generationBusinessCode, resolvePracticeGenerationCandidates, workflowTaskContextForChannel } from "@/lib/server/runninghub-workflow-runtime";
import { projectExecutionProfileError, resolveProjectExecutionContext } from "@/lib/server/generation-project-context";
import { checkGenerationRateLimit, rateLimitHeaders } from "@/lib/server/security";
import { validateGenerationContextIpReferences } from "@/lib/server/ip-library-reference-service";
import { resolveSchoolComputeBillingContext } from "@/lib/server/school-compute-billing-context";
import { SchoolServiceError } from "@/lib/server/school-access-service";
import { resolvePracticeModelTestAccess } from "@/lib/server/user-navigation-permissions";
import { FeatureModuleDisabledError, featureModuleForGenerationContext, requireFeatureModuleEnabled } from "@/lib/server/feature-module-access";
import { GENERATION_UNAVAILABLE_MESSAGE } from "@/lib/generation-feedback-message";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 2400;

configureServerProxyDispatcher();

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
import { runGenerationTaskRecoveryBatch } from "@/lib/server/generation-task-recovery-service";
import { scheduleGenerationTask } from "@/lib/server/generation-task-scheduler";
import {
    publicTask,
    sanitizeConfigs,
    sanitizeAdvancedConfig,
    textOrEmpty,
    preferredImageResponseFormat,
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
    taskFetch,
    geminiHeaders,
    geminiApiUrl,
    withSystemPrompt,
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
    resolveSize,
    parseImageRatio,
    parseImageDimensions,
    validateImageSize,
} from "./image-task-support";

export async function POST(request: Request) {
    const currentUser = await getCurrentUser(request);
    if (!currentUser) return NextResponse.json({ error: "请先登录" }, { status: 401 });
    const headerRequestId = request.headers.get("x-vozeb-pro-client-request-id")?.trim();
    const headerAttemptNo = positiveAttemptNo(request.headers.get("x-vozeb-pro-attempt-no"));
    if (headerRequestId) {
        const existing = await getStoredGenerationTaskByRequest<ImageTask>("image", currentUser.id, headerRequestId, headerAttemptNo);
        if (existing) return NextResponse.json({ task: publicTask(existing) });
    }
    const rate = await checkGenerationRateLimit(currentUser.id, request, "image");
    if (!rate.allowed) return NextResponse.json({ error: "生图请求过于频繁，请稍后重试" }, { status: 429, headers: rateLimitHeaders(rate) });
    let resolvedBody: CreateImageTaskBody;
    try {
        resolvedBody = await readJsonBody(request, 32 * 1024 * 1024);
    } catch (error) {
        if (isAuthInputError(error)) return NextResponse.json({ error: error.message }, { status: error.status });
        throw error;
    }
    try {
        const moduleId = featureModuleForGenerationContext(resolvedBody.context);
        if (moduleId) await requireFeatureModuleEnabled(moduleId);
    } catch (error) {
        if (error instanceof FeatureModuleDisabledError) return NextResponse.json({ error: error.message }, { status: 403 });
        throw error;
    }
    const trustedPractice = isTrustedPracticeTaskRequest(request, currentUser.id, resolvedBody.context);
    const lightingInput = resolvedBody.practiceLighting as Partial<LightingSnapshot> | undefined;
    const lightingSettings = readLightingSettings(lightingInput?.settings);
    const lightingSource = lightingInput?.sourceUrl;
    const isLighting = trustedPractice && resolvedBody.context?.practiceImageTool === IMAGE_LIGHTING_TOOL;
    const practiceLighting =
        isLighting &&
        lightingSettings &&
        typeof lightingSource === "string" &&
        /^\/api\/(?:reference-assets|generation-log-assets)\/permanent\//.test(lightingSource) &&
        resolvedBody.kind === "edit" &&
        resolvedBody.source === "practice" &&
        resolvedBody.references?.length === 1 &&
        resolvedBody.references[0]?.url === lightingSource &&
        !resolvedBody.mask
            ? { settings: lightingSettings, sourceUrl: lightingSource }
            : null;
    if ((isLighting || lightingInput !== undefined) && (!practiceLighting || headerRequestId)) return NextResponse.json({ error: "打光任务参数无效" }, { status: 400 });
    const requestId = headerRequestId || resolvedBody.context?.clientRequestId?.trim();
    const lightingSchoolId = resolvedBody.context?.schoolId;
    if (practiceLighting && (!requestId || !lightingSchoolId)) return NextResponse.json({ error: "打光任务缺少练习身份" }, { status: 400 });
    const lightingTaskId = practiceLighting
        ? `lighting-${createHash("sha256")
              .update(JSON.stringify([currentUser.id, lightingSchoolId, requestId]))
              .digest("hex")}`
        : undefined;
    if (lightingTaskId) {
        const existing = await getImageTask(lightingTaskId);
        if (existing) return sameLightingRequest(existing, practiceLighting) ? queueLightingTask(request, existing) : lightingRequestConflict();
    } else if (!headerRequestId && requestId) {
        const existing = await getStoredGenerationTaskByRequest<ImageTask>(
            "image",
            currentUser.id,
            requestId,
            resolvedBody.context?.attemptNo,
            trustedPractice && resolvedBody.practiceOutpainting !== undefined ? resolvedBody.context?.schoolId : undefined,
        );
        if (existing) return NextResponse.json({ task: publicTask(existing) });
    }
    const layerGrant = resolveCanvasLayerGrant(resolvedBody, currentUser.id);
    if (resolvedBody.layerBatch && !layerGrant) return NextResponse.json({ error: "图片分层批次凭证无效，请重新发起分层" }, { status: 400 });
    const concurrencyRequestId = layerGrant?.requestId || requestId || `image-request:${currentUser.id}:${crypto.randomUUID()}`;
    resolvedBody.context = {
        ...(resolvedBody.context || {}),
        clientRequestId: concurrencyRequestId,
        ...(headerAttemptNo ? { attemptNo: headerAttemptNo } : {}),
        ...(layerGrant ? { concurrencyClass: "canvas-layer" as const } : {}),
    };
    try {
        await validateGenerationContextIpReferences(currentUser.id, resolvedBody.context);
    } catch (error) {
        if (error instanceof SchoolServiceError) return NextResponse.json({ error: error.message }, { status: error.status });
        throw error;
    }
    let projectContext: Awaited<ReturnType<typeof resolveProjectExecutionContext>>;

    try {
        projectContext = await resolveProjectExecutionContext(currentUser.id, resolvedBody.context || {});
    } catch (error) {
        const known = projectExecutionProfileError(error);

        if (known) return NextResponse.json({ error: known.message }, { status: known.status });

        throw error;
    }
    const projectProfile = projectContext?.executionProfile;
    const practiceRequest = trustedPractice || projectProfile === "open-source-practice";
    if ((hasUntrustedExecutionProfile(resolvedBody) || hasUntrustedWorkflowContext(resolvedBody)) && !trustedPractice && !practiceRequest) return NextResponse.json({ error: "工作流执行上下文只能由服务端项目或受信任的练习服务创建" }, { status: 400 });
    const settings = await getAuthSettings();
    const queuePractice = practiceRequest;
    const createTask = async () => {
        const executionProfile = practiceRequest ? "open-source-practice" : "production";
        let trustedContext: GenerationTaskContext;
        try {
            const clientContext = sanitizeGenerationContext(resolvedBody.context, trustedPractice);
            if (executionProfile === "open-source-practice" && !clientContext.practiceImageTool && !clientContext.businessCode)
                clientContext.businessCode = generationBusinessCode(clientContext.surface as string | undefined, "image", resolvedBody.config?.model || settings.defaultModels.imageModel || "");
            const billingContext = await resolveSchoolComputeBillingContext(currentUser.id, { ...clientContext, executionProfile });
            const practiceModelTest = await resolvePracticeModelTestAccess(currentUser, { ...clientContext, executionProfile });
            trustedContext = { ...clientContext, executionProfile, ...(projectContext?.schoolId ? { schoolId: projectContext.schoolId } : {}), ...(billingContext ? { billingContext } : {}), ...(practiceModelTest ? { practiceModelTest } : {}) };
        } catch (error) {
            if (error instanceof SchoolServiceError) return NextResponse.json({ error: error.message }, { status: error.status });
            throw error;
        }
        const references = Array.isArray(resolvedBody.references) ? resolvedBody.references.filter((item) => Boolean(item?.dataUrl || item?.url || item?.remoteUrl || item?.serverUrl)) : [];
        const configs = sanitizeConfigs(resolvedBody.config, settings, executionProfile, trustedContext, references.length);
        const prompt = (resolvedBody.prompt || "").trim();
        const kind = resolvedBody.kind === "edit" ? "edit" : "generation";
        if (!prompt) return NextResponse.json({ error: "任务参数不完整" }, { status: 400 });
        if (!configs.length)
            return NextResponse.json(
                { error: trustedContext.practiceImageTool ? "无限练习图片池没有支持本次操作的模型" : "任务参数不完整", ...(practiceLighting ? { submissionRejected: true } : {}) },
                { status: trustedContext.practiceImageTool ? 503 : 400 },
            );

        if (!trustedContext.practiceImageTool) {
            // 检查是否有健康的模型候选；无限练习只看已解析的工作流候选，不再回查逻辑模型
            const requestedModel = resolvedBody.config?.model || settings.defaultModels.imageModel;
            const allCandidates = resolvePracticeGenerationCandidates(settings, "image", requestedModel, trustedContext).filter((candidate): candidate is typeof candidate & { channelId: string } => typeof candidate.channelId === "string");
            const hasHealthyModel = hasHealthyRuntimeCandidate(allCandidates, "image");

            if (!hasHealthyModel && allCandidates.length > 0) {
                return NextResponse.json({ error: "当前模型暂不可用，请切换模型或稍后重试" }, { status: 503 });
            }
        }

        const snapshot = trustedPractice && kind === "edit" && resolvedBody.source === "practice" && resolvedBody.title === OUTPAINTING_TITLE ? readOutpaintingSnapshot(resolvedBody.practiceOutpainting) : null;
        const originalUrl = snapshot && (resolvedBody.practiceOutpainting as { sourceUrl?: unknown }).sourceUrl;
        const practiceOutpainting =
            snapshot && typeof originalUrl === "string" && /^\/api\/(?:reference-assets|generation-log-assets)\/permanent\//.test(originalUrl) && references.length === 1 && resolvedBody.mask ? { ...snapshot, sourceUrl: originalUrl } : null;
        if (resolvedBody.practiceOutpainting !== undefined && !practiceOutpainting) return NextResponse.json({ error: "扩图任务参数无效" }, { status: 400 });
        const constrainedConfigs = configs.filter((config) => {
            if (practiceOutpainting) return !config.overflow && supportsOutpaintingOutput(config, config.size, practiceOutpainting.selection.resolution, practiceOutpainting.selection.ratio);
            try {
                assertCapabilityConstraints(config.capabilityProfile, {
                    capability: "image",
                    referenceCount: references.length,
                    aspectRatio: config.size,
                    resolution: config.quality,
                });
                return true;
            } catch {
                return false;
            }
        });
        const compatibleConfigs = constrainedConfigs.filter((config) => {
            try {
                assertReferenceCapabilities(config.advancedConfig, [...references.map(() => ({ type: "image" })), ...(resolvedBody.mask ? [{ type: "image" }] : [])]);
                return true;
            } catch {
                return false;
            }
        });
        // 用户所选模型自己的渠道都不支持本次参数时直接报错，不借其它模型兜底。
        if (!compatibleConfigs.some((item) => !item.overflow))
            return NextResponse.json({ error: practiceOutpainting ? "无限练习图片池没有支持蒙版和所选比例、分辨率的扩图模型" : GENERATION_UNAVAILABLE_MESSAGE }, { status: practiceOutpainting ? 503 : 400 });
        const attemptConfigs = trustedContext.practiceImageTool ? compatibleConfigs.filter((item) => !isChannelRuntimeCooling(item.channelId, "image")) : compatibleConfigs;
        if (trustedContext.practiceImageTool && !attemptConfigs.length) return NextResponse.json({ error: "符合条件的练习渠道暂不可用，请稍后重试", ...(practiceLighting ? { submissionRejected: true } : {}) }, { status: 503 });
        const config = attemptConfigs[0];
        if (executionProfile === "open-source-practice" && !trustedContext.practiceImageTool) trustedContext = { ...trustedContext, ...workflowTaskContextForChannel(config, trustedContext.businessCode, trustedContext) };
        if (config.outputMode === "layers" && (kind !== "edit" || references.length !== 1)) {
            return NextResponse.json({ error: "电商分层需要且只能使用一张源图" }, { status: 400 });
        }
        const practiceExpression = trustedPractice && kind === "edit" && resolvedBody.source === "practice" && resolvedBody.title === "表情参考" ? readExpressionSelection(resolvedBody.practiceExpression) : null;
        const task = await createImageTask(
            {
                ...(practiceExpression ? { practiceExpression } : {}),
                ...(practiceOutpainting ? { practiceOutpainting } : {}),
                ...(practiceLighting ? { practiceLighting } : {}),
                ...trustedContext,
                userId: currentUser.id,
                username: currentUser.username,
                displayName: currentUser.displayName,
                kind,
                source: isGenerationSource(resolvedBody.source) ? resolvedBody.source : "image-workbench",
                title: typeof resolvedBody.title === "string" ? resolvedBody.title : "",
                config,
                candidateConfigs: attemptConfigs.slice(1),
                prompt,
                references,
                ...(executionProfile === "open-source-practice" && trustedPractice && resolvedBody.input && typeof resolvedBody.input === "object" && !Array.isArray(resolvedBody.input) ? { workflowInput: resolvedBody.input } : {}),
                referenceRoles: resolvedBody.referenceRoles,
                mask: resolvedBody.mask?.dataUrl || resolvedBody.mask?.url || resolvedBody.mask?.remoteUrl || resolvedBody.mask?.serverUrl ? resolvedBody.mask : undefined,
            },
            lightingTaskId,
        );
        if (practiceLighting) return sameLightingRequest(task, practiceLighting) ? queueLightingTask(request, task) : lightingRequestConflict();
        await linkStoredGenerationTask("image", task.id, trustedContext);
        const cookie = request.headers.get("cookie") || "";
        const origin = resolveInternalOrigin(resolvePublicRequestOrigin(request));
        const publicOrigin = requestPublicOrigin(request);
        await scheduleGenerationTask("image", task.id, {
            executionPhase: queuePractice ? "queued" : "created",
            channelId: task.config.channelId,
            provider: task.config.advancedConfig?.protocol || task.config.apiFormat,
            nextPollAt: Date.now(),
            lastUpstreamStatus: queuePractice ? "queued" : "created",
        });
        after(() => runGenerationTaskRecoveryBatch({ origin, publicOrigin, cookie, limit: 1, taskIds: [task.id] }));

        return NextResponse.json({ task: publicTask(task), ...(queuePractice ? { queued: true } : {}) });
    };
    const response = layerGrant || queuePractice ? await createTask() : await withGenerationConcurrencyLimit(currentUser.id, "image", 10 * 60 * 1000, settings.generationConcurrency.image, createTask, undefined, concurrencyRequestId);
    if (response) return response;
    const retryAfter = await generationCapacityRetryAfterSeconds(currentUser.id, "image", 10 * 60 * 1000);
    return NextResponse.json({ error: "当前用户生图任务已达到并发上限，请稍后再试" }, { status: 429, ...(retryAfter ? { headers: { "Retry-After": String(retryAfter) } } : {}) });
}

function sameLightingRequest(task: ImageTask, snapshot: LightingSnapshot | null) {
    return Boolean(snapshot && task.practiceImageTool === IMAGE_LIGHTING_TOOL && task.practiceLighting?.sourceUrl === snapshot.sourceUrl && JSON.stringify(readLightingSettings(task.practiceLighting.settings)) === JSON.stringify(snapshot.settings));
}

function lightingRequestConflict() {
    return NextResponse.json({ error: "同一打光请求的原图或参数已变化，请重新提交" }, { status: 409 });
}

async function queueLightingTask(request: Request, task: ImageTask) {
    if (task.status === "pending") {
        const scheduled = await scheduleGenerationTask(
            "image",
            task.id,
            {
                executionPhase: "queued",
                channelId: task.config.channelId,
                provider: task.config.advancedConfig?.protocol || task.config.apiFormat,
                nextPollAt: Date.now(),
                lastUpstreamStatus: "queued",
            },
            { onlyUnscheduled: true },
        );
        if (scheduled) {
            const publicOrigin = requestPublicOrigin(request);
            const origin = resolveInternalOrigin(publicOrigin);
            const cookie = request.headers.get("cookie") || "";
            after(() => runGenerationTaskRecoveryBatch({ origin, publicOrigin, cookie, limit: 1, taskIds: [task.id] }));
        }
    }
    return NextResponse.json({ task: publicTask(task), ...(task.status === "pending" ? { queued: true } : {}) });
}

function resolveCanvasLayerGrant(body: CreateImageTaskBody, userId: string) {
    if (body.source !== "canvas" || body.kind !== "edit" || body.context?.surface !== "canvas" || !Array.isArray(body.references) || body.references.length !== 1) return null;
    const sourceCandidates = [body.references[0]?.serverUrl, body.references[0]?.url, body.references[0]?.remoteUrl, body.references[0]?.dataUrl].filter((value): value is string => typeof value === "string" && Boolean(value.trim()));
    for (const source of sourceCandidates) {
        const verified = verifyCanvasImageLayerGrant({ userId, source, batch: body.layerBatch, outputBackground: body.config?.outputBackground });
        if (verified) return verified;
    }
    return null;
}

function positiveAttemptNo(value: string | null) {
    const parsed = Math.floor(Number(value));
    return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}
