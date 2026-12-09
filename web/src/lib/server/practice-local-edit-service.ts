import sharp from "sharp";
import { parseBase64DataUrl } from "@/lib/data-url";
import { MAX_INPUT_PIXELS } from "./generated-image-normalizer";

function openImage(url: string) {
    const parsed = parseBase64DataUrl(url);
    if (!parsed?.mimeType.startsWith("image/")) throw new Error("无法读取局部修改图片");
    return sharp(Buffer.from(parsed.data, "base64"), { limitInputPixels: MAX_INPUT_PIXELS, failOn: "error" });
}

function rgba(image: ReturnType<typeof sharp>) {
    return image.toColourspace("srgb").ensureAlpha().raw().toBuffer({ resolveWithObject: true });
}

async function readSelection(source: string, mask: string) {
    const image = openImage(source);
    const {
        autoOrient: { width, height },
        pages,
    } = await image.metadata();
    if (!width || !height || (pages || 1) > 1) throw new Error("局部修改只支持静态图片");
    const selection = await rgba(openImage(mask));
    if (selection.info.width !== width || selection.info.height !== height) throw new Error("局部修改蒙版尺寸与原图不一致");
    if (!selection.data.some((alpha, index) => index % 4 === 3 && alpha === 0)) throw new Error("请绘制有效的编辑选区");
    return { image, width, height, pixels: selection.data };
}

async function pngUrl(pixels: Buffer, width: number, height: number) {
    const bytes = await sharp(pixels, { raw: { width, height, channels: 4 } })
        .png()
        .toBuffer();
    return `data:image/png;base64,${bytes.toString("base64")}`;
}

export async function preparePracticeLocalEditGuide(source: string, mask: string) {
    const { width, height, pixels } = await readSelection(source, mask);
    for (let offset = 0; offset < pixels.length; offset += 4) {
        pixels.fill(pixels[offset + 3] === 0 ? 255 : 0, offset, offset + 3);
        pixels[offset + 3] = 255;
    }
    return pngUrl(pixels, width, height);
}

export function samePracticeImageRatio(width: number, height: number, otherWidth?: number, otherHeight?: number) {
    return Boolean(otherWidth && otherHeight && Math.abs(otherWidth * height - otherHeight * width) <= Math.max(Math.min(width, height), Math.min(otherWidth, otherHeight)) / 2);
}

export async function composePracticeLocalEdit(source: string, mask: string, generated: string) {
    const { image, width, height, pixels } = await readSelection(source, mask);
    const output = openImage(generated);
    const { autoOrient: dimensions } = await output.metadata();
    // Either raster can be rounded: a small source may already be the rounded version of the output ratio.
    if (!samePracticeImageRatio(width, height, dimensions.width, dimensions.height)) throw new Error("模型返回的图片比例与原图不一致");
    const [original, edited] = await Promise.all([rgba(image.rotate()), rgba(output.rotate().resize(width, height, { fit: "fill" }))]);
    for (let offset = 0; offset < pixels.length; offset += 4) {
        if (pixels[offset + 3] !== 0) original.data.copy(edited.data, offset, offset, offset + 4);
    }
    return pngUrl(edited.data, width, height);
}
