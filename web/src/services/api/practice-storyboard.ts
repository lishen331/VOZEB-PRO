import type { StoryboardAction, StoryboardDraft, StoryboardHistoryEntry, StoryboardTask } from "@/lib/practice-storyboard";

const endpoint = "/api/practice/storyboard";

async function request<T>(url: string, options?: RequestInit) {
    const response = await fetch(url, { cache: "no-store", ...options });
    const payload = (await response.json().catch(() => ({}))) as { data?: T; msg?: string };
    if (!response.ok || payload.data == null) throw new Error(payload.msg || "分镜工作台请求失败，请重试");
    return payload.data;
}

function send(method: "PUT" | "POST", input: unknown, signal?: AbortSignal) {
    const body = JSON.stringify(input);
    return { method, body, signal, keepalive: new Blob([body]).size < 64 * 1024, headers: { "Content-Type": "application/json" } };
}

export const storyboardApi = {
    get: (id: string, signal?: AbortSignal) => request<StoryboardDraft>(endpoint + "?id=" + encodeURIComponent(id), { signal }),
    list: () => request<StoryboardHistoryEntry[]>(endpoint),
    save: (draft: StoryboardDraft) => request<StoryboardDraft>(endpoint, send("PUT", draft)),
    submit: (id: string, action: StoryboardAction, signal: AbortSignal) => request<StoryboardTask>(endpoint, send("POST", { id, action }, signal)),
};

export class StoryboardTaskError extends Error {
    constructor(
        message: string,
        readonly mayRetry = false,
        readonly needsReview = false,
    ) {
        super(message);
    }
}

type TaskStatus = { status: string; model?: string; error?: string; needsReview?: boolean; result?: Record<string, unknown> };

async function taskStatus(task: StoryboardTask, signal: AbortSignal, recover = false) {
    const url = `/api/${task.type}-tasks/${encodeURIComponent(task.id)}`;
    const response = await fetch(url, {
        cache: "no-store",
        signal,
        ...(recover && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "recover" }) }),
    });
    const payload = (await response.json().catch(() => ({}))) as { task?: TaskStatus; error?: string };
    if (!response.ok || !payload.task) {
        const missingTextTask = !recover && task.type === "text" && response.status === 404;
        throw new StoryboardTaskError(payload.error || "查询原任务失败，请稍后查看", missingTextTask, recover);
    }
    return payload.task;
}

export async function pollStoryboardTask(task: StoryboardTask, signal: AbortSignal, recover = false) {
    const startedAt = Date.now();
    let status = await taskStatus(task, signal, recover);
    while (!signal.aborted) {
        if (status.status === "error" || status.status === "cancelled") throw new StoryboardTaskError(status.error || "生成任务失败", true);
        if (status.needsReview) throw new StoryboardTaskError("上游结果待确认，可查询原任务", false, true);
        if (status.status === "success") return { ...status, result: status.result || {} };
        if (Date.now() - startedAt >= 20 * 60_000) break;
        await new Promise((resolve) => setTimeout(resolve, 1800));
        signal.throwIfAborted();
        status = await taskStatus(task, signal);
    }
    throw new StoryboardTaskError("任务仍在后台运行，请稍后查询");
}
