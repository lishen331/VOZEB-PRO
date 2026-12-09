import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    clearCurrentSession: vi.fn(),
    clearSessionCookie: vi.fn(),
    getCurrentUser: vi.fn(),
    notifyOacLogout: vi.fn(),
    safeRecordAuditLog: vi.fn(),
}));

vi.mock("@/lib/auth/session", () => ({
    clearCurrentSession: mocks.clearCurrentSession,
    clearSessionCookie: mocks.clearSessionCookie,
    getCurrentUser: mocks.getCurrentUser,
}));
vi.mock("@/lib/server/oac-logout", () => ({
    notifyOacLogout: mocks.notifyOacLogout,
}));
vi.mock("@/lib/server/site-metadata", () => ({
    // 容器内 request.url 是内部地址，对外地址必须走站点配置。
    absoluteSiteUrl: (value: string) => new URL(value, "https://reddetail.gammablue-x.com").toString(),
}));
vi.mock("@/lib/server/audit-log-store", () => ({
    auditActorFromRequest: vi.fn(() => ({ type: "user", id: "voz-user-1" })),
    safeRecordAuditLog: mocks.safeRecordAuditLog,
}));

import { GET } from "./route";

// 模拟容器内部地址：对外跳转不能把它泄露给浏览器。
function request(url = "http://0.0.0.0:3000/logout") {
    return new Request(url, { method: "GET" });
}

describe("GET /logout", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.clearCurrentSession.mockResolvedValue(undefined);
        mocks.clearSessionCookie.mockResolvedValue(undefined);
        mocks.notifyOacLogout.mockResolvedValue(true);
        mocks.safeRecordAuditLog.mockResolvedValue(undefined);
    });

    afterEach(() => {
        vi.clearAllMocks();
    });

    it("clears the voz session and returns to the homepage", async () => {
        mocks.getCurrentUser.mockResolvedValue({ id: "voz-user-1", username: "creator" });

        const response = await GET(request());

        expect(mocks.clearCurrentSession).toHaveBeenCalledOnce();
        expect(mocks.clearSessionCookie).toHaveBeenCalledOnce();
        // 用户是从 voz 侧栏点进 oac 的，退出后回 voz 首页而不是 oac 登录页
        expect(response.status).toBe(307);
        expect(response.headers.get("location")).toBe("https://reddetail.gammablue-x.com/");
    });

    it("notifies oac so the user's other browsers drop their sessions too", async () => {
        mocks.getCurrentUser.mockResolvedValue({ id: "voz-user-1", username: "creator" });

        await GET(request());

        expect(mocks.notifyOacLogout).toHaveBeenCalledWith("voz-user-1");
        expect(mocks.safeRecordAuditLog).toHaveBeenCalledOnce();
    });

    it("still redirects home when nobody is logged in", async () => {
        mocks.getCurrentUser.mockResolvedValue(null);

        const response = await GET(request());

        expect(mocks.clearCurrentSession).toHaveBeenCalledOnce();
        expect(mocks.notifyOacLogout).not.toHaveBeenCalled();
        expect(response.headers.get("location")).toBe("https://reddetail.gammablue-x.com/");
    });

    it("still redirects home when the oac notification fails", async () => {
        // oac 不可达不能把用户卡在登出页
        mocks.getCurrentUser.mockResolvedValue({ id: "voz-user-1", username: "creator" });
        mocks.notifyOacLogout.mockResolvedValue(false);

        const response = await GET(request());

        expect(response.headers.get("location")).toBe("https://reddetail.gammablue-x.com/");
    });
});
