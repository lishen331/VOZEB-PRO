import { traceVideoSubmissionEnvelope, withMediaDiagnosticScope } from "@/lib/server/media-task-trace";
import { after, NextResponse } from "next/server";
import { readJsonBody } from "@/lib/auth/request";
import { getCurrentUser } from "@/lib/auth/session";
import { getAuthSettings, isAuthInputError } from "@/lib/auth/store";
import { generationModelId, toSystemGenerationChannel } from "@/lib/server/generation-channel";
import { ChannelSaturatedError } from "@/lib/server/channel-concurrency";
import { takeChannelRateToken } from "@/lib/server/channel-rate-limit";
import { finishGenerationAttempt, generationReservationId, nextGenerationAttemptNo, releaseGenerationReservations, reserveGenerationAttemptSlot, startGenerationAttempt, upstreamErrorDetail, type GenerationAttempt } from "@/lib/server/generation-attempt";
import { refundVideoTask } from "@/lib/server/video-task-refund";
import { fetchInternalApi, resolveInternalOrigin } from "@/lib/server/internal-origin";
import { fetchSafeOutbound } from "@/lib/server/safe-outbound-fetch";
import { hasHealthyRuntimeCandidate } from "@/lib/server/channel-runtime-health";
import {
    applyExclusiveVideoReferenceMode,
    assertReferenceCapabilities,
    assertReferenceUrls,
    assertVideoReferenceRoles,
    buildVideoProviderRequest,
    isProviderBusinessError,
    isProviderResponseFailure,
    readProviderError,
    readProviderString,
    resolvedProviderCreatePaths,
} from "@/lib/server/provider-task-config";
import { resolveChannelModelConfig } from "@/lib/channel-protocol-registry";
import { buildGlobalAiOpcVideoRequest, resolveGlobalAiOpcPreset } from "@/lib/globalaiopc-catalog";
import { createVideoTask, transitionVideoTask, updateVideoTask, type VideoTask } from "@/lib/server/video-task-store";
import { toSafeGenerationErrorMessage } from "@/lib/server/generation-errors";
import { generationCapacityRetryAfterSeconds, getStoredGenerationTaskByRequest, linkStoredGenerationTask, withGenerationConcurrencyLimit, type GenerationTaskContext } from "@/lib/server/generation-task-store";
import { normalizeVideoAspectRatio, resolveUpstreamVideoDuration, resolveVideoDuration, resolveVideoGenerationParameters, withVideoReferenceFidelity } from "@/lib/server/video-task-config";
import { parseImageDimensions } from "@/lib/image-size";
import { signGenerationAssetInputUrl, signReferenceAssetInputUrl } from "@/lib/server/reference-asset-access";
import { requireManagedMediaInputOwner } from "@/lib/server/managed-media-input-access";
import { assertCapabilityConstraints } from "@/lib/server/capability-constraints";
import { hasUntrustedExecutionProfile, hasUntrustedWorkflowContext, isTrustedPracticeTaskRequest, sanitizeGenerationContext } from "@/lib/server/generation-execution-policy";
import { checkGenerationRateLimit, rateLimitHeaders } from "@/lib/server/security";
import { resolveModelRequestTimeoutMs } from "@/lib/server/model-request-policy";
import { mediaTaskSource } from "@/lib/media-management-contract";
import { runGenerationTaskRecoveryBatch } from "@/lib/server/generation-task-recovery-service";
import { scheduleGenerationTask } from "@/lib/server/generation-task-scheduler";
import { buildCustomVideoRequestPayload, usesFlatVideoTaskContract } from "@/lib/server/custom-video-request";
import { VIDEO_PROVIDER_MEDIA_KEYS, parseVideoProviderJson, readVideoProviderHttpError, readVideoProviderId, readVideoProviderUrl } from "@/lib/server/video-provider-response";
import { buildSeedanceSpecialRequest } from "@/lib/seedance-special";
import { ingestModelBayReferences, ModelBayAssetError } from "@/lib/server/modelbay-asset-service";
import { ingestTuziReferences } from "@/lib/server/tuzi-asset-service";
import { buildTuziSeedanceVideoRequest } from "@/lib/tuzi-seedance-video";
import { buildMohuiSeedanceVideoRequest } from "@/lib/mohui-seedance-video";
import { assertVozebRecommendedVideoReferences, buildVozebRecommendedVideoRequest } from "@/lib/vozeb-recommended-video";
import { agnesVideoQueryPath, buildAgnesVideoRequest, isAgnesVideoChannel, readAgnesVideoId } from "@/lib/server/agnes-video-provider";
import { assertGeminiVideoReferences, buildGeminiVideoRequest, geminiVideoCreatePath, normalizeGeminiVideoDuration, parseGeminiVideoCreateResponse } from "@/lib/server/gemini-video-provider";
import { systemAiBillingHeaders } from "@/lib/server/system-ai-billing";
import { maintenanceWorkerContextHeaders, requestRuntimeCredential } from "@/lib/server/maintenance-auth";
import { resolvePublicRequestOrigin } from "@/lib/server/public-request-origin";
import { writeVideoGenerationLog } from "@/lib/server/video-task-log";
import { buildOpenAiVideoFormData } from "./video-task-openai";
import { normalizeVideoGenerationReferences, regularVideoReferences, videoFrameReferences, type VideoGenerationReference } from "@/lib/video-reference-contract";
import { assertYumengVideoReferences, buildYumengVideoRequest } from "@/lib/yumeng-model-center";
import { normalizeVideoProviderImageReferences } from "@/lib/server/video-reference-image";
import { createVideoReferenceConversionProof, prepareTokenHubVideoReferences, tokenHubReferenceApplies, verifyVideoReferenceConversionProof } from "@/lib/server/tokenhub-reference-video";
import { validateGenerationContextIpReferences } from "@/lib/server/ip-library-reference-service";
import { resolveSchoolComputeBillingContext } from "@/lib/server/school-compute-billing-context";
import { SchoolServiceError } from "@/lib/server/school-access-service";
import { resolvePracticeModelTestAccess } from "@/lib/server/user-navigation-permissions";
import { refundGenerationCharge } from "@/lib/server/generation-charge-service";
import type { SchoolComputeBillingContext } from "@/lib/school-compute-domain";
import type { PracticeExecutionProfile } from "@/lib/practice-domain";
import {
    attachPracticeWorkflowToChannel,
    buildRunningHubWorkflowPayload,
    generationBusinessCode,
    resolvePracticeGenerationCandidates,
    type RunningHubWorkflowConfig,
    workflowConfigForTask,
    workflowTaskContextForChannel,
    workflowTimeoutMs,
} from "@/lib/server/runninghub-workflow-runtime";
import { projectExecutionProfileError, resolveProjectExecutionContext } from "@/lib/server/generation-project-context";
import { FeatureModuleDisabledError, featureModuleForGenerationContext, requireFeatureModuleEnabled } from "@/lib/server/feature-module-access";

// 与图片一致：默认每分钟 500 个、瞬间 10 个突发。单个渠道名额用完就溢出到下一个渠道，整列表都不行才等 200 毫秒重来一轮，最多 2 秒。
const VIDEO_DEFAULT_REQUESTS_PER_MINUTE = 500;
const VIDEO_DEFAULT_BURST = 10;
const VIDEO_CHANNEL_WAIT_MS = 2_000;
const VIDEO_CHANNEL_RETRY_MS = 200;

async function takeVideoChannelRateToken(channel: { channelId: string; model: string; capabilityProfile?: { requestsPerMinute?: number; burstLimit?: number } }, allowWait: boolean) {
    const limit = { requestsPerMinute: channel.capabilityProfile?.requestsPerMinute || VIDEO_DEFAULT_REQUESTS_PER_MINUTE, burst: channel.capabilityProfile?.burstLimit || VIDEO_DEFAULT_BURST };
    const deadline = Date.now() + VIDEO_CHANNEL_WAIT_MS;
    for (;;) {
        if (await takeChannelRateToken("video", channel.channelId, channel.model, limit)) return true;
        if (!allowWait || Date.now() + VIDEO_CHANNEL_RETRY_MS > deadline) return false;
        await new Promise((resolve) => setTimeout(resolve, VIDEO_CHANNEL_RETRY_MS));
    }
}

