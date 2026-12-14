/// <reference types="@webgpu/types" />
import * as ort from "onnxruntime-web/webgpu";
import {
    ALL_FORMATS,
    AudioSampleSink,
    AudioSampleSource,
    BlobSource,
    EncodedAudioPacketSource,
    EncodedPacketSink,
    EncodedVideoPacketSource,
    Input,
    Mp4OutputFormat,
    Output,
    QUALITY_HIGH,
    QUALITY_VERY_HIGH,
    StreamTarget,
    UrlSource,
    VideoSample,
    VideoSampleSink,
    VideoSampleSource,
    canEncodeVideo,
    type InputVideoTrack,
} from "mediabunny";

import { CANVAS_VIDEO_FPS, canvasVideoOutputSize, type CanvasVideoJob, type CanvasVideoOutput } from "./canvas-video-processing";
import { upscaleFrame } from "./canvas-video-upscale";

// Match Mediabunny's default keyframe interval so each committed segment starts on a keyframe.
const GOP_SECONDS = 2;
const TIMESTAMP_EPSILON = 1e-6;
const MODEL_PATH = "/canvas/video-tools/";

type Work = { job: CanvasVideoJob; sourceUrl: string; directory: string };
type Checkpoint = { next: number; preserveSourceDetail?: boolean; output?: CanvasVideoOutput };

ort.env.wasm.numThreads = 1;
self.addEventListener("message", (event: MessageEvent<Work>) => {
    void processVideo(event.data).then(
        (output) => self.postMessage({ type: "result", output }),
        (error: unknown) => self.postMessage({ type: "error", message: error instanceof Error ? error.message : "视频处理失败" }),
    );
});

