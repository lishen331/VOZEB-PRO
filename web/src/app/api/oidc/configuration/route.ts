import { NextResponse } from "next/server";

import { oidcEndpointUrls, oidcSettings } from "@/lib/server/oidc";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** OpenID Provider 发现文档。go-oidc 固定请求 `${issuer}/.well-known/openid-configuration`。 */
export async function GET() {
    const settings = oidcSettings();
    if (!settings) return NextResponse.json({ error: "server_error", error_description: "OIDC 未配置" }, { status: 404 });
    return NextResponse.json(
        {
            ...oidcEndpointUrls(settings),
            response_types_supported: ["code"],
            response_modes_supported: ["query"],
            grant_types_supported: ["authorization_code"],
            subject_types_supported: ["public"],
            id_token_signing_alg_values_supported: ["RS256"],
            scopes_supported: ["openid", "profile", "email"],
            token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post"],
            code_challenge_methods_supported: ["S256"],
            claims_supported: ["iss", "sub", "aud", "exp", "iat", "nonce", "azp", "preferred_username", "name", "email", "email_verified", "groups"],
        },
        { headers: { "Cache-Control": "public, max-age=300" } },
    );
}
