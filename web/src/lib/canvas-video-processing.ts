export type CanvasVideoOperation = "interpolate" | "upscale";
export type CanvasVideoPreset = "60fps" | "2k" | "4k";

export type CanvasVideoJob = {
    id: string;
    sourceNodeId: string;
    operation: CanvasVideoOperation;
    preset: CanvasVideoPreset;
};

export type CanvasVideoResult = {
    storageKey: string;
    url: string;
    width: number;
    height: number;
    durationMs: number;
    bytes: number;
};

export type CanvasVideoOutput = Pick<CanvasVideoResult, "width" | "height" | "durationMs" | "bytes">;
export type CanvasVideoInfo = { width: number; height: number; fps: number; durationMs: number };

export const CANVAS_VIDEO_PART_BYTES = 5 * 1024 * 1024; // Minimum non-final S3 multipart part.
export const CANVAS_VIDEO_FPS = 60;

export function canvasVideoOutputSize(width: number, height: number, preset: CanvasVideoPreset) {
    const landscape = width >= height;
    const [long, short] = preset === "4k" ? [3840, 2160] : [2560, 1440];
    const scale = preset === "60fps" ? 1 : Math.min((landscape ? long : short) / width, (landscape ? short : long) / height);
    return { width: Math.max(2, Math.round((width * scale) / 2) * 2), height: Math.max(2, Math.round((height * scale) / 2) * 2), scale };
}

export function parseCanvasVideoJob(value: unknown): CanvasVideoJob | null {
    if (!value || typeof value !== "object") return null;
    const { id, sourceNodeId, operation, preset } = value as Partial<CanvasVideoJob>;
    if (typeof id !== "string" || !/^video-[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/.test(id) || typeof sourceNodeId !== "string" || !sourceNodeId) return null;
    if (operation === "interpolate" && preset === "60fps") return { id, sourceNodeId, operation, preset };
    if (operation === "upscale" && (preset === "2k" || preset === "4k")) return { id, sourceNodeId, operation, preset };
    return null;
}
