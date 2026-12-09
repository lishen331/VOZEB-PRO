import { updateBindingVerification, recordBindingVerificationDiagnostic } from "@/lib/server/binding-verification-store";
import { authorizeBindingVerificationProxy, assertBindingVerificationSubmission } from "@/lib/server/binding-verification-authority";
import { readGenerationMediaClaim } from "@/lib/server/generation-media-authorization";
import { getStoredGenerationTaskRecord } from "@/lib/server/generation-task-store";
import { bindingUsesHttp1 } from "@/lib/server/binding-http-transport";
import { upstreamResponseSnapshot } from "@/lib/server/upstream-diagnostic-snapshot";
import { readObservedResponseBody, observeMediaResponseStream } from "@/lib/server/media-response-body";
import { persistMediaDiagnostic, type MediaDiagnosticContext } from "@/lib/server/media-task-diagnostic-store";
import { observeMediaFetch, MEDIA_TRACE_HEADER } from "@/lib/server/media-task-trace";
import { resolveMediaDiagnosticContext } from "@/lib/server/media-task-diagnostic-store";
import { createHash, randomUUID } from "node:crypto";

import { NextResponse } from "next/server";

import { getAuthSettings, isAuthInputError, isQuotaExceededError, type ApiCallFormat, type GenerationPointMultipliers, type PointUsageKind } from "@/lib/auth/store";
import { getCurrentUser } from "@/lib/auth/session";
import { DEFAULT_CHANNEL_CONNECT_ERROR } from "@/lib/server/generation-errors";
import { UnsupportedMediaContentError } from "@/lib/server/media-content-validation";
import { acquireMediaConcurrency, withMediaConcurrency } from "@/lib/server/media-concurrency";
import { MediaProxyResponseError, fetchSafeUpstreamMedia } from "@/lib/server/media-proxy-service";
import { MAX_MEDIA_PROXY_BYTES, MAX_MEDIA_PROXY_RANGE_BYTES, normalizeMediaProxyRange } from "@/lib/server/media-response-limit";
import { configureServerProxyDispatcher } from "@/lib/server/proxy-dispatcher";
import { checkMediaProxyRateLimit, isSafeOutboundUrl, rateLimitHeaders } from "@/lib/server/security";
import { fetchSafeOutbound } from "@/lib/server/safe-outbound-fetch";
import { readRequestBodyBytes, RequestBodyTooLargeError } from "@/lib/server/request-body-limit";
import { resolveGlobalAiOpcPathPreset, resolveGlobalAiOpcPreset } from "@/lib/globalaiopc-catalog";
import { adaptGlobalAiOpcTextRequest, adaptGlobalAiOpcTextResponse, isGlobalAiOpcChannel } from "@/lib/server/globalaiopc-proxy";
import {
    SYSTEM_AI_MJ_PRICE_TIER_HEADER,
    readVerifiedSystemAiBusinessRequest,
    readVerifiedSystemAiRouteLogicalModel,
    SYSTEM_AI_EXECUTION_PROFILE_HEADER,
    SYSTEM_AI_LOGICAL_MODEL_HEADER,
    SYSTEM_AI_UPSTREAM_MODEL_HEADER,
    systemAiPointsIdempotencyKey,
    systemAiRequestFingerprint,
} from "@/lib/server/system-ai-billing";
import { chargeGeneration, refundGenerationCharge } from "@/lib/server/generation-charge-service";
import { closedImagePoints, closedVideoPoints, isMidjourneyImagine, midjourneyTierPoints } from "@/lib/closed-model-pricing";
import { resolveGenerationExecutionPolicy } from "@/lib/server/generation-execution-policy";
import { isAgnesApiBaseUrl } from "@/lib/agnes-model-catalog";
import { channelConnectionReady, protocolAuthHeaders, resolveChannelModelConfig } from "@/lib/channel-protocol-registry";
import { channelEnabledForSurface } from "@/lib/model-routing-config";
import { normalizeYumengModelCenterBaseUrl } from "@/lib/yumeng-model-center";
import { imageResolutionFromRequestValue } from "@/lib/image-generation-params";
import { authorizedWorkerUserId } from "@/lib/server/maintenance-auth";
import { authorizeGenerationMediaProxyRequest } from "@/lib/server/generation-media-access";
import { SYSTEM_PROXY_JSON_BODY_MAX_BYTES } from "@/lib/server/system-proxy-request-limits";
import { userOwnsGenerationUpstreamTask } from "@/lib/server/generation-task-authorization";
import { authorizeSystemAiProxyRequest } from "@/lib/server/system-ai-proxy-policy";
import { normalizeRunningHubWorkflowConfig, workflowCapabilityForBusinessCode } from "@/lib/server/runninghub-workflow-domain";
import { audioBillingUnits } from "@/lib/audio-synthesis-pricing";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 2400;

configureServerProxyDispatcher();

type RouteContext = {
    params: Promise<{ channelId: string; path: string[] }>;
};
type PointsRequest = { model: string; amount: number; usageKind: PointUsageKind };

// 语音合成：千问、MiniMax 按字数计费，amount 是计费单位数（每 100 个计费字符 1 单位），
// 模型积分（model_point_costs）表示每单位多少积分。Suno 等按次的模型仍是 1。
function audioPointsRequest(model: string, payload: Record<string, unknown>): PointsRequest {
    return { model, amount: audioBillingUnits(model, payload), usageKind: "audio" };
}
type ProxyRequestBody = { body?: BodyInit; pointsPayload?: ArrayBuffer | Record<string, unknown>; bodyDigest: string };
const MAX_PROXY_MULTIPART_BYTES = 25 * 1024 * 1024;
// 结果媒体可能几十 MB，30s 读不完（2026-10-23 生产）。外层读取器仍按 content-length 限时。
const SYSTEM_MEDIA_TIMEOUT_MS = 600 * 1000;
const MAX_SYSTEM_MEDIA_REDIRECTS = 4;

export async function GET(request: Request, context: RouteContext) {
    return proxySystemRequest(request, context);
}

export async function HEAD(request: Request, context: RouteContext) {
    return proxySystemRequest(request, context);
}

export async function POST(request: Request, context: RouteContext) {
    return proxySystemRequest(request, context);
}

export async function PUT(request: Request, context: RouteContext) {
    return proxySystemRequest(request, context);
}

export async function PATCH(request: Request, context: RouteContext) {
    return proxySystemRequest(request, context);
}

export async function DELETE(request: Request, context: RouteContext) {
    return proxySystemRequest(request, context);
}

