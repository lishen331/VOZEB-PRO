import { describe, expect, it } from "vitest";

import { oacLoginRedirectUrl, oacOrigin } from "./oac-login-redirect";

const OAC_ENTRY = "https://www.test.gammablue-x.com/api/auth/entry?target=%2Fvoz%2Fcanvas";
const VOZ_HOME = "https://reddetail.gammablue-x.com/";

describe("oacOrigin", () => {
    it("从会话里的入口地址推导 origin", () => {
        expect(oacOrigin(OAC_ENTRY)).toBe("https://www.test.gammablue-x.com");
    });

    it("未配置或非法地址返回 null", () => {
        expect(oacOrigin(undefined)).toBeNull();
        expect(oacOrigin(null)).toBeNull();
        expect(oacOrigin("")).toBeNull();
        expect(oacOrigin("   ")).toBeNull();
        expect(oacOrigin("not-a-url")).toBeNull();
        expect(oacOrigin("javascript:alert(1)")).toBeNull();
    });
});

describe("oacLoginRedirectUrl", () => {
    it("登录后指向影策入口，回跳目标是 voz 首页的绝对地址", () => {
        const url = oacLoginRedirectUrl(VOZ_HOME, OAC_ENTRY);
        expect(url).toBe(`https://www.test.gammablue-x.com/api/auth/entry?target=${encodeURIComponent(VOZ_HOME)}`);
        // 回跳目标必须能被解码回 voz 首页，不能被二次转义
        expect(new URL(url!).searchParams.get("target")).toBe(VOZ_HOME);
    });

    it("未接入影策时返回 null，调用方回退本地跳转", () => {
        expect(oacLoginRedirectUrl(VOZ_HOME, undefined)).toBeNull();
        expect(oacLoginRedirectUrl(VOZ_HOME, null)).toBeNull();
        expect(oacLoginRedirectUrl(VOZ_HOME, "")).toBeNull();
    });

    it("回跳目标不是绝对 http(s) 地址时返回 null", () => {
        expect(oacLoginRedirectUrl("/", OAC_ENTRY)).toBeNull();
        expect(oacLoginRedirectUrl("", OAC_ENTRY)).toBeNull();
        expect(oacLoginRedirectUrl("ftp://reddetail.gammablue-x.com/", OAC_ENTRY)).toBeNull();
    });
});