const CREATE_PATHS = ["/video/generations", "/videos/generations", "/videos/videos", "/videos"];
type CreateVideoTaskBody = { config?: Record<string, unknown>; prompt?: string; references?: VideoGenerationReference[]; source?: string; context?: GenerationTaskContext; input?: Record<string, unknown>; videoReferenceConversionProof?: string };
type VideoCapabilityDebugChannel = {
    logicalModelId?: string;
    channelId?: string;
    model?: string;
    capabilityProfile?: { supportsReferenceImage?: boolean; supportsReferenceVideo?: boolean; supportsReferenceAudio?: boolean };
    advancedConfig?: { supportsReferenceImage?: boolean; supportsReferenceVideo?: boolean; supportsReferenceAudio?: boolean };
};

function logVideoCapabilityDecision(
    channel: VideoCapabilityDebugChannel,
    globalPreset: { supportsReferenceImage?: boolean; supportsReferenceVideo?: boolean; supportsReferenceAudio?: boolean } | undefined,
    references: VideoGenerationReference[],
    resolved: { supportsReferenceImage: boolean; supportsReferenceVideo: boolean; supportsReferenceAudio: boolean },
) {
    console.info("[video-capability-debug]", {
        logicalModelId: channel.logicalModelId,
        channelId: channel.channelId,
        upstreamModel: channel.model,
        bindingSupportsReferenceImage: channel.capabilityProfile?.supportsReferenceImage,
        bindingSupportsReferenceVideo: channel.capabilityProfile?.supportsReferenceVideo,
        bindingSupportsReferenceAudio: channel.capabilityProfile?.supportsReferenceAudio,
        channelSupportsReferenceImage: channel.advancedConfig?.supportsReferenceImage,
        channelSupportsReferenceVideo: channel.advancedConfig?.supportsReferenceVideo,
        channelSupportsReferenceAudio: channel.advancedConfig?.supportsReferenceAudio,
        globalPresetSupportsReferenceImage: globalPreset?.supportsReferenceImage,
        globalPresetSupportsReferenceVideo: globalPreset?.supportsReferenceVideo,
        globalPresetSupportsReferenceAudio: globalPreset?.supportsReferenceAudio,
        resolvedSupportsReferenceImage: resolved.supportsReferenceImage,
        resolvedSupportsReferenceVideo: resolved.supportsReferenceVideo,
        resolvedSupportsReferenceAudio: resolved.supportsReferenceAudio,
        referenceTypes: references.map((reference) => reference.type),
    });
}