async function proxySystemRequest(request: Request, context: RouteContext) {
    const currentUser = await getCurrentUser();
    const userId = currentUser?.id || authorizedWorkerUserId(request);
    if (!userId) return NextResponse.json({ error: "请先登录" }, { status: 401 });

    const { channelId, path } = await context.params;
    let settings = await getAuthSettings();
    let verification: Awaited<ReturnType<typeof authorizeBindingVerificationProxy>> = null;
    try {
        const scopedVerification = await authorizeBindingVerificationProxy(request, settings, currentUser, channelId);
        verification = scopedVerification;
        if (scopedVerification) settings = scopedVerification.settings;
    } catch (error) {
        return NextResponse.json({ error: error instanceof Error ? error.message : "绑定验证授权失败" }, { status: 403 });
    }
    // A channel can be switched on for one surface only (practiceEnabled without enabled, or the
    // reverse). Pick the channel by the surface this request runs on, otherwise a practice-only
    // channel looks "not configured or disabled" and every practice call fails with 404.
    const requestProfile = request.headers.get(SYSTEM_AI_EXECUTION_PROFILE_HEADER)?.trim() === "open-source-practice" ? ("open-source-practice" as const) : ("production" as const);
    // Result-media reads come from the server's own fetcher and carry no execution profile, yet the
    // task they belong to may have run on a practice-only channel. The signed media claim below is
    // what proves ownership, so accept a channel enabled on either surface and let that check decide.
    // Scoped to the media path so generation routing is untouched.
    const mediaPath = isMediaProxyPath(path);
    const channel = settings.systemChannels.find((item) => item.id === channelId && (mediaPath ? channelEnabledForSurface(item, "production") || channelEnabledForSurface(item, "open-source-practice") : channelEnabledForSurface(item, requestProfile)));
    if (!channel || !channelConnectionReady(channel)) return NextResponse.json({ error: "默认接口未配置或已停用" }, { status: 404 });

    if (mediaPath) {
        const rate = await checkMediaProxyRateLimit(userId, request);
        if (!rate.allowed) return NextResponse.json({ error: "媒体访问过于频繁，请稍后重试" }, { status: 429, headers: rateLimitHeaders(rate) });
        return proxySystemMediaRequest(request, channel, userId);
    }

    const contentType = request.headers.get("content-type");
    const isMultipart = Boolean(contentType?.toLowerCase().includes("multipart/form-data"));
    const accept = request.headers.get("accept");
    const rawExecutionProfile = request.headers.get(SYSTEM_AI_EXECUTION_PROFILE_HEADER)?.trim() || "";
    if (rawExecutionProfile && rawExecutionProfile !== "open-source-practice" && rawExecutionProfile !== "production") return NextResponse.json({ error: "执行档案无效" }, { status: 400 });
    const executionProfile = rawExecutionProfile === "open-source-practice" ? "open-source-practice" : "production";

    let requestBody: ProxyRequestBody;
    try {
        requestBody = await readProxyRequestBody(request, isMultipart);
    } catch (error) {
        if (error instanceof RequestBodyTooLargeError) return NextResponse.json({ error: error.message }, { status: error.status });
        throw error;
    }
    const upstreamModel = readRequestModel(readRequestBody(contentType, requestBody.pointsPayload)) || request.headers.get(SYSTEM_AI_UPSTREAM_MODEL_HEADER)?.trim() || readPathModel(path);
    const modelConfig = upstreamModel ? resolveChannelModelConfig(channel.advancedConfig, upstreamModel) : undefined;
    const runningHubWorkflow = channel.advancedConfig?.protocol === "runninghub" ? runningHubWorkflowForModel(channel, upstreamModel) : undefined;
    const apiFormat = modelConfig?.apiFormat || channel.apiFormat;
    const globalChannel = isGlobalAiOpcChannel(channel.advancedConfig);
    const globalPreset = resolveGlobalAiOpcPreset(channel.advancedConfig, upstreamModel) || resolveGlobalAiOpcPathPreset(channel.advancedConfig, path);
    const globalAdaptation = adaptGlobalAiOpcTextRequest(channel.advancedConfig, path, requestBody.body);
    if (globalAdaptation === "responses-unsupported") return NextResponse.json({ error: "该 GlobalAiOpc 原生文本接口不支持 Responses，已切换 Chat 兼容回退。" }, { status: 404 });
    // 兔子异步图片复用 /v1/videos，按路径会被识别成视频计费；异步图片协议改为按绑定能力（image）计费。
    const asyncImageProtocol = modelConfig?.protocol === "modelbay-image-task" || modelConfig?.protocol === "tuzi-image-task";
    const billingPayload = (modelConfig?.protocol || channel.advancedConfig?.protocol) === "wcapis-seedance" && !isMultipart ? wcapisVideoBillingPayload(readRequestBody(contentType, requestBody.pointsPayload)) : requestBody.pointsPayload;
    const pointsRequest =
        (asyncImageProtocol ? null : classifyPointsRequest(request.method, apiFormat, path, contentType, billingPayload, settings.generationPointMultipliers)) ||
        classifyConfiguredPointsRequest(
            request.method,
            path,
            contentType,
            billingPayload,
            channel.id,
            [
                globalPreset?.createPath,
                runningHubWorkflow?.createPath,
                modelConfig?.createPath,
                modelConfig?.editPath,
                modelConfig?.imageToVideoPath,
                channel.advancedConfig?.createPath,
                channel.advancedConfig?.editPath,
                channel.advancedConfig?.imageToVideoPath,
            ],
            upstreamModel,
            settings.logicalModels,
            settings.generationPointMultipliers,
        );
    if (pointsRequest?.model && executionProfile !== "open-source-practice" && !channelHasModel(channel.models, pointsRequest.model)) return NextResponse.json({ error: "该模型未在后台渠道中启用" }, { status: 403 });
    const verifiedRouteLogicalModel = readVerifiedSystemAiRouteLogicalModel(request.headers, { logicalModel: request.headers.get(SYSTEM_AI_LOGICAL_MODEL_HEADER) || "", channelId: channel.id, upstreamModel });
    const access = authorizeSystemAiProxyRequest({
        method: request.method,
        path: globalAdaptation?.path || path,
        search: new URL(request.url).search,
        channelId: channel.id,
        upstreamModel,
        preferredLogicalModelId: request.headers.get(SYSTEM_AI_LOGICAL_MODEL_HEADER) || "",
        verifiedRouteLogicalModelId: verifiedRouteLogicalModel,
        logicalModels: settings.logicalModels || [],
        workflowCapability: executionProfile === "open-source-practice" && runningHubWorkflow ? workflowCapabilityForBusinessCode(runningHubWorkflow.businessCode) : undefined,
        workflowModel: executionProfile === "open-source-practice" && Boolean(runningHubWorkflow),
        apiFormat: globalPreset?.apiFormat || apiFormat,
        pointsUsageKind: pointsRequest?.usageKind,
        upstreamTaskIdHint: readRequestTaskId(readRequestBody(contentType, requestBody.pointsPayload)),
        paths: {
            create: [
                globalPreset?.createPath,
                runningHubWorkflow?.createPath,
                modelConfig?.createPath,
                modelConfig?.editPath,
                modelConfig?.imageToVideoPath,
                channel.advancedConfig?.createPath,
                channel.advancedConfig?.editPath,
                channel.advancedConfig?.imageToVideoPath,
            ],
            query: [globalPreset?.queryPath, runningHubWorkflow?.queryPath, modelConfig?.queryPath, channel.advancedConfig?.queryPath],
            cancel: [
                { path: modelConfig?.cancelPath, method: modelConfig?.cancelMethod },
                { path: channel.advancedConfig?.cancelPath, method: channel.advancedConfig?.cancelMethod },
            ],
        },
    });
    if (!access.allowed) return NextResponse.json({ error: access.error }, { status: access.status });
    if (verification && access.operation === "create") {
        try {
            const evidence = await assertBindingVerificationSubmission(verification.run, globalAdaptation?.body || requestBody.body);
            await updateBindingVerification(verification.run.id, { diagnostics: { ...verification.run.diagnostics, ...evidence } });
        } catch (error) {
            return NextResponse.json({ error: error instanceof Error ? error.message : "实际请求不满足验证条件" }, { status: 422 });
        }
    }
    if (access.operation !== "create") {
        const owned = await userOwnsGenerationUpstreamTask({ userId, capability: access.capability, channelId: channel.id, upstreamModel, upstreamTaskId: access.upstreamTaskId });
        if (!owned) return NextResponse.json({ error: "任务不存在或无权访问" }, { status: 404 });
    }

    const target = targetUrl(globalPreset?.baseUrl || channel.baseUrl, globalPreset?.apiFormat || apiFormat, globalAdaptation?.path || path, new URL(request.url).search, globalChannel, modelConfig?.protocol || channel.advancedConfig?.protocol);
    if (!(await isSafeOutboundUrl(target, { allowCredentials: false }))) return NextResponse.json({ error: "接口地址不允许访问内网或保留地址" }, { status: 400 });
    const headers = new Headers();
    if (contentType && !isMultipart) headers.set("content-type", contentType);
    if (accept) headers.set("accept", accept);
    const idempotencyKey = request.headers.get("idempotency-key")?.trim().slice(0, 200);
    const clientRequestId = request.headers.get("x-client-request-id")?.trim().slice(0, 200);
    if (idempotencyKey) headers.set("idempotency-key", idempotencyKey);
    if (clientRequestId) headers.set("x-client-request-id", clientRequestId);
    const authConfig = modelConfig?.protocol ? { ...channel.advancedConfig, protocol: modelConfig.protocol } : channel.advancedConfig;
    Object.entries(protocolAuthHeaders(channel.apiKey, authConfig, globalChannel ? "openai" : apiFormat)).forEach(([key, value]) => headers.set(key, value));
    const callType = `${access.capability}:${access.operation}:/${(globalAdaptation?.path || path).join("/")}`;
    const verifiedBusinessRequest = readVerifiedSystemAiBusinessRequest(request.headers, access.logicalModelId, upstreamModel, executionProfile);
    const verifiedBusinessRequestId = verifiedBusinessRequest?.businessRequestId;
    if (executionProfile === "open-source-practice" && !verifiedBusinessRequestId) return NextResponse.json({ error: "练习执行档案只能由受信任的练习服务创建" }, { status: 403 });
    let executionPolicy: ReturnType<typeof resolveGenerationExecutionPolicy>;
    try {
        executionPolicy = resolveGenerationExecutionPolicy({ executionProfile, trustedPracticeContext: Boolean(verifiedBusinessRequestId), channelPurpose: channel.purpose || "shared" });
    } catch (error) {
        return NextResponse.json({ error: error instanceof Error ? error.message : "执行档案与渠道用途不匹配" }, { status: 403 });
    }
    const businessRequestId = verifiedBusinessRequestId || `direct:${randomUUID()}`;
    const pointsIdempotencyKey = pointsRequest && executionPolicy.billingMode === "points" ? systemAiPointsIdempotencyKey({ userId, businessRequestId, logicalModel: access.logicalModelId, channelId: channel.id, upstreamModel, callType }) : undefined;
    // A native Imagine request only carries a prompt. The task runner signs the local pricing tier separately.
    const midjourneyCharge = executionProfile === "production" && pointsRequest?.usageKind === "image" && isMidjourneyImagine(access.logicalModelId);
    const midjourneyTier = midjourneyCharge ? verifiedBusinessRequest?.midjourneyTier : undefined;
    if (midjourneyCharge && request.headers.has(SYSTEM_AI_MJ_PRICE_TIER_HEADER) && !midjourneyTier) return NextResponse.json({ error: "Midjourney 计费档位未通过验证" }, { status: 403 });
    const requestFingerprint = pointsRequest
        ? systemAiRequestFingerprint({
              method: request.method,
              callType,
              logicalModel: access.logicalModelId,
              channelId: channel.id,
              upstreamModel,
              usageKind: pointsRequest.usageKind,
              amount: pointsRequest.amount,
              bodyDigest: midjourneyTier ? `${requestBody.bodyDigest}:${midjourneyTier}` : requestBody.bodyDigest,
          })
        : undefined;
    let chargeResult: Awaited<ReturnType<typeof chargeGeneration>> | null = null;
    let refundedPointsRemaining: number | null = null;
    let pointsSettled = false;
    const refundConsumedPoints = async () => {
        if (!chargeResult || pointsSettled) return;
        pointsSettled = true;
        const refunded = await refundGenerationCharge({
            userId,
            receiptId: chargeResult.receiptId,
            model: access.logicalModelId,
            usageKind: pointsRequest?.usageKind || "api",
            units: pointsRequest?.amount || 0,
            idempotencyKey: pointsIdempotencyKey || businessRequestId,
        });
        refundedPointsRemaining = refunded.personalPointsRemaining ?? null;
    };
    if (pointsRequest && executionPolicy.billingMode === "points") {
        const fixedCost =
            executionProfile !== "production"
                ? undefined
                : midjourneyCharge
                  ? midjourneyTierPoints(midjourneyTier || "1k:low", 1)
                  : closedModelRequestPoints(access.logicalModelId, pointsRequest.usageKind, readRequestBody(contentType, billingPayload), settings.generationPointMultipliers);
        if (fixedCost === null) return NextResponse.json({ error: "该模型未配置此分辨率的积分价格，请选择其他分辨率" }, { status: 422 });
        try {
            chargeResult = await chargeGeneration({
                userId,
                amount: pointsRequest.amount,
                units: pointsRequest.amount,
                usageKind: pointsRequest.usageKind,
                model: access.logicalModelId,
                idempotencyKey: pointsIdempotencyKey!,
                requestFingerprint: requestFingerprint!,
                billingContext: verifiedBusinessRequest?.billingContext,
                ...(fixedCost === undefined ? {} : { fixedCost }),
            });
        } catch (error) {
            if (isQuotaExceededError(error)) return NextResponse.json({ error: error.message }, { status: error.status });
            if (isAuthInputError(error)) return NextResponse.json({ error: error.message }, { status: error.status });
            throw error;
        }
    }
    request.signal.addEventListener("abort", () => void refundConsumedPoints(), { once: true });

    const diagnosticContext = await resolveMediaDiagnosticContext(request.headers.get(MEDIA_TRACE_HEADER) || "", userId, channelId);
    const traceCall = diagnosticContext ? { operation: access.operation, upstreamCallId: randomUUID(), upstreamTaskId: access.operation === "create" ? undefined : access.upstreamTaskId, model: upstreamModel } : undefined;
    const diagnosticSecrets = [channel.apiKey];
    const http1Compatibility =
        bindingUsesHttp1(settings.logicalModels || [], access.logicalModelId, channelId, upstreamModel) || (verifiedRouteLogicalModel ? bindingUsesHttp1(settings.logicalModels || [], verifiedRouteLogicalModel, channelId, upstreamModel) : false);
    if (diagnosticContext) await persistMediaDiagnostic(diagnosticContext, { phase: "transport_policy", transportPolicy: http1Compatibility ? "http/1.1" : "default", model: upstreamModel });
    let upstream: Response;
    try {
        const outboundBody = compressModelBayImageOutput(
            channel.baseUrl,
            path,
            injectRunningHubWorkflowApiKey(globalAdaptation?.body || requestBody.body, globalAdaptation?.path || path, modelConfig?.protocol || channel.advancedConfig?.protocol, channel.apiKey),
        );
        const outboundInit: RequestInit = { method: request.method, headers, body: outboundBody, cache: "no-store", redirect: "manual", signal: request.signal };
        upstream = await observeMediaFetch(target, outboundInit, () => fetchSafeOutbound(target, outboundInit, { http1Compatibility }), diagnosticContext, traceCall, diagnosticSecrets);
        if (verification)
            await recordBindingVerificationDiagnostic(
                verification.run.id,
                {
                    phase: access.operation,
                    url: target,
                    method: request.method,
                    status: upstream.status,
                    contentType: upstream.headers.get("content-type"),
                    requestId: upstream.headers.get("x-request-id") || upstream.headers.get("x-oneapi-request-id") || upstream.headers.get("request-id"),
                    transportPolicy: http1Compatibility ? "http/1.1" : "default",
                },
                [channel.apiKey],
            );
    } catch (error) {
        await refundConsumedPoints();
        if (verification) await recordBindingVerificationDiagnostic(verification.run.id, { phase: "upstream_error", url: target, errorMessage: error instanceof Error ? error.message : String(error) }, [channel.apiKey]);
        console.error("System API proxy request failed", error instanceof Error ? error.message : error);
        return NextResponse.json({ error: DEFAULT_CHANNEL_CONNECT_ERROR }, { status: 502, headers: responseHeaders(new Headers(), null, refundedPointsRemaining) });
    }

    if (!upstream.ok && chargeResult) {
        await refundConsumedPoints();
        chargeResult = null;
    }
    if (isRedirectStatus(upstream.status)) {
        return NextResponse.json({ error: "上游接口不允许重定向，请检查后台渠道地址" }, { status: 502, headers: responseHeaders(new Headers(), null, refundedPointsRemaining) });
    }
    if (globalAdaptation && upstream.ok) {
        const payload = await upstream.json().catch(() => null);
        if (!payload) {
            await refundConsumedPoints();
            chargeResult = null;
            return NextResponse.json({ error: "上游文本接口返回了无效 JSON" }, { status: 502, headers: responseHeaders(upstream.headers, null, refundedPointsRemaining, target) });
        }
        return NextResponse.json(adaptGlobalAiOpcTextResponse(globalAdaptation.adapter, payload), { status: upstream.status, headers: responseHeaders(upstream.headers, chargeResult, refundedPointsRemaining, target) });
    }
    if (isJsonResponse(upstream)) {
        try {
            const body = diagnosticContext ? await readObservedResponseBody(upstream, (event) => persistMediaDiagnostic(diagnosticContext, { ...traceCall, ...event, url: target }), request.signal) : await upstream.arrayBuffer();
            if (diagnosticContext && traceCall) {
                try {
                    const snapshot = upstreamResponseSnapshot(body, {
                        secrets: diagnosticSecrets,
                        httpOk: upstream.ok,
                        taskIdField: modelConfig?.taskIdField || channel.advancedConfig?.taskIdField,
                        statusField: modelConfig?.statusField || channel.advancedConfig?.statusField,
                        resultField: modelConfig?.resultField || channel.advancedConfig?.resultField,
                        successCodes: modelConfig?.successCodes || channel.advancedConfig?.successCodes,
                    });
                    await persistMediaDiagnostic(diagnosticContext, { ...traceCall, ...snapshot, upstreamTaskId: snapshot.upstreamTaskId || traceCall.upstreamTaskId, phase: "upstream_payload", url: target, status: upstream.status });
                } catch {
                    // Snapshot failures cannot interrupt generation response delivery.
                }
            }
            if (verification && !upstream.ok) {
                try {
                    const failure = JSON.parse(Buffer.from(body).toString("utf8"));
                    await recordBindingVerificationDiagnostic(
                        verification.run.id,
                        { phase: "provider_error", status: upstream.status, errorMessage: typeof failure.error === "string" ? failure.error : failure.error?.message || failure.message || failure.msg || "" },
                        [channel.apiKey],
                    );
                } catch {
                    /* Non-JSON provider errors are reported by the generation adapter. */
                }
            }
            if (upstream.ok) pointsSettled = true;
            return new Response(body, {
                status: upstream.status,
                statusText: upstream.statusText,
                headers: responseHeaders(upstream.headers, chargeResult, refundedPointsRemaining, target),
            });
        } catch (error) {
            await refundConsumedPoints();
            chargeResult = null;
            console.error("System API proxy response body failed", error instanceof Error ? error.message : error);
            return NextResponse.json({ error: DEFAULT_CHANNEL_CONNECT_ERROR }, { status: 502, headers: responseHeaders(new Headers(), null, refundedPointsRemaining) });
        }
    }
    if (upstream.ok) pointsSettled = true;

    return new Response(upstream.body, {
        status: upstream.status,
        statusText: upstream.statusText,
        headers: responseHeaders(upstream.headers, chargeResult, refundedPointsRemaining, target),
    });
}

