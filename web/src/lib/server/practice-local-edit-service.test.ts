import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { composePracticeLocalEdit, preparePracticeLocalEditGuide } from "./practice-local-edit-service";

const png = async (pixels: number[], width: number, height: number) =>
    `data:image/png;base64,${(
        await sharp(Buffer.from(pixels), { raw: { width, height, channels: 4 } })
            .png()
            .toBuffer()
    ).toString("base64")}`;
const pixels = (url: string) =>
    sharp(Buffer.from(url.split(",")[1], "base64"))
        .toColourspace("srgb")
        .ensureAlpha()
        .raw()
        .toBuffer();
const preserved = [255, 0, 0, 96];
const painted = [0, 255, 0, 255];
const original = () => png([...preserved, 255, 0, 0, 255], 2, 1);
const selection = () => png([255, 255, 255, 255, 0, 0, 0, 0], 2, 1);

describe("reference-guided practice local edit", () => {
    it("converts editable alpha to white and protected alpha to black", async () => {
        expect([...(await pixels(await preparePracticeLocalEditGuide(await original(), await selection())))]).toEqual([0, 0, 0, 255, 255, 255, 255, 255]);
    });
    it("restores every protected RGBA component and keeps the generated selection at original dimensions", async () => {
        const generated = await png(Array.from({ length: 8 }, () => painted).flat(), 4, 2);
        expect([...(await pixels(await composePracticeLocalEdit(await original(), await selection(), generated)))]).toEqual([...preserved, ...painted]);
    });
    it("rejects a mismatched mask, empty selection, or incompatible output ratio", async () => {
        const one = await png(painted, 1, 1);
        await expect(preparePracticeLocalEditGuide(await original(), one)).rejects.toThrow("蒙版尺寸");
        await expect(preparePracticeLocalEditGuide(await original(), await png([...painted, ...painted], 2, 1))).rejects.toThrow("编辑选区");
        await expect(composePracticeLocalEdit(await original(), await selection(), one)).rejects.toThrow("比例");
    });
});
