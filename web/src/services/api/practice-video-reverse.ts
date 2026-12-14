import { VIDEO_REVERSE_PATH, type VideoReverseRecord } from "@/lib/practice-video-reverse";
import { GenerationTaskNeedsReviewError, GenerationTaskTerminalError } from "./generation-task-state";
import { throwIfClientSessionExpired } from "./session-expiration";
import { recoverTextGenerationTask } from "./text";

const endpoint = `/api${VIDEO_REVERSE_PATH}`;

async function send<T>(url: string, init?: RequestInit) {
    const response = await fetch(url, { cache: "no-store", ...init });
    throwIfClientSessionExpired(response);
    const payload = (await response.json().catch(() => null)) as { code: number; data: T; msg: string } | null;
    if (!response.ok || !payload || payload.code !== 0) throw new Error(payload?.msg || "视频练习暂时无法连接");
    return payload.data;
}

export function listVideoReverseRecords(signal?: AbortSignal) {
    return send<VideoReverseRecord[]>(endpoint, { signal });
}

export function getVideoReverseRecord(id: string, signal?: AbortSignal) {
    return send<VideoReverseRecord>(`${endpoint}?id=${encodeURIComponent(id)}`, { signal });
}

export function submitVideoReverseRecord(sourceKey: string, note: string, requestId: string) {
    return send<VideoReverseRecord>(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sourceKey, note, requestId }) });
}

export async function checkVideoReverseRecord(id: string) {
    try {
        await recoverTextGenerationTask(id);
    } catch (error) {
        if (!(error instanceof GenerationTaskNeedsReviewError || error instanceof GenerationTaskTerminalError)) throw error;
    }
    return getVideoReverseRecord(id);
}
