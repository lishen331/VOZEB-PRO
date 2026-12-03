import { cookies } from "next/headers";
import type { NextResponse } from "next/server";

import { deleteSession, getPublicUsersByIds, getUserBySession, sessionMaxAgeSeconds, type AuthSettings, type PublicUser } from "./store";
import { authorizedWorkerUserId } from "@/lib/server/maintenance-auth";
import { adminDutiesFromMenuPermissions } from "@/components/admin/admin-sections";
import { getPlatformAdminMenuPermissions } from "@/lib/server/platform-admin-menu-service";
import { getTrustedProxyHops } from "@/lib/server/trusted-proxy";
import { publicCanvasFeatureModules } from "@/lib/canvas-ui-features";
import { parseSessionCookie } from "./store-normalizers";
import { channelEnabledForSurface, resolveExplicitReferenceCapabilities } from "@/lib/model-routing-config";

const SESSION_COOKIE_NAME = "vozeb_pro_session";

type CurrentUser = PublicUser;

async function getSessionCookieValue() {
    const cookieStore = await cookies();
    return cookieStore.get(SESSION_COOKIE_NAME)?.value;
}

export async function getCurrentUser(request?: Request) {
    const sessionUser = await getUserBySession(await getSessionCookieValue());
    if (sessionUser) return hydrateCurrentUser(sessionUser);
    if (!request) return null;
    const workerUserId = authorizedWorkerUserId(request);
    if (!workerUserId) return null;
    const workerUser = (await getPublicUsersByIds([workerUserId]))[0];
    return workerUser?.status === "active" ? hydrateCurrentUser(workerUser) : null;
}

async function hydrateCurrentUser(user: CurrentUser): Promise<CurrentUser> {
    if (user.role !== "admin") return user;
    const adminMenuPermissions = await getPlatformAdminMenuPermissions(user.id, user.adminMenuPermissions?.length ? user.adminMenuPermissions : user.adminPermissions);
    return {
        ...user,
        adminPermissions: adminDutiesFromMenuPermissions(adminMenuPermissions),
        adminMenuPermissions,
    };
}

export async function clearCurrentSession() {
    await deleteSession(await getSessionCookieValue());
}

export async function getCurrentSessionId() {
    return parseSessionCookie(await getSessionCookieValue())?.id;
}

export function setSessionCookie(response: NextResponse, value: string, request?: Request) {
    response.cookies.set(SESSION_COOKIE_NAME, value, {
        httpOnly: true,
        sameSite: "lax",
        secure: shouldUseSecureSessionCookie(request),
        maxAge: sessionMaxAgeSeconds(),
        path: "/",
    });
}

export function clearSessionCookie(response: NextResponse, request?: Request) {
    const secure = shouldUseSecureSessionCookie(request);
    response.cookies.set(SESSION_COOKIE_NAME, "", {
        httpOnly: true,
        sameSite: "lax",
        secure,
        maxAge: 0,
        path: "/",
    });
}

function shouldUseSecureSessionCookie(request?: Request) {
    const override = process.env.VOZEB_PRO_COOKIE_SECURE?.trim().toLowerCase();
    if (["1", "true", "yes", "on"].includes(override || "")) return true;
    if (["0", "false", "no", "off"].includes(override || "")) return false;

    if (getTrustedProxyHops() > 0) {
        const forwardedProto = request?.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
        if (forwardedProto) return forwardedProto === "https";

        const forwarded = request?.headers.get("forwarded") || "";
        const forwardedProtoMatch = forwarded.match(/(?:^|;|,)\s*proto=([^;,]+)/i);
        if (forwardedProtoMatch?.[1]) return forwardedProtoMatch[1].replace(/^"|"$/g, "").toLowerCase() === "https";
    }

    if (request?.url) {
        try {
            return new URL(request.url).protocol === "https:";
        } catch {
            return false;
        }
    }

    return false;
}

