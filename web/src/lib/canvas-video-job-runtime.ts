"use client";

import { useCallback, useSyncExternalStore } from "react";
import { abortCanvasVideoUpload, CanvasVideoJobRequestError, canvasVideoJobUrl, getCanvasVideoJob, uploadCanvasVideo } from "@/services/api/canvas-video-jobs";
import type { CanvasVideoJob, CanvasVideoOutput, CanvasVideoResult } from "./canvas-video-processing";

type Pending = { job: CanvasVideoJob; projectId: string; userId: string; output?: CanvasVideoOutput; uploadId?: string; paused?: boolean };
type JobView = { phase: "queued" | "preparing" | "packing" | "cancelled" } | { phase: "processing" | "uploading"; percent: number } | { phase: "failed"; message: string } | { phase: "complete"; result: CanvasVideoResult };

const KEY = "vozeb:canvas-video-jobs";
const DEVICE_LOCK = "vozeb:canvas-video-processing";
const serverSnapshot = () => undefined;
const jobs = new Map<string, { controller: AbortController; item: Pending; settled: Promise<void> }>();
const listeners = new Map<string, Set<() => void>>();
const views = new Map<string, JobView>();
let channel: BroadcastChannel | undefined;
let activeUser = "";

function inbox(userId: string): Pending[] {
    return Object.keys(localStorage)
        .filter((key) => key.startsWith(`${KEY}:${userId}:`))
        .flatMap((key) => {
            try {
                const item = JSON.parse(localStorage.getItem(key) || "null") as Pending | null;
                return item?.userId === userId ? [item] : [];
            } catch {
                return [];
            }
        });
}

function storedJob(userId: string, jobId: string): Pending | undefined {
    try {
        return (JSON.parse(localStorage.getItem(`${KEY}:${userId}:${jobId}`) || "null") as Pending | null) || undefined;
    } catch {
        return undefined;
    }
}

function write(item: Pending, remove = false) {
    const key = `${KEY}:${item.userId}:${item.job.id}`;
    if (remove) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(item));
}

function update(id: string, view: JobView, broadcast = true) {
    const previous = views.get(id);
    if (previous?.phase === view.phase && ("percent" in view ? "percent" in previous && previous.percent === view.percent : !("result" in view) && !("message" in view))) return;
    views.set(id, view);
    listeners.get(id)?.forEach((callback) => callback());
    if (broadcast) channel?.postMessage({ userId: activeUser, id, view });
}

export function connectCanvasVideoJobs(userId: string) {
    if (activeUser === userId) return;
    jobs.forEach(({ controller }) => controller.abort());
    views.clear();
    channel?.close();
    activeUser = userId;
    if (!userId) return;
    channel = new BroadcastChannel(KEY);
    channel.onmessage = ({ data }) => {
        if (data.userId !== activeUser || !data.id) return;
        if (data.cancel) jobs.get(data.id)?.controller.abort();
        else if (data.view && (jobs.has(data.id) || listeners.has(data.id))) update(data.id, data.view as JobView, false);
    };
    for (const item of inbox(userId)) {
        if (item.paused) update(item.job.id, { phase: "cancelled" }, false);
        else start(item);
    }
}

export function startCanvasVideoJob(userId: string, projectId: string, job: CanvasVideoJob) {
    connectCanvasVideoJobs(userId);
    const stored = storedJob(userId, job.id);
    if (stored) {
        const item = { ...stored, paused: false };
        write(item);
        start(item);
    } else start({ userId, projectId, job });
}

export function recoverCanvasVideoJob(userId: string, projectId: string, job: CanvasVideoJob, signal: AbortSignal) {
    connectCanvasVideoJobs(userId);
    if (views.has(job.id) || jobs.has(job.id)) return;
    if (storedJob(userId, job.id)?.paused) {
        update(job.id, { phase: "cancelled" }, false);
        return;
    }
    void getCanvasVideoJob(canvasVideoJobUrl(projectId, job.id), signal)
        .then(({ output }) => {
            if (signal.aborted || views.has(job.id)) return;
            if (output) update(job.id, { phase: "complete", result: { width: 0, height: 0, durationMs: 0, ...output } }, false);
            else update(job.id, { phase: "failed", message: "可以在这台设备上恢复处理" }, false);
        })
        .catch((error: unknown) => {
            if (!signal.aborted && !views.has(job.id)) update(job.id, { phase: "failed", message: error instanceof Error ? error.message : "任务状态读取失败" }, false);
        });
}

