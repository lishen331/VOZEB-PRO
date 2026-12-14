"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Check, ChevronRight, CircleAlert, Clapperboard, Clock3, Copy, FileVideo, History, LoaderCircle, Play, Plus, Upload, X } from "lucide-react";

import { Drawer } from "@/components/gamma-ui/gamma-ant-modal";
import { GammaButton, GammaIconButton } from "@/components/gamma-ui/gamma-button";
import { isCreativeUploadMimeType } from "@/lib/creative-upload";
import { VIDEO_REVERSE_MAX_BYTES, VIDEO_REVERSE_MAX_SECONDS, VIDEO_REVERSE_TITLE, renderVideoReversePrompt, videoReverseTime, type VideoReverseRecord } from "@/lib/practice-video-reverse";
import { checkVideoReverseRecord, getVideoReverseRecord, listVideoReverseRecords, submitVideoReverseRecord } from "@/services/api/practice-video-reverse";
import { serverMediaUrl, uploadServerMedia } from "@/services/server-media-storage";

import styles from "./video-reverse-workbench.module.css";

const INPUT_STYLE = "w-full resize-y rounded-xl bg-[var(--gm-wash)] px-3 py-2.5 text-sm leading-relaxed outline-none focus-visible:ring-2 focus-visible:ring-[var(--gm-accent)]";
const PANEL_STYLE = "min-w-0 rounded-2xl border border-[var(--gm-border)] bg-[var(--gm-surface)] p-4 sm:p-5";
const isActive = (record?: VideoReverseRecord | null) => !record?.needsReview && (record?.status === "pending" || record?.status === "running");
const WAITING_MESSAGE = {
    checking: "正在检查原任务",
    uploading: "正在上传视频",
    submitting: "正在提交分析",
    pending: "正在准备分析",
    running: "正在拆分镜头并观察画面",
};
const HISTORY_DATE = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" });
const HISTORY_STATUS = {
    pending: { label: "排队中", icon: Clock3, color: "text-[var(--gm-accent)]" },
    running: { label: "分析中", icon: LoaderCircle, color: "text-[var(--gm-accent)]" },
    success: { label: "已完成", icon: Check, color: "text-[var(--gm-success)]" },
    error: { label: "分析失败", icon: CircleAlert, color: "text-[var(--gm-danger)]" },
    cancelled: { label: "已取消", icon: X, color: "text-[var(--gm-text-3)]" },
    review: { label: "待检查", icon: Clock3, color: "text-[var(--gm-warning)]" },
};
type SourceVideo = { name: string; url: string } & ({ key: string; file?: File } | { key?: undefined; file: File });

function setTaskInUrl(id?: string) {
    const url = new URL(window.location.href);
    if (id) url.searchParams.set("id", id);
    else url.searchParams.delete("id");
    if (url.href !== window.location.href) window.history.replaceState(null, "", url);
}

