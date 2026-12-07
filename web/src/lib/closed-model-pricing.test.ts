import { describe, expect, it } from "vitest";
import { closedImagePoints, closedVideoPoints } from "./closed-model-pricing";

describe("closed production media price tables", () => {
    it.each([
        ["1k", "low", 15],
        ["1k", "standard", 35],
        ["1k", "high", 69],
        ["2k", "low", 25],
        ["2k", "medium", 50],
        ["2k", "high", 99],
        ["4k", "low", 35],
        ["4k", "medium", 79],
        ["4k", "hd", 149],
    ])("prices GPT Image 2 %s %s per image", (resolution, quality, total) => {
        expect(closedImagePoints("gpt-image-2", resolution, quality, 2)).toBe(total * 2);
    });

    it.each([
        ["cdance2.0-mini-0807", [20, 42, null]],
        ["cdance2.0-fast-0807", [32, 68, null]],
        ["cdance2.0-0807", [39, 85, 211]],
        ["doubao-seedance-2-0-260128", [39, 85, 211]],
    ] as const)("prices %s per second", (model, prices) => {
        for (const [i, resolution] of ["480P", "720", "1080p"].entries()) {
            const price = prices[i];
            expect(closedVideoPoints(model, resolution, 5)).toBe(price === null ? null : price * 5);
        }
    });

    it("keeps unrelated models on the legacy pricing path", () => {
        expect(closedImagePoints("gpt-image-2.5", "4k", "high", 1)).toBeUndefined();
        expect(closedVideoPoints("official/seedance-2", "720p", 5)).toBeUndefined();
        expect(closedVideoPoints("doubao-seedance-2-0-260128", "4k", 5)).toBeUndefined();
    });

    it("preserves smart duration reservation and normalizes exact logical model references", () => {
        expect(closedVideoPoints("system::DOUBAO-SEEDANCE-2-0-260128", "720P", -1, 15)).toBe(1275);
        expect(closedImagePoints("gpt-image-2", "auto", undefined, 1)).toBe(35);
    });
});