export function serializeCurrentUser(user: CurrentUser) {
    return {
        id: user.id,
        accountId: user.accountId,
        username: user.username,
        email: user.email,
        displayName: user.displayName,
        bio: user.bio,
        avatarUrl: user.avatarUrl,
        role: user.role,
        adminPermissions: [...user.adminPermissions],
        adminMenuPermissions: user.adminMenuPermissions ? [...user.adminMenuPermissions] : undefined,
        status: user.status,
        planId: user.planId,
        planName: user.planName,
        hasActivePlan: user.hasActivePlan,
        pointsBalance: user.pointsBalance,
        permanentPointsBalance: user.permanentPointsBalance,
        dailyPointsBalance: user.dailyPointsBalance,
        dailyPointsExpiresAt: user.dailyPointsExpiresAt,
        mfaEnabled: user.mfaEnabled,
        createdAt: user.createdAt,
        updatedAt: user.updatedAt,
        lastLoginAt: user.lastLoginAt,
    };
}

// A1/A1-b: 身份侧的最小引导配置——首屏侧栏可见项、落地路由 resolveLandingSlug
// 都依赖 featureModules，站点品牌依赖 site。这部分小、且未登录也可安全下发。
// 重配置（logicalModels/systemChannels 等）走 serializePublicSettings，仅登录用户
// 与目录接口才下发。见 docs/plans/2026-09-20-capacity-phase1-fix-implementation.zh-CN.md 步骤 3/5。
export function serializePublicIdentitySettings(settings: AuthSettings) {
    return {
        site: {
            title: settings.site.title,
            logoUrl: settings.site.logoUrl,
            iconUrl: settings.site.iconUrl,
            seoDescription: settings.site.seoDescription,
            footerCopyright: settings.site.footerCopyright,
            termsUrl: settings.site.termsUrl,
            termsVersion: settings.site.termsVersion,
            privacyUrl: settings.site.privacyUrl,
            privacyVersion: settings.site.privacyVersion,
            loginPage: { ...settings.site.loginPage },
            friendLinks: settings.site.friendLinks.map((item) => ({ id: item.id, label: item.label, url: item.url, enabled: item.enabled })),
            socials: Object.fromEntries(Object.entries(settings.site.socials).map(([key, item]) => [key, { enabled: item.enabled, label: item.label, url: item.url }])),
        },
        registrationEnabled: false,
        emailRegistrationEnabled: settings.emailRegistrationEnabled,
        featureModules: publicCanvasFeatureModules(settings.featureModules),
    };
}