export async function POST(request: Request) {
    const user = await getCurrentUser(request);
    if (!user) return NextResponse.json({ error: "请先登录" }, { status: 401 });
    const headerRequestId = clean(request.headers.get("x-vozeb-pro-client-request-id"));
    const headerAttemptNo = positiveAttemptNo(request.headers.get("x-vozeb-pro-attempt-no"));
    if (headerRequestId) {
        const existing = await getStoredGenerationTaskByRequest<VideoTask>("video", user.id, headerRequestId, headerAttemptNo);
        if (existing) return NextResponse.json({ task: publicTask(existing) });
    }
    const rate = await checkGenerationRateLimit(user.id, request, "video");
    if (!rate.allowed) return NextResponse.json({ error: "视频生成请求过于频繁，请稍后重试" }, { status: 429, headers: rateLimitHeaders(rate) });
    let body: CreateVideoTaskBody;
    try {
        body = await readJsonBody(request);
    } catch (error) {
        if (isAuthInputError(error)) return NextResponse.json({ error: error.message }, { status: error.status });
        throw error;
    }
    try {
        const moduleId = featureModuleForGenerationContext(body.context);
        if (moduleId) await requireFeatureModuleEnabled(moduleId);
    } catch (error) {
        if (error instanceof FeatureModuleDisabledError) return NextResponse.json({ error: error.message }, { status: 403 });
        throw error;
    }
    const trustedPractice = isTrustedPracticeTaskRequest(request, user.id, body.context);
    if (!headerRequestId && body.context?.clientRequestId) {
        const existing = await getStoredGenerationTaskByRequest<VideoTask>("video", user.id, body.context.clientRequestId, body.context.attemptNo);
        if (existing) return NextResponse.json({ task: publicTask(existing) });
    }
    if (headerRequestId) body.context = { ...(body.context || {}), clientRequestId: headerRequestId, ...(headerAttemptNo ? { attemptNo: headerAttemptNo } : {}) };
    const { videoReferenceConversionProof, ...requestForProof } = body;
    const conversionScope = JSON.stringify([user.id, requestForProof]);
    const conversionConfirmed = verifyVideoReferenceConversionProof(conversionScope, videoReferenceConversionProof);
    if (videoReferenceConversionProof !== undefined && !conversionConfirmed) return NextResponse.json({ error: "参考视频转换确认已失效，请重新点击生成" }, { status: 400 });
    const concurrencyRequestId = clean(body.context?.clientRequestId) || `video-request:${user.id}:${crypto.randomUUID()}`;
    body.context = { ...(body.context || {}), clientRequestId: concurrencyRequestId };
    try {
        await validateGenerationContextIpReferences(user.id, body.context);
    } catch (error) {
        if (error instanceof SchoolServiceError) return NextResponse.json({ error: error.message }, { status: error.status });
        throw error;
    }
    let projectContext: Awaited<ReturnType<typeof resolveProjectExecutionContext>>;

    try {
        projectContext = await resolveProjectExecutionContext(user.id, body.context || {});
    } catch (error) {
        const known = projectExecutionProfileError(error);

        if (known) return NextResponse.json({ error: known.message }, { status: known.status });

        throw error;
    }
    const projectProfile = projectContext?.executionProfile;
    const practiceRequest = trustedPractice || projectProfile === "open-source-practice";
    if ((hasUntrustedExecutionProfile(body) || hasUntrustedWorkflowContext(body)) && !trustedPractice && !practiceRequest) return NextResponse.json({ error: "工作流执行上下文只能由服务端项目或受信任的练习服务创建" }, { status: 400 });
    const settings = await getAuthSettings();
    if (practiceRequest) {
        const executionProfile: PracticeExecutionProfile = "open-source-practice";
        let trustedContext: GenerationTaskContext;
        try {
            const clientContext = sanitizeGenerationContext(body.context, trustedPractice);
            if (!clientContext.businessCode) clientContext.businessCode = generationBusinessCode(clientContext.surface as string | undefined, "video");
            const billingContext = await resolveSchoolComputeBillingContext(user.id, { ...clientContext, executionProfile });
            const practiceModelTest = await resolvePracticeModelTestAccess(user, { ...clientContext, executionProfile });
            trustedContext = { ...clientContext, executionProfile, ...(projectContext?.schoolId ? { schoolId: projectContext.schoolId } : {}), ...(billingContext ? { billingContext } : {}), ...(practiceModelTest ? { practiceModelTest } : {}) };
        } catch (error) {
            if (error instanceof SchoolServiceError) return NextResponse.json({ error: error.message }, { status: error.status });
            throw error;
        }
        const requestedModel = typeof body.config?.model === "string" && body.config.model.trim() ? body.config.model : settings.defaultModels.videoModel;
        const channels = resolvePracticeGenerationCandidates(settings, "video", requestedModel, trustedContext)
            .map((channel) => ({ ...(channel.channel.advancedConfig?.protocol === "runninghub" ? attachPracticeWorkflowToChannel(toSystemGenerationChannel(channel), settings, trustedContext) : toSystemGenerationChannel(channel)), executionProfile }))
            .filter((channel): channel is typeof channel & { channelId: string } => typeof channel.channelId === "string");
        const prompt = String(body.prompt || "").trim();
        if (!channels.length || !prompt) return NextResponse.json({ error: "视频任务参数不完整或渠道不支持" }, { status: 400 });
        if (!(await hasHealthyRuntimeCandidate(channels, "video"))) return NextResponse.json({ error: "当前视频模型暂不可用，请切换模型或稍后重试" }, { status: 503 });
        trustedContext = { ...trustedContext, ...workflowTaskContextForChannel(channels[0], trustedContext.businessCode, trustedContext) };
        const publicOrigin = requestPublicOrigin(request);
        let references: VideoGenerationReference[];
        try {
            references = await Promise.all(normalizeVideoGenerationReferences(body.references).map((reference) => signProviderReference(reference, user, publicOrigin)));
            references = await normalizeVideoProviderImageReferences({ references, userId: user.id, internalOrigin: resolveInternalOrigin(resolvePublicRequestOrigin(request)), publicOrigin });
        } catch (error) {
            return NextResponse.json({ error: error instanceof Error ? error.message : "视频参考素材不正确" }, { status: 400 });
        }
        const requestedParameters = resolveVideoGenerationParameters(body.config || {}, settings.generationDefaults);
        let capabilityError: unknown;
        for (const channel of channels) {
            if (conversionConfirmed && !tokenHubReferenceApplies(channel)) continue;
            const geminiVideo = isGeminiVideoChannel(channel);
            const parameters = {
                ...requestedParameters,
                videoSeconds: geminiVideo
                    ? normalizeGeminiVideoDuration(requestedParameters.videoSeconds)
                    : resolveUpstreamVideoDuration(requestedParameters.videoSeconds, settings.generationDefaults.videoSeconds, {
                          durationRange: channel.advancedConfig?.durationRange,
                          minDurationSeconds: channel.capabilityProfile?.minDurationSeconds,
                          maxDurationSeconds: channel.capabilityProfile?.maxDurationSeconds,
                      }),
            };
            try {
                assertCapabilityConstraints(channel.capabilityProfile, {
                    capability: "video",
                    referenceCount: references.filter((reference) => reference.type === "image").length,
                    durationSeconds: requestedParameters.videoSeconds === -1 ? undefined : requestedParameters.videoSeconds,
                    aspectRatio: requestedParameters.size,
                    resolution: requestedParameters.vquality,
                });
                const globalPreset = globalAiOpcVideoPreset(channel.advancedConfig, channel.model);
                logVideoCapabilityDecision(channel, globalPreset, references, {
                    supportsReferenceImage: channel.capabilityProfile?.supportsReferenceImage ?? Boolean(globalPreset?.supportsReferenceImage),
                    supportsReferenceVideo: channel.capabilityProfile?.supportsReferenceVideo ?? Boolean(globalPreset?.supportsReferenceVideo),
                    supportsReferenceAudio: channel.capabilityProfile?.supportsReferenceAudio ?? Boolean(globalPreset?.supportsReferenceAudio),
                });
                if (geminiVideo) assertGeminiVideoReferences(references);
                else {
                    assertReferenceCapabilities(
                        {
                            ...channel.advancedConfig!,
                            supportsReferenceImage: channel.capabilityProfile?.supportsReferenceImage ?? Boolean(globalPreset ? globalPreset.supportsReferenceImage : channel.advancedConfig?.supportsReferenceImage),
                            supportsReferenceVideo: channel.capabilityProfile?.supportsReferenceVideo ?? Boolean(globalPreset ? globalPreset.supportsReferenceVideo : channel.advancedConfig?.supportsReferenceVideo),
                            supportsReferenceAudio: channel.capabilityProfile?.supportsReferenceAudio ?? Boolean(globalPreset ? globalPreset.supportsReferenceAudio : channel.advancedConfig?.supportsReferenceAudio),
                        },
                        references,
                    );
                    if (channel.advancedConfig?.protocol !== "yumeng") assertVideoReferenceRoles(channel.advancedConfig, references, globalPreset?.videoReferenceRoles);
                    if (channel.advancedConfig?.protocol === "vozeb-recommended") assertVozebRecommendedVideoReferences(channel.model, references);
                    if (channel.advancedConfig?.protocol === "yumeng") assertYumengVideoReferences(channel.model, references);
                    assertReferenceUrls(channel.advancedConfig, references, Boolean(globalPreset));
                }
            } catch (error) {
                capabilityError = error;
                continue;
            }
            const prepared = await prepareTokenHubVideoReferences(channel, references, conversionConfirmed, {
                userId: user.id,
                internalOrigin: resolveInternalOrigin(publicOrigin),
                publicOrigin,
                signal: request.signal,
            });
            if (!prepared.references) return videoReferencePreflightResponse(prepared, conversionScope);
            const workflowInput = trustedPractice && body.input && typeof body.input === "object" && !Array.isArray(body.input) ? { ...parameters, ...body.input } : parameters;
            const task = await createVideoTask({
                userId: user.id,
                username: user.username,
                displayName: user.displayName,
                title: prompt.slice(0, 36) || "视频生成",
                config: channel,
                upstream: { id: "", provider: "generation", model: channel.model, pollPath: geminiVideo ? geminiVideoCreatePath(channel.model) : channel.advancedConfig?.createPath || CREATE_PATHS[0] },
                requestedDurationSeconds: parameters.videoSeconds === -1 ? undefined : parameters.videoSeconds,
                prompt,
                references: prepared.references,
                workflowInput,
                source: mediaTaskSource(body.source, trustedContext, "video-task"),
                attempts: [],
                ...trustedContext,
            });
            await linkStoredGenerationTask("video", task.id, trustedContext);
            await scheduleGenerationTask("video", task.id, {
                executionPhase: "queued",
                channelId: channel.channelId,
                provider: channel.advancedConfig?.protocol || channel.apiFormat,
                queryPath: channel.advancedConfig?.queryPath,
                nextPollAt: Date.now(),
                lastUpstreamStatus: "queued",
            });
            after(() => runGenerationTaskRecoveryBatch({ origin: resolveInternalOrigin(resolvePublicRequestOrigin(request)), cookie: requestRuntimeCredential(request, user.id), limit: 1, taskIds: [task.id] }));
            return NextResponse.json({ task: publicTask(task), queued: true });
        }
        return NextResponse.json({ error: capabilityError instanceof Error ? capabilityError.message : "当前渠道不支持参考素材" }, { status: 400 });
    }
    const response = await withGenerationConcurrencyLimit(
        user.id,
        "video",
        30 * 60_000,
        settings.generationConcurrency.video,
        async () => {
            const executionProfile: PracticeExecutionProfile = practiceRequest ? "open-source-practice" : "production";
            let trustedContext: GenerationTaskContext;
            try {
                const clientContext = sanitizeGenerationContext(body.context, trustedPractice);
                if (executionProfile === "open-source-practice" && !clientContext.businessCode) clientContext.businessCode = generationBusinessCode(clientContext.surface as string | undefined, "video");
                const billingContext = await resolveSchoolComputeBillingContext(user.id, { ...clientContext, executionProfile });
                const practiceModelTest = await resolvePracticeModelTestAccess(user, { ...clientContext, executionProfile });
                trustedContext = { ...clientContext, executionProfile, ...(projectContext?.schoolId ? { schoolId: projectContext.schoolId } : {}), ...(billingContext ? { billingContext } : {}), ...(practiceModelTest ? { practiceModelTest } : {}) };
            } catch (error) {
                if (error instanceof SchoolServiceError) return NextResponse.json({ error: error.message }, { status: error.status });
                throw error;
            }
            const requestedModel = typeof body.config?.model === "string" && body.config.model.trim() ? body.config.model : settings.defaultModels.videoModel;
            const allChannels = resolvePracticeGenerationCandidates(settings, "video", requestedModel, trustedContext)
                .map((channel) => ({ ...(channel.channel.advancedConfig?.protocol === "runninghub" ? attachPracticeWorkflowToChannel(toSystemGenerationChannel(channel), settings, trustedContext) : toSystemGenerationChannel(channel)), executionProfile }))
                .filter((channel): channel is typeof channel & { channelId: string } => typeof channel.channelId === "string");
            const prompt = String(body.prompt || "").trim();
            if (!allChannels.length || !prompt) return NextResponse.json({ error: "视频任务参数不完整或渠道不支持" }, { status: 400 });
            const hasHealthy = await hasHealthyRuntimeCandidate(allChannels, "video");
            if (!hasHealthy) return NextResponse.json({ error: "当前视频模型暂不可用，请切换模型或稍后重试" }, { status: 503 });
            const channels = conversionConfirmed ? allChannels.filter(tokenHubReferenceApplies) : allChannels;
            if (!channels.length) return NextResponse.json({ error: "确认转换时的天翼云渠道暂不可用，请重新生成" }, { status: 503 });
            if (executionProfile === "open-source-practice") trustedContext = { ...trustedContext, ...workflowTaskContextForChannel(channels[0], trustedContext.businessCode, trustedContext) };
            const publicOrigin = requestPublicOrigin(request);
            let references: VideoGenerationReference[];
            try {
                references = await Promise.all(normalizeVideoGenerationReferences(body.references).map((reference) => signProviderReference(reference, user, publicOrigin)));
            } catch (error) {
                return NextResponse.json({ error: error instanceof Error ? error.message : "视频参考素材不正确" }, { status: 400 });
            }
            const origin = resolveInternalOrigin(resolvePublicRequestOrigin(request));
            const cookie = requestRuntimeCredential(request, user.id);
            try {
                references = await normalizeVideoProviderImageReferences({ references, userId: user.id, internalOrigin: origin, publicOrigin });
            } catch (error) {
                return NextResponse.json({ error: error instanceof Error ? error.message : "视频参考素材转换失败" }, { status: 400 });
            }
            const providerPrompt = withVideoReferenceFidelity(prompt, references);
            const requestedParameters = resolveVideoGenerationParameters(body.config || {}, settings.generationDefaults);
            const billingRequestId = concurrencyRequestId;
            let lastError: unknown;
            let capabilityError: unknown;
            let attempts: GenerationAttempt[] = [];
            let localTask: VideoTask | undefined;
            for (let index = 0; index < channels.length; index += 1) {
                const channel = channels[index];
                const geminiVideo = isGeminiVideoChannel(channel);
                const parameters = {
                    ...requestedParameters,
                    videoSeconds: geminiVideo
                        ? normalizeGeminiVideoDuration(requestedParameters.videoSeconds)
                        : resolveUpstreamVideoDuration(requestedParameters.videoSeconds, settings.generationDefaults.videoSeconds, {
                              durationRange: channel.advancedConfig?.durationRange,
                              minDurationSeconds: channel.capabilityProfile?.minDurationSeconds,
                              maxDurationSeconds: channel.capabilityProfile?.maxDurationSeconds,
                          }),
                };
                try {
                    assertCapabilityConstraints(channel.capabilityProfile, {
                        capability: "video",
                        referenceCount: references.filter((reference) => reference.type === "image").length,
                        durationSeconds: requestedParameters.videoSeconds === -1 ? undefined : requestedParameters.videoSeconds,
                        aspectRatio: requestedParameters.size,
                        resolution: requestedParameters.vquality,
                    });
                    const globalPreset = globalAiOpcVideoPreset(channel.advancedConfig, channel.model);
                    logVideoCapabilityDecision(channel, globalPreset, references, {
                        supportsReferenceImage: channel.capabilityProfile?.supportsReferenceImage ?? Boolean(globalPreset?.supportsReferenceImage),
                        supportsReferenceVideo: channel.capabilityProfile?.supportsReferenceVideo ?? Boolean(globalPreset?.supportsReferenceVideo),
                        supportsReferenceAudio: channel.capabilityProfile?.supportsReferenceAudio ?? Boolean(globalPreset?.supportsReferenceAudio),
                    });
                    if (geminiVideo) {
                        assertGeminiVideoReferences(references);
                    } else {
                        assertReferenceCapabilities(
                            {
                                ...channel.advancedConfig!,
                                supportsReferenceImage: channel.capabilityProfile?.supportsReferenceImage ?? Boolean(globalPreset ? globalPreset.supportsReferenceImage : channel.advancedConfig?.supportsReferenceImage),
                                supportsReferenceVideo: channel.capabilityProfile?.supportsReferenceVideo ?? Boolean(globalPreset ? globalPreset.supportsReferenceVideo : channel.advancedConfig?.supportsReferenceVideo),
                                supportsReferenceAudio: channel.capabilityProfile?.supportsReferenceAudio ?? Boolean(globalPreset ? globalPreset.supportsReferenceAudio : channel.advancedConfig?.supportsReferenceAudio),
                            },
                            references,
                        );
                        if (channel.advancedConfig?.protocol !== "yumeng") assertVideoReferenceRoles(channel.advancedConfig, references, globalPreset?.videoReferenceRoles);
                        if (channel.advancedConfig?.protocol === "vozeb-recommended") assertVozebRecommendedVideoReferences(channel.model, references);
                        if (channel.advancedConfig?.protocol === "yumeng") assertYumengVideoReferences(channel.model, references);
                        assertReferenceUrls(channel.advancedConfig, references, Boolean(globalPreset));
                    }
                } catch (error) {
                    capabilityError = error;
                    continue;
                }
                try {
                    await validateGenerationContextIpReferences(user.id, trustedContext);
                } catch (error) {
                    if (error instanceof SchoolServiceError) return NextResponse.json({ error: error.message }, { status: error.status });
                    throw error;
                }
                const prepared = await prepareTokenHubVideoReferences(channel, references, conversionConfirmed, {
                    userId: user.id,
                    internalOrigin: origin,
                    publicOrigin,
                    signal: request.signal,
                });
                if (!prepared.references) {
                    // An earlier upstream attempt may already exist. Never strand it by returning a consent challenge.
                    if (localTask) continue;
                    return videoReferencePreflightResponse(prepared, conversionScope);
                }
                const reservationId = generationReservationId("video", concurrencyRequestId, nextGenerationAttemptNo(attempts));
                const reserved = await reserveGenerationAttemptSlot({
                    capability: "video",
                    channelId: channel.channelId,
                    upstreamModel: channel.model,
                    reservationId,
                    concurrencyLimit: channel.capabilityProfile?.concurrencyLimit,
                });
                if (!reserved || !(await takeVideoChannelRateToken(channel, index === channels.length - 1))) {
                    if (reserved) await releaseGenerationReservations([reservationId]);
                    lastError = new ChannelSaturatedError();
                    continue;
                }
                const started = startGenerationAttempt(attempts, { channelId: channel.channelId, model: generationModelId(channel), capability: "video", reservationId });
                attempts = started.attempts;
                const pendingUpstream = {
                    id: "",
                    provider: "generation" as const,
                    model: channel.model,
                    pollPath: geminiVideo ? geminiVideoCreatePath(channel.model) : channel.advancedConfig?.createPath || CREATE_PATHS[0],
                };
                try {
                    if (!localTask) {
                        localTask = await createVideoTask({
                            userId: user.id,
                            username: user.username,
                            displayName: user.displayName,
                            title: prompt.slice(0, 36) || "视频生成",
                            config: channel,
                            upstream: pendingUpstream,
                            requestedDurationSeconds: parameters.videoSeconds === -1 ? undefined : parameters.videoSeconds,
                            prompt,
                            source: mediaTaskSource(body.source, trustedContext, "video-task"),
                            attempts,
                            ...trustedContext,
                        });
                        await linkStoredGenerationTask("video", localTask.id, trustedContext);
                    } else {
                        await updateVideoTask(localTask.id, {
                            config: channel,
                            upstream: pendingUpstream,
                            requestedDurationSeconds: parameters.videoSeconds === -1 ? undefined : parameters.videoSeconds,
                            attempts,
                        });
                        localTask = { ...localTask, config: channel, upstream: pendingUpstream, requestedDurationSeconds: parameters.videoSeconds === -1 ? undefined : parameters.videoSeconds, attempts };
                    }
                    const submissionStartedAt = Date.now();
                    await scheduleGenerationTask("video", localTask.id, {
                        executionPhase: "submitting",
                        channelId: channel.channelId,
                        provider: channel.advancedConfig?.protocol || channel.apiFormat,
                        queryPath: channel.advancedConfig?.queryPath,
                        nextPollAt: submissionStartedAt + resolveModelRequestTimeoutMs(channel, "video"),
                        lastUpstreamStatus: "submitting",
                    });
                } catch (error) {
                    await releaseGenerationReservations([reservationId]);
                    throw error;
                }
                try {
                    const workflow = workflowConfigForTask({ ...trustedContext, config: channel });
                    const upstream = await withMediaDiagnosticScope("video", localTask, "submit", () =>
                        createUpstream(
                            user.id,
                            origin,
                            cookie,
                            channel,
                            providerPrompt,
                            // 受信任的练习请求可携带工作流参数（尺寸比例、时长等），并入 RunningHub businessInput
                            trustedPractice && body.input && typeof body.input === "object" && !Array.isArray(body.input) ? { ...parameters, ...body.input } : parameters,
                            prepared.references,
                            settings.generationPointMultipliers,
                            billingRequestId,
                            trustedContext.billingContext,
                            trustedContext.executionProfile,
                            workflow,
                        ),
                    );
                    await updateVideoTask(localTask.id, { config: channel, upstream, requestedDurationSeconds: parameters.videoSeconds === -1 ? undefined : parameters.videoSeconds, attempts });
                    const task = { ...localTask, config: channel, upstream, requestedDurationSeconds: parameters.videoSeconds === -1 ? undefined : parameters.videoSeconds, attempts };
                    const submittedAt = Date.now();
                    await scheduleGenerationTask("video", task.id, {
                        executionPhase: "submitted",
                        upstreamTaskId: task.upstream.id,
                        channelId: channel.channelId,
                        provider: task.upstream.provider,
                        queryPath: task.upstream.queryPath || task.config.advancedConfig?.queryPath || task.upstream.pollPath,
                        submittedAt,
                        nextPollAt: submittedAt,
                        lastUpstreamStatus: "submitted",
                    });
                    after(() => runGenerationTaskRecoveryBatch({ origin, cookie, limit: 1, taskIds: [task.id] }));
                    return NextResponse.json({ task: publicTask(task) });
                } catch (error) {
                    lastError = error;
                    attempts = finishGenerationAttempt(attempts, started.attempt.attemptNo, { status: "failed", error: toSafeGenerationErrorMessage(error, "视频任务创建失败"), upstreamError: upstreamErrorDetail(error) });
                    if (error instanceof VideoSubmissionUncertainError && error.billing) {
                        const upstream = { ...localTask.upstream, ...error.billing };
                        await updateVideoTask(localTask.id, { upstream, attempts });
                        localTask = { ...localTask, upstream, attempts };
                    } else {
                        await updateVideoTask(localTask.id, { attempts });
                    }
                    if (error instanceof SafeCandidateFailure && !(error instanceof ContentPolicyFailure) && index < channels.length - 1) continue;
                    // 没有上游任务 ID 就无从查询：结果不确定也直接失败退款，不挂待确认。
                    break;
                }
            }
            if (!lastError && capabilityError) return NextResponse.json({ error: capabilityError instanceof Error ? capabilityError.message : "当前渠道不支持参考素材" }, { status: 400 });
            if (localTask && lastError) {
                const message = toSafeGenerationErrorMessage(lastError, "视频任务创建失败");
                const uncertain = !(lastError instanceof SafeCandidateFailure);
                await writeVideoGenerationLog({ ...localTask, attempts }, "failed", message, true);
                const failed = await transitionVideoTask(localTask, { status: "error", error: message, retryable: true });
                if (failed) await refundVideoTask(failed);
                await scheduleGenerationTask("video", localTask.id, { executionPhase: "completed", nextPollAt: undefined, lastUpstreamStatus: uncertain ? "submission_failed_without_upstream_id" : "create_failed" });
            }
            if (lastError instanceof ChannelSaturatedError) return NextResponse.json({ error: lastError.message, canRetry: true }, { status: 503, headers: { "Retry-After": "30" } });
            return NextResponse.json({ error: toSafeGenerationErrorMessage(lastError, "视频任务创建失败"), canRetry: true }, { status: 502 });
        },
        undefined,
        concurrencyRequestId,
    );
    if (response) return response;
    const retryAfter = await generationCapacityRetryAfterSeconds(user.id, "video", 30 * 60_000);
    return NextResponse.json({ error: "当前用户视频任务已达到并发上限" }, { status: 429, ...(retryAfter ? { headers: { "Retry-After": String(retryAfter) } } : {}) });
}