async function processVideo({ job, sourceUrl, directory }: Work): Promise<CanvasVideoOutput> {
    const root = await navigator.storage.getDirectory();
    const folder = await root.getDirectoryHandle(directory, { create: true });
    const checkpointFile = await folder.getFileHandle("checkpoint.json", { create: true });
    const checkpoint = await readCheckpoint(checkpointFile);
    if (checkpoint.output) return checkpoint.output;
    const input = new Input({ source: new UrlSource(sourceUrl, { getRetryDelay: () => null, handleUnhandledError: () => undefined }), formats: ALL_FORMATS });
    let session: ort.InferenceSession | undefined;
    let device: GPUDevice | undefined;
    try {
        const video = await input.getPrimaryVideoTrack();
        if (!video || !(await video.canDecode())) throw new Error("当前浏览器无法解码这个视频");
        const [sourceWidth, sourceHeight, offset, end, rate] = await Promise.all([video.getDisplayWidth(), video.getDisplayHeight(), video.getFirstTimestamp(), video.computeDuration(), video.computeFrameRateMetrics({ targetPacketCount: 60 })]);
        const seconds = end - offset;
        if (!(seconds > 0)) throw new Error("源视频时长无效");
        const interpolate = job.operation === "interpolate";
        const { width, height, scale } = canvasVideoOutputSize(sourceWidth, sourceHeight, job.preset);
        if (!interpolate && scale <= 1) throw new Error("源视频已达到所选尺寸，请选择更高的分辨率");
        if (interpolate && rate.frameRateIsConstant && rate.averageFrameRate >= CANVAS_VIDEO_FPS) throw new Error("源视频已达到 60 fps");
        const encoder = { codec: "avc", quality: QUALITY_VERY_HIGH, latencyMode: "quality", hardwareAcceleration: "prefer-hardware" } as const;
        const frameRate = interpolate ? CANVAS_VIDEO_FPS : undefined;
        const acceleration = (await canEncodeVideo(encoder.codec, { ...encoder, width, height, frameRate })) ? encoder.hardwareAcceleration : "no-preference";
        if (acceleration === "no-preference" && !(await canEncodeVideo(encoder.codec, { ...encoder, width, height, frameRate, hardwareAcceleration: acceleration }))) {
            throw new Error("此设备无法编码所选尺寸的 H.264 视频");
        }
        const frameCount = Math.max(1, Math.round(seconds * CANVAS_VIDEO_FPS));
        const segmentCount = Math.ceil((interpolate ? frameCount / CANVAS_VIDEO_FPS : seconds) / GOP_SECONDS);
        let reportedPercent = -1;
        const reportProgress = (time: number) => {
            const percent = Math.min(100, Math.floor((time * 100) / seconds));
            if (reportedPercent === percent) return;
            reportedPercent = percent;
            self.postMessage({ type: "progress", percent });
        };
        if (checkpoint.next < segmentCount) reportProgress(checkpoint.next * GOP_SECONDS);
        if (checkpoint.next < segmentCount) {
            const adapter = await navigator.gpu?.requestAdapter({ powerPreference: "high-performance" });
            if (!adapter || adapter.info.isFallbackAdapter) throw new Error("当前浏览器无法启动视频处理，请在 Chrome 或 Edge 中开启图形加速后重试");
            device = await adapter.requestDevice({
                requiredFeatures: adapter.features.has("shader-f16") ? ["shader-f16"] : [],
                // Give ONNX Runtime the adapter limits it would request for its own device.
                requiredLimits: {
                    maxBufferSize: adapter.limits.maxBufferSize,
                    maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize,
                },
            });
            const model = interpolate ? "rife49.onnx" : device.features.has("shader-f16") ? "general-x4v3.fp16.onnx" : "general-x4v3.fp32.onnx";
            const processingSession = await ort.InferenceSession.create(MODEL_PATH + model, { executionProviders: [{ name: "webgpu", device, preferredLayout: interpolate ? "NCHW" : "NHWC" }] });
            session = processingSession;
            const renderer = interpolate ? createInterpolator(processingSession, width, height) : null;
            // Finish existing partial exports with the same settings as their committed segments.
            if (!interpolate && checkpoint.next === 0) checkpoint.preserveSourceDetail = true;
            for (let segment = checkpoint.next; segment < segmentCount; segment++) {
                const from = segment * GOP_SECONDS;
                const to = Math.min(from + GOP_SECONDS, interpolate ? frameCount / CANVAS_VIDEO_FPS : seconds);
                const target = await fileOutput(folder, segmentName(segment), "fragmented");
                const source = new VideoSampleSource({ ...encoder, hardwareAcceleration: acceleration });
                target.output.addVideoTrack(source, frameRate ? { frameRate } : undefined);
                const progress = (time: number) => reportProgress(from + time);
                try {
                    await target.output.start();
                    if (renderer) await interpolateSegment(video, source, renderer, offset + from, to - from, progress);
                    else await upscaleSegment(video, source, (sample) => upscaleFrame(processingSession, sample, width, height, checkpoint.preserveSourceDetail === true), offset + from, to - from, progress);
                    source.close();
                    await target.output.finalize();
                    checkpoint.next = segment + 1;
                    await saveCheckpoint(checkpointFile, checkpoint);
                } catch (error) {
                    await target.output.cancel().catch(() => undefined);
                    throw error;
                }
            }
        }
        await session?.release();
        session = undefined;
        device?.destroy();
        device = undefined;
        self.postMessage({ type: "packing" });
        const file = await mergeSegments(input, folder, segmentCount, offset, seconds, interpolate);
        const output = { width, height, durationMs: Math.round((interpolate ? frameCount / CANVAS_VIDEO_FPS : seconds) * 1000), bytes: file.size };
        await saveCheckpoint(checkpointFile, { next: segmentCount, output });
        return output;
    } finally {
        input.dispose();
        try {
            await session?.release();
        } finally {
            device?.destroy();
        }
    }
}

async function readCheckpoint(handle: FileSystemFileHandle): Promise<Checkpoint> {
    const file = await handle.getFile();
    return file.size ? (JSON.parse(await file.text()) as Checkpoint) : { next: 0 };
}

async function saveCheckpoint(handle: FileSystemFileHandle, checkpoint: Checkpoint) {
    const writable = await handle.createWritable();
    try {
        await writable.write(JSON.stringify(checkpoint));
        await writable.close();
    } catch (error) {
        await writable.abort().catch(() => undefined);
        throw error;
    }
}

function segmentName(index: number) {
    return `segment-${index}.mp4`;
}

