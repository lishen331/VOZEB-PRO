import { afterEach, describe, expect, it, vi } from "vitest";

import { notifyOacLogout, oacLogoutWebhookUrl } from "./oac-logout";

describe("oacLogoutWebhookUrl", () => {
    it("hides the webhook when the environment variable is missing or blank", () => {
        expect(oacLogoutWebhookUrl(undefined)).toBeNull();
        expect(oacLogoutWebhookUrl("")).toBeNull();
        expect(oacLogoutWebhookUrl("   ")).toBeNull();
    });

    it("derives the logout endpoint from the configured canvas url", () => {
        expect(oacLogoutWebhookUrl("https://www.test.gammablue-x.com/canvas")).toBe("https://www.test.gammablue-x.com/api/auth/sso/logout");
        expect(oacLogoutWebhookUrl("https://www.test.gammablue-x.com/canvas/")).toBe("https://www.test.gammablue-x.com/api/auth/sso/logout");
    });

    it("rejects values that are not absolute http(s) urls", () => {
        expect(oacLogoutWebhookUrl("/canvas")).toBeNull();
        expect(oacLogoutWebhookUrl("javascript:alert(1)")).toBeNull();
        expect(oacLogoutWebhookUrl("not a url")).toBeNull();
    });
});

describe("notifyOacLogout", () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it("skips the call when the url or secret is missing", async () => {
        const fetchMock = vi.fn();
        vi.stubGlobal("fetch", fetchMock);
        await expect(notifyOacLogout("voz-user-1", { url: null, secret: "s" })).resolves.toBe(false);
        await expect(notifyOacLogout("voz-user-1", { url: "https://oac.example/api/auth/sso/logout", secret: "" })).resolves.toBe(false);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("skips the call when the subject is blank", async () => {
        const fetchMock = vi.fn();
        vi.stubGlobal("fetch", fetchMock);
        await expect(notifyOacLogout("   ", { url: "https://oac.example/api/auth/sso/logout", secret: "s" })).resolves.toBe(false);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("posts the external user id with the shared secret header", async () => {
        const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ code: 0 }), { status: 200 }));
        vi.stubGlobal("fetch", fetchMock);

        await expect(notifyOacLogout("voz-user-1", { url: "https://oac.example/api/auth/sso/logout", secret: "shared-secret" })).resolves.toBe(true);

        const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect(url).toBe("https://oac.example/api/auth/sso/logout");
        expect(init.method).toBe("POST");
        expect((init.headers as Record<string, string>)["X-SSO-Logout-Secret"]).toBe("shared-secret");
        expect(JSON.parse(init.body as string)).toEqual({ sub: "voz-user-1" });
    });

    it("never throws when oac rejects or is unreachable", async () => {
        // 登出本身必须永远成功，oac 不可达只能记日志
        vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("nope", { status: 500 })));
        await expect(notifyOacLogout("voz-user-1", { url: "https://oac.example/api/auth/sso/logout", secret: "s" })).resolves.toBe(false);

        vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("boom")));
        await expect(notifyOacLogout("voz-user-1", { url: "https://oac.example/api/auth/sso/logout", secret: "s" })).resolves.toBe(false);
    });
});
