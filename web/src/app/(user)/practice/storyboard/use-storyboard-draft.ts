"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { emptyStoryboard, isStoryboardId, readStoryboardAnalysis, readStoryboardModelJson, readStoryboardModelPlan, type StoryboardAction, type StoryboardDraft, type StoryboardJob, type StoryboardMode } from "@/lib/practice-storyboard";
import { storyboardImagePrompt } from "@/lib/practice-storyboard-prompts";
import { storyboardApi, pollStoryboardTask, StoryboardTaskError } from "@/services/api/practice-storyboard";
import { parseServerMediaUrl, uploadServerMedia } from "@/services/server-media-storage";

const INCOMPLETE_MODEL_CONTENT = "这一步没有得到完整内容，请重试";

export function useStoryboardDraft() {
    const [draft, setDraft] = useState(() => emptyStoryboard(""));
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [saving, setSaving] = useState(false);
    const current = useRef(draft);
    const revision = useRef(0);
    const writes = useRef(Promise.resolve());
    const active = useRef(new Map<string, AbortController>());

    const replace = useCallback((next: StoryboardDraft) => {
        current.current = next;
        setDraft(next);
    }, []);

    const checkpoint = useCallback(() => {
        const snapshot = current.current;
        if (!snapshot.id) return Promise.resolve();
        const pending = writes.current
            .catch(() => undefined)
            .then(async () => {
                const jobs = { ...snapshot.jobs };
                for (const [action, job] of Object.entries(jobs)) {
                    // The next page should reconnect to the same request after a transport failure.
                    if (job?.connectionLost) jobs[action as StoryboardAction] = { requestId: job.requestId, task: job.task };
                }
                const saved = await storyboardApi.save({ ...snapshot, jobs, revision: revision.current });
                revision.current = saved.revision;
            });
        writes.current = pending;
        setSaving(true);
        void pending
            .then(
                () => setError(""),
                (cause: Error) => setError(cause.message),
            )
            .finally(() => {
                if (writes.current === pending) setSaving(false);
            });
        return pending;
    }, []);

    const edit = useCallback(
        (update: (draft: StoryboardDraft) => StoryboardDraft, save = true) => {
            const previous = current.current;
            const next = update(previous);
            if (next === previous) return Promise.resolve();
            if (!next.id) next.id = crypto.randomUUID();
            replace(next);
            if (!previous.id) window.history.replaceState(null, "", "?id=" + next.id);
            return save ? checkpoint() : Promise.resolve();
        },
        [replace, checkpoint],
    );

    const open = useCallback(
        async (id?: string, mode?: StoryboardMode, signal?: AbortSignal) => {
            setLoading(true);
            setError("");
            const tasks = active.current;
            tasks.forEach((controller) => controller.abort());
            tasks.clear();
            try {
                await writes.current;
                if (signal?.aborted) return;
                const saved = id ? await storyboardApi.get(id, signal) : emptyStoryboard("", mode);
                if (signal?.aborted) return;
                const next = resumeDraft(saved);
                revision.current = next.revision;
                replace(next);
                window.history.replaceState(null, "", id ? "?id=" + id : window.location.pathname);
            } catch (cause) {
                if (!signal?.aborted) setError(cause instanceof Error ? cause.message : "读取分镜记录失败");
            } finally {
                if (!signal?.aborted) setLoading(false);
            }
        },
        [replace],
    );

    useEffect(() => {
        const controller = new AbortController();
        const tasks = active.current;
        const loadCurrent = () => {
            const id = new URL(window.location.href).searchParams.get("id");
            void open(isStoryboardId(id) ? id : undefined, undefined, controller.signal);
        };
        const pauseTasks = () => {
            tasks.forEach((task) => task.abort());
            tasks.clear();
        };
        const restorePage = (event: PageTransitionEvent) => {
            if (event.persisted) loadCurrent();
        };
        window.addEventListener("pagehide", pauseTasks);
        window.addEventListener("pageshow", restorePage);
        loadCurrent();
        return () => {
            controller.abort();
            pauseTasks();
            window.removeEventListener("pagehide", pauseTasks);
            window.removeEventListener("pageshow", restorePage);
        };
    }, [open]);

    const run = useCallback(
        async (action: StoryboardAction, job: StoryboardJob) => {
            const id = current.current.id;
            const key = id + ":" + job.requestId;
            if (active.current.has(key)) return;
            const controller = new AbortController();
            const { signal } = controller;
            active.current.set(key, controller);
            let task = job.task;
            const belongsToDraft = () => !signal.aborted && current.current.id === id && current.current.jobs[action]?.requestId === job.requestId;
            const updateJob = (job: StoryboardJob, save = true) => edit((value) => ({ ...value, jobs: { ...value.jobs, [action]: job } }), save);
            try {
                await writes.current;
                if (!belongsToDraft()) return;
                if (!task) {
                    task = await storyboardApi.submit(id, action, signal);
                    if (!belongsToDraft()) return;
                    await updateJob({ ...job, task });
                }
                const response = await pollStoryboardTask(task, signal, job.needsReview);
                if (!belongsToDraft()) return;
                let output: Partial<StoryboardDraft>;
                if (action === "analysis" || action === "plan") {
                    try {
                        const input = readStoryboardModelJson(String(response.result.content || ""));
                        const { mode, assets } = current.current;
                        if (action === "analysis") {
                            output = { stage: 1, analysis: readStoryboardAnalysis(input, assets) };
                        } else {
                            const plan = readStoryboardModelPlan(input);
                            output = { stage: 3, plan, prompts: [storyboardImagePrompt(plan, mode, assets)], results: [] };
                        }
                    } catch {
                        throw new StoryboardTaskError(action === "plan" ? "AI 没有给出完整的九宫格方案，请重试" : INCOMPLETE_MODEL_CONTENT, true);
                    }
                } else {
                    const image = response.result;
                    const url = String(image.serverUrl || image.url || image.remoteUrl || image.dataUrl || "");
                    if (!url) throw new StoryboardTaskError("没有收到可查看的图片，请重试", true);
                    const stored = parseServerMediaUrl(url);
                    const resultUrl = stored?.storageKey.startsWith("permanent/") ? stored.url : (await uploadServerMedia(url, "image")).url;
                    const index = Number(action.slice("board-".length));
                    output = { results: current.current.results.map((previous, i) => (i === index ? { url: resultUrl, model: response.model || task?.model } : previous)) };
                }
                if (!belongsToDraft()) return;
                await edit((value) => {
                    const jobs = { ...value.jobs };
                    delete jobs[action];
                    return { ...value, ...output, jobs };
                });
            } catch (cause) {
                if (!belongsToDraft()) return;
                if (cause instanceof TypeError) {
                    await updateJob({ requestId: job.requestId, task, error: "连接中断，可继续查询原任务", connectionLost: true }, false);
                    return;
                }
                const message = cause instanceof Error ? cause.message : "任务处理失败，请重试";
                await updateJob({ requestId: job.requestId, task, error: message, mayRetry: cause instanceof StoryboardTaskError && cause.mayRetry, needsReview: cause instanceof StoryboardTaskError && cause.needsReview }).catch(() => undefined);
            } finally {
                if (active.current.get(key) === controller) active.current.delete(key);
            }
        },
        [edit],
    );

    useEffect(() => {
        if (loading) return;
        for (const [action, job] of Object.entries(draft.jobs)) {
            if (job && !job.error) void run(action as StoryboardAction, job);
        }
    }, [draft.jobs, loading, run]);

    const retry = (action: StoryboardAction) =>
        edit((value) => {
            const job = value.jobs[action];
            if (!job?.error) return value;
            // Recheck the saved result once for plans rejected by the old parser.
            const recheckPlan = action === "plan" && job.task?.type === "text" && job.error === INCOMPLETE_MODEL_CONTENT;
            const next = job.mayRetry && !recheckPlan ? { requestId: crypto.randomUUID() } : { ...job, error: undefined, connectionLost: undefined };
            return { ...value, jobs: { ...value.jobs, [action]: next } };
        });

    return { draft, loading, saving, error, edit, open, retry, checkpoint };
}

function resumeDraft(draft: StoryboardDraft): StoryboardDraft {
    if (draft.stage === 4) return draft;
    if ((draft.plan?.boards.length ?? 0) > 1 || (draft.stage === 2 && (!draft.plan || draft.jobs.plan))) {
        return { ...draft, stage: draft.analysis ? 1 : 0, plan: undefined, prompts: [], results: [] };
    }
    if (draft.stage === 2 && draft.plan) {
        return { ...draft, stage: 3, prompts: [storyboardImagePrompt(draft.plan, draft.mode, draft.assets)] };
    }
    return draft;
}