async function fileOutput(folder: FileSystemDirectoryHandle, name: string, fastStart: "fragmented" | false) {
    const handle = await folder.getFileHandle(name, { create: true });
    const writable = await handle.createWritable();
    return { handle, output: new Output({ format: new Mp4OutputFormat({ fastStart }), target: new StreamTarget(writable as unknown as WritableStream) }) };
}

async function encode(source: VideoSampleSource, image: OffscreenCanvas, timestamp: number, duration: number) {
    const sample = new VideoSample(image, { timestamp, duration });
    try {
        await source.add(sample);
    } finally {
        sample.close();
    }
}

async function upscaleSegment(video: InputVideoTrack, source: VideoSampleSource, render: (sample: VideoSample) => Promise<OffscreenCanvas>, start: number, duration: number, progress: (t: number) => void) {
    const sink = new VideoSampleSink(video);
    const first = start === (await video.getFirstTimestamp()) ? null : await sink.getSample(start);
    if (first) {
        try {
            const firstDuration = Math.min(duration, first.timestamp + first.duration - start);
            if (first.timestamp < start && firstDuration > TIMESTAMP_EPSILON) await encode(source, await render(first), 0, firstDuration);
        } finally {
            first.close();
        }
    }
    for await (const sample of sink.samples(start, start + duration)) {
        try {
            const timestamp = sample.timestamp - start;
            await encode(source, await render(sample), timestamp, Math.min(sample.duration, duration - timestamp));
            progress(timestamp);
        } finally {
            sample.close();
        }
    }
}

async function interpolateSegment(video: InputVideoTrack, source: VideoSampleSource, renderer: ReturnType<typeof createInterpolator>, start: number, duration: number, progress: (t: number) => void) {
    const sink = new VideoSampleSink(video);
    const frames = Math.round(duration * CANVAS_VIDEO_FPS);
    let previous = await sink.getSample(start + TIMESTAMP_EPSILON);
    let previousPixels: ImageData | undefined;
    let index = 0;
    const write = async (image: OffscreenCanvas) => {
        await encode(source, image, index / CANVAS_VIDEO_FPS, 1 / CANVAS_VIDEO_FPS);
        progress(++index / CANVAS_VIDEO_FPS);
    };
    try {
        for await (const current of sink.samples(start + TIMESTAMP_EPSILON, start + duration + (previous?.duration || 0) + TIMESTAMP_EPSILON)) {
            let currentPixels: ImageData | undefined;
            try {
                if (previous) {
                    const interval = current.timestamp - previous.timestamp;
                    const cut = interval > 0 && renderer.cut(previous, current);
                    while (index < frames && start + index / CANVAS_VIDEO_FPS < current.timestamp - TIMESTAMP_EPSILON) {
                        const elapsed = start + index / CANVAS_VIDEO_FPS - previous.timestamp;
                        if (elapsed <= TIMESTAMP_EPSILON || cut || interval <= 0) await write(renderer.original(previous));
                        else {
                            previousPixels ??= renderer.pixels(previous);
                            currentPixels ??= renderer.pixels(current);
                            await write(await renderer.interpolate(previousPixels, currentPixels, elapsed / interval));
                        }
                    }
                }
            } catch (error) {
                current.close();
                throw error;
            }
            previous?.close();
            previous = current;
            previousPixels = currentPixels;
            if (index >= frames) break;
        }
        if (!previous) throw new Error("视频没有可读画面");
        while (index < frames) await write(renderer.original(previous));
    } finally {
        previous?.close();
    }
}

const RIFE_ALIGNMENT = 32;
const RIFE_OVERLAP = 2 * RIFE_ALIGNMENT;
// Keep each inference within the feature-map budget used by local super-resolution.
const RIFE_MAX_PIXELS = (128 * 1024 ** 2) / (64 * Float32Array.BYTES_PER_ELEMENT);

