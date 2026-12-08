import { NextResponse } from "next/server";

import { getPublicUsersByIds } from "@/lib/auth/store";
import { issueAccessToken, issueIdToken, oidcSettings, safeEqual, verifyPkce } from "@/lib/server/oidc";
import { consumeOidcAuthorizationCode } from "@/lib/server/oidc-authorization-code-repository";
import { readRequestBodyText, RequestBodyTooLargeError } from "@/lib/server/request-body-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// RFC 6749 的令牌请求只有几个短表单字段，16KB 足够，同时避免无界读取。
const MAX_TOKEN_REQUEST_BYTES = 16 * 1024;

function oidcError(error: string, description: string, status = 400) {
    return NextResponse.json({ error, error_description: description }, { status, headers: { "Cache-Control": "no-store" } });
}

function decodeFormComponent(value: string) {
    try {
        return decodeURIComponent(value);
    } catch {
        return value;
    }
}

/** RFC 6749 客户端认证：client_secret_basic 与 client_secret_post 两种都接受。 */
function readClientCredentials(request: Request, form: URLSearchParams) {
    let clientId = form.get("client_id") ?? "";
    let clientSecret = form.get("client_secret") ?? "";
    const authorization = request.headers.get("authorization") || "";
    if (authorization.toLowerCase().startsWith("basic ")) {
        const decoded = Buffer.from(authorization.slice(6).trim(), "base64").toString("utf8");
        const separator = decoded.indexOf(":");
        if (separator >= 0) {
            clientId = decodeFormComponent(decoded.slice(0, separator));
            clientSecret = decodeFormComponent(decoded.slice(separator + 1));
        }
    }
    return { clientId, clientSecret };
}

export async function POST(request: Request) {
    const settings = oidcSettings();
    if (!settings) return oidcError("server_error", "OIDC 未配置", 404);

    let form: URLSearchParams;
    try {
        form = new URLSearchParams(await readRequestBodyText(request, MAX_TOKEN_REQUEST_BYTES));
    } catch (error) {
        if (error instanceof RequestBodyTooLargeError) return oidcError("invalid_request", "请求体过大", error.status);
        throw error;
    }
    const { clientId, clientSecret } = readClientCredentials(request, form);
    if (clientId !== settings.clientId || !safeEqual(clientSecret, settings.clientSecret)) {
        return oidcError("invalid_client", "客户端认证失败", 401);
    }
    if ((form.get("grant_type") ?? "") !== "authorization_code") {
        return oidcError("unsupported_grant_type", "只支持 authorization_code");
    }

    const code = form.get("code") ?? "";
    const redirectUri = form.get("redirect_uri") ?? "";
    const codeVerifier = form.get("code_verifier") ?? "";
    if (!code || !redirectUri || !codeVerifier) return oidcError("invalid_request", "缺少 code / redirect_uri / code_verifier");

    // 原子消费：并发重放只有一次能拿到记录
    const record = await consumeOidcAuthorizationCode(code);
    if (!record) return oidcError("invalid_grant", "授权码无效、已使用或已过期");
    if (record.clientId !== clientId) return oidcError("invalid_grant", "授权码与客户端不匹配");
    if (record.redirectUri !== redirectUri) return oidcError("invalid_grant", "redirect_uri 与授权时不一致");
    if (!verifyPkce(record.codeChallenge, codeVerifier)) return oidcError("invalid_grant", "PKCE 校验失败");

    const user = (await getPublicUsersByIds([record.userId]))[0];
    if (!user || user.status !== "active") return oidcError("invalid_grant", "账号不存在或已被禁用");

    const scope = (form.get("scope") ?? "") || "openid profile email";
    const idToken = issueIdToken(settings, {
        userId: user.id,
        nonce: record.nonce,
        claims: {
            preferred_username: user.username,
            name: user.displayName || user.username,
            // 没有邮箱时不发 email / email_verified，oac 会按“无邮箱”处理
            ...(user.email ? { email: user.email, email_verified: true } : {}),
            groups: [settings.group],
        },
    });
    const accessToken = issueAccessToken(settings, { userId: user.id, scope });

    return NextResponse.json({ access_token: accessToken, token_type: "Bearer", expires_in: 300, id_token: idToken, scope }, { headers: { "Cache-Control": "no-store", Pragma: "no-cache" } });
}
