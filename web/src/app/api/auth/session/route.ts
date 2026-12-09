import { NextResponse } from "next/server";

import { canvasVideo1080pAccount } from "@/lib/canvas-ui-features";
import { DEFAULT_SITE_SETTINGS, getAuthSettings } from "@/lib/auth/store";
import { getCurrentUser, serializeCurrentUser, serializePublicIdentitySettings } from "@/lib/auth/session";
import { getInstallStatus } from "@/lib/server/install-status";
import { oacCanvasEntryHref } from "@/lib/server/oac-entry";

export const runtime = "nodejs";

export async function GET() {
    // oac（无限画布 3.0）入口是公开地址，登录前后都要下发，侧栏才能稳定显示
    const oacCanvasHref = oacCanvasEntryHref();
    const oacPayload = oacCanvasHref ? { oacCanvasHref } : {};
    let user = null;
    try {
        user = await getCurrentUser();
    } catch {
        user = null;
    }

    if (user) {
        try {
            const settings = await getAuthSettings();
            // A1: 登录分支也只下发身份侧。目录侧走可缓存的 GET /api/model-catalog，
            // 前端 use-public-session-store 并行取两个接口后浅合并，所以
            // use-config-store 看到的 settings 视图不变。
            // 这是本轮瘦身的主要收益来源：压测里 437KB 几乎全是目录侧，而
            // points.ts 在每次生成后都会重拉一次本接口。见实施文档步骤 5。
            const grantedAccount = canvasVideo1080pAccount(settings.featureModules || {});
            const canvasVideo1080p = grantedAccount !== "" && user.accountId === grantedAccount;
            return NextResponse.json(
                {
                    user: serializeCurrentUser(user),
                    settings: serializePublicIdentitySettings(settings),
                    ...(canvasVideo1080p ? { canvasVideo1080p: true } : {}),
                    ...oacPayload,
                    install: { ready: true, firstAdminRequired: false, database: { healthy: true, schemaReady: true } },
                },
                { headers: { "Cache-Control": "private, no-store" } },
            );
        } catch {
            user = null;
        }
    }

    const install = await getInstallStatus();
    if (!install.database.healthy || !install.database.schemaReady) {
        return NextResponse.json({ user: null, settings: { site: DEFAULT_SITE_SETTINGS }, install, ...oacPayload });
    }

    const settings = await getAuthSettings();
    // A1-b: 未登录只下发身份侧最小配置，不再把 logicalModels/systemChannels 等
    // 重配置暴露给匿名请求（既是攻击面收敛，也省带宽）。匿名用户无法发起生成，
    // 不需要模型目录。见实施文档步骤 3。
    return NextResponse.json({
        user: null,
        settings: serializePublicIdentitySettings(settings),
        install,
        ...oacPayload,
    });
}
