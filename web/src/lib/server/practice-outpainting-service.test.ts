import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { composeOutpainting, prepareOutpainting, prepareReferenceOutpainting } from "./practice-outpainting-service";
import { supportsPracticeMaskEdit, supportsOutpaintingOutput } from "./practice-image-capabilities";

const geometry = { width: 5, height: 3, sourceWidth: 2, sourceHeight: 2, left: 1, top: 1 };
const source = () =>
    sharp({ create: { width: 2, height: 2, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 0.5 } } })
        .png()
        .toBuffer();

describe("practice outpainting pixels", () => {
    it("uses an opaque center and a transparent perimeter, then restores source RGBA over the generated result", async () => {
        const original = await source();
        const encoded = (data: Buffer) => `data:image/png;base64,${data.toString("base64")}`;
        const input = await prepareOutpainting(encoded(original), geometry);
        const mask = await sharp(Buffer.from(input.mask.split(",")[1], "base64"))
            .ensureAlpha()
            .raw()
            .toBuffer();
        expect(mask[3]).toBe(0);
        expect(mask[(5 + 1) * 4 + 3]).toBe(255);
        const generated = await sharp({ create: { width: 5, height: 3, channels: 4, background: "blue" } })
            .png()
            .toBuffer();
        const output = await composeOutpainting(encoded(original), encoded(generated), geometry);
        const pixels = await sharp(Buffer.from(output.split(",")[1], "base64"))
            .ensureAlpha()
            .raw()
            .toBuffer();
        expect([...pixels.subarray(0, 4)]).toEqual([0, 0, 255, 255]);
        expect([...pixels.subarray(24, 28)]).toEqual([255, 0, 0, 128]);
        await expect(composeOutpainting(encoded(original), encoded(original), geometry)).rejects.toThrow("尺寸");
    });
    it("rejects correct-size images whose expanded pixels are still transparent", async () => {
        const original = `data:image/png;base64,${(await source()).toString("base64")}`;
        const input = await prepareOutpainting(original, geometry);
        await expect(composeOutpainting(original, input.image, geometry)).rejects.toThrow("未填满扩图区域");
    });
    it("constructs an independent guide and rejects an unchanged opaque placeholder", async () => {
        const original = `data:image/png;base64,${(await source()).toString("base64")}`;
        const input = await prepareOutpainting(original, geometry);
        const guided = await prepareReferenceOutpainting(input.image, geometry);
        const decode = (url: string) =>
            sharp(Buffer.from(url.split(",")[1], "base64"))
                .ensureAlpha()
                .raw()
                .toBuffer();
        const guide = await decode(guided.guide);
        expect([...guide.subarray(0, 4)]).toEqual([255, 255, 255, 255]);
        expect([...guide.subarray(24, 28)]).toEqual([0, 0, 0, 255]);
        await expect(composeOutpainting(original, guided.image, geometry, true)).rejects.toThrow("填满");
    });
    it("restores the requested size and source pixels when a guided provider returns a different-sized matching raster", async () => {
        const dataUrl = async (buffer: Promise<Buffer>) => `data:image/png;base64,${(await buffer).toString("base64")}`;
        const original = await dataUrl(source());
        const generated = await dataUrl(
            sharp({ create: { width: 10, height: 6, channels: 4, background: "blue" } })
                .png()
                .toBuffer(),
        );
        await expect(composeOutpainting(original, generated, geometry)).rejects.toThrow("尺寸");
        const result = await composeOutpainting(original, generated, geometry, true);
        const { data, info } = await sharp(Buffer.from(result.split(",")[1], "base64"))
            .raw()
            .toBuffer({ resolveWithObject: true });
        expect(info).toMatchObject({ width: 5, height: 3 });
        expect([...data.subarray(0, 4)]).toEqual([0, 0, 255, 255]);
        expect([...data.subarray(24, 28)]).toEqual([255, 0, 0, 128]);
        await expect(composeOutpainting(original, original, geometry, true)).rejects.toThrow("尺寸");
        await expect(composeOutpainting(original, generated, { ...geometry, width: 15, height: 9 }, true)).rejects.toThrow("尺寸");
    });
    it.each(["MiniMax-H3-Image", "MiniMax-H3-Image-Highspeed", "qwen-image-2.1-pro", "qwen-image-2.1-turbo"])("admits %s with a dimension-aware custom edit contract", (model) => {
        const minimax = model.startsWith("MiniMax");
        const template = minimax ? '{"images":"{{image_objects}}","size":"{{size_star}}"}' : '{"input":"{{image_content}}","parameters":{"size":"{{size_star}}"}}';
        const config = {
            apiFormat: "openai",
            model,
            advancedConfig: { protocol: "custom", createPath: minimax ? "/v1/images/edits" : "/api/v1/services/aigc/multimodal-generation/generation", supportsReferenceImage: true, resultField: "image", requestTemplate: template },
        } as const;
        expect(supportsOutpaintingOutput(config, "2048x1536", "2k", "4:3")).toBe(true);
        expect(supportsOutpaintingOutput({ ...config, capabilityProfile: { maxReferenceImages: 1 } }, "2048x1536", "2k", "4:3")).toBe(false);
        expect(supportsOutpaintingOutput({ ...config, advancedConfig: { ...config.advancedConfig, requestTemplate: template.replace("{{size_star}}", "auto") } }, "2048x1536", "2k", "4:3")).toBe(false);
    });
    it("only selects the native multipart edit contract", () => {
        const config = { apiFormat: "openai", model: "image-fixture", advancedConfig: { protocol: "openai", editPath: "/images/edits", supportsReferenceImage: true } } as const;
        expect(supportsPracticeMaskEdit(config)).toBe(true);
        expect(supportsPracticeMaskEdit({ ...config, advancedConfig: { ...config.advancedConfig, protocol: "newapi" } })).toBe(true);
        const limited = { ...config, capabilityProfile: { aspectRatios: ["3:4"], resolutions: ["2k"] } };
        expect(supportsOutpaintingOutput(limited, "1536x2048", "2k")).toBe(true);
        expect(supportsOutpaintingOutput(limited, "3072x4096", "4k")).toBe(false);
        expect(supportsOutpaintingOutput(limited, "2048x1536", "2k")).toBe(false);
        expect(supportsOutpaintingOutput({ ...config, capabilityProfile: { aspectRatios: ["4:3"] } }, "1365x1024", "1k", "4:3")).toBe(true);
        expect(supportsPracticeMaskEdit({ ...config, advancedConfig: { ...config.advancedConfig, referenceRule: "JSON" } })).toBe(false);
        expect(supportsPracticeMaskEdit({ ...config, advancedConfig: { ...config.advancedConfig, editPath: "/images/generations" } })).toBe(false);
    });
});
