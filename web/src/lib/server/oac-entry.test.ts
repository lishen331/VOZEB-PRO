import { describe, expect, it } from "vitest";

import { oacCanvasEntryHref } from "./oac-entry";

describe("oacCanvasEntryHref", () => {
    it("hides the entry when the environment variable is missing or blank", () => {
        expect(oacCanvasEntryHref(undefined)).toBeNull();
        expect(oacCanvasEntryHref("")).toBeNull();
        expect(oacCanvasEntryHref("   ")).toBeNull();
    });

    it("rewrites the configured canvas page to the oac single sign-on entry", () => {
        // 直接指向 /canvas 会停在 oac 的未登录状态，必须先走 /api/auth/entry 换票
        expect(oacCanvasEntryHref("https://www.test.gammablue-x.com/canvas")).toBe("https://www.test.gammablue-x.com/api/auth/entry?target=%2Fcanvas");
    });

    it("ignores trailing slashes and keeps the configured path", () => {
        expect(oacCanvasEntryHref("https://www.test.gammablue-x.com/canvas/")).toBe("https://www.test.gammablue-x.com/api/auth/entry?target=%2Fcanvas");
        expect(oacCanvasEntryHref("https://canvas.example.com/projects/canvas")).toBe("https://canvas.example.com/api/auth/entry?target=%2Fprojects%2Fcanvas");
    });

    it("falls back to /canvas when the variable only carries the origin", () => {
        expect(oacCanvasEntryHref("https://canvas.example.com")).toBe("https://canvas.example.com/api/auth/entry?target=%2Fcanvas");
    });

    it("rejects values that are not absolute http(s) urls", () => {
        expect(oacCanvasEntryHref("/canvas")).toBeNull();
        expect(oacCanvasEntryHref("javascript:alert(1)")).toBeNull();
        expect(oacCanvasEntryHref("not a url")).toBeNull();
    });
});