function interpolationAxis(size: number, tileSize: number) {
    const intervals = size === tileSize ? 0 : Math.ceil((size - tileSize) / (tileSize - RIFE_OVERLAP));
    const starts = Array.from({ length: intervals + 1 }, (_, index) => (intervals ? Math.round((index * (size - tileSize)) / intervals) : 0));
    const total = new Float32Array(size);
    const tiles = starts.map((start) => {
        const weights = Float32Array.from({ length: tileSize }, (_, offset) => Math.min(1, start === 0 ? 1 : (offset + 1) / RIFE_OVERLAP, start + tileSize === size ? 1 : (tileSize - offset) / RIFE_OVERLAP));
        weights.forEach((weight, offset) => (total[start + offset] += weight));
        return { start, weights };
    });
    for (const { start, weights } of tiles) {
        weights.forEach((weight, offset) => (weights[offset] = weight / total[start + offset]));
    }
    return tiles;
}

function createInterpolator(model: ort.InferenceSession, width: number, height: number) {
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d", { colorSpace: "srgb", willReadFrequently: true })!;
    const padded = (size: number) => Math.ceil(size / RIFE_ALIGNMENT) * RIFE_ALIGNMENT;
    const tiled = padded(width) * padded(height) > RIFE_MAX_PIXELS;
    const aligned = (size: number) => Math.floor(size / RIFE_ALIGNMENT) * RIFE_ALIGNMENT;
    const tileWidth = tiled ? Math.min(width, Math.max(RIFE_ALIGNMENT * 3, aligned(Math.sqrt((RIFE_MAX_PIXELS * width) / height)))) : width;
    const tileHeight = tiled ? Math.min(height, aligned(RIFE_MAX_PIXELS / padded(tileWidth))) : height;
    const paddedWidth = padded(tileWidth);
    const paddedHeight = padded(tileHeight);
    const plane = paddedWidth * paddedHeight;
    const columns = interpolationAxis(width, tileWidth);
    const rows = interpolationAxis(height, tileHeight);
    const frameImage = context.createImageData(width, height);
    const blended = tiled ? new Float32Array(3 * width * height) : undefined;
    const leftPixels = new Float32Array(plane * 3);
    const rightPixels = new Float32Array(plane * 3);
    const probe = new OffscreenCanvas(32, 32).getContext("2d", { willReadFrequently: true })!;
    const original = (frame: VideoSample) => {
        frame.draw(context, 0, 0, width, height);
        return canvas;
    };

    function tilePixels({ data }: ImageData, left: number, top: number, planar: Float32Array) {
        for (let y = 0; y < paddedHeight; y++) {
            const sourceRow = (top + Math.min(y, tileHeight - 1)) * width + left;
            for (let x = 0; x < paddedWidth; x++) {
                const rgba = (sourceRow + Math.min(x, tileWidth - 1)) * 4;
                const pixel = y * paddedWidth + x;
                planar[pixel] = data[rgba] / 255;
                planar[plane + pixel] = data[rgba + 1] / 255;
                planar[2 * plane + pixel] = data[rgba + 2] / 255;
            }
        }
        return new ort.Tensor("float32", planar, [1, 3, paddedHeight, paddedWidth]);
    }

    return {
        original,
        cut(previous: VideoSample, current: VideoSample) {
            previous.draw(probe, 0, 0, 32, 32);
            const a = probe.getImageData(0, 0, 32, 32).data;
            current.draw(probe, 0, 0, 32, 32);
            const b = probe.getImageData(0, 0, 32, 32).data;
            let difference = 0;
            for (let i = 0; i < a.length; i += 4) difference += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
            // The source is held across abrupt cuts instead of synthesizing a blend.
            return difference / (32 * 32 * 3 * 255) >= 0.27;
        },
        pixels(frame: VideoSample) {
            original(frame);
            return context.getImageData(0, 0, width, height);
        },
        async interpolate(previous: ImageData, current: ImageData, fraction: number) {
            const timestep = new ort.Tensor("float32", Float32Array.of(fraction), [1]);
            const rgba = frameImage.data;
            blended?.fill(0);
            try {
                for (const row of rows) {
                    for (const column of columns) {
                        const img0 = tilePixels(previous, column.start, row.start, leftPixels);
                        const img1 = tilePixels(current, column.start, row.start, rightPixels);
                        let image: ort.Tensor | undefined;
                        try {
                            ({ output: image } = await model.run({ img0, img1, timestep }));
                            const planar = image.data as Float32Array;
                            for (let y = 0; y < tileHeight; y++) {
                                for (let x = 0; x < tileWidth; x++) {
                                    const input = y * paddedWidth + x;
                                    const pixel = (row.start + y) * width + column.start + x;
                                    if (blended) {
                                        const weight = row.weights[y] * column.weights[x];
                                        blended[pixel * 3] += planar[input] * weight;
                                        blended[pixel * 3 + 1] += planar[plane + input] * weight;
                                        blended[pixel * 3 + 2] += planar[2 * plane + input] * weight;
                                    } else {
                                        rgba[pixel * 4] = planar[input] * 255;
                                        rgba[pixel * 4 + 1] = planar[plane + input] * 255;
                                        rgba[pixel * 4 + 2] = planar[2 * plane + input] * 255;
                                        rgba[pixel * 4 + 3] = 255;
                                    }
                                }
                            }
                        } finally {
                            image?.dispose();
                            img0.dispose();
                            img1.dispose();
                        }
                    }
                }
                if (blended) {
                    for (let index = 0, pixel = 0; index < rgba.length; index += 4, pixel += 3) {
                        rgba[index] = blended[pixel] * 255;
                        rgba[index + 1] = blended[pixel + 1] * 255;
                        rgba[index + 2] = blended[pixel + 2] * 255;
                        rgba[index + 3] = 255;
                    }
                }
                context.putImageData(frameImage, 0, 0);
                return canvas;
            } finally {
                timestep.dispose();
            }
        },
    };
}

