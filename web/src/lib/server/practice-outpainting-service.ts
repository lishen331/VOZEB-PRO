import sharp from "sharp";
import { parseBase64DataUrl } from "@/lib/data-url";
import type { outpaintingGeometry } from "@/lib/practice-outpainting";
import { MAX_INPUT_PIXELS } from "./generated-image-normalizer";
import { samePracticeImageRatio } from "./practice-local-edit-service";

type Geometry = NonNullable<ReturnType<typeof outpaintingGeometry>>;
const pngUrl = (bytes: Buffer) => `data:image/png;base64,${bytes.toString("base64")}`;

function readImage(url: string) {
    const parsed = parseBase64DataUrl(url);
    if (!parsed?.mimeType.startsWith("image/")) throw new Error("无法读取扩图图片");
    return sharp(Buffer.from(parsed.data, "base64"), { limitInputPixels: MAX_INPUT_PIXELS, failOn: "error" });
}

export async function outpaintingSourceSize(url: string) {
    const metadata = await readImage(url).metadata();
    const { width, height } = metadata.autoOrient;
    if (!width || !height || (metadata.pages || 1) > 1) throw new Error("请选择一张静态图片");
    return { width, height };
}

async function sourcePixels(source: string, geometry: Geometry) {
    return readImage(source).rotate().resize(geometry.sourceWidth, geometry.sourceHeight, { fit: "fill" }).toColourspace("srgb").ensureAlpha().raw().toBuffer();
}

export async function prepareOutpainting(source: string, geometry: Geometry) {
    const { width, height, left, top, sourceWidth, sourceHeight } = geometry;
    const pixels = await sourcePixels(source, geometry);
    const canvas = Buffer.alloc(width * height * 4);
    const mask = Buffer.alloc(canvas.length);
    for (let y = 0; y < sourceHeight; y++) {
        const offset = ((top + y) * width + left) * 4;
        pixels.copy(canvas, offset, y * sourceWidth * 4, (y + 1) * sourceWidth * 4);
        mask.fill(255, offset, offset + sourceWidth * 4);
    }
    return { image: await encode(canvas, geometry), mask: await encode(mask, geometry) };
}

function insideSource(x: number, y: number, { left, top, sourceWidth, sourceHeight }: Geometry) {
    return x >= left && x < left + sourceWidth && y >= top && y < top + sourceHeight;
}

async function encode(buffer: Buffer, { width, height }: Geometry) {
    return pngUrl(
        await sharp(buffer, { raw: { width, height, channels: 4 } })
            .png()
            .toBuffer(),
    );
}

// An opaque, deliberately artificial fill survives providers that flatten PNG alpha. The
// separate black/white guide defines the edit region, rather than treating color as a mask.
const placeholder = Buffer.from([255, 0, 255, 255]);

export async function prepareReferenceOutpainting(canvas: string, geometry: Geometry) {
    const { width, height } = geometry;
    const { data, info } = await readImage(canvas).rotate().toColourspace("srgb").ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    if (info.width !== width || info.height !== height) throw new Error("扩图画布尺寸与选区不一致");
    const guide = Buffer.alloc(data.length, 255);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const offset = (y * width + x) * 4;
            if (insideSource(x, y, geometry)) guide.fill(0, offset, offset + 3);
            else placeholder.copy(data, offset);
        }
    }
    return { image: await encode(data, geometry), guide: await encode(guide, geometry) };
}

export async function composeOutpainting(source: string, generated: string, geometry: Geometry, guided = false) {
    const { width, height, left, top, sourceWidth, sourceHeight } = geometry;
    const image = readImage(generated);
    const { autoOrient: actual, pages } = await image.metadata();
    const exact = actual.width === width && actual.height === height;
    const canDownsample = guided && Math.max(actual.width || 0, actual.height || 0) >= Math.max(width, height) && samePracticeImageRatio(width, height, actual.width, actual.height);
    if ((pages || 1) > 1 || (!exact && !canDownsample)) throw new Error("模型返回的扩图尺寸不符，请检查练习渠道的尺寸支持");
    // Validate the provider raster before interpolation can hide empty or unchanged pixels.
    const decoded = await image.rotate().toColourspace("srgb").ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const w = decoded.info.width,
        h = decoded.info.height;
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            if (insideSource(((x + 0.5) * width) / w, ((y + 0.5) * height) / h, geometry)) continue;
            const offset = (y * w + x) * 4;
            const data = decoded.data;
            if (data[offset + 3] === 0 || (guided && data[offset] === placeholder[0] && data[offset + 1] === placeholder[1] && data[offset + 2] === placeholder[2])) throw new Error("模型未填满扩图区域，请重试");
        }
    }
    const output = exact
        ? decoded.data
        : await sharp(decoded.data, { raw: { width: w, height: h, channels: 4 } })
              .resize(width, height, { fit: "fill" })
              .raw()
              .toBuffer();
    const pixels = await sourcePixels(source, geometry);
    for (let y = 0; y < sourceHeight; y++) pixels.copy(output, ((top + y) * width + left) * 4, y * sourceWidth * 4, (y + 1) * sourceWidth * 4);
    return encode(output, geometry);
}