function videoReferencePreflightResponse(result: { issues?: string[]; error?: string }, scope: string) {
    if (result.issues) return NextResponse.json({ code: "video_reference_conversion_required", issues: result.issues, proof: createVideoReferenceConversionProof(scope) }, { status: 422 });
    return NextResponse.json({ error: result.error || "参考视频校验失败" }, { status: 400 });
}

export async function signProviderReference(reference: VideoGenerationReference, user: { id: string; role: "user" | "admin" }, publicOrigin: string) {
    let url: URL;
    try {
        url = new URL(reference.url, publicOrigin);
    } catch {
        return reference;
    }
    if (url.origin !== new URL(publicOrigin).origin) return reference;
    const scope = url.pathname.startsWith("/api/reference-assets/") ? "reference" : url.pathname.startsWith("/api/generation-log-assets/") ? "generation" : null;
    if (!scope) return reference;
    const registeredOwnerUserId = await requireManagedMediaInputOwner(url.pathname, { id: user.id, role: user.role }, scope);
    return { ...reference, url: scope === "reference" ? signReferenceAssetInputUrl(reference.url, publicOrigin, registeredOwnerUserId) : signGenerationAssetInputUrl(reference.url, publicOrigin, registeredOwnerUserId) };
}

export async function createUpstream(
    userId: string,
    origin: string,
    cookie: string,
    channel: NonNullable<ReturnType<typeof toSystemGenerationChannel>>,
    prompt: string,
    raw: Record<string, unknown>,
    references: VideoGenerationReference[],
    multipliers: Awaited<ReturnType<typeof getAuthSettings>>["generationPointMultipliers"],
    billingRequestId: string,
    billingContext?: SchoolComputeBillingContext,
    executionProfile: PracticeExecutionProfile = "production",
    workflow?: RunningHubWorkflowConfig,
) {
    let lastError = "";
    const providerReferences = channel.advancedConfig?.protocol === "tuzi-seedance" ? await prepareTuziReferences(channel, references, origin) : await prepareModelBayReferences(channel, references);
    const regularReferences = regularVideoReferences(providerReferences);
    const { firstFrame, lastFrame } = videoFrameReferences(providerReferences);
    const images = referenceUrls(regularReferences, "image");
    const videos = referenceUrls(regularReferences, "video");
    const audios = referenceUrls(regularReferences, "audio");
    const requestImage = images[0] || "";
    const requestImages = images;
    const firstFrameUrl = firstFrame?.url || "";
    const lastFrameUrl = lastFrame?.url || "";
    const dimensions = videoDimensions(raw.size, raw.vquality);
    const generateAudio = raw.videoGenerateAudio !== false && raw.videoGenerateAudio !== "false";
    const promptExpansion = resolvePromptExpansionMode(raw.videoPromptExpansion, channel.capabilityProfile?.promptExpansionModes);
    if (isGeminiVideoChannel(channel)) {
        return createGeminiVideoUpstream({ userId, origin, cookie, channel, prompt, raw, references, generateAudio, multipliers, billingRequestId, billingContext, executionProfile });
    }
    if (isAgnesVideoChannel(channel.baseUrl, channel.model, channel.advancedConfig?.protocol)) {
        return createAgnesVideoUpstream({ origin, cookie, channel, prompt, raw, references, multipliers, billingRequestId, billingContext, executionProfile });
    }
    // `adaptive_in_keyframe`: the upstream derives the ratio from the input frames, so a
    // keyframe request must send `adaptive`; a text-to-video request still uses the picker.
    const requestedRatio = resolveVideoRequestRatio(channel, raw.size, Boolean(firstFrameUrl));
    const values = {
        model: channel.model,
        prompt,
        duration: duration(raw.videoSeconds),
        seconds: duration(raw.videoSeconds),
        ratio: requestedRatio,
        aspect_ratio: requestedRatio,
        size: requestedRatio === "adaptive" ? "adaptive" : sizeValue(raw.size),
        resolution: resolution(raw.vquality),
        quality: resolution(raw.vquality),
        width: dimensions.width,
        height: dimensions.height,
        generate_audio: generateAudio,
        watermark: booleanValue(raw.videoWatermark),
        prompt_expansion_mode: promptExpansion,
        images: requestImages,
        videos,
        audios,
        image: requestImage,
        video: videos[0] || "",
        audio: audios[0] || "",
        references: providerReferences,
        content: videoReferenceContent(prompt, providerReferences),
        first_frame: firstFrameUrl,
        first_frame_url: firstFrameUrl,
        last_frame: lastFrameUrl,
        last_frame_url: lastFrameUrl,
    };
    // Upstreams that refuse keyframes together with multi-image references get exactly one group.
    // Applied to both maps because the template reads `values` while `defaults` is the fallback
    // payload when no template is configured.
    const referenceMode = resolveReferenceModeExclusive(channel, channel.model) ? { exclusive: true, hasFirstFrame: Boolean(firstFrameUrl), hasLastFrame: Boolean(lastFrameUrl) } : { exclusive: false, hasFirstFrame: false };
    const filteredValues = applyExclusiveVideoReferenceMode(values, referenceMode);
    const defaults = {
        model: channel.model,
        prompt,
        duration: values.duration,
        seconds: values.seconds,
        ratio: values.ratio,
        aspect_ratio: values.aspect_ratio,
        size: values.size,
        width: values.width,
        height: values.height,
        resolution: values.resolution,
        quality: values.quality,
        generate_audio: generateAudio,
        watermark: booleanValue(raw.videoWatermark),
        ...(promptExpansion ? { prompt_expansion_mode: promptExpansion } : {}),
        // MiniMax H3 style upstreams require `content`; without it the template-less path
        // (and any template that misses the placeholder) is rejected with
        // "binding: expr_path=content, cause=missing required parameter".
        content: values.content,
        ...(requestImage ? { image: requestImage } : {}),
        ...(requestImages.length ? { images: requestImages, image_urls: requestImages, reference_images: requestImages } : {}),
        ...(videos.length ? { video: videos[0], videos, reference_videos: videos } : {}),
        ...(audios.length ? { audio: audios[0], audios, reference_audios: audios } : {}),
        ...(providerReferences.length ? { ref_assets: providerReferences.map((item) => ({ type: item.type, url: item.url, role: item.role || "reference" })) } : {}),
        ...(firstFrameUrl ? { first_frame: firstFrameUrl, first_frame_url: firstFrameUrl } : {}),
        ...(lastFrameUrl ? { last_frame: lastFrameUrl, last_frame_url: lastFrameUrl } : {}),
    };
    const filteredDefaults = applyExclusiveVideoReferenceMode(defaults, referenceMode);
    const globalPreset = globalAiOpcVideoPreset(channel.advancedConfig, channel.model);
    const multipart = channel.advancedConfig?.requestTemplate?.trim().toLowerCase().startsWith("multipart/form-data") === true;
    const flatContract = !workflow && !multipart && usesFlatVideoTaskContract(channel.advancedConfig);
    let flatPayload: Record<string, unknown> | undefined;
    const wcapis = channel.advancedConfig?.protocol === "wcapis-seedance";
    if (flatContract || wcapis) {
        try {
            flatPayload = buildCustomVideoRequestPayload({ channel, prompt, raw, references: providerReferences });
        } catch (error) {
            throw new SafeCandidateFailure(error instanceof Error ? error.message : "视频提交参数有误");
        }
    }
    const payload = workflow
        ? buildRunningHubWorkflowPayload({
              config: workflow,
              businessInput: { ...values, ...raw },
              references: providerReferences.map((reference) => ({ type: reference.type, url: reference.url, ...(reference.inputKey ? { inputKey: reference.inputKey } : {}) })),
          })
        : multipart
          ? undefined
          : channel.advancedConfig?.protocol === "vozeb-recommended"
            ? buildVozebRecommendedVideoRequest({
                  model: channel.model,
                  prompt,
                  duration: values.duration as number,
                  aspectRatio: values.aspect_ratio as string,
                  resolution: values.resolution as string,
                  generateAudio,
                  images,
                  videos,
                  audios,
              })
            : channel.advancedConfig?.protocol === "tuzi-seedance"
              ? buildTuziSeedanceVideoRequest({
                    model: channel.model,
                    prompt,
                    duration: values.duration === -1 ? undefined : (values.duration as number),
                    ratio: values.ratio as string | undefined,
                    resolution: values.resolution as string | undefined,
                    generateAudio,
                    references: providerReferences,
                })
              : channel.advancedConfig?.protocol === "mohui-seedance"
                ? buildMohuiSeedanceVideoRequest({
                      model: channel.model,
                      prompt,
                      duration: values.duration === -1 ? undefined : (values.duration as number),
                      ratio: values.ratio as string | undefined,
                      resolution: values.resolution as string | undefined,
                      generateAudio,
                      references: providerReferences,
                  })
                : channel.advancedConfig?.protocol === "seedance-special"
                  ? buildSeedanceSpecialRequest({
                        model: channel.model,
                        prompt,
                        duration: values.duration === -1 ? 5 : (values.duration as number),
                        ratio: (values.ratio as string | undefined) || "adaptive",
                        generateAudio,
                        references: [...providerReferences],
                    })
                  : channel.advancedConfig?.protocol === "yumeng"
                    ? buildYumengVideoRequest({
                          model: channel.model,
                          prompt,
                          duration: values.duration as number,
                          aspectRatio: values.aspect_ratio as string,
                          resolution: values.resolution as string,
                          generateAudio,
                          watermark: booleanValue(raw.videoWatermark),
                          images: requestImages,
                          videos,
                          audios,
                          firstFrame: firstFrameUrl || undefined,
                          lastFrame: lastFrameUrl || undefined,
                      })
                    : globalPreset
                      ? buildGlobalAiOpcVideoRequest(globalPreset, {
                            model: channel.model,
                            prompt,
                            duration: values.duration as number,
                            ratio: values.ratio as string,
                            resolution: values.resolution as string,
                            images: requestImages.length ? requestImages : requestImage ? [requestImage] : [],
                            videos,
                            audios,
                            generateAudio,
                            firstFrame: firstFrameUrl || undefined,
                            lastFrame: lastFrameUrl || undefined,
                        })
                      : (flatPayload ?? buildVideoProviderRequest(channel.advancedConfig?.requestTemplate, filteredDefaults, filteredValues));
    const requestBody = multipart
        ? await buildOpenAiVideoFormData({ model: channel.model, prompt, seconds: values.seconds as number, width: dimensions.width, height: dimensions.height, imageUrls: firstFrameUrl ? [firstFrameUrl] : images, origin, cookie })
        : JSON.stringify(payload);
    const imageToVideoPath = images.length || firstFrameUrl ? channel.advancedConfig?.imageToVideoPath?.trim() : "";
    const createPaths = workflow ? [workflow.createPath] : globalPreset ? [globalPreset.createPath] : imageToVideoPath ? [imageToVideoPath] : resolvedProviderCreatePaths(channel.advancedConfig, "video", CREATE_PATHS);
    for (const path of createPaths) {
        const response = await proxyFetch(origin, channel.baseUrl, path, cookie, {
            method: "POST",
            headers: {
                ...(multipart ? {} : { "Content-Type": "application/json" }),
                "Idempotency-Key": billingRequestId,
                "X-Client-Request-Id": billingRequestId,
                ...systemAiBillingHeaders(generationModelId(channel), `video-request:${billingRequestId}`, channel.model, executionProfile, billingContext),
            },
            body: requestBody,
            signal: AbortSignal.timeout(workflowTimeoutMs(workflow, resolveModelRequestTimeoutMs(channel, "video"))),
        });
        const text = await response.text();
        if (!response.ok) {
            lastError = readVideoProviderHttpError(text, response.status);
            if (response.status === 451) throw new ContentPolicyFailure(`内容未通过安全审核：${lastError}`);
            if (!SAFE_CREATE_FAILURE_STATUSES.has(response.status)) throw new Error(lastError);
            continue;
        }
        let data: unknown;
        try {
            data = parseVideoProviderJson(text);
        } catch (error) {
            throw new VideoSubmissionUncertainError(error instanceof Error ? error.message : "视频接口返回了无效 JSON", videoSubmissionBilling(response.headers, raw, multipliers));
        }
        const providerError = readProviderError(data);
        const advanced = channel.advancedConfig;
        const upstreamTaskId = readVideoProviderId(data, advanced?.taskIdField || (flatContract ? "result.taskId" : undefined), flatContract);
        const failed = isProviderResponseFailure(data, advanced?.successCodes, flatContract || wcapis);
        await traceVideoSubmissionEnvelope(data, upstreamTaskId, failed, prompt, channel.apiKey);
        if (failed) {
            const pointsCost = billedPointsCost(response.headers.get("x-vozeb-pro-points-cost"));
            const billingReceiptId = response.headers.get("x-vozeb-pro-billing-receipt-id") || undefined;
            if (pointsCost !== undefined && billingReceiptId)
                await refundGenerationCharge({ userId, receiptId: billingReceiptId, model: generationModelId(channel), usageKind: "video", units: videoUnits(raw, multipliers), idempotencyKey: `video-request:${billingRequestId}:refund` });
            throw new SafeCandidateFailure(providerError || "视频接口请求失败");
        }
        const resultUrl = flatContract || wcapis ? "" : readVideoProviderUrl(data, advanced?.resultField);
        const id = upstreamTaskId || (resultUrl ? `direct:${Date.now()}` : "");
        if (!id) {
            throw new VideoSubmissionUncertainError((!flatContract && providerError) || "视频接口没有返回任务 ID", videoSubmissionBilling(response.headers, raw, multipliers));
        }
        return {
            id,
            provider: "generation" as const,
            model: channel.model,
            pollPath: path,
            queryPath: undefined,
            resultUrl: resultUrl || undefined,
            pointsCost: billedPointsCost(response.headers.get("x-vozeb-pro-points-cost")),
            pointsUnits: videoUnits(raw, multipliers),
            billingReceiptId: response.headers.get("x-vozeb-pro-billing-receipt-id") || undefined,
        };
    }
    throw new SafeCandidateFailure(lastError || "没有可用的视频创建接口");
}

