"use client";

import { CANVAS_VIDEO_PART_BYTES, type CanvasVideoOutput, type CanvasVideoResult } from "@/lib/canvas-video-processing";

type Saved = Pick<CanvasVideoResult, "storageKey" | "url" | "bytes"> & Partial<CanvasVideoOutput>;
export type CanvasVideoUploadState = { uploadId?: string; output?: Saved | null; parts?: Array<{ part: number; bytes: number }>; expired?: boolean };

export class CanvasVideoJobRequestError extends Error {
    constructor(
        readonly status: number,
        message: string,
    ) {
        super(message);
    }
}

export function canvasVideoJobUrl(projectId: string, jobId: string) {
    return `/api/canvas/projects/${encodeURIComponent(projectId)}/video-jobs/${encodeURIComponent(jobId)}`;
}

async function call(url: string, signal: AbortSignal, method = "GET", body?: BodyInit) {
    const response = await fetch(url, { method, body, signal, cache: "no-store", headers: typeof body === "string" ? { "Content-Type": "application/json" } : undefined });
    const payload = await response.json().catch(() => null);
    if (!response.ok || payload?.code !== 0) throw new CanvasVideoJobRequestError(response.status, payload?.msg || "视频保存失败");
    return payload.data as CanvasVideoUploadState;
}

export async function getCanvasVideoJob(url: string, signal: AbortSignal) {
    return call(url, signal);
}

export async function uploadCanvasVideo(url: string, file: File, info: CanvasVideoOutput, signal: AbortSignal, getUploadId: () => string, setUploadId: (id: string) => void, onProgress: (percent: number) => void) {
    let id = getUploadId();
    const withId = () => `${url}?uploadId=${encodeURIComponent(id)}`;
    const begin = async () => {
        const started = await call(url, signal, "POST", JSON.stringify(info));
        if (!started.output) {
            if (!started.uploadId) throw new Error("OSS 上传会话不可用");
            id = started.uploadId;
            setUploadId(id);
        }
        return started;
    };
    let state = id ? await call(withId(), signal) : await begin();
    if (state.expired) state = await begin();
    if (state.output) return { ...info, ...state.output };
    if (id && state.parts === undefined) state = { parts: [] };
    const parts = new Map(state.parts?.map(({ part, bytes }) => [part, bytes]));
    for (let offset = 0, part = 1; offset < file.size; offset += CANVAS_VIDEO_PART_BYTES, part++) {
        const slice = file.slice(offset, offset + CANVAS_VIDEO_PART_BYTES);
        if (parts.get(part) !== slice.size) await call(`${withId()}&part=${part}`, signal, "PUT", slice);
        onProgress(Math.floor(((offset + slice.size) / file.size) * 100));
    }
    const completed = await call(withId(), signal, "POST", JSON.stringify(info));
    if (!completed.output) throw new Error("OSS 尚未确认视频结果");
    return { ...info, ...completed.output };
}

export async function abortCanvasVideoUpload(url: string, uploadId: string) {
    await call(`${url}?uploadId=${encodeURIComponent(uploadId)}`, new AbortController().signal, "DELETE");
}
