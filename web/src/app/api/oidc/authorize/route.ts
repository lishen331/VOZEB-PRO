import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth/session";
import { loginHref } from "@/lib/login-navigation";
import { oidcSettings } from "@/lib/server/oidc";
import { createOidcAuthorizationCode } from "@/lib/server/oidc-authorization-code-repository";
import { resolvePublicRequestOrigin } from "@/lib/server/public-request-origin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * OIDC 授权端点。oac 的浏览器被 302 到这里时带着 oac 的会话 cookie 之外的
 * voz 会话 cookie；没有 voz 会话就先回登录页，登录后由 next 参数回到本端点。
 */
export async function GET(request: Request) {
    const settings = oidcSettings();
    if (!settings) return NextResponse.json({ error: "server_error", error_description: "OIDC 未配置" }, { status: 404 });

    const url = new URL(request.url);
    const clientId = url.searchParams.get("client_id") || "";
    const redirectUri = url.searchParams.get("redirect_uri") || "";
    const responseType = url.searchParams.get("response_type") || "";
    const state = url.searchParams.get("state") || "";
    const nonce = url.searchParams.get("nonce") || "";
    const codeChallenge = url.searchParams.get("code_challenge") || "";
    const codeChallengeMethod = url.searchParams.get("code_challenge_method") || "";

    // redirect_uri 必须先通过白名单，之后才允许把错误回跳到它，否则就是开放重定向
    if (!settings.redirectUris.includes(redirectUri)) {
        return NextResponse.json({ error: "invalid_request", error_description: "redirect_uri 不在白名单" }, { status: 400 });
    }

    const redirectBack = (params: Record<string, string>) => {
        const target = new URL(redirectUri);
        for (const [key, value] of Object.entries(params)) {
            if (value) target.searchParams.set(key, value);
        }
        return NextResponse.redirect(target.toString(), 302);
    };

    if (clientId !== settings.clientId) return redirectBack({ error: "unauthorized_client", state });
    if (responseType !== "code") return redirectBack({ error: "unsupported_response_type", state });
    if (codeChallengeMethod !== "S256" || !codeChallenge) return redirectBack({ error: "invalid_request", error_description: "必须使用 PKCE S256", state });

    const user = await getCurrentUser();
    if (!user) {
        // 容器内的 request.url 是内部绑定地址（0.0.0.0:3000），必须按转发头还原公网 origin
        const nextPath = `${url.pathname}${url.search}`;
        return NextResponse.redirect(new URL(loginHref(nextPath), resolvePublicRequestOrigin(request)).toString(), 302);
    }
    if (user.status !== "active") return redirectBack({ error: "access_denied", error_description: "账号已被禁用", state });

    const { code } = await createOidcAuthorizationCode({ userId: user.id, clientId, redirectUri, codeChallenge, nonce });
    return redirectBack({ code, state });
}