async function createGeminiVideoUpstream(input: {
    userId: string;
    origin: string;
    cookie: string;
    channel: NonNullable<ReturnType<typeof toSystemGenerationChannel>>;
    prompt: string;
    raw: Record<string, unknown>;
    references: VideoGenerationReference[];
    generateAudio: boolean;
    multipliers: Awaited<ReturnType<typeof getAuthSettings>>["generationPointMultipliers"];
    billingRequestId: string;
    billingContext?: SchoolComputeBillingContext;
    executionProfile: PracticeExecutionProfile;
}) {
    const payload = await buildGeminiVideoRequest({
        prompt: input.prompt,
        durationSeconds: input.raw.videoSeconds,
        aspectRatio: input.raw.size,
        resolution: input.raw.vquality,
        generateAudio: input.generateAudio,
        references: input.references,
        origin: input.origin,
        cookie: input.cookie,
    });
    const path = geminiVideoCreatePath(input.channel.model);
    const response = await proxyFetch(input.origin, input.channel.baseUrl, path, input.cookie, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": input.billingRequestId,
            "X-Client-Request-Id": input.billingRequestId,
            ...systemAiBillingHeaders(generationModelId(input.channel), `video-request:${input.billingRequestId}`, input.channel.model, input.executionProfile, input.billingContext),
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(resolveModelRequestTimeoutMs(input.channel, "video")),
    });
    const text = await response.text();
    if (!response.ok) {
        const message = readVideoProviderHttpError(text, response.status);
        if (SAFE_CREATE_FAILURE_STATUSES.has(response.status)) throw new SafeCandidateFailure(message);
        throw new Error(message);
    }
    let data: unknown;
    try {
        data = parseVideoProviderJson(text);
    } catch (error) {
        throw new VideoSubmissionUncertainError(error instanceof Error ? error.message : "Gemini Veo 返回了无效 JSON", videoSubmissionBilling(response.headers, input.raw, input.multipliers));
    }
    const created = parseGeminiVideoCreateResponse(data, input.channel.model);
    const pointsCost = billedPointsCost(response.headers.get("x-vozeb-pro-points-cost"));
    const billingReceiptId = response.headers.get("x-vozeb-pro-billing-receipt-id") || undefined;
    if (created.error) {
        if (pointsCost !== undefined && billingReceiptId) {
            await refundGenerationCharge({
                userId: input.userId,
                receiptId: billingReceiptId,
                model: generationModelId(input.channel),
                usageKind: "video",
                units: videoUnits(input.raw, input.multipliers),
                idempotencyKey: `video-request:${input.billingRequestId}:refund`,
            });
        }
        throw new SafeCandidateFailure(created.error);
    }
    if (!created.id) throw new VideoSubmissionUncertainError("Gemini Veo 没有返回 operation ID", videoSubmissionBilling(response.headers, input.raw, input.multipliers));
    return {
        id: created.id,
        provider: "generation" as const,
        model: input.channel.model,
        pollPath: path,
        queryPath: created.queryPath || undefined,
        resultUrl: created.resultUrl || undefined,
        pointsCost,
        pointsUnits: videoUnits(input.raw, input.multipliers),
        billingReceiptId,
    };
}