function isJsonResponse(response: Response) {
    return /^\s*(?:application|text)\/(?:[a-z0-9.+-]+\+)?json\b/i.test(response.headers.get("content-type") || "");
}

function injectRunningHubWorkflowApiKey(body: BodyInit | undefined, path: string[], protocol: string | undefined, apiKey: string) {
    if (protocol !== "runninghub" || !["task/openapi/create", "openapi/v2/query", "task/openapi/status"].includes(path.join("/").replace(/^\/+|\/+$/g, "")) || !(body instanceof ArrayBuffer)) return body;
    try {
        const parsed = JSON.parse(new TextDecoder().decode(body)) as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return body;
        const record = parsed as Record<string, unknown>;
        if (record.apiKey === apiKey) return body;
        return JSON.stringify({ ...record, apiKey });
    } catch {
        return body;
    }
}

function runningHubWorkflowForModel(channel: { advancedConfig?: import("@/lib/auth/store").SystemChannelAdvancedConfig }, model: string) {
    if (!model.trim()) return undefined;
    return Object.values(channel.advancedConfig?.workflowConfigs || {})
        .map(normalizeRunningHubWorkflowConfig)
        .find((workflow) => workflow.workflowKey === model || workflow.workflowCode === model);
}

function channelHasModel(models: string[], requested: string) {
    const target = requested
        .trim()
        .replace(/^models\//, "")
        .toLowerCase();
    return models.some(
        (model) =>
            model
                .trim()
                .replace(/^models\//, "")
                .toLowerCase() === target,
    );
}

type SystemMediaChannel = { id: string; baseUrl: string; apiFormat: ApiCallFormat; apiKey: string; advancedConfig?: import("@/lib/auth/store").SystemChannelAdvancedConfig };

async function proxySystemMediaRequest(request: Request, channel: SystemMediaChannel, userId: string) {
    if (request.method !== "GET" && request.method !== "HEAD") return NextResponse.json({ error: "Media proxy only supports GET and HEAD" }, { status: 405 });
    const rawUrl = new URL(request.url).searchParams.get("url") || "";
    if (!(await authorizeGenerationMediaProxyRequest(request, { userId, channelId: channel.id, url: rawUrl }))) return NextResponse.json({ error: "媒体路径未获任务授权" }, { status: 403 });
    const claim = readGenerationMediaClaim(request, { userId, channelId: channel.id, url: rawUrl });
    const record = claim ? await getStoredGenerationTaskRecord(claim.taskType, claim.taskId) : null;
    const config = record?.payload.config as { logicalModel?: string; model?: string } | undefined;
    const mediaContext: MediaDiagnosticContext | undefined =
        claim && record && (record.surface === "canvas" || (!record.surface && record.payload.source === "canvas")) && claim.taskType !== "audio"
            ? { type: claim.taskType, taskId: claim.taskId, userId, surface: "canvas", channelId: channel.id, projectId: record.projectId, model: claim.upstreamModel }
            : undefined;
    const readId = request.headers.get("x-vozeb-media-read-id") || "";
    const mediaReadId = /^[a-f0-9-]{36}$/i.test(readId) ? readId : undefined;
    const currentSettings = await getAuthSettings();
    const http1Compatibility = config ? bindingUsesHttp1(currentSettings.logicalModels || [], config.logicalModel || config.model || "", channel.id, config.model || "") : false;
    const target = mediaTargetRequest(channel.baseUrl, channel.apiFormat, rawUrl, isGlobalAiOpcChannel(channel.advancedConfig));
    if (!target) return NextResponse.json({ error: "Invalid media url" }, { status: 400 });
    if (!(await isSafeOutboundUrl(target.url, { allowCredentials: false }))) return NextResponse.json({ error: "媒体地址不允许访问内网或保留地址" }, { status: 400 });
    const range = normalizeMediaProxyRange(request.headers.get("range"));
    if (range === "invalid") return NextResponse.json({ error: "Invalid media range" }, { status: 416 });
    const permit = acquireMediaConcurrency("proxy", `user:${userId}`);
    if (!permit) return NextResponse.json({ error: "媒体并发访问过多，请稍后重试" }, { status: 429, headers: { "Retry-After": "2" } });

    const headers = new Headers();
    if (target.includeAuth) {
        Object.entries(protocolAuthHeaders(channel.apiKey, channel.advancedConfig, isGlobalAiOpcChannel(channel.advancedConfig) ? "openai" : channel.apiFormat)).forEach(([key, value]) => headers.set(key, value));
    }

    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(SYSTEM_MEDIA_TIMEOUT_MS)]);
    try {
        const maxBytes = range ? MAX_MEDIA_PROXY_RANGE_BYTES : MAX_MEDIA_PROXY_BYTES;
        const media = await fetchSafeUpstreamMedia({
            method: request.method,
            range,
            maxBytes,
            timeoutMs: SYSTEM_MEDIA_TIMEOUT_MS,
            fetcher: (nextMethod, nextRange) => {
                const requestHeaders = new Headers(headers);
                if (nextRange) requestHeaders.set("range", nextRange);
                return fetchSystemMedia(target, nextMethod, requestHeaders, signal, http1Compatibility, mediaContext, mediaReadId);
            },
        });
        const response = new Response(media.body, {
            status: media.response.status,
            statusText: media.response.statusText,
            headers: mediaResponseHeaders(media.response.headers, media.mimeType),
        });
        if (request.method === "HEAD") {
            permit.release();
            return response;
        }
        return withMediaConcurrency(response, permit, request.signal);
    } catch (error) {
        permit.release();
        if (error instanceof UnsupportedMediaContentError || error instanceof MediaProxyResponseError) return NextResponse.json({ error: error.message }, { status: error.status });
        console.error("System media proxy request failed", error instanceof Error ? error.message : error);
        return NextResponse.json({ error: DEFAULT_CHANNEL_CONNECT_ERROR }, { status: 502 });
    }
}

