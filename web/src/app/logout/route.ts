import { NextResponse } from "next/server";

import { clearCurrentSession, clearSessionCookie, getCurrentUser } from "@/lib/auth/session";
import { auditActorFromRequest, safeRecordAuditLog } from "@/lib/server/audit-log-store";
import { notifyOacLogout } from "@/lib/server/oac-logout";
import { absoluteSiteUrl } from "@/lib/server/site-metadata";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * 浏览器整页导航的登出入口，供 oac 退出登录后跳转。
 *
 * oac 的登出请求走 XHR，跨域 302 会被 CORS 拦掉，浏览器也不会把 voz 的会话
 * Cookie 带过去；所以由 oac 前端把顶层导航指到这里，再由 voz 自己清会话。
 * 清完回首页——用户是从 voz 侧栏点进 oac 的，退出后回到 voz 更符合预期。
 */
export async function GET(request: Request) {
    const currentUser = await getCurrentUser();
    await clearCurrentSession();
    // 容器内 request.url 是 0.0.0.0:3000 这类内部地址，对外地址取站点配置。
    const response = NextResponse.redirect(absoluteSiteUrl("/"));
    clearSessionCookie(response, request);
    if (currentUser) {
        await safeRecordAuditLog({
            action: "auth.logout",
            actor: auditActorFromRequest(request, currentUser),
            target: { type: "user", id: currentUser.id, label: currentUser.username },
        });
        // 同一用户可能还有别的浏览器开着影策，一并作废。同浏览器场景下 oac
        // 已经登出过，这次调用是无害的空操作。
        await notifyOacLogout(currentUser.id);
    }
    return response;
}