async function createAgnesVideoUpstream(input: {
    origin: string;
    cookie: string;
    channel: NonNullable<ReturnType<typeof toSystemGenerationChannel>>;
    prompt: string;
    raw: Record<string, unknown>;
    references: VideoGenerationReference[];
    multipliers: Awaited<ReturnType<typeof getAuthSettings>>["generationPointMultipliers"];
    billingRequestId: string;
    billingContext?: SchoolComputeBillingContext;
    executionProfile: PracticeExecutionProfile;
}) {
    const payload = buildAgnesVideoRequest({ model: input.channel.model, prompt: input.prompt, seconds: input.raw.videoSeconds, aspectRatio: input.raw.size, resolution: input.raw.vquality, references: input.references });
    const response = await proxyFetch(input.origin, input.channel.baseUrl, "/videos", input.cookie, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": input.billingRequestId,
            "X-Client-Request-Id": input.billingRequestId,
            ...systemAiBillingHeaders(generationModelId(input.channel), `video-request:${input.billingRequestId}`, input.channel.model, input.executionProfile, input.billingContext),
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(resolveModelRequestTimeoutMs(input.channel, "video")),
    });
    const text = await response.text();
    if (!response.ok) {
        const message = readVideoProviderHttpError(text, response.status);
        if (SAFE_CREATE_FAILURE_STATUSES.has(response.status)) throw new SafeCandidateFailure(message);
        throw new Error(message);
    }
    let data: unknown;
    try {
        data = parseVideoProviderJson(text);
    } catch (error) {
        throw new VideoSubmissionUncertainError(error instanceof Error ? error.message : "Agnes 视频接口返回了无效 JSON", videoSubmissionBilling(response.headers, input.raw, input.multipliers));
    }
    const providerError = readProviderError(data);
    if (isProviderBusinessError(data)) throw new SafeCandidateFailure(providerError || "视频接口请求失败");
    const id = readAgnesVideoId(data);
    if (!id) throw new VideoSubmissionUncertainError(providerError || "视频接口没有返回任务 ID", videoSubmissionBilling(response.headers, input.raw, input.multipliers));
    return {
        id,
        provider: "generation" as const,
        model: input.channel.model,
        pollPath: "/videos",
        queryPath: agnesVideoQueryPath(input.channel.model),
        resultUrl: undefined,
        pointsCost: billedPointsCost(response.headers.get("x-vozeb-pro-points-cost")),
        pointsUnits: videoUnits(input.raw, input.multipliers),
        billingReceiptId: response.headers.get("x-vozeb-pro-billing-receipt-id") || undefined,
    };
}

