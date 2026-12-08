"use client";

import { useEffect, useState } from "react";
import { Film, Loader2, RotateCcw, X } from "lucide-react";
import { useUserStore } from "@/stores/use-user-store";
import { cancelCanvasVideoJob, recoverCanvasVideoJob, startCanvasVideoJob, useCanvasVideoJobView } from "@/lib/canvas-video-job-runtime";
import type { CanvasVideoJob, CanvasVideoResult } from "@/lib/canvas-video-processing";

const stage = {
    queued: "等待本机显卡",
    preparing: "准备视频和模型",
    processing: "正在处理",
    packing: "正在封装视频",
    uploading: "正在保存到 OSS",
};

export function CanvasVideoProcessingResult({ job, projectId, visible, awaitingSave, onComplete }: { job: CanvasVideoJob; projectId: string; visible: boolean; awaitingSave: boolean; onComplete: (id: string, result: CanvasVideoResult) => void }) {
    const userId = useUserStore((state) => state.user?.id || "");
    const view = useCanvasVideoJobView(job.id);
    const [cancelling, setCancelling] = useState(false);
    const [error, setError] = useState("");
    useEffect(() => {
        if (view?.phase === "complete") onComplete(job.id, view.result);
    }, [job.id, onComplete, view]);
    useEffect(() => {
        if (!userId || !visible || awaitingSave) return;
        const controller = new AbortController();
        recoverCanvasVideoJob(userId, projectId, job, controller.signal);
        return () => controller.abort();
    }, [job, projectId, userId, visible, awaitingSave]);
    if (!visible) return null;
    const phase = view?.phase || "queued";
    const percent = view && "percent" in view ? view.percent : undefined;
    const failed = view?.phase === "failed";
    const stopped = phase === "cancelled";
    return (
        <div className="flex h-full min-h-0 flex-col items-center justify-center gap-2 px-3 text-center" data-canvas-video-processing={phase}>
            {failed || stopped ? <Film className="size-6 opacity-60" aria-hidden /> : <Loader2 className="size-5 opacity-75 motion-safe:animate-spin" aria-hidden />}
            <div className="text-sm font-medium" role="status">
                {awaitingSave ? "正在保存任务" : cancelling ? "正在取消" : phase === "failed" ? (failed ? view.message : "处理失败") : stopped ? "已取消" : phase === "complete" ? "已保存" : `${stage[phase]}${percent === undefined ? "" : ` ${percent}%`}`}
            </div>
            {percent === undefined ? null : <progress aria-label={phase === "uploading" ? "上传进度" : "处理进度"} value={percent} max={100} className="h-1.5 w-2/3 rounded-full accent-blue-500" />}
            {error ? (
                <p className="text-xs text-red-400" role="alert">
                    {error}
                </p>
            ) : null}
            {awaitingSave ? null : failed || stopped ? (
                <button type="button" className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs hover:bg-current/10" onPointerDown={(event) => event.stopPropagation()} onClick={() => startCanvasVideoJob(userId, projectId, job)}>
                    <RotateCcw className="size-3" />
                    重试
                </button>
            ) : phase !== "complete" ? (
                <button
                    type="button"
                    disabled={cancelling}
                    className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs hover:bg-current/10"
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={() => {
                        setError("");
                        setCancelling(true);
                        void cancelCanvasVideoJob(userId, projectId, job)
                            .catch(() => setError("取消操作未完成，请重试"))
                            .finally(() => setCancelling(false));
                    }}
                >
                    <X className="size-3" />
                    取消
                </button>
            ) : null}
        </div>
    );
}