async function fetchSystemMedia(target: { url: string; includeAuth: boolean }, method: "GET" | "HEAD", baseHeaders: Headers, signal: AbortSignal, http1Compatibility = false, context?: MediaDiagnosticContext, mediaReadId?: string) {
    let currentUrl = target.url;
    let includeAuth = target.includeAuth;
    for (let redirects = 0; redirects <= MAX_SYSTEM_MEDIA_REDIRECTS; redirects += 1) {
        if (!(await isSafeOutboundUrl(currentUrl, { allowCredentials: false }))) throw new Error("Unsafe media redirect");
        const headers = includeAuth ? new Headers(baseHeaders) : new Headers();
        const range = baseHeaders.get("range");
        if (range) headers.set("range", range);
        const parsed = new URL(currentUrl);
        const locationFields = { mediaReadId, urlHost: parsed.host, urlPathHash: createHash("sha256").update(parsed.pathname).digest("hex"), redirectCount: redirects, method };
        const started = Date.now();
        if (context) await persistMediaDiagnostic(context, { phase: "result_media_upstream_request", ...locationFields });
        let upstream: Response;
        try {
            upstream = await fetchSafeOutbound(currentUrl, { method, headers, cache: "no-store", redirect: "manual", signal }, { http1Compatibility });
        } catch (error) {
            if (context)
                await persistMediaDiagnostic(context, {
                    phase: "result_media_upstream_failed",
                    ...locationFields,
                    stage: "connect",
                    errorName: error instanceof Error ? error.name : "Error",
                    cause: error instanceof Error ? String((error.cause as { code?: string } | undefined)?.code || "") : undefined,
                    durationMs: Date.now() - started,
                });
            throw error;
        }
        if (context)
            await persistMediaDiagnostic(context, {
                phase: "result_media_upstream_response",
                ...locationFields,
                status: upstream.status,
                contentType: upstream.headers.get("content-type") || undefined,
                contentEncoding: upstream.headers.get("content-encoding") || undefined,
                contentLength: upstream.headers.has("content-length") ? Number(upstream.headers.get("content-length")) : undefined,
                durationMs: Date.now() - started,
            });
        if (!isRedirectStatus(upstream.status)) return context ? observeMediaResponseStream(upstream, (event) => persistMediaDiagnostic(context, { ...locationFields, ...event })) : upstream;
        const location = upstream.headers.get("location");
        await upstream.body?.cancel().catch(() => undefined);
        if (!location || redirects === MAX_SYSTEM_MEDIA_REDIRECTS) throw new Error("Too many media redirects");
        currentUrl = new URL(location, currentUrl).toString();
        includeAuth = false;
    }
    throw new Error("Media redirect failed");
}

