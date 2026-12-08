import { generateKeyPairSync } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ getCurrentUser: vi.fn(), createOidcAuthorizationCode: vi.fn() }));

vi.mock("@/lib/auth/session", () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock("@/lib/server/oidc-authorization-code-repository", () => ({ createOidcAuthorizationCode: mocks.createOidcAuthorizationCode }));

import { GET } from "./route";

const REDIRECT_URI = "https://canvas.example.com/api/auth/oidc/callback";
const PUBLIC_ORIGIN = "https://vozeb.example.com";

function authorizeRequest(query: Record<string, string>, headers: Record<string, string> = {}) {
    const url = new URL("http://0.0.0.0:3000/api/oidc/authorize");
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
    // 容器内 Next 看到的 host 就是内部绑定地址，公网域名只在转发头里
    return new Request(url, { headers: { host: "0.0.0.0:3000", "x-forwarded-host": "vozeb.example.com", "x-forwarded-proto": "https", ...headers } });
}

function validQuery(overrides: Record<string, string> = {}) {
    return {
        client_id: "open-ai-canvas",
        response_type: "code",
        redirect_uri: REDIRECT_URI,
        code_challenge_method: "S256",
        code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
        scope: "openid",
        state: "state-1",
        nonce: "nonce-1",
        ...overrides,
    };
}

describe("GET /api/oidc/authorize", () => {
    beforeEach(() => {
        const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
        vi.stubEnv("VOZEB_PRO_TRUSTED_PROXY_HOPS", "1");
        vi.stubEnv("VOZEB_PRO_OIDC_ISSUER", PUBLIC_ORIGIN);
        vi.stubEnv("VOZEB_PRO_OIDC_CLIENT_ID", "open-ai-canvas");
        vi.stubEnv("VOZEB_PRO_OIDC_CLIENT_SECRET", "test-secret");
        vi.stubEnv("VOZEB_PRO_OIDC_REDIRECT_URIS", REDIRECT_URI);
        vi.stubEnv("VOZEB_PRO_OIDC_PRIVATE_KEY", privateKey.export({ format: "pem", type: "pkcs8" }).toString());
        mocks.getCurrentUser.mockReset();
        mocks.createOidcAuthorizationCode.mockReset();
        mocks.createOidcAuthorizationCode.mockResolvedValue({ code: "issued-code" });
    });

    afterEach(() => {
        vi.unstubAllEnvs();
    });

    it("redirects an anonymous browser to the public login origin instead of the internal bind address", async () => {
        mocks.getCurrentUser.mockResolvedValue(null);

        const response = await GET(authorizeRequest(validQuery()));

        expect(response.status).toBe(302);
        const location = new URL(response.headers.get("location") || "");
        expect(location.origin).toBe(PUBLIC_ORIGIN);
        expect(location.pathname).toBe("/login");
        expect(location.searchParams.get("next")).toContain("/api/oidc/authorize");
    });

    it("rejects a redirect_uri outside the allowlist without redirecting to it", async () => {
        const response = await GET(authorizeRequest(validQuery({ redirect_uri: "https://evil.example.com/callback" })));

        expect(response.status).toBe(400);
        expect(response.headers.get("location")).toBeNull();
        expect(mocks.createOidcAuthorizationCode).not.toHaveBeenCalled();
    });

    it("issues an authorization code and returns it to the allowlisted redirect_uri", async () => {
        mocks.getCurrentUser.mockResolvedValue({ id: "user-1", status: "active" });

        const response = await GET(authorizeRequest(validQuery()));

        expect(response.status).toBe(302);
        const location = new URL(response.headers.get("location") || "");
        expect(`${location.origin}${location.pathname}`).toBe(REDIRECT_URI);
        expect(location.searchParams.get("code")).toBe("issued-code");
        expect(location.searchParams.get("state")).toBe("state-1");
    });

    it("requires PKCE S256", async () => {
        mocks.getCurrentUser.mockResolvedValue({ id: "user-1", status: "active" });

        const response = await GET(authorizeRequest(validQuery({ code_challenge_method: "plain" })));

        expect(response.status).toBe(302);
        const location = new URL(response.headers.get("location") || "");
        expect(location.searchParams.get("error")).toBe("invalid_request");
        expect(mocks.createOidcAuthorizationCode).not.toHaveBeenCalled();
    });

    it("denies a disabled account", async () => {
        mocks.getCurrentUser.mockResolvedValue({ id: "user-1", status: "disabled" });

        const response = await GET(authorizeRequest(validQuery()));

        const location = new URL(response.headers.get("location") || "");
        expect(location.searchParams.get("error")).toBe("access_denied");
        expect(mocks.createOidcAuthorizationCode).not.toHaveBeenCalled();
    });

    it("returns 404 when OIDC is not configured", async () => {
        vi.stubEnv("VOZEB_PRO_OIDC_CLIENT_SECRET", "");

        const response = await GET(authorizeRequest(validQuery()));

        expect(response.status).toBe(404);
    });
});