// A1: 目录侧配置——对所有账号完全相同，只随管理员改后台配置而变，因此可缓存、
// 可共享，由 GET /api/model-catalog 单独下发。体积几乎全部来自 logicalModels 与
// systemChannels 两棵嵌套树。
//
// 不变量：本函数不接受任何用户 / 套餐 / 学校参数，输出必须与身份无关——共享缓存
// 以此为前提。将来若要用 EntitlementPlan.features 控制模型可见性，不能改这里，
// 否则缓存会静默串号（Cache-Control: private 只挡共享代理，挡不住教室共享机器上
// 切换账号）。model-catalog/route.test.ts 有常驻守卫测试钉死这条。
// 见 docs/plans/2026-09-20-capacity-phase1-fix-design.zh-CN.md 2.3。
export function serializeModelCatalogSettings(settings: AuthSettings) {
    return {
        practiceScriptSettings: { enabled: settings.practiceScriptSettings.enabled, defaultFormat: settings.practiceScriptSettings.defaultFormat },
        modelPointCosts: { ...settings.modelPointCosts },
        generationPointMultipliers: {
            imageQuality: { ...settings.generationPointMultipliers.imageQuality },
            imageResolution: { ...settings.generationPointMultipliers.imageResolution },
            videoQuality: { ...settings.generationPointMultipliers.videoQuality },
            videoSeconds: { ...settings.generationPointMultipliers.videoSeconds },
        },
        generationConcurrency: { ...settings.generationConcurrency },
        generationDefaults: {
            canvasImageCount: settings.generationDefaults.canvasImageCount,
            imageSize: settings.generationDefaults.imageSize,
            imageQuality: settings.generationDefaults.imageQuality,
            imageCount: settings.generationDefaults.imageCount,
            videoQuality: settings.generationDefaults.videoQuality,
            videoSeconds: settings.generationDefaults.videoSeconds,
            audioVoice: settings.generationDefaults.audioVoice,
            audioFormat: settings.generationDefaults.audioFormat,
        },
        defaultModels: { ...settings.defaultModels },
        logicalModels: settings.logicalModels
            .filter((model) => model.enabled)
            .map((model) => ({
                id: model.id,
                name: model.name,
                capability: model.capability,
                enabled: true,
                bindings: model.bindings
                    .filter((binding) => binding.enabled)
                    .map((binding) => {
                        const channel = settings.systemChannels.find((item) => item.id === binding.channelId);
                        // 参考素材能力按服务端路由同一套回退解析（绑定 → 全局预设 → 渠道模型配置 → 渠道），只下发结果，不下发渠道配置。
                        const resolved = channel ? resolveExplicitReferenceCapabilities(binding, model.capability, channel, binding.upstreamModel) : undefined;
                        const capabilityProfile = publicCapabilityProfile(binding.capabilityProfile, resolved);
                        return {
                            id: binding.id,
                            channelId: binding.channelId,
                            upstreamModel: binding.upstreamModel,
                            enabled: true,
                            priority: binding.priority,
                            ...(capabilityProfile ? { capabilityProfile } : {}),
                        };
                    }),
            })),
        systemChannels: settings.systemChannels
            .filter((channel) => channelEnabledForSurface(channel, "production"))
            .map((channel) => ({
                id: channel.id,
                name: channel.name,
                baseUrl: `/api/ai/system/${channel.id}`,
                apiKey: "system",
                apiFormat: channel.apiFormat,
                models: channel.models,
                enabled: channel.enabled,
                practiceEnabled: channel.practiceEnabled,
                hasApiKey: Boolean(channel.apiKey),
                purpose: channel.purpose || "shared",
            })),
    };
}

// 身份侧 + 目录侧的合体视图。前端 store 仍只认 settings 这一个视图（拆分对
// use-config-store.ts 透明），登录页与旧调用点也靠它保持行为不变。
export function serializePublicSettings(settings: AuthSettings) {
    return {
        ...serializePublicIdentitySettings(settings),
        ...serializeModelCatalogSettings(settings),
    };
}

function publicCapabilityProfile(profile: AuthSettings["logicalModels"][number]["bindings"][number]["capabilityProfile"], resolved?: ReturnType<typeof resolveExplicitReferenceCapabilities>) {
    if (!profile && !resolved) return undefined;
    const result = {
        aspectRatios: profile?.aspectRatios?.slice(),
        resolutions: profile?.resolutions?.slice(),
        durationSeconds: profile?.durationSeconds?.slice(),
        minDurationSeconds: profile?.minDurationSeconds,
        maxDurationSeconds: profile?.maxDurationSeconds,
        maxBatchSize: profile?.maxBatchSize,
        videoRatioMode: profile?.videoRatioMode,
        keyframeReferenceExclusive: profile?.keyframeReferenceExclusive,
        promptExpansionModes: profile?.promptExpansionModes?.slice(),
        supportsVoiceReference: profile?.supportsVoiceReference,
        supportsReferenceImage: resolved?.supportsReferenceImage,
        supportsReferenceVideo: resolved?.supportsReferenceVideo,
        supportsReferenceAudio: resolved?.supportsReferenceAudio,
        maxReferenceImages: resolved?.maxReferenceImages,
    };
    return Object.values(result).some((value) => value !== undefined && (!Array.isArray(value) || value.length)) ? result : undefined;
}