function globalAiOpcVideoPreset(config: NonNullable<ReturnType<typeof toSystemGenerationChannel>>["advancedConfig"], model: string) {
    const preset = resolveGlobalAiOpcPreset(config, model);
    return preset?.capability === "video" ? preset : undefined;
}

function isGeminiVideoChannel(channel: NonNullable<ReturnType<typeof toSystemGenerationChannel>>) {
    return channel.apiFormat === "gemini" && channel.advancedConfig?.protocol !== "globalaiopc";
}

function proxyFetch(origin: string, baseUrl: string, path: string, cookie: string, init: RequestInit) {
    const headers = new Headers(init.headers);
    const workerHeaders = maintenanceWorkerContextHeaders(cookie);
    if (workerHeaders) Object.entries(workerHeaders).forEach(([key, value]) => headers.set(key, value));
    else if (cookie) headers.set("cookie", cookie);
    return fetchInternalApi(`${origin}${baseUrl.replace(/\/+$/, "")}${path.startsWith("/") ? path : `/${path}`}`, { ...init, headers });
}
function publicTask(task: VideoTask) {
    return { id: task.id, status: task.status, model: generationModelId(task.config), upstreamId: task.upstream.id || undefined, durationSeconds: task.requestedDurationSeconds, canRetry: task.retryable === true };
}
function duration(value: unknown) {
    return resolveVideoDuration(value, 5);
}
function ratio(value: unknown) {
    const text = clean(value);
    return text.toLowerCase() === "auto" ? undefined : normalizeVideoAspectRatio(text);
}
function resolution(value: unknown) {
    const text = clean(value).replace(/p$/i, "");
    if (text.toLowerCase() === "auto") return undefined;
    if (/^\d+$/.test(text)) return `${text}p`;
    return text || undefined;
}
function videoDimensions(size: unknown, quality: unknown): { width?: number; height?: number } {
    const exact = parseImageDimensions(String(size || ""));
    if (exact) return exact;
    const fixedRatio = ratio(size);
    const fixedResolution = resolution(quality);
    if (!fixedRatio || !fixedResolution) return {};
    const [x, y] = fixedRatio.split(":").map(Number);
    const edge = Number(fixedResolution.replace("p", ""));
    if (!x || !y || !edge) return {};
    return x >= y ? { width: Math.round((edge * x) / y), height: edge } : { width: edge, height: Math.round((edge * y) / x) };
}
function sizeValue(value: unknown) {
    const text = clean(value);
    return parseImageDimensions(text) ? text.replace(/\s+/g, "") : ratio(value);
}
function billedPointsCost(value: unknown) {
    if (value === null || value === undefined || value === "") return undefined;
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 ? number : undefined;
}