function start(item: Pending) {
    const { job, userId, projectId } = item;
    const id = job.id;
    if (jobs.has(id)) return;
    if (!navigator.locks || !navigator.storage?.getDirectory || !window.VideoEncoder || !window.VideoDecoder || !navigator.gpu) {
        update(id, { phase: "failed", message: "当前设备不支持本机视频处理，请用开启硬件加速的 Chrome 或 Edge" });
        return;
    }
    const controller = new AbortController();
    const signal = controller.signal;
    const url = canvasVideoJobUrl(projectId, id);
    const directory = `vozeb-video-${id}`;
    write(item);
    update(id, { phase: "queued" });

    const settled = navigator.locks
        .request(DEVICE_LOCK, { signal }, () =>
            navigator.locks.request(`${KEY}:${id}`, { signal }, async () => {
                let root: FileSystemDirectoryHandle | undefined;
                try {
                    const latest = storedJob(userId, id);
                    if (!latest || latest.paused) return;
                    Object.assign(item, latest);
                    update(id, { phase: "preparing" });
                    const state = await getCanvasVideoJob(url, signal);
                    if (state.output && !item.output) {
                        const root = await navigator.storage.getDirectory();
                        await root.removeEntry(directory, { recursive: true }).catch(() => undefined);
                        update(id, { phase: "complete", result: { width: 0, height: 0, durationMs: 0, ...state.output } });
                        return;
                    }
                    root = await navigator.storage.getDirectory();
                    if (!state.output) {
                        write(item);
                        item.output ||= await runWorker(job, new URL(`${url}?source=1`, location.href).href, directory, signal);
                        write(item);
                    }
                    const output = item.output!;
                    const result = state.output
                        ? { ...output, ...state.output }
                        : await uploadCanvasVideo(
                              url,
                              await (await (await root.getDirectoryHandle(directory)).getFileHandle("result.mp4")).getFile(),
                              output,
                              signal,
                              () => item.uploadId || "",
                              (uploadId) => {
                                  item.uploadId = uploadId;
                                  write(item);
                              },
                              (percent) => update(id, { phase: "uploading", percent }),
                          );
                    update(id, { phase: "complete", result });
                    await root.removeEntry(directory, { recursive: true }).catch(() => undefined);
                } catch (error) {
                    if (signal.aborted) return;
                    if (error instanceof CanvasVideoJobRequestError && error.status === 404) {
                        if (item.uploadId) await abortCanvasVideoUpload(url, item.uploadId).catch(() => undefined);
                        root ||= await navigator.storage.getDirectory();
                        await root.removeEntry(directory, { recursive: true }).catch(() => undefined);
                        write(item, true);
                    }
                    update(id, { phase: "failed", message: error instanceof Error ? error.message : "本机视频任务失败" });
                }
            }),
        )
        .then(() => undefined)
        .catch((error: unknown) => {
            if (!signal.aborted) update(id, { phase: "failed", message: error instanceof Error ? error.message : "无法启动本机视频任务" });
        })
        .finally(() => {
            if (jobs.get(id)?.controller === controller) jobs.delete(id);
            if (!listeners.has(id)) views.delete(id);
        });
    jobs.set(id, { controller, item, settled });
}

function runWorker(job: CanvasVideoJob, sourceUrl: string, directory: string, signal: AbortSignal) {
    return new Promise<CanvasVideoOutput>((resolve, reject) => {
        const worker = new Worker(new URL("./canvas-video-processing.worker.ts", import.meta.url), { type: "module" });
        const cleanup = () => {
            signal.removeEventListener("abort", abort);
            worker.terminate();
        };
        const abort = () => {
            cleanup();
            reject(signal.reason);
        };
        signal.addEventListener("abort", abort, { once: true });
        if (signal.aborted) return abort();
        worker.onerror = (event) => {
            cleanup();
            reject(new Error(event.message || "本地视频引擎加载失败"));
        };
        worker.onmessage = ({ data }) => {
            if (data.type === "progress") update(job.id, { phase: "processing", percent: data.percent });
            if (data.type === "packing") update(job.id, { phase: "packing" });
            if (data.type === "result") {
                cleanup();
                resolve(data.output as CanvasVideoOutput);
            }
            if (data.type === "error") {
                cleanup();
                reject(new Error(data.message));
            }
        };
        worker.postMessage({ job, sourceUrl, directory });
    });
}

export async function cancelCanvasVideoJob(userId: string, projectId: string, job: CanvasVideoJob, discard = false) {
    const running = jobs.get(job.id);
    const item = storedJob(userId, job.id) || { userId, projectId, job };
    write({ ...item, paused: true });
    channel?.postMessage({ userId, id: job.id, cancel: true });
    running?.controller.abort();
    await running?.settled;
    await navigator.locks.request(`${KEY}:${job.id}`, async () => {
        const latest = storedJob(userId, job.id) || item;
        const root = await navigator.storage.getDirectory();
        await root.removeEntry(`vozeb-video-${job.id}`, { recursive: true }).catch(() => undefined);
        if (latest.uploadId) await abortCanvasVideoUpload(canvasVideoJobUrl(projectId, job.id), latest.uploadId);
        write({ userId, projectId, job, paused: true }, discard);
        update(job.id, { phase: "cancelled" });
        if (!listeners.has(job.id)) views.delete(job.id);
    });
}

export async function discardCanvasVideoJobs(userId: string, projectId: string, jobIds?: Set<string>) {
    await Promise.all(
        inbox(userId)
            .filter((item) => item.projectId === projectId && (!jobIds || jobIds.has(item.job.id)))
            .map((item) => cancelCanvasVideoJob(userId, projectId, item.job, true)),
    );
}

export function acknowledgeCanvasVideoJob(userId: string, jobId: string) {
    const item = storedJob(userId, jobId);
    if (item) write(item, true);
}

export function useCanvasVideoJobView(id: string) {
    const subscribe = useCallback(
        (callback: () => void) => {
            const group = listeners.get(id) || new Set<() => void>();
            group.add(callback);
            listeners.set(id, group);
            return () => {
                group.delete(callback);
                if (!group.size) {
                    listeners.delete(id);
                    if (!jobs.has(id)) views.delete(id);
                }
            };
        },
        [id],
    );
    return useSyncExternalStore(subscribe, () => views.get(id), serverSnapshot);
}
