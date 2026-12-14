import { createHash, createPublicKey, createSign, createVerify, timingSafeEqual } from "node:crypto";

/**
 * 本文件是 voz 作为 OIDC Provider 的最小实现，只服务于 oac 单点登录。
 * 不引入第三方 JWT 库：项目既有的签名实现（reference-asset-access.ts）也直接用 node:crypto，
 * RSA 签名与 JWT 组装都是平台能力 + 规范定义的编码，没有自研密码学。
 */

const CLIENT_ID_DEFAULT = "open-ai-canvas";
const GROUP_DEFAULT = "oac-users";
const AUTHORIZATION_CODE_TTL_MS = 60_000;
const ID_TOKEN_TTL_SECONDS = 300;
const ACCESS_TOKEN_TTL_SECONDS = 300;

export type OidcSettings = {
    issuer: string;
    clientId: string;
    clientSecret: string;
    redirectUris: string[];
    group: string;
    privateKey: string;
};

export type OidcClaims = Record<string, unknown>;

function readEnv(name: string) {
    return process.env[name]?.trim() || "";
}

function readPrivateKeyPem() {
    const inline = readEnv("VOZEB_PRO_OIDC_PRIVATE_KEY");
    if (!inline) return "";
    // 环境变量里通常是单行 PEM，把字面量 \n 还原成真实换行
    return inline.includes("\\n") ? inline.replaceAll("\\n", "\n") : inline;
}

/** 读取并校验 OIDC 配置；未配置时返回 null，让调用方决定 404 还是报错。 */
export function oidcSettings(): OidcSettings | null {
    const issuer = readEnv("VOZEB_PRO_OIDC_ISSUER").replace(/\/+$/, "");
    const clientSecret = readEnv("VOZEB_PRO_OIDC_CLIENT_SECRET");
    const privateKey = readPrivateKeyPem();
    const redirectUris = readEnv("VOZEB_PRO_OIDC_REDIRECT_URIS")
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);
    if (!issuer || !clientSecret || !privateKey || !redirectUris.length) return null;
    return {
        issuer,
        clientId: readEnv("VOZEB_PRO_OIDC_CLIENT_ID") || CLIENT_ID_DEFAULT,
        clientSecret,
        redirectUris,
        group: readEnv("VOZEB_PRO_OIDC_GROUP") || GROUP_DEFAULT,
        privateKey,
    };
}

export function requireOidcSettings() {
    const settings = oidcSettings();
    if (!settings) throw new Error("OIDC 未配置：需要 VOZEB_PRO_OIDC_ISSUER / CLIENT_SECRET / REDIRECT_URIS / PRIVATE_KEY");
    return settings;
}

export function oidcAuthorizationCodeTtlMs() {
    return AUTHORIZATION_CODE_TTL_MS;
}

function publicJwk(settings: OidcSettings) {
    const jwk = createPublicKey(settings.privateKey).export({ format: "jwk" });
    if (!jwk.n || !jwk.e) throw new Error("OIDC 私钥无效：无法导出 RSA 公钥");
    // RFC 7638 JWK thumbprint：成员按字典序、无空白，作为 kid 保证稳定可复现
    const thumbprint = createHash("sha256")
        .update(JSON.stringify({ e: jwk.e, kty: "RSA", n: jwk.n }))
        .digest("base64url");
    return { kty: "RSA", n: jwk.n, e: jwk.e, kid: thumbprint, use: "sig", alg: "RS256" };
}

export function oidcKeyId(settings: OidcSettings) {
    return publicJwk(settings).kid;
}

export function oidcJwks(settings: OidcSettings) {
    return { keys: [publicJwk(settings)] };
}

function base64UrlJson(value: unknown) {
    return Buffer.from(JSON.stringify(value)).toString("base64url");
}

export function signOidcJwt(settings: OidcSettings, claims: OidcClaims) {
    const header = { alg: "RS256", typ: "JWT", kid: oidcKeyId(settings) };
    const signingInput = `${base64UrlJson(header)}.${base64UrlJson(claims)}`;
    const signature = createSign("RSA-SHA256").update(signingInput).sign(settings.privateKey);
    return `${signingInput}.${signature.toString("base64url")}`;
}

/** 校验本系统签发的 JWT（userinfo 用），失败返回 null。 */
export function verifyOidcJwt(settings: OidcSettings, token: string): OidcClaims | null {
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const [headerPart, payloadPart, signaturePart] = parts;
    const valid = createVerify("RSA-SHA256").update(`${headerPart}.${payloadPart}`).verify(createPublicKey(settings.privateKey), Buffer.from(signaturePart, "base64url"));
    if (!valid) return null;
    try {
        const claims = JSON.parse(Buffer.from(payloadPart, "base64url").toString("utf8")) as OidcClaims;
        const exp = typeof claims.exp === "number" ? claims.exp : 0;
        if (!exp || exp * 1000 <= Date.now()) return null;
        if (claims.iss !== settings.issuer) return null;
        return claims;
    } catch {
        return null;
    }
}

export function issueIdToken(settings: OidcSettings, input: { userId: string; nonce: string; claims: Omit<OidcClaims, "iss" | "sub" | "aud" | "exp" | "iat" | "nonce" | "azp"> }) {
    const now = Math.floor(Date.now() / 1000);
    return signOidcJwt(settings, {
        iss: settings.issuer,
        sub: input.userId,
        aud: settings.clientId,
        azp: settings.clientId,
        exp: now + ID_TOKEN_TTL_SECONDS,
        iat: now,
        nonce: input.nonce,
        ...input.claims,
    });
}

export function issueAccessToken(settings: OidcSettings, input: { userId: string; scope: string }) {
    const now = Math.floor(Date.now() / 1000);
    return signOidcJwt(settings, {
        iss: settings.issuer,
        sub: input.userId,
        aud: settings.clientId,
        exp: now + ACCESS_TOKEN_TTL_SECONDS,
        iat: now,
        scope: input.scope,
        typ: "access",
    });
}

/** OIDC 端点都在 /api/oidc/* 下，由 next.config 把 /.well-known/* 重写到这里。 */
export function oidcEndpointUrls(settings: OidcSettings) {
    const base = settings.issuer;
    return {
        issuer: base,
        authorization_endpoint: `${base}/api/oidc/authorize`,
        token_endpoint: `${base}/api/oidc/token`,
        userinfo_endpoint: `${base}/api/oidc/userinfo`,
        jwks_uri: `${base}/.well-known/jwks.json`,
    };
}

/** 常数时间比较，避免按字节提前返回。 */
export function safeEqual(a: string, b: string) {
    const left = Buffer.from(a);
    const right = Buffer.from(b);
    return left.length === right.length && timingSafeEqual(left, right);
}

export function verifyPkce(codeChallenge: string, codeVerifier: string) {
    if (!codeChallenge || !codeVerifier) return false;
    return safeEqual(codeChallenge, createHash("sha256").update(codeVerifier).digest("base64url"));
}