function isMediaProxyPath(path: string[]) {
    return path[0] === "_media" || ((path[0] === "v1" || path[0] === "v1beta") && path[1] === "_media");
}

function isRedirectStatus(status: number) {
    return [301, 302, 303, 307, 308].includes(status);
}

function mediaTargetRequest(baseUrl: string, apiFormat: ApiCallFormat, value: string, globalAiOpc = false): { url: string; includeAuth: boolean } | null {
    const mediaUrl = value.trim();
    if (!mediaUrl) return null;
    let apiBase: URL;
    try {
        apiBase = new URL(normalizeApiBaseUrl(baseUrl, apiFormat, globalAiOpc));
    } catch {
        return null;
    }
    try {
        if (mediaUrl.startsWith("/")) return { url: new URL(mediaUrl, apiBase.origin).toString(), includeAuth: true };
        const absolute = new URL(mediaUrl);
        if (!["http:", "https:"].includes(absolute.protocol)) return null;
        return { url: absolute.toString(), includeAuth: absolute.origin === apiBase.origin };
    } catch {
        return { url: new URL(mediaUrl, directoryBaseUrl(apiBase)).toString(), includeAuth: true };
    }
}

function directoryBaseUrl(url: URL) {
    const next = new URL(url.toString());
    if (!next.pathname.endsWith("/")) next.pathname = next.pathname.replace(/\/[^/]*$/, "/");
    next.search = "";
    next.hash = "";
    return next.toString();
}

