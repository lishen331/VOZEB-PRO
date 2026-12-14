import { expect, test } from "vitest";
import { preserveSourceDetail } from "./canvas-video-upscale";

test("source detail restores each color channel and keeps the model's fine detail", () => {
    const model = Float32Array.from({ length: 48 }, (_, index) => (index % 2 ? 0.625 : 0.375));
    preserveSourceDetail(model, Float32Array.of(0.25, 0.5, 0.75), 1, 1);
    expect(Array.from(model.slice(0, 2))).toEqual([0.125, 0.375]);
    expect(Array.from(model.slice(16, 18))).toEqual([0.375, 0.625]);
    expect(Array.from(model.slice(32, 34))).toEqual([0.625, 0.875]);
});

test("source detail interpolates a correction across adjacent pixels and clamps to the frame edges", () => {
    const model = new Float32Array(192).fill(0.5);
    const source = Float32Array.from({ length: 12 }, (_, index) => [0, 0.5, 0.5, 1][index % 4]!);
    preserveSourceDetail(model, source, 2, 2);
    expect(Array.from(model.slice(0, 8))).toEqual([0, 0, 0.0625, 0.1875, 0.3125, 0.4375, 0.5, 0.5]);
    expect(model[3 * 8 + 3]).toBe(0.375);
    expect(model[63]).toBe(1);
});