export default function VideoReverseWorkbench() {
    const workbench = useRef<HTMLElement>(null);
    const video = useRef<HTMLVideoElement>(null);
    const fileInput = useRef<HTMLInputElement>(null);
    const uploadButton = useRef<HTMLButtonElement>(null);
    const focusUpload = useRef(false);
    const historyButton = useRef<HTMLButtonElement>(null);
    const busy = useRef(false);
    const requestId = useRef("");
    const [source, setSource] = useState<SourceVideo>();
    const [note, setNote] = useState("");
    const [records, setRecords] = useState<VideoReverseRecord[]>([]);
    const [record, setRecord] = useState<VideoReverseRecord | null>(null);
    const [prompt, setPrompt] = useState("");
    const [phase, setPhase] = useState<"uploading" | "submitting" | "checking" | "">("");
    const [restoring, setRestoring] = useState(true);
    const [showHistory, setShowHistory] = useState(false);
    const [historyUnavailable, setHistoryUnavailable] = useState(false);
    const [error, setError] = useState("");
    const [polledTask, setPolledTask] = useState<{ id: string; status: VideoReverseRecord["status"] }>();
    const [pollErrorId, setPollErrorId] = useState<string>();
    const [copied, setCopied] = useState(false);
    const [preview, setPreview] = useState<"loading" | "ready" | "too-long" | "unavailable">("loading");
    const localPreview = source?.file ? source.url : undefined;
    const restoreHistoryFocus = useCallback((open: boolean) => {
        if (!open) historyButton.current?.focus();
    }, []);

    useEffect(
        () => () => {
            if (localPreview) URL.revokeObjectURL(localPreview);
        },
        [localPreview],
    );

    useEffect(() => {
        if (!source && focusUpload.current) {
            focusUpload.current = false;
            uploadButton.current?.focus();
        }
    }, [source]);

    const updateRecord = useCallback((next: VideoReverseRecord, showInWorkbench = true) => {
        setRecords((old) => (old.some((item) => item.id === next.id) ? old.map((item) => (item.id === next.id ? next : item)) : [next, ...old]));
        if (!showInWorkbench) return;
        setRecord(next);
        setPrompt(next.result ? renderVideoReversePrompt(next.result) : "");
        setCopied(false);
    }, []);

    const followRecord = useCallback((next: VideoReverseRecord) => {
        if (!isActive(next)) return;
        setPollErrorId(undefined);
        setPolledTask({ id: next.id, status: next.status });
    }, []);

    const openRecord = useCallback(
        (next: VideoReverseRecord) => {
            const url = serverMediaUrl(next.sourceKey);
            setTaskInUrl(next.id);
            updateRecord(next);
            followRecord(next);
            if (video.current?.getAttribute("src") !== url) setPreview("loading");
            setSource({ key: next.sourceKey, name: next.fileName, url });
            setNote(next.note);
            setError("");
            requestId.current = "";
        },
        [followRecord, updateRecord],
    );

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        const id = new URL(window.location.href).searchParams.get("id");
        async function restore() {
            const history = await listVideoReverseRecords(signal).catch(() => {
                if (!signal.aborted) setHistoryUnavailable(true);
                return [];
            });
            if (signal.aborted) return;
            setRecords(history);
            try {
                if (!id) return;
                const saved = history.find((item) => item.id === id) ?? (await getVideoReverseRecord(id, signal));
                if (!signal.aborted) openRecord(saved);
            } catch {
                if (!signal.aborted) setError("暂时无法打开这条练习记录，可以从练习记录中重新选择");
            } finally {
                if (!signal.aborted) setRestoring(false);
            }
        }
        void restore();
        return () => controller.abort();
    }, [openRecord]);

    const recordId = record?.id;
    const active = isActive(record);
    const pollError = Boolean(recordId && pollErrorId === recordId);
    useEffect(() => {
        if (!polledTask) return;
        const { id } = polledTask;
        const controller = new AbortController();
        let lastStatus = polledTask.status;
        let timer: ReturnType<typeof setTimeout>;
        async function poll() {
            try {
                const next = await getVideoReverseRecord(id, controller.signal);
                if (controller.signal.aborted) return;
                const stillActive = isActive(next);
                if (!stillActive || next.status !== lastStatus) {
                    const isViewingTask = new URLSearchParams(window.location.search).get("id") === id;
                    updateRecord(next, isViewingTask);
                    lastStatus = next.status;
                }
                if (stillActive) {
                    timer = setTimeout(poll, 2000);
                } else {
                    setPolledTask((current) => (current === polledTask ? undefined : current));
                }
            } catch {
                if (!controller.signal.aborted) setPollErrorId(id);
            }
        }
        void poll();
        return () => {
            controller.abort();
            clearTimeout(timer);
        };
    }, [polledTask, updateRecord]);

    function clearSource() {
        setTaskInUrl();
        setSource(undefined);
        setRecord(null);
        setPrompt("");
        setCopied(false);
        setError("");
        setPollErrorId(undefined);
        setPreview("loading");
        requestId.current = "";
    }

    function startNew() {
        if (busy.current || locked) return;
        focusUpload.current = Boolean(source);
        clearSource();
        setNote("");
        if (!source) uploadButton.current?.focus();
    }

    function choose(file?: File) {
        if (!file || busy.current || locked) return;
        setError("");
        if (!file.size) {
            setError("这个文件是空的，请换一段视频");
            return;
        }
        const mime = file.type.toLowerCase();
        const supported = mime && mime !== "application/octet-stream" ? isCreativeUploadMimeType(mime) && mime.startsWith("video/") : /\.(mp4|mov|webm)$/i.test(file.name);
        if (!supported) {
            setError("请选择 MP4、MOV 或 WebM 视频");
            return;
        }
        if (file.size > VIDEO_REVERSE_MAX_BYTES) {
            setError("请选择 24 MB 以内的视频");
            return;
        }
        clearSource();
        setSource({ name: file.name, file, url: URL.createObjectURL(file) });
    }

    async function start() {
        if (!source || busy.current || locked || record?.needsReview || preview === "loading" || preview === "too-long") return;
        busy.current = true;
        setError("");
        try {
            let key = source.key;
            if (!key && source.file) {
                setPhase("uploading");
                key = (await uploadServerMedia(source.file, "video", VIDEO_REVERSE_MAX_BYTES)).storageKey;
                setSource({ ...source, key });
            }
            if (!key) return;
            setPhase("submitting");
            requestId.current ||= crypto.randomUUID();
            const next = await submitVideoReverseRecord(key, note, requestId.current);
            if (workbench.current) setTaskInUrl(next.id);
            updateRecord(next);
            followRecord(next);
            requestId.current = "";
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : "提交失败，请重试");
        } finally {
            busy.current = false;
            setPhase("");
        }
    }

    async function checkStatus() {
        if (!record?.needsReview || busy.current || locked) return;
        busy.current = true;
        setPhase("checking");
        setError("");
        try {
            const next = await checkVideoReverseRecord(record.id);
            updateRecord(next);
            followRecord(next);
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : "暂时无法检查状态，请稍后再试");
        } finally {
            busy.current = false;
            setPhase("");
        }
    }

    async function copyPrompt() {
        try {
            await navigator.clipboard.writeText(prompt);
            if (new URL(window.location.href).searchParams.get("id") === recordId) setCopied(true);
        } catch {
            if (new URL(window.location.href).searchParams.get("id") === recordId) setError("复制失败，可以选中提示词手动复制");
        }
    }

    const historyLocked = Boolean(phase || restoring);
    const locked = historyLocked || active || Boolean(polledTask);
    const waitingMessage = phase ? WAITING_MESSAGE[phase] : WAITING_MESSAGE[record?.status === "running" ? "running" : "pending"];
    const errorText = error || (preview === "too-long" ? `请选择 ${VIDEO_REVERSE_MAX_SECONDS} 秒以内的视频` : "") || (pollError ? "暂时无法读取进度，可以继续查看这条任务" : record?.error);

    return (
        <main ref={workbench} className="h-full min-h-0 overflow-y-auto bg-[var(--gm-bg)] text-[var(--gm-text)]">
            <div className="mx-auto max-w-[1440px] px-4 py-5 sm:px-6 lg:px-8">
                <header className="mb-5 flex flex-wrap items-center gap-3">
                    <Link
                        href="/practice"
                        className="grid size-10 shrink-0 place-items-center rounded-full border border-[var(--gm-border)] hover:bg-[var(--gm-wash)] focus-visible:outline-2 focus-visible:outline-[var(--gm-accent)]"
                        aria-label="返回无限练习"
                    >
                        <ArrowLeft size={17} />
                    </Link>
                    <h1 className="mr-auto text-xl font-semibold sm:text-2xl">{VIDEO_REVERSE_TITLE}</h1>
                    <div className="ml-auto flex flex-wrap justify-end gap-2">
                        <button
                            ref={historyButton}
                            type="button"
                            aria-haspopup="dialog"
                            aria-expanded={showHistory}
                            onClick={() => setShowHistory(true)}
                            className="inline-flex min-h-10 shrink-0 items-center gap-2 rounded-lg px-3 text-sm font-medium text-[var(--gm-text-2)] ring-1 ring-inset ring-[var(--gm-border)] hover:bg-[var(--gm-wash)] focus-visible:outline-2 focus-visible:outline-[var(--gm-accent)] motion-safe:transition-colors"
                        >
                            <History size={16} aria-hidden="true" />
                            练习记录
                        </button>
                        <GammaButton variant="outline" icon={<Plus size={16} aria-hidden="true" />} disabled={locked || (!source && !note && !error)} onClick={startNew}>
                            新建反推
                        </GammaButton>
                    </div>
                </header>
                <Drawer title="练习记录" open={showHistory} onClose={() => setShowHistory(false)} afterOpenChange={restoreHistoryFocus} size={448} destroyOnHidden rootClassName="motion-reduce:animate-none!">
                    {historyUnavailable && (
                        <p role="alert" className="mb-3 text-sm text-[var(--gm-danger)]">
                            暂时无法读取练习记录，请刷新页面重试。
                        </p>
                    )}
                    {restoring ? (
                        <p role="status" className="flex items-center gap-2 px-3 py-4 text-sm text-[var(--gm-text-2)]">
                            <LoaderCircle size={16} className="motion-safe:animate-spin" aria-hidden="true" /> 正在读取练习记录
                        </p>
                    ) : records.length ? (
                        <>
                            {(phase || polledTask) && records.length > 1 && <p className="mb-3 px-3 text-xs leading-relaxed text-[var(--gm-text-2)]">{phase ? "当前操作完成后即可切换记录。" : "分析会继续，你可以先查看其他记录。"}</p>}
                            <ul className="space-y-1.5">
                                {records.map((item) => {
                                    const current = item.id === record?.id;
                                    const task = current ? record : item;
                                    const status = task.needsReview ? "review" : task.status;
                                    const { label, icon: StatusIcon, color } = HISTORY_STATUS[status];
                                    const date = new Date(task.createdAt);
                                    return (
                                        <li key={task.id}>
                                            <button
                                                type="button"
                                                aria-current={current || undefined}
                                                className="group flex min-h-16 w-full min-w-0 items-center gap-3 rounded-xl p-3 text-left enabled:hover:bg-[var(--gm-wash)] aria-[current=true]:bg-[var(--gm-accent-soft)] aria-[current=true]:ring-1 aria-[current=true]:ring-inset aria-[current=true]:ring-[var(--gm-accent-ring)] focus-visible:outline-2 focus-visible:outline-[var(--gm-accent)] motion-safe:transition-colors"
                                                disabled={historyLocked}
                                                onClick={() => {
                                                    if (busy.current) return;
                                                    if (!current || !active) openRecord(task);
                                                    setShowHistory(false);
                                                }}
                                            >
                                                <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-[var(--gm-wash-strong)] text-[var(--gm-text-2)] group-aria-[current=true]:text-[var(--gm-accent)]">
                                                    <FileVideo size={18} aria-hidden="true" />
                                                </span>
                                                <span className="min-w-0 flex-1">
                                                    <span className="line-clamp-2 text-sm leading-5 font-medium [overflow-wrap:anywhere]" title={task.fileName}>
                                                        {task.fileName}
                                                    </span>
                                                    <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs leading-4">
                                                        <time dateTime={date.toISOString()} className="text-[var(--gm-text-3)] tabular-nums">
                                                            {HISTORY_DATE.format(date)}
                                                        </time>
                                                        <span className={`inline-flex shrink-0 items-center gap-1 font-medium ${color}`}>
                                                            <StatusIcon size={13} className={status === "running" ? "motion-safe:animate-spin" : undefined} aria-hidden="true" />
                                                            {label}
                                                        </span>
                                                    </span>
                                                </span>
                                                {current ? (
                                                    <span className="shrink-0 text-xs font-medium text-[var(--gm-accent)]">当前</span>
                                                ) : !historyLocked ? (
                                                    <ChevronRight size={16} className="shrink-0 text-[var(--gm-text-3)]" aria-hidden="true" />
                                                ) : null}
                                            </button>
                                        </li>
                                    );
                                })}
                            </ul>
                        </>
                    ) : !historyUnavailable ? (
                        <div className="grid justify-items-center gap-3 px-4 py-12 text-center">
                            <History size={24} className="text-[var(--gm-text-3)]" aria-hidden="true" />
                            <p className="text-sm text-[var(--gm-text-2)]">还没有练习记录。开始分析视频后，可以在这里回看。</p>
                        </div>
                    ) : null}
                </Drawer>
                <div className="grid gap-4 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
                    <section className={PANEL_STYLE} aria-labelledby="video-reverse-source">
                        <h2 id="video-reverse-source" className="mb-3 font-semibold">
                            参考视频
                        </h2>
                        <input
                            ref={fileInput}
                            type="file"
                            accept=".mp4,.mov,.webm,video/mp4,video/quicktime,video/webm"
                            hidden
                            onChange={(event) => {
                                choose(event.currentTarget.files?.[0]);
                                event.currentTarget.value = "";
                            }}
                        />
                        {source ? (
                            <>
                                {/* eslint-disable-next-line jsx-a11y/media-has-caption -- user-provided source media */}
                                <video
                                    key={source.url}
                                    ref={video}
                                    aria-label="参考视频播放器"
                                    src={source.url}
                                    controls
                                    playsInline
                                    preload="metadata"
                                    className="aspect-video w-full rounded-xl bg-black object-contain"
                                    onLoadedMetadata={(event) => {
                                        const duration = event.currentTarget.duration;
                                        setPreview(Number.isFinite(duration) && duration > VIDEO_REVERSE_MAX_SECONDS ? "too-long" : "ready");
                                    }}
                                    onError={() => setPreview("unavailable")}
                                />
                                <div className="mt-2 flex items-center gap-2">
                                    <span className="mr-auto truncate text-sm text-[var(--gm-text-2)]">{source.name}</span>
                                    <GammaIconButton label="移除视频" disabled={locked} onClick={clearSource}>
                                        <X size={17} />
                                    </GammaIconButton>
                                </div>
                                {preview === "unavailable" && <p className="mt-2 text-sm text-[var(--gm-text-3)]">浏览器无法预览这段视频，可以继续尝试分析。</p>}
                            </>
                        ) : (
                            <button
                                ref={uploadButton}
                                type="button"
                                disabled={locked}
                                onClick={() => fileInput.current?.click()}
                                onDragOver={(event) => event.preventDefault()}
                                onDrop={(event) => {
                                    event.preventDefault();
                                    choose(event.dataTransfer.files[0]);
                                }}
                                className="flex aspect-video w-full flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-[var(--gm-border-strong)] bg-[var(--gm-wash)] p-3 text-sm transition-colors hover:border-[var(--gm-accent)] focus-visible:outline-2 focus-visible:outline-[var(--gm-accent)] disabled:opacity-70"
                            >
                                <Upload size={22} />
                                <span>点击或拖入视频</span>
                                <span className="text-xs text-[var(--gm-text-3)]">MP4、MOV、WebM · {VIDEO_REVERSE_MAX_SECONDS} 秒以内 · 24 MB 以内</span>
                            </button>
                        )}
                        <label htmlFor="video-reverse-note" className="mb-2 mt-4 block text-sm font-medium">
                            你想重点观察什么？<span className="ml-2 text-xs font-normal text-[var(--gm-text-3)]">选填</span>
                        </label>
                        <textarea
                            id="video-reverse-note"
                            className={INPUT_STYLE}
                            rows={2}
                            maxLength={2000}
                            disabled={locked}
                            value={note}
                            placeholder="比如，镜头是怎么慢慢靠近人物的？"
                            onChange={(event) => {
                                setNote(event.target.value);
                                requestId.current = "";
                            }}
                        />
                        <div className="mt-3 flex flex-wrap items-center gap-2">
                            {record?.needsReview ? (
                                <GammaButton disabled={locked} onClick={() => void checkStatus()}>
                                    {phase === "checking" ? "正在检查" : "检查状态"}
                                </GammaButton>
                            ) : (
                                <GammaButton disabled={locked || !source || preview === "loading" || preview === "too-long"} onClick={() => void start()} icon={<Clapperboard size={16} />}>
                                    {phase === "uploading" ? "正在上传" : phase === "submitting" ? "正在提交" : active ? "正在分析" : record?.status === "error" ? "重新分析" : "开始分析"}
                                </GammaButton>
                            )}
                            {pollError && (
                                <GammaButton variant="outline" onClick={() => record && followRecord(record)}>
                                    查看进度
                                </GammaButton>
                            )}
                        </div>
                        {errorText && (
                            <p role="alert" className="mt-3 break-words text-sm text-[var(--gm-danger)]">
                                {errorText}
                            </p>
                        )}
                    </section>
                    {/* On desktop, the source panel sizes the row and the results scroll within it. */}
                    <section className={`${PANEL_STYLE} flex flex-col lg:[contain:size]`} aria-labelledby="video-reverse-result">
                        <h2 id="video-reverse-result" className="font-semibold">
                            镜头拆解
                        </h2>
                        {record?.result ? (
                            <div
                                key={record.id}
                                role="region"
                                aria-label="分镜与提示词"
                                tabIndex={0}
                                className={`${styles.resultEnter} mt-3 min-h-0 flex-1 rounded-lg focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--gm-accent)] lg:overflow-y-auto`}
                            >
                                <p className="mb-3 break-words text-sm leading-relaxed text-[var(--gm-text-2)]">{record.result.overview}</p>
                                <ol className="divide-y divide-[var(--gm-border)]">
                                    {record.result.shots.map((shot, index) => (
                                        <li key={shot.start} className="py-3 first:pt-0">
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    if (video.current) video.current.currentTime = shot.start;
                                                }}
                                                className="flex min-h-9 items-center gap-2 rounded-lg px-1 text-left text-sm font-medium text-[var(--gm-accent)] hover:underline focus-visible:outline-2 focus-visible:outline-[var(--gm-accent)]"
                                            >
                                                <Play size={14} /> 镜头 {index + 1}{" "}
                                                <span className="text-xs tabular-nums text-[var(--gm-text-3)]">
                                                    {videoReverseTime(shot.start)}–{videoReverseTime(shot.end)}
                                                </span>
                                            </button>
                                            <dl className="space-y-1 break-words pl-1 text-sm leading-relaxed text-[var(--gm-text-2)]">
                                                <div>
                                                    <dt className="mr-2 inline font-medium text-[var(--gm-text)]">画面</dt>
                                                    <dd className="inline">{shot.picture}</dd>
                                                </div>
                                                <div>
                                                    <dt className="mr-2 inline font-medium text-[var(--gm-text)]">动作</dt>
                                                    <dd className="inline">{shot.action}</dd>
                                                </div>
                                                <div>
                                                    <dt className="mr-2 inline font-medium text-[var(--gm-text)]">镜头</dt>
                                                    <dd className="inline">{shot.camera}</dd>
                                                </div>
                                            </dl>
                                        </li>
                                    ))}
                                </ol>
                                <div className="mb-2 mt-4 flex items-center justify-between gap-3">
                                    <label htmlFor="video-reverse-prompt" className="text-sm font-semibold">
                                        视频提示词
                                    </label>
                                    <GammaButton size="sm" variant="outline" disabled={!prompt.trim()} onClick={() => void copyPrompt()} icon={copied ? <Check size={14} /> : <Copy size={14} />}>
                                        {copied ? "已复制" : "复制提示词"}
                                    </GammaButton>
                                </div>
                                <textarea
                                    id="video-reverse-prompt"
                                    rows={5}
                                    value={prompt}
                                    onChange={(event) => {
                                        setPrompt(event.target.value);
                                        setCopied(false);
                                    }}
                                    className={INPUT_STYLE}
                                />
                            </div>
                        ) : (
                            <div role="status" className="grid min-h-36 flex-1 place-content-center justify-items-center gap-2 px-3 text-center text-sm text-[var(--gm-text-2)] sm:min-h-48 lg:min-h-0">
                                {active || phase ? (
                                    <>
                                        <span className="grid size-11 place-items-center rounded-xl bg-[var(--gm-accent-soft)] text-[var(--gm-accent)]" aria-hidden="true">
                                            <Clapperboard size={20} />
                                        </span>
                                        <span key={waitingMessage} className={styles.waitingMessage}>
                                            {waitingMessage}
                                        </span>
                                        {active && <span className="text-xs">刷新后可继续查看进度</span>}
                                        <span key={`${waitingMessage}-indicator`} className={styles.activity} aria-hidden="true">
                                            <span />
                                            <span />
                                            <span />
                                        </span>
                                    </>
                                ) : record?.needsReview ? (
                                    <span>模型还没返回结果，稍后可以检查原任务。</span>
                                ) : (
                                    <>
                                        <span className="grid size-11 place-items-center rounded-xl bg-[var(--gm-wash-strong)] text-[var(--gm-text-3)]" aria-hidden="true">
                                            <Clapperboard size={20} />
                                        </span>
                                        <span>开始分析后，这里会按时间展示每个镜头</span>
                                    </>
                                )}
                            </div>
                        )}
                    </section>
                </div>
            </div>
        </main>
    );
}