function mediaResponseHeaders(headers: Headers, mimeType: string) {
    const nextHeaders = new Headers();
    ["content-length", "content-range", "accept-ranges", "etag", "last-modified", "cache-control"].forEach((key) => {
        const value = headers.get(key);
        if (value) nextHeaders.set(key, value);
    });
    // fetch has already decoded content codings; the wire length is no longer the body length.
    if (headers.get("content-encoding") && headers.get("content-encoding") !== "identity") nextHeaders.delete("content-length");
    nextHeaders.set("content-type", mimeType);
    nextHeaders.set("cache-control", "private, max-age=600");
    nextHeaders.set("cross-origin-resource-policy", "same-site");
    nextHeaders.set("x-content-type-options", "nosniff");
    nextHeaders.set("x-robots-tag", "noindex, nofollow, noarchive");
    return nextHeaders;
}

const MODELBAY_JPEG_COMPRESSION = 85;

// ModelBay 上游在法国，跨境下载大 PNG 很慢；非透明图改为 JPEG 压缩输出，透明图保留 PNG。
function compressModelBayImageOutput<T extends BodyInit | undefined>(baseUrl: string, path: string[], body: T): T | ArrayBuffer {
    if (!body || !isModelBayHost(baseUrl)) return body;
    const cleanPath = path[0] === "v1" ? path.slice(1) : path;
    const routePath = `/${cleanPath.join("/")}`.toLowerCase();
    if (routePath !== "/images/generations" && routePath !== "/images/edits") return body;
    if (body instanceof FormData) {
        if (needsAlphaOutput(body.get("background"), body.get("prompt"))) return body;
        body.set("output_format", "jpeg");
        body.set("output_compression", String(MODELBAY_JPEG_COMPRESSION));
        return body;
    }
    if (!(body instanceof ArrayBuffer)) return body;
    let payload: unknown;
    try {
        payload = JSON.parse(new TextDecoder().decode(body));
    } catch {
        return body;
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return body;
    const record = payload as Record<string, unknown>;
    if (needsAlphaOutput(record.background, record.prompt)) return body;
    const encoded = new TextEncoder().encode(JSON.stringify({ ...record, output_format: "jpeg", output_compression: MODELBAY_JPEG_COMPRESSION }));
    return encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength);
}

// JSON 生成请求的透明/分层要求只写在提示词里，没有 background 字段；宁可误判保留 PNG。
function needsAlphaOutput(background: unknown, prompt: unknown) {
    if (background === "transparent") return true;
    return typeof prompt === "string" && /透明|alpha|transparent/i.test(prompt);
}

function isModelBayHost(baseUrl: string) {
    try {
        const host = new URL(baseUrl).hostname.toLowerCase();
        return host === "modelbay.io" || host.endsWith(".modelbay.io");
    } catch {
        return false;
    }
}

async function readProxyRequestBody(request: Request, isMultipart: boolean): Promise<ProxyRequestBody> {
    if (request.method === "GET" || request.method === "HEAD") return { bodyDigest: emptyBodyDigest() };
    const bytes = await readRequestBodyBytes(request, isMultipart ? MAX_PROXY_MULTIPART_BYTES : SYSTEM_PROXY_JSON_BODY_MAX_BYTES);
    if (!isMultipart) {
        const body = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
        return { body, pointsPayload: body, bodyDigest: digestBytes(bytes) };
    }

    const formData = await new Request(request.url, { method: request.method, headers: { "Content-Type": request.headers.get("content-type") || "" }, body: bytes }).formData();
    const cloned = await cloneFormData(formData);
    return { body: cloned.body, pointsPayload: formDataFields(formData), bodyDigest: cloned.bodyDigest };
}

function formDataFields(formData: FormData): Record<string, string> {
    const fields: Record<string, string> = {};
    for (const key of ["model", "n", "quality", "size", "resolution_name", "resolution", "vquality", "seconds", "duration"]) {
        const value = formData.get(key);
        if (typeof value === "string" && value.trim()) fields[key] = value.trim();
    }
    return fields;
}

async function cloneFormData(formData: FormData) {
    const next = new FormData();
    const digest = createHash("sha256");
    for (const [key, value] of formData.entries()) {
        if (typeof value === "string") {
            next.append(key, value);
            updateMultipartDigest(digest, ["field", key, value]);
            continue;
        }
        const bytes = new Uint8Array(await value.arrayBuffer());
        const type = value.type || "application/octet-stream";
        const name = value.name || "file";
        next.append(key, new Blob([bytes], { type }), name);
        updateMultipartDigest(digest, ["file", key, name, type, String(bytes.byteLength), digestBytes(bytes)]);
    }
    return { body: next, bodyDigest: digest.digest("hex") };
}

function updateMultipartDigest(digest: ReturnType<typeof createHash>, parts: string[]) {
    for (const part of parts)
        digest
            .update(String(Buffer.byteLength(part)))
            .update(":")
            .update(part)
            .update("\0");
}

function digestBytes(bytes: Uint8Array) {
    return createHash("sha256").update(bytes).digest("hex");
}

function emptyBodyDigest() {
    return digestBytes(new Uint8Array());
}

function classifyPointsRequest(method: string, apiFormat: ApiCallFormat, path: string[], contentType: string | null, body?: ArrayBuffer | Record<string, unknown>, multipliers?: GenerationPointMultipliers): PointsRequest | null {
    if (method.toUpperCase() !== "POST") return null;
    const cleanPath = path[0] === "v1" || path[0] === "v1beta" ? path.slice(1) : path;
    const routePath = `/${cleanPath.join("/")}`.toLowerCase();
    const payload = readRequestBody(contentType, body);
    const model = readRequestModel(payload) || readPathModel(cleanPath);
    if (!model) return null;

    if (routePath === "/images/generations" || routePath === "/images/edits") {
        return { model, amount: readRequestCount(payload) * imageQualityMultiplier(payload, multipliers), usageKind: "image" };
    }
    if (routePath === "/audio/speech") return audioPointsRequest(model, payload);
    if (routePath === "/videos" || routePath === "/video/generations" || routePath === "/videos/generations" || routePath === "/videos/videos" || routePath === "/contents/generations/tasks") {
        return { model, amount: videoParameterMultiplier(payload, multipliers), usageKind: "video" };
    }
    if (apiFormat === "gemini" && /^\/models\/[^/]+:predictlongrunning$/i.test(routePath)) {
        return { model, amount: videoParameterMultiplier(payload, multipliers), usageKind: "video" };
    }
    if (routePath === "/responses") {
        const isImage = hasResponsesImageGenerationTool(payload);
        return { model, amount: isImage ? imageQualityMultiplier(payload, multipliers) : 1, usageKind: isImage ? "image" : "text" };
    }
    if (routePath === "/chat/completions") return { model, amount: 1, usageKind: "text" };
    if (apiFormat === "gemini" && routePath.includes(":streamgeneratecontent")) return { model, amount: 1, usageKind: "text" };
    if (apiFormat === "gemini" && routePath.includes(":generatecontent")) {
        const isImage = hasGeminiImageResponseModality(payload);
        return { model, amount: isImage ? imageQualityMultiplier(payload, multipliers) : 1, usageKind: isImage ? "image" : "text" };
    }

    return null;
}

