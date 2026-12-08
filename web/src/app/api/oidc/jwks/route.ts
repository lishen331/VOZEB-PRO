import { NextResponse } from "next/server";

import { oidcJwks, oidcSettings } from "@/lib/server/oidc";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 公钥集合，oac 用它校验 id_token 的 RS256 签名。 */
export async function GET() {
    const settings = oidcSettings();
    if (!settings) return NextResponse.json({ error: "server_error", error_description: "OIDC 未配置" }, { status: 404 });
    return NextResponse.json(oidcJwks(settings), { headers: { "Cache-Control": "public, max-age=300" } });
}
