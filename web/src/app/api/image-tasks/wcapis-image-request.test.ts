import { describe, expect, it } from "vitest";
import { wcapisImageOptions } from "./wcapis-image-request";

describe("WCAPIS image options", () => {
    it("preserves independent resolution and quality, and aligns 4K to the documented long edge", () => {
        expect(wcapisImageOptions({ size: "16:9", resolution: "4k", quality: "low" })).toEqual({ size: "3840x2160", aspectRatio: "16:9", quality: "low" });
        expect(wcapisImageOptions({ size: "9:16", resolution: "2k", quality: "auto" })).toEqual({ size: "1152x2048", aspectRatio: "9:16", quality: undefined });
    });
    it("does not send a fixed size unless both resolution and ratio are selected, or pixel dimensions are explicit", () => {
        expect(wcapisImageOptions({ size: "16:9", quality: "high" })).toMatchObject({ size: undefined, aspectRatio: "16:9", quality: "high" });
        expect(wcapisImageOptions({ size: "auto", resolution: "4k" }).size).toBeUndefined();
        expect(wcapisImageOptions({ size: "1024x1024" }).size).toBe("1024x1024");
    });
    it("rejects unsupported 4K ratios and invalid custom pixel dimensions", () => {
        expect(() => wcapisImageOptions({ size: "1:1", resolution: "4k" })).toThrow("4K");
        expect(() => wcapisImageOptions({ size: "2049x1152" })).toThrow("尺寸");
    });
});