function classifyConfiguredPointsRequest(
    method: string,
    path: string[],
    contentType: string | null,
    body: ArrayBuffer | Record<string, unknown> | undefined,
    channelId: string,
    createPaths: Array<string | undefined>,
    modelHint: string,
    logicalModels: Awaited<ReturnType<typeof getAuthSettings>>["logicalModels"],
    multipliers?: GenerationPointMultipliers,
): PointsRequest | null {
    if (method.toUpperCase() !== "POST") return null;
    const cleanPath = normalizedConfiguredProxyPath(`/${path.join("/")}`);
    if (!createPaths.some((createPath) => createPath && cleanPath === normalizedConfiguredProxyPath(createPath))) return null;
    const payload = readRequestBody(contentType, body);
    const model = readRequestModel(payload) || modelHint;
    if (!model) return null;
    const capability = logicalModels.find((logical) => logical.enabled && logical.bindings.some((binding) => binding.enabled && binding.channelId === channelId && sameModel(binding.upstreamModel, model)))?.capability;
    if (capability === "image") return { model, amount: readRequestCount(payload) * imageQualityMultiplier(payload, multipliers), usageKind: "image" };
    if (capability === "video") return { model, amount: videoParameterMultiplier(payload, multipliers), usageKind: "video" };
    if (capability === "audio") return audioPointsRequest(model, payload);
    return capability === "text" ? { model, amount: 1, usageKind: "text" } : null;
}

function normalizedConfiguredProxyPath(value: string) {
    return `/${value
        .trim()
        .replace(/^\/+/, "")
        .replace(/^(?:v1|v1beta)\//i, "")
        .replace(/\/+$/, "")}`.toLowerCase();
}

