import { NextResponse } from "next/server";

import { clearCurrentSession, clearSessionCookie, getCurrentUser } from "@/lib/auth/session";
import { auditActorFromRequest, safeRecordAuditLog } from "@/lib/server/audit-log-store";
import { notifyOacLogout } from "@/lib/server/oac-logout";

export const runtime = "nodejs";

export async function POST(request: Request) {
    const currentUser = await getCurrentUser();
    await clearCurrentSession();
    const response = NextResponse.json({ ok: true });
    clearSessionCookie(response, request);
    if (currentUser) {
        await safeRecordAuditLog({
            action: "auth.logout",
            actor: auditActorFromRequest(request, currentUser),
            target: { type: "user", id: currentUser.id, label: currentUser.username },
        });
        // 同步通知 oac 作废该用户的影策会话。内部已兜住所有异常：
        // oac 不可达或未配置时 voz 登出仍然成功。
        await notifyOacLogout(currentUser.id);
    }
    return response;
}