async function mergeSegments(input: Input, directory: FileSystemDirectoryHandle, count: number, offset: number, duration: number, interpolate: boolean) {
    // A regular MP4 preserves the AAC timestamps when joining many video segments.
    const { output, handle } = await fileOutput(directory, "result.mp4", false);
    const video = new EncodedVideoPacketSource("avc");
    output.addVideoTrack(video, interpolate ? { frameRate: CANVAS_VIDEO_FPS } : undefined);
    const audio = await input.getPrimaryAudioTrack();
    const audioEncoded = audio && (await audio.getCodec()) === "aac" ? new EncodedAudioPacketSource("aac") : null;
    const audioDecoded = audio && !audioEncoded ? new AudioSampleSource({ codec: "aac", bitrate: QUALITY_HIGH }) : null;
    if (audioEncoded || audioDecoded) output.addAudioTrack((audioEncoded || audioDecoded)!);
    try {
        await output.start();
        await Promise.all([copyVideo(), copyAudio()]);
        await output.finalize();
        return await handle.getFile();
    } catch (error) {
        await output.cancel().catch(() => undefined);
        throw error;
    }

    async function copyVideo() {
        for (let index = 0; index < count; index++) {
            const file = await (await directory.getFileHandle(segmentName(index))).getFile();
            const segment = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
            try {
                const track = await segment.getPrimaryVideoTrack();
                if (!track) throw new Error("本地断点中缺少视频片段");
                const decoderConfig = await track.getDecoderConfig();
                if (!decoderConfig) throw new Error("无法读取片段编码信息");
                for await (const packet of new EncodedPacketSink(track).packets()) await video.add(packet.clone({ timestamp: index * GOP_SECONDS + packet.timestamp }), { decoderConfig });
            } finally {
                segment.dispose();
            }
        }
        video.close();
    }

    async function copyAudio() {
        if (!audio) return;
        if (audioEncoded) {
            const decoderConfig = await audio.getDecoderConfig();
            if (!decoderConfig) throw new Error("无法读取源视频音轨");
            for await (const packet of new EncodedPacketSink(audio).packets()) {
                if (packet.timestamp >= offset + duration) break;
                if (packet.timestamp >= offset - TIMESTAMP_EPSILON) await audioEncoded.add(packet.clone({ timestamp: Math.max(0, packet.timestamp - offset) }), { decoderConfig });
            }
            audioEncoded.close();
        } else if (audioDecoded) {
            if (!(await audio.canDecode())) throw new Error("当前浏览器无法保留该视频的音轨");
            for await (const sample of new AudioSampleSink(audio).samples(offset, offset + duration)) {
                try {
                    sample.setTimestamp(sample.timestamp - offset);
                    await audioDecoded.add(sample);
                } finally {
                    sample.close();
                }
            }
            audioDecoded.close();
        }
    }
}
