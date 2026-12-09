import { describe, expect, it } from "vitest";
import { approvedImageTierPoints, closedImagePoints, closedVideoPoints } from "./closed-model-pricing";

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

it.each([
    ["qwen-image-2.1-pro", "1k", [25, 58, 115]],
    ["qwen-image-2.1-pro", "2k", [42, 83, 165]],
    ["qwen-image-2.1-turbo", "1k", [10, 23, 46]],
    ["qwen-image-2.1-turbo", "2k", [17, 33, 66]],
] as const)("prices the approved Qwen tier %s %s", (model, size, prices) => {
    for (const [i, quality] of ["low", "medium", "high"].entries()) expect(closedImagePoints(model, size, quality, 2)).toBe(prices[i] * 2);
    expect(closedImagePoints(model, "4k", "medium", 1)).toBeUndefined();
});

it.each([
    ["midjourney", "1k", [35, 82, 161]],
    ["midjourney", "2k", [58, 117, 231]],
    ["midjourney", "4k", [82, 184, 348]],
    ["banana2", "1k", [45, 105, 207]],
    ["banana2", "2k", [68, 135, 268]],
    ["banana2", "4k", [101, 229, 431]],
    ["bananaPro", "1k", [90, 210, 414]],
    ["bananaPro", "2k", [90, 180, 356]],
    ["bananaPro", "4k", [161, 363, 685]],
    ["banana", "1k", [26, 61, 121]],
    ["banana2Lite", "1k", [23, 53, 104]],
] as const)("records approved prices for %s %s", (family, resolution, points) => {
    expect(["low", "medium", "high"].map((quality) => approvedImageTierPoints(family, resolution, quality))).toEqual(points);
});

it.each([
    ["1k", [35, 82, 161]],
    ["2k", [58, 117, 231]],
    ["4k", [82, 184, 348]],
] as const)("charges MJ at the approved %s tiers", (resolution, rates) => {
    expect(["low", "medium", "high"].map((quality) => closedImagePoints("system::mj_imagine", resolution, quality, 2))).toEqual(rates.map((rate) => rate * 2));
    expect(closedImagePoints("mj_upscale", resolution, "high", 1)).toBeUndefined();
});

it("activates the Banana 2 tariff only on the verified logical ID", () => {
    expect(closedImagePoints("system::nano-banana2", "3840x2160", "low", 1)).toBe(101);
    expect(closedImagePoints("nano-banana2", "auto", undefined, 1)).toBe(105);
    expect(closedImagePoints("nano-banana-2", "2k", "high", 1)).toBeUndefined();
    expect(closedImagePoints("nano-banana-pro-4k-vip", "4k", "high", 1)).toBeUndefined();
});
