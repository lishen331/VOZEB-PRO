import { NextResponse } from "next/server";

import { getPublicUsersByIds } from "@/lib/auth/store";
import { oidcSettings, verifyOidcJwt } from "@/lib/server/oidc";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** oac 当前不调用 userinfo（claims 全在 id_token 里），按规范补齐以便将来扩展。 */
export async function GET(request: Request) {
    const settings = oidcSettings();
    if (!settings) return NextResponse.json({ error: "server_error", error_description: "OIDC 未配置" }, { status: 404 });

    const authorization = request.headers.get("authorization") || "";
    if (!authorization.toLowerCase().startsWith("bearer ")) {
        return NextResponse.json({ error: "invalid_token", error_description: "缺少 Bearer 令牌" }, { status: 401 });
    }
    const claims = verifyOidcJwt(settings, authorization.slice(7).trim());
    const userId = typeof claims?.sub === "string" ? claims.sub : "";
    if (!userId) return NextResponse.json({ error: "invalid_token", error_description: "令牌无效或已过期" }, { status: 401 });

    const user = (await getPublicUsersByIds([userId]))[0];
    if (!user || user.status !== "active") return NextResponse.json({ error: "invalid_token", error_description: "账号不存在或已被禁用" }, { status: 401 });

    return NextResponse.json(
        {
            sub: user.id,
            preferred_username: user.username,
            name: user.displayName || user.username,
            ...(user.email ? { email: user.email, email_verified: true } : {}),
            groups: [settings.group],
        },
        { headers: { "Cache-Control": "no-store" } },
    );
}
