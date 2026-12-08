// Adapted from webgpu-video-upscaler (MIT), https://github.com/flreey/webgpu-video-upscaler.
import * as ort from "onnxruntime-web/webgpu";
import type { VideoSample } from "mediabunny";

// The model's 34 three-by-three convolutions need this much input context on each side.
const MODEL_SCALE = 4;
const TILE_PADDING = 34;
const MODEL_CHANNELS = 64;
// Keep one FP32 feature map under WebGPU's default maxStorageBufferBindingSize of 128 MiB.
const MAX_FEATURE_PIXELS = (128 * 1024 ** 2) / (MODEL_CHANNELS * Float32Array.BYTES_PER_ELEMENT);
const TILE_SIZE = Math.floor(Math.sqrt(MAX_FEATURE_PIXELS)) - 2 * TILE_PADDING;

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

async function inferTile(session: ort.InferenceSession, image: ImageData, tile: OffscreenCanvasRenderingContext2D) {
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

export async function upscaleFrame(session: ort.InferenceSession, sample: VideoSample, width: number, height: number) {
    const w = sample.displayWidth,
        h = sample.displayHeight;
    if (surfaces?.input.canvas.width !== w || surfaces.input.canvas.height !== h || surfaces.output.canvas.width !== width || surfaces.output.canvas.height !== height) {
        const wholeFrame = w * h <= MAX_FEATURE_PIXELS;
        surfaces = {
            input: surface(w, h, true),
            output: surface(width, height),
            tile: surface(Math.min(w, wholeFrame ? w : TILE_SIZE + 2 * TILE_PADDING) * MODEL_SCALE, Math.min(h, wholeFrame ? h : TILE_SIZE + 2 * TILE_PADDING) * MODEL_SCALE),
        };
        surfaces.output.imageSmoothingQuality = "high";
    }
    const { input, output, tile } = surfaces;
    sample.draw(input, 0, 0);
    const wholeFrame = w * h <= MAX_FEATURE_PIXELS;
    const stepX = wholeFrame ? w : TILE_SIZE,
        stepY = wholeFrame ? h : TILE_SIZE;
    const scaleX = width / w,
        scaleY = height / h;
    for (let y = 0; y < h; y += stepY) {
        for (let x = 0; x < w; x += stepX) {
            const right = Math.min(w, x + stepX),
                bottom = Math.min(h, y + stepY);
            const leftPad = Math.max(0, x - TILE_PADDING),
                topPad = Math.max(0, y - TILE_PADDING);
            const tileWidth = Math.min(w, right + TILE_PADDING) - leftPad;
            const tileHeight = Math.min(h, bottom + TILE_PADDING) - topPad;
            await inferTile(session, input.getImageData(leftPad, topPad, tileWidth, tileHeight), tile);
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
