// Adapted from webgpu-video-upscaler (MIT), https://github.com/flreey/webgpu-video-upscaler.
import * as ort from "onnxruntime-web/webgpu";
import type { VideoSample } from "mediabunny";

// The model's 34 three-by-three convolutions need this much input context on each side.
const MODEL_SCALE = 4;
const MODEL_PADDING = 34;
const MODEL_CHANNELS = 64;
// Keep one FP32 feature map under WebGPU's default maxStorageBufferBindingSize of 128 MiB.
const MAX_FEATURE_PIXELS = (128 * 1024 ** 2) / (MODEL_CHANNELS * Float32Array.BYTES_PER_ELEMENT);

let surfaces:
    | {
          input: OffscreenCanvasRenderingContext2D;
          output: OffscreenCanvasRenderingContext2D;
          tile: OffscreenCanvasRenderingContext2D;
      }
    | undefined;

function surface(width: number, height: number, willReadFrequently = false) {
    return new OffscreenCanvas(width, height).getContext("2d", { willReadFrequently })!;
}

export function preserveSourceDetail(rgb: Float32Array, source: Float32Array, width: number, height: number) {
    const plane = width * height;
    const scaledWidth = width * MODEL_SCALE;
    const scaledPlane = plane * MODEL_SCALE ** 2;
    for (let channel = 0; channel < 3; channel++) {
        const inputBase = channel * plane;
        const outputBase = channel * scaledPlane;
        // Reproject the 4× result onto the source pixels, then reuse the input buffer for the residual.
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                let sum = 0;
                const block = outputBase + (y * scaledWidth + x) * MODEL_SCALE;
                for (let row = 0; row < MODEL_SCALE; row++) {
                    const offset = block + row * scaledWidth;
                    for (let col = 0; col < MODEL_SCALE; col++) sum += rgb[offset + col]!;
                }
                const index = inputBase + y * width + x;
                source[index] = source[index]! - sum / MODEL_SCALE ** 2;
            }
        }
        // Resample the residual at output pixel centers to avoid reintroducing square source pixels.
        for (let y = 0; y < height * MODEL_SCALE; y++) {
            const v = Math.max(0, (y + 0.5) / MODEL_SCALE - 0.5);
            const top = Math.floor(v);
            const first = inputBase + top * width;
            const second = inputBase + Math.min(top + 1, height - 1) * width;
            const mixY = v - top;
            const row = outputBase + y * scaledWidth;
            for (let x = 0; x < scaledWidth; x++) {
                const u = Math.max(0, (x + 0.5) / MODEL_SCALE - 0.5);
                const left = Math.floor(u);
                const right = Math.min(left + 1, width - 1);
                const mixX = u - left;
                const a = source[first + left]! * (1 - mixX) + source[first + right]! * mixX;
                const b = source[second + left]! * (1 - mixX) + source[second + right]! * mixX;
                rgb[row + x] = rgb[row + x]! + a + (b - a) * mixY;
            }
        }
    }
}

async function inferTile(session: ort.InferenceSession, image: ImageData, tile: OffscreenCanvasRenderingContext2D, preserveDetail: boolean) {
    const { width, height, data } = image;
    const plane = width * height;
    const chw = new Float32Array(3 * plane);
    for (let i = 0, p = 0; i < plane; i++, p += 4) {
        chw[i] = data[p]! / 255;
        chw[plane + i] = data[p + 1]! / 255;
        chw[2 * plane + i] = data[p + 2]! / 255;
    }

    const tensor = new ort.Tensor("float32", chw, [1, 3, height, width]);
    let output: ort.Tensor | undefined;
    try {
        ({ output } = await session.run({ input: tensor }));
        const rgb = output!.data as Float32Array;
        if (preserveDetail) preserveSourceDetail(rgb, chw, width, height);
        const tileWidth = width * MODEL_SCALE,
            tileHeight = height * MODEL_SCALE;
        const pixels = tile.createImageData(tileWidth, tileHeight);
        const size = tileWidth * tileHeight;
        for (let i = 0, offset = 0; i < size; i++, offset += 4) {
            pixels.data[offset] = rgb[i]! * 255;
            pixels.data[offset + 1] = rgb[i + size]! * 255;
            pixels.data[offset + 2] = rgb[i + 2 * size]! * 255;
            pixels.data[offset + 3] = 255;
        }
        tile.putImageData(pixels, 0, 0);
    } finally {
        tensor.dispose();
        output?.dispose();
    }
}

export async function upscaleFrame(session: ort.InferenceSession, sample: VideoSample, width: number, height: number, preserveDetail: boolean) {
    const w = sample.displayWidth,
        h = sample.displayHeight;
    // Bilinear residual sampling needs one more source pixel beyond the model context.
    const padding = MODEL_PADDING + (preserveDetail ? 1 : 0);
    const maxTileSize = Math.floor(Math.sqrt(MAX_FEATURE_PIXELS));
    const tileSize = maxTileSize - 2 * padding;
    if (surfaces?.input.canvas.width !== w || surfaces.input.canvas.height !== h || surfaces.output.canvas.width !== width || surfaces.output.canvas.height !== height) {
        const wholeFrame = w * h <= MAX_FEATURE_PIXELS;
        surfaces = {
            input: surface(w, h, true),
            output: surface(width, height),
            tile: surface(Math.min(w, wholeFrame ? w : maxTileSize) * MODEL_SCALE, Math.min(h, wholeFrame ? h : maxTileSize) * MODEL_SCALE),
        };
        surfaces.output.imageSmoothingQuality = "high";
    }
    const { input, output, tile } = surfaces;
    sample.draw(input, 0, 0);
    const wholeFrame = w * h <= MAX_FEATURE_PIXELS;
    const stepX = wholeFrame ? w : tileSize,
        stepY = wholeFrame ? h : tileSize;
    const scaleX = width / w,
        scaleY = height / h;
    for (let y = 0; y < h; y += stepY) {
        for (let x = 0; x < w; x += stepX) {
            const right = Math.min(w, x + stepX),
                bottom = Math.min(h, y + stepY);
            const leftPad = Math.max(0, x - padding),
                topPad = Math.max(0, y - padding);
            const tileWidth = Math.min(w, right + padding) - leftPad;
            const tileHeight = Math.min(h, bottom + padding) - topPad;
            await inferTile(session, input.getImageData(leftPad, topPad, tileWidth, tileHeight), tile, preserveDetail);
            // Draw with the global scale and clip only after scaling, so filtering can use adjacent pixels.
            const leftOut = Math.round(x * scaleX),
                topOut = Math.round(y * scaleY);
            output.save();
            output.beginPath();
            output.rect(leftOut, topOut, Math.round(right * scaleX) - leftOut, Math.round(bottom * scaleY) - topOut);
            output.clip();
            output.drawImage(tile.canvas, 0, 0, tileWidth * MODEL_SCALE, tileHeight * MODEL_SCALE, leftPad * scaleX, topPad * scaleY, tileWidth * scaleX, tileHeight * scaleY);
            output.restore();
        }
    }
    return output.canvas;
}
