import { describe, expect, it } from "vitest";
import { requestCreditCost } from "./credits";

describe("requestCreditCost", () => {
    it("calculates system-channel image cost and keeps custom channels free", () => {
        const options = { model: "gpt-image", modelPointCosts: { "gpt-image": 2 }, kind: "image" as const, count: 3 };
        expect(requestCreditCost({ ...options, apiSource: "system" })).toBe(6);
        expect(requestCreditCost({ ...options, apiSource: "custom" })).toBe(0);
    });
});

it("quotes fixed production rates without applying the legacy model price or multipliers", () => {
    const settings = {
        apiSource: "system" as const,
        modelPointCosts: { "gpt-image-2": 27, "cdance2.0-0807": 44 },
        generationPointMultipliers: { imageQuality: { high: 2 }, imageResolution: { "4k": 3 }, videoQuality: { "720": 2 }, videoSeconds: { "5": 5 } },
    };
    expect(requestCreditCost({ ...settings, kind: "image", model: "gpt-image-2", quality: "high", resolution: "4k", count: 2 })).toBe(298);
    for (const model of ["cdance2.0-0807", "doubao-seedance-2-0-260128"]) {
        expect(requestCreditCost({ ...settings, kind: "video", model, videoQuality: "720P", videoSeconds: 5 })).toBe(425);
    }
    expect(requestCreditCost({ ...settings, kind: "video", model: "cdance2.0-fast-0807", videoQuality: "1080p", videoSeconds: 5 })).toBeNaN();
});

it("quotes the same tier WCAPIS will submit and ignores unfulfilled MJ options", () => {
    const options = { apiSource: "system", kind: "image", model: "nano-banana2", quality: "high" } as const;
    expect(requestCreditCost({ ...options, size: "16:9", resolution: "4k" })).toBe(431);
    expect(requestCreditCost({ ...options, size: "16:9" })).toBe(207);
    expect(requestCreditCost({ ...options, size: "auto", resolution: "4k" })).toBe(207);
    expect(requestCreditCost({ ...options, model: "mj_imagine", size: "16:9", resolution: "4k", count: 2 })).toBe(70);
});