function videoSubmissionBilling(headers: Headers, raw: Record<string, unknown>, multipliers: Awaited<ReturnType<typeof getAuthSettings>>["generationPointMultipliers"]) {
    const pointsCost = billedPointsCost(headers.get("x-vozeb-pro-points-cost"));
    const billingReceiptId = headers.get("x-vozeb-pro-billing-receipt-id") || undefined;
    return pointsCost !== undefined && billingReceiptId ? { pointsCost, pointsUnits: videoUnits(raw, multipliers), billingReceiptId, refunded: false } : undefined;
}

class VideoSubmissionUncertainError extends Error {
    constructor(
        message: string,
        readonly billing?: Pick<VideoTask["upstream"], "pointsCost" | "pointsUnits" | "billingReceiptId" | "refunded">,
    ) {
        super(message);
        this.name = "VideoSubmissionUncertainError";
    }
}
function videoUnits(raw: Record<string, unknown>, multipliers: Awaited<ReturnType<typeof getAuthSettings>>["generationPointMultipliers"]) {
    const quality = clean(raw.vquality).replace(/p$/i, "") || "720";
    const seconds = String(duration(raw.videoSeconds));
    return (multipliers.videoQuality[quality] || 1) * (multipliers.videoSeconds[seconds] || 1);
}
function clean(value: unknown) {
    return typeof value === "string" ? value.trim() : "";
}
function booleanValue(value: unknown) {
    return value === true || value === "true";
}
function positiveAttemptNo(value: unknown) {
    const parsed = Math.floor(Number(value));
    return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}
function unique(values: string[]) {
    return Array.from(new Set(values.filter(Boolean)));
}
async function prepareModelBayReferences(channel: NonNullable<ReturnType<typeof toSystemGenerationChannel>>, references: readonly VideoGenerationReference[]) {
    if (channel.advancedConfig?.protocol !== "modelbay-seedance" || !references.length) return references;
    if (!channel.channelId || channel.channelId.startsWith("fixture-")) return references;
    const settings = await getAuthSettings();
    const configured = channel.channelId ? settings.systemChannels.find((item) => item.id === channel.channelId) : undefined;
    const baseUrl = configured?.baseUrl || channel.baseUrl;
    const apiKey = configured?.apiKey || channel.apiKey;
    try {
        const host = new URL(baseUrl).hostname.toLowerCase();
        if (host === "127.0.0.1" || host === "localhost") return references;
    } catch {
        /* Internal system proxy URLs resolve from persisted channel settings. */
    }
    if (!apiKey || apiKey === "system") throw new SafeCandidateFailure("ModelBay 渠道缺少可用于真人素材入库的 API Key");
    try {
        return await ingestModelBayReferences(references, {
            baseUrl,
            apiKey,
            fetcher: (input, init) => fetchSafeOutbound(input, init),
            signal: undefined,
        });
    } catch (error) {
        if (error instanceof ModelBayAssetError) throw new SafeCandidateFailure(error.message);
        throw error;
    }
}

async function prepareTuziReferences(channel: NonNullable<ReturnType<typeof toSystemGenerationChannel>>, references: readonly VideoGenerationReference[], origin: string) {
    if (!references.some((reference) => reference.type === "image")) return references;
    if (!channel.channelId || channel.channelId.startsWith("fixture-")) return references;
    const settings = await getAuthSettings();
    const configured = settings.systemChannels.find((item) => item.id === channel.channelId);
    const baseUrl = configured?.baseUrl || channel.baseUrl;
    const apiKey = configured?.apiKey || channel.apiKey;
    if (!apiKey || apiKey === "system" || !/^https?:\/\//i.test(baseUrl)) return references;
    const host = new URL(baseUrl).hostname.toLowerCase();
    if (host === "127.0.0.1" || host === "localhost") return references;
    return ingestTuziReferences(
        references,
        {
            baseUrl,
            apiKey,
            cacheScope: channel.channelId,
            model: channel.model,
            fetcher: (input, init) => fetchSafeOutbound(input, init),
            sourceFetcher: (input, init) => {
                const url = new URL(input);
                // Signed site assets are read through the internal origin; everything else goes through the SSRF guard.
                if (origin && ["/api/reference-assets/", "/api/generation-log-assets/"].some((prefix) => url.pathname.startsWith(prefix))) return fetchInternalApi(`${origin.replace(/\/+$/, "")}${url.pathname}${url.search}`, init);
                return fetchSafeOutbound(input, init);
            },
        },
        (error) => console.warn("[tuzi-seedance] asset ingest failed, falling back to direct reference:", error instanceof Error ? error.message : error),
    );
}

function referenceUrls(items: readonly VideoGenerationReference[], type: VideoGenerationReference["type"]) {
    return unique(items.filter((item) => item.type === type).map((item) => clean(item.url)));
}

/** The subset of a capability profile that changes how the request body is built. */
type VideoCapabilityHints = {
    videoRatioMode?: "adaptive_in_keyframe";
    keyframeReferenceExclusive?: boolean;
    promptExpansionModes?: string[];
};

/**
 * Only models that explicitly declare `referenceModeExclusive` (model config) or
 * `keyframeReferenceExclusive` (capability profile) get the keyframe/multi-image split.
 * Everything else keeps the historical "send whatever the template declares" behaviour.
 */
function resolveReferenceModeExclusive(channel: { advancedConfig?: NonNullable<ReturnType<typeof toSystemGenerationChannel>>["advancedConfig"]; capabilityProfile?: VideoCapabilityHints }, model: string) {
    if (channel.capabilityProfile?.keyframeReferenceExclusive === true) return true;
    const modelConfig = resolveChannelModelConfig(channel.advancedConfig, model);
    return modelConfig?.referenceModeExclusive === true;
}

/**
 * Prompt expansion is opt-in per model: only a model that declares the accepted levels gets
 * the field, and the value must be one of them, otherwise the declared default is sent.
 */
export function resolvePromptExpansionMode(value: unknown, modes: readonly string[] | undefined) {
    if (!modes?.length) return undefined;
    const selected = clean(value);
    return selected && modes.includes(selected) ? selected : modes.includes("balanced") ? "balanced" : modes[0];
}

/**
 * `adaptive_in_keyframe` models derive the ratio from the input frames: a keyframe request
 * must send `adaptive`, while a text-to-video request keeps whatever the user picked.
 */
export function resolveVideoRequestRatio(channel: { capabilityProfile?: VideoCapabilityHints }, size: unknown, hasFirstFrame: boolean) {
    if (channel.capabilityProfile?.videoRatioMode === "adaptive_in_keyframe" && hasFirstFrame) return "adaptive";
    return ratio(size);
}

function videoReferenceContent(prompt: string, references: readonly VideoGenerationReference[]) {
    return [
        { type: "text", text: prompt },
        ...references.map((reference) =>
            reference.type === "image"
                ? { type: "image_url", role: reference.role === "first_frame" || reference.role === "last_frame" ? reference.role : "reference_image", image_url: { url: reference.url } }
                : reference.type === "video"
                  ? { type: "video_url", role: "reference_video", video_url: { url: reference.url } }
                  : { type: "audio_url", role: "reference_audio", audio_url: { url: reference.url } },
        ),
    ];
}
function requestPublicOrigin(request: Request) {
    return resolvePublicRequestOrigin(request);
}
function normalizePublicOrigin(value: string) {
    try {
        const url = new URL(value.trim());
        return url.protocol === "http:" || url.protocol === "https:" ? url.origin : "";
    } catch {
        return "";
    }
}
const MEDIA_KEYS = VIDEO_PROVIDER_MEDIA_KEYS;
const SAFE_CREATE_FAILURE_STATUSES = new Set([400, 401, 403, 404, 405, 413, 415, 422, 429, 451, 503]);

class SafeCandidateFailure extends Error {}
class ContentPolicyFailure extends SafeCandidateFailure {}