function sameModel(left: string, right: string) {
    return (
        left
            .trim()
            .replace(/^models\//i, "")
            .toLowerCase() ===
        right
            .trim()
            .replace(/^models\//i, "")
            .toLowerCase()
    );
}

function readRequestModel(payload: Record<string, unknown>) {
    if (typeof payload.model === "string") return payload.model.trim();
    const overrideSettings = payload.override_settings;
    return overrideSettings && typeof overrideSettings === "object" && !Array.isArray(overrideSettings) && typeof (overrideSettings as Record<string, unknown>).sd_model_checkpoint === "string"
        ? String((overrideSettings as Record<string, unknown>).sd_model_checkpoint).trim()
        : "";
}

function readRequestTaskId(payload: Record<string, unknown>) {
    for (const key of ["task_id", "taskId", "id", "job_id", "jobId", "video_id", "videoId", "request_id", "requestId"]) {
        if (typeof payload[key] === "string" && payload[key].trim()) return payload[key].trim().slice(0, 500);
    }
    return "";
}

function readPathModel(path: string[]) {
    const modelIndex = path.findIndex((item) => item === "models");
    if (modelIndex < 0) return "";
    return decodeURIComponent(path[modelIndex + 1] || "")
        .split(":")[0]
        .replace(/^models\//, "")
        .trim();
}

function nestedInput(payload: Record<string, unknown>) {
    return payload.input && typeof payload.input === "object" && !Array.isArray(payload.input) ? (payload.input as Record<string, unknown>) : {};
}

function readRequestCount(payload: Record<string, unknown>) {
    const count = Math.floor(Number(payload.n ?? nestedInput(payload).number_of_images) || 1);
    return Math.max(1, Math.min(1000, count));
}

// 画质倍率 × 清晰度倍率。清晰度按实际发给上游的像素/档位计：size（WxH 或 1K/2K/4K）、
// resolution、Gemini imageConfig.imageSize；都没有时记 auto。
function imageQualityMultiplier(payload: Record<string, unknown>, multipliers?: GenerationPointMultipliers) {
    const quality = multiplierValue(multipliers?.imageQuality, normalizeImageQualityKey(payload.quality ?? nestedInput(payload).quality));
    return quality * multiplierValue(multipliers?.imageResolution, readImageResolutionKey(payload));
}

function readImageResolutionKey(payload: Record<string, unknown>) {
    const generationConfig = payload.generationConfig && typeof payload.generationConfig === "object" && !Array.isArray(payload.generationConfig) ? (payload.generationConfig as Record<string, unknown>) : {};
    const imageConfig = generationConfig.imageConfig && typeof generationConfig.imageConfig === "object" && !Array.isArray(generationConfig.imageConfig) ? (generationConfig.imageConfig as Record<string, unknown>) : {};
    const input = nestedInput(payload);
    for (const value of [payload.size, payload.resolution, input.size, input.resolution, imageConfig.imageSize]) {
        const resolution = imageResolutionFromRequestValue(value);
        if (resolution) return resolution;
    }
    return "auto";
}

function wcapisVideoBillingPayload(payload: Record<string, unknown>) {
    const metadata = payload.metadata;
    if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return payload;
    return { ...payload, resolution: (metadata as Record<string, unknown>).resolution };
}

function videoBillingParams(payload: Record<string, unknown>) {
    const parameters = payload.parameters && typeof payload.parameters === "object" && !Array.isArray(payload.parameters) ? (payload.parameters as Record<string, unknown>) : {};
    return {
        resolution: payload.resolution_name || payload.resolution || payload.quality || payload.vquality || parameters.resolution || parameters.quality || parameters.resolution_name,
        seconds: payload.duration || payload.seconds || parameters.durationSeconds || parameters.duration || parameters.seconds,
    };
}

function videoParameterMultiplier(payload: Record<string, unknown>, multipliers?: GenerationPointMultipliers) {
    const { resolution, seconds } = videoBillingParams(payload);
    return multiplierValue(multipliers?.videoQuality, normalizeVideoQualityKey(resolution)) * multiplierValue(multipliers?.videoSeconds, normalizeVideoSecondsKey(seconds));
}

function closedModelRequestPoints(model: string, kind: PointUsageKind, payload: Record<string, unknown>, multipliers?: GenerationPointMultipliers) {
    if (kind === "image") return closedImagePoints(model, readImageResolutionKey(payload), payload.quality ?? nestedInput(payload).quality, readRequestCount(payload));
    if (kind === "video") {
        const { resolution, seconds } = videoBillingParams(payload);
        return closedVideoPoints(model, resolution, seconds, multipliers?.videoSeconds?.["-1"]);
    }
    return undefined;
}

function multiplierValue(values: Record<string, number> | undefined, key: string) {
    const value = values?.[key];
    return Number.isFinite(Number(value)) ? Math.max(0, Number(value)) : 1;
}

function normalizeImageQualityKey(value: unknown) {
    const key = String(value || "auto")
        .trim()
        .toLowerCase();
    if (key === "hd") return "high";
    if (key === "standard") return "medium";
    return key || "auto";
}

function normalizeVideoQualityKey(value: unknown) {
    const key = String(value || "720")
        .trim()
        .toLowerCase();
    if (key === "low") return "480";
    if (key === "auto" || key === "medium" || key === "high") return "720";
    return key.replace(/p$/, "") || "720";
}

function normalizeVideoSecondsKey(value: unknown) {
    const seconds = Number(value);
    if (!Number.isFinite(seconds)) return "5";
    return String(Math.max(-1, Math.floor(seconds)));
}

function hasGeminiImageResponseModality(payload: Record<string, unknown>) {
    const generationConfig = payload.generationConfig && typeof payload.generationConfig === "object" && !Array.isArray(payload.generationConfig) ? (payload.generationConfig as Record<string, unknown>) : {};
    const modalityValues = [generationConfig.responseModalities, generationConfig.response_modalities, payload.responseModalities, payload.response_modalities];
    return modalityValues.some((value) => Array.isArray(value) && value.some((item) => String(item).toLowerCase() === "image"));
}

function hasResponsesImageGenerationTool(payload: Record<string, unknown>) {
    const tools = payload.tools;
    return Array.isArray(tools) && tools.some((tool) => Boolean(tool && typeof tool === "object" && String((tool as Record<string, unknown>).type || "").toLowerCase() === "image_generation"));
}

function readRequestBody(contentType: string | null, body?: ArrayBuffer | Record<string, unknown>): Record<string, unknown> {
    if (!body) return {};
    if (!(body instanceof ArrayBuffer)) return body;
    const text = new TextDecoder().decode(body);
    if (!contentType?.toLowerCase().includes("application/json")) return readMultipartFields(text);
    try {
        return JSON.parse(text) as Record<string, unknown>;
    } catch {
        return {};
    }
}

function readMultipartFields(text: string): Record<string, string> {
    const fields: Record<string, string> = {};
    for (const key of ["model", "n", "quality", "size", "resolution_name", "resolution", "vquality", "seconds", "duration"]) {
        const match = text.match(new RegExp(`name="${key}"\\r?\\n\\r?\\n([^\\r\\n]+)`));
        if (match?.[1]) fields[key] = match[1].trim();
    }
    return fields;
}

function targetUrl(baseUrl: string, apiFormat: "openai" | "gemini", path: string[], search: string, globalAiOpc = false, protocol?: import("@/lib/auth/store").SystemChannelProtocol) {
    // Seedance providers document `/contents/generations/tasks` from the
    // configured base URL. Do not auto-prefix `/v1` as if this were an OpenAI
    // endpoint; a number of New API relays reject `/v1/contents/...` outright.
    const usesLiteralPath =
        protocol === "seedance" ||
        protocol === "modelbay-seedance" ||
        protocol === "tuzi-seedance" ||
        protocol === "mohui-seedance" ||
        protocol === "wcapis-gpt-image" ||
        protocol === "wcapis-nano-image" ||
        protocol === "wcapis-seedance" ||
        protocol === "modelbay-image-task" ||
        protocol === "tuzi-image-task" ||
        protocol === "tuzi-midjourney" ||
        protocol === "tuzi-suno" ||
        protocol === "qwen-tts" ||
        protocol === "volcengine-video" ||
        protocol === "seedance-special" ||
        protocol === "agnes" ||
        protocol === "stable-diffusion" ||
        protocol === "yumeng" ||
        protocol === "runninghub" ||
        protocol === "custom";
    const cleanPath = !usesLiteralPath && (path[0] === "v1" || path[0] === "v1beta") ? path.slice(1) : path;
    const resolvedBaseUrl = protocol === "yumeng" ? normalizeYumengModelCenterBaseUrl(baseUrl) : baseUrl;
    if (isAgnesApiBaseUrl(resolvedBaseUrl) && cleanPath[0]?.toLowerCase() === "agnesapi") {
        const origin = new URL(resolvedBaseUrl).origin;
        return `${origin}/${cleanPath.map((segment) => encodeTargetPathSegment(segment, apiFormat)).join("/")}${search}`;
    }
    if (usesLiteralPath) return literalTargetUrl(resolvedBaseUrl, cleanPath, search, apiFormat);
    return `${normalizeApiBaseUrl(resolvedBaseUrl, apiFormat, globalAiOpc)}/${cleanPath.map((segment) => encodeTargetPathSegment(segment, apiFormat)).join("/")}${search}`;
}

function literalTargetUrl(baseUrl: string, path: string[], search: string, apiFormat: "openai" | "gemini") {
    const normalizedBase = baseUrl.trim().replace(/\/+$/, "");
    const baseSegments = new URL(normalizedBase).pathname.split("/").filter(Boolean).map(safeDecodeURIComponent);
    const pathSegments = path.map(safeDecodeURIComponent);
    let overlap = Math.min(baseSegments.length, pathSegments.length);
    while (overlap > 0 && baseSegments.slice(-overlap).some((segment, index) => segment !== pathSegments[index])) overlap -= 1;
    const suffix = path
        .slice(overlap)
        .map((segment) => encodeTargetPathSegment(segment, apiFormat))
        .join("/");
    return `${normalizedBase}${suffix ? `/${suffix}` : ""}${search}`;
}

function encodeTargetPathSegment(segment: string, apiFormat: "openai" | "gemini") {
    const decoded = safeDecodeURIComponent(segment);
    const encoded = encodeURIComponent(decoded);
    return apiFormat === "gemini" ? encoded.replace(/%3A/gi, ":") : encoded;
}

function safeDecodeURIComponent(value: string) {
    try {
        return decodeURIComponent(value);
    } catch {
        return value;
    }
}

function normalizeApiBaseUrl(baseUrl: string, apiFormat: "openai" | "gemini", globalAiOpc = false) {
    const normalized = baseUrl.trim().replace(/\/+$/, "");
    const lower = normalized.toLowerCase();
    if (lower.endsWith("/v1") || lower.endsWith("/v1beta") || lower.endsWith("/api/v3") || lower.endsWith("/api/plan/v3")) return normalized;
    if (apiFormat === "gemini" && !globalAiOpc) return `${normalized}/v1beta`;
    return `${normalized}/v1`;
}

function responseHeaders(headers: Headers, chargeResult?: Awaited<ReturnType<typeof chargeGeneration>> | null, refundedPointsRemaining?: number | null, upstreamUrl?: string) {
    const nextHeaders = new Headers();
    const passthrough = ["content-type", "cache-control", "content-disposition"];
    passthrough.forEach((key) => {
        const value = headers.get(key);
        if (value) nextHeaders.set(key, value);
    });
    if (upstreamUrl) nextHeaders.set("x-vozeb-pro-upstream-url", upstreamUrl);
    // 透传中转回显的请求 ID（转存为 x-vozeb-pro-* 命名，不向客户端暴露中转品牌头名）。
    // 同步生图响应体无 task ID 时，下游凭此 ID 事后按 request_id 向中转查回已生成结果，
    // 避免"上游已扣费、本地却丢结果并永久冻结"。
    const upstreamRequestId = headers.get("x-oneapi-request-id") || headers.get("x-request-id");
    if (upstreamRequestId) nextHeaders.set("x-vozeb-pro-upstream-request-id", upstreamRequestId);
    const upstreamOriginRequestId = headers.get("x-upstream-request-id");
    if (upstreamOriginRequestId) nextHeaders.set("x-vozeb-pro-upstream-origin-request-id", upstreamOriginRequestId);
    if (chargeResult) {
        nextHeaders.set("x-vozeb-pro-points-cost", String(chargeResult.cost));
        nextHeaders.set("x-vozeb-pro-billing-receipt-id", chargeResult.receiptId);
        if (typeof chargeResult.personalPointsRemaining === "number") nextHeaders.set("x-vozeb-pro-points-remaining", String(chargeResult.personalPointsRemaining));
    } else if (typeof refundedPointsRemaining === "number") {
        nextHeaders.set("x-vozeb-pro-points-remaining", String(refundedPointsRemaining));
    }
    return nextHeaders;
}
