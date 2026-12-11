"use client";

import { ArrowLeft, ChevronRight, CircleAlert, Download, Expand, History, ImageIcon, LockKeyhole, Plus, RotateCcw, Save, Sun } from "lucide-react";
import Link from "next/link";
import { useCallback, useRef, useState } from "react";
import useSWR from "swr";
import { App } from "@/components/gamma-ui/gamma-ant-app";
import { ImageLightbox } from "@/components/gamma-ui/gamma-ant-image";
import { Drawer } from "@/components/gamma-ui/gamma-ant-modal";
import { GammaButton } from "@/components/gamma-ui/gamma-button";
import { imagePreviewUrl, originalImageDownloadUrl, originalImageExtension, originalImageSourceUrl } from "@/lib/media-image-url";
import { DEFAULT_LIGHTING, IMAGE_LIGHTING_TITLE, LIGHT_DIRECTIONS, LIGHT_STYLES, lightingDirection, readLightingSettings, type LightingRecord, type LightingSettings } from "@/lib/practice-image-lighting";
import { IMAGE_TASK_POLL_INTERVAL_MS, recoverImageGenerationTask } from "@/services/api/image";
import { createLibraryAsset } from "@/services/api/library-assets";
import { LightingRequestError, listLightingRecords, submitLightingTask, type LightingSubmission } from "@/services/api/practice-image-lighting";
import { uploadImage, type UploadedImage } from "@/services/image-storage";
import { parseServerMediaUrl } from "@/services/server-media-storage";
import { PracticeAssetPicker } from "../components/practice-asset-picker";
import { PRACTICE_SOURCE_SAMPLE, PracticeSourceUploadEmpty, usePracticeSourceDrop } from "../components/practice-source-upload";
import { LightDirection } from "./light-direction";
import styles from "./lighting.module.css";

function isActive(record?: LightingRecord | null) {
    return Boolean(record && !record.needsReview && (record.status === "pending" || record.status === "running"));
}

function recordStatus(record: LightingRecord) {
    if (record.needsReview) return "待检查";
    if (record.status === "success") return record.image ? "已完成" : "结果不可用";
    if (record.status === "error") return "失败";
    if (record.status === "cancelled") return "已取消";
    return record.status === "pending" ? "排队中" : "生成中";
}

const LIGHT_STYLE_PREVIEWS = [
    { style: "rembrandt", parameters: { azimuth: 315, elevation: 30, brightness: 50, rim: false, color: "#fff3e2" } },
    { style: "blue", parameters: { azimuth: 180, elevation: 0, brightness: 50, rim: true, color: "#85baff" } },
    { style: "sunset", parameters: { azimuth: 65, elevation: 15, brightness: 65, rim: true, color: "#ffc186" } },
    { style: "noir", parameters: { azimuth: 285, elevation: 20, brightness: 30, rim: false, color: "#ffffff" } },
] as const;

const historyDate = new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

export default function LightingWorkbench({ scope }: { scope: string }) {
    const { message } = App.useApp();
    const input = useRef<HTMLInputElement>(null);
    const historyTrigger = useRef<HTMLDivElement>(null);
    const lock = useRef(false);
    const viewRevision = useRef(0);
    const [submissionUnknown, setSubmissionUnknown] = useState(false);
    const [selected, setSelected] = useState<LightingRecord | null>(null);
    const [draft, setDraft] = useState<{ url: string; settings: LightingSettings }>();
    const [historyOpen, setHistoryOpen] = useState(false);
    const restoreHistoryFocus = useCallback((open: boolean) => {
        if (!open && document.activeElement === document.body) {
            historyTrigger.current?.querySelector("button")?.focus({ preventScroll: true });
        }
    }, []);
    const [busy, setBusy] = useState(false);
    const [checkingId, setCheckingId] = useState<string>();
    const [uploading, setUploading] = useState(false);
    const [saving, setSaving] = useState(false);
    const [saved, setSaved] = useState<string[]>([]);
    const [error, setError] = useState("");
    const [uploadError, setUploadError] = useState("");
    const {
        data: history,
        error: historyError,
        mutate: refreshHistory,
    } = useSWR(["practice-image-lighting-history", scope], listLightingRecords, {
        shouldRetryOnError: (cause) => !(cause instanceof LightingRequestError && (cause.status === 401 || cause.status === 403)),
        refreshInterval: (data) => {
            const active = historyOpen ? data?.records.some(isActive) : selected && isActive(data?.records.find((item) => item.id === selected.id) ?? selected);
            return active ? IMAGE_TASK_POLL_INTERVAL_MS : 0;
        },
    });
    const records = history?.records ?? [];
    const record = selected && (records.find((item) => item.id === selected.id) ?? selected);
    const sourceUrl = record?.sourceUrl ?? draft?.url ?? "";
    const settings = record?.settings ?? draft?.settings ?? DEFAULT_LIGHTING;
    const image = record?.image;
    const active = isActive(record);
    const statusError = active && historyError;
    const resultError = record ? record.error || (record.status === "success" && !image ? "结果图片暂时不可用。" : "") : error;
    const draftLocked = busy || submissionUnknown || Boolean(record);
    const progress = active && record ? recordStatus(record) : busy ? "正在提交…" : "";

    async function submit(submission: LightingSubmission) {
        const revision = viewRevision.current;
        lock.current = true;
        setBusy(true);
        setError("");
        try {
            const id = await submitLightingTask(submission);
            const next: LightingRecord = { id, sourceUrl: submission.sourceUrl, settings: submission.lighting, status: "pending", createdAt: Date.now() };
            const cached = await refreshHistory((data) => (data?.records.some((item) => item.id === id) ? data : { records: [next, ...(data?.records ?? [])] }), false);
            if (revision === viewRevision.current) {
                setSelected(cached?.records.find((item) => item.id === id) ?? next);
                setDraft(undefined);
            }
            void refreshHistory().catch(() => undefined);
        } catch (cause) {
            const rejected = cause instanceof LightingRequestError && (cause.rejected || (cause.status >= 400 && cause.status < 500 && cause.status !== 408));
            if (revision === viewRevision.current) {
                setSubmissionUnknown(!rejected);
                setError(rejected ? cause.message : "请在「打光历史」查看这次任务。要继续生成，请点击「新建打光」。");
            }
        } finally {
            if (revision === viewRevision.current) {
                lock.current = false;
                setBusy(false);
            }
        }
    }

    function selectSource(image: UploadedImage) {
        setDraft((current) => ({ url: image.url, settings: current?.settings ?? DEFAULT_LIGHTING }));
        setError("");
        setUploadError("");
    }

    async function upload(file?: File | string) {
        if (!file || lock.current || draftLocked) return;
        const revision = viewRevision.current;
        lock.current = true;
        setUploading(true);
        setUploadError("");
        try {
            const image = await uploadImage(file);
            if (revision === viewRevision.current) selectSource(image);
        } catch (cause) {
            if (revision === viewRevision.current) setUploadError(cause instanceof Error ? cause.message : "图片上传失败");
        } finally {
            if (revision === viewRevision.current) {
                lock.current = false;
                setUploading(false);
            }
        }
    }

    const submissionBlocked = uploading || draftLocked;
    const drop = usePracticeSourceDrop(!record, submissionBlocked, upload);

    function change(patch: Partial<LightingSettings>) {
        if (draftLocked) return;
        setDraft({ url: sourceUrl, settings: { ...settings, ...patch } });
    }

    function generate() {
        if (record || !sourceUrl || lock.current || submissionBlocked) return;
        const submittedSettings = readLightingSettings(settings);
        if (!submittedSettings) return;
        void submit({ sourceUrl, lighting: submittedSettings, clientRequestId: crypto.randomUUID() });
    }

    async function checkStatus() {
        if (!record?.needsReview || checkingId) return;
        setCheckingId(record.id);
        try {
            await recoverImageGenerationTask(record.id);
        } catch (cause) {
            message.error(cause instanceof Error ? cause.message : "检查状态失败");
        } finally {
            await refreshHistory().catch(() => undefined);
            setCheckingId(undefined);
        }
    }

    function selectRecord(item: LightingRecord) {
        openView(item);
        setHistoryOpen(false);
    }

    function openView(item: LightingRecord | null) {
        viewRevision.current++;
        lock.current = false;
        setSelected(item);
        setDraft(undefined);
        setBusy(false);
        setUploading(false);
        setSubmissionUnknown(false);
        setError("");
        setUploadError("");
    }

    async function save() {
        if (!record || !image || saving || saved.includes(record.id)) return;
        const media = parseServerMediaUrl(image.url);
        if (!media) return void message.error("结果暂时无法保存");
        setSaving(true);
        try {
            await createLibraryAsset({ kind: "image", title: "图片打光结果", coverUrl: media.url, tags: ["无限练习", IMAGE_LIGHTING_TITLE], source: "practice", data: { ...image, dataUrl: media.url, serverUrl: media.url, storageKey: media.storageKey } });
            setSaved((items) => [...items, record.id]);
            message.success("已保存到个人素材库");
        } catch (cause) {
            message.error(cause instanceof Error ? cause.message : "保存失败");
        } finally {
            setSaving(false);
        }
    }

    return (
        <main className="mx-auto w-full max-w-[1440px] px-3 py-3 sm:px-6 sm:py-5">
            <header className="mb-4 flex flex-wrap items-center justify-between gap-x-2 gap-y-2 border-b border-[var(--gm-border)] pb-3">
                <div className="flex min-w-0 items-center gap-2.5">
                    <Link href="/practice" aria-label="无限练习" className={`${tabClass} justify-center px-2`}>
                        <ArrowLeft aria-hidden className="size-4" />
                        <span className="hidden md:inline">无限练习</span>
                    </Link>
                    <div aria-hidden className="h-5 w-px bg-[var(--gm-border)]" />
                    <h1 className="text-lg font-semibold sm:text-xl">{IMAGE_LIGHTING_TITLE}</h1>
                </div>
                <div className="ml-auto flex items-center gap-1.5 sm:gap-2">
                    <div ref={historyTrigger}>
                        <GammaButton
                            size="sm"
                            variant="ghost"
                            icon={<History aria-hidden className="size-4" />}
                            onClick={() => {
                                setHistoryOpen(true);
                                void refreshHistory().catch(() => undefined);
                            }}
                        >
                            打光历史
                        </GammaButton>
                    </div>
                    <GammaButton size="sm" variant="outline" icon={<Plus aria-hidden className="size-4" />} onClick={() => openView(null)}>
                        新建打光
                    </GammaButton>
                </div>
            </header>
            <div className={styles.workspace}>
                <div className="min-w-0 rounded-xl border border-[var(--gm-border)] bg-[var(--gm-surface)]">
                    <div className={styles.editorBody}>
                        <section aria-label="原图" className={styles.source} {...drop.handlers} data-dragging={drop.dragging}>
                            <div className="flex min-h-12 flex-wrap items-center justify-between gap-2 px-3 sm:px-4">
                                <h2 className="text-sm font-semibold">原图</h2>
                                {!record ? (
                                    <div className="flex flex-wrap items-center gap-1">
                                        {sourceUrl ? (
                                            <GammaButton size="sm" variant="ghost" loading={uploading} disabled={draftLocked} onClick={() => input.current?.click()}>
                                                更换图片
                                            </GammaButton>
                                        ) : null}
                                        <PracticeAssetPicker disabled={submissionBlocked} onSelect={selectSource} label="从素材库选择" />
                                    </div>
                                ) : null}
                            </div>
                            {!record ? (
                                <input
                                    ref={input}
                                    type="file"
                                    aria-label="上传打光原图"
                                    accept="image/png,image/jpeg,image/webp"
                                    hidden
                                    onChange={(event) => {
                                        void upload(event.target.files?.[0]);
                                        event.target.value = "";
                                    }}
                                />
                            ) : null}
                            {sourceUrl ? (
                                <LightDirection key={record?.id ?? sourceUrl} settings={settings} onChange={change} disabled={draftLocked}>
                                    <LightingPreview url={sourceUrl} alt="打光原图" />
                                </LightDirection>
                            ) : (
                                <div className={styles.stage}>
                                    <div className={styles.upload}>
                                        <PracticeSourceUploadEmpty blocked={submissionBlocked} uploading={uploading} onChoose={() => input.current?.click()} onSample={() => void upload(PRACTICE_SOURCE_SAMPLE)} />
                                    </div>
                                </div>
                            )}
                            {!record && uploadError ? (
                                <p role="alert" className="px-3 pt-2 text-sm text-[var(--gm-danger)] sm:px-4">
                                    {uploadError}
                                </p>
                            ) : null}
                        </section>
                        <div role="group" aria-label="打光设置" className={`${styles.controls} space-y-3`} data-locked={draftLocked}>
                            <fieldset className="min-w-0 space-y-3" disabled={!sourceUrl || draftLocked}>
                                <div role="group" aria-label="快捷光源方向">
                                    <p className="mb-1.5 text-sm font-medium">主光方向</p>
                                    <div className="grid grid-cols-3 gap-1.5">
                                        {LIGHT_DIRECTIONS.map(({ label, azimuth, elevation }) => (
                                            <button key={label} type="button" className={choiceClass} aria-pressed={settings.azimuth === azimuth && settings.elevation === elevation} onClick={() => change({ azimuth, elevation })}>
                                                {label}
                                            </button>
                                        ))}
                                    </div>
                                </div>
                                <label className="flex min-h-9 items-center gap-3 text-sm">
                                    <span>亮度</span>
                                    <input aria-label="亮度" type="range" min={0} max={100} value={settings.brightness} onChange={(event) => change({ brightness: Number(event.target.value) })} className="min-w-0 flex-1 accent-[var(--gm-accent)]" />
                                    <output className="w-10 text-right tabular-nums text-[var(--gm-text-2)]">{settings.brightness}%</output>
                                </label>
                                <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                                    <label className="flex min-h-9 items-center gap-2">
                                        光色
                                        <input
                                            type="color"
                                            value={settings.color}
                                            onChange={(event) => change({ color: event.target.value })}
                                            className="size-8 rounded border border-[var(--gm-border)] bg-[var(--gm-surface)] p-0.5 enabled:cursor-pointer"
                                        />
                                        <span aria-hidden className="text-xs tabular-nums text-[var(--gm-text-2)]">
                                            {settings.color}
                                        </span>
                                    </label>
                                    <label className="flex min-h-9 items-center gap-2">
                                        <input type="checkbox" checked={settings.rim} onChange={(event) => change({ rim: event.target.checked })} className="size-4 accent-[var(--gm-accent)]" />
                                        轮廓光
                                    </label>
                                </div>
                                <div role="group" aria-label="风格预设">
                                    <div className="mb-1.5 flex min-h-8 items-center justify-between gap-2">
                                        <p className="text-sm font-medium">风格预设</p>
                                        {record && settings.style === "natural" ? (
                                            <span className="text-xs text-[var(--gm-text-2)]">{LIGHT_STYLES.natural.label}</span>
                                        ) : !record && settings.style !== "natural" ? (
                                            <button type="button" className={tabClass} onClick={() => change({ style: "natural" })}>
                                                清除风格
                                            </button>
                                        ) : null}
                                    </div>
                                    <div className={styles.styleGrid}>
                                        {LIGHT_STYLE_PREVIEWS.map(({ style, parameters }) => (
                                            <button key={style} type="button" className={styles.styleButton} data-style={style} aria-pressed={settings.style === style} onClick={() => change({ ...parameters, style })}>
                                                <span className={styles.styleSample} aria-hidden="true" />
                                                <span>{LIGHT_STYLES[style].label}</span>
                                            </button>
                                        ))}
                                    </div>
                                </div>
                            </fieldset>
                            <label className="grid gap-1.5 text-sm font-medium">
                                <span>光影描述 {!record ? <span className="text-xs font-normal text-[var(--gm-text-2)]">（可选）</span> : null}</span>
                                <textarea
                                    aria-label="光影描述"
                                    value={settings.description ?? ""}
                                    disabled={!sourceUrl}
                                    readOnly={draftLocked}
                                    onChange={(event) => change({ description: event.target.value })}
                                    placeholder={record ? "未填写" : "例如：让黄昏的暖光从窗户斜照进来"}
                                    rows={2}
                                    className="w-full resize-none rounded-md border border-[var(--gm-border)] bg-[var(--gm-bg)] px-2.5 py-2 text-sm font-normal read-write:resize-y focus-visible:outline-2 focus-visible:outline-[var(--gm-accent)]"
                                />
                            </label>
                        </div>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--gm-border)] px-3 py-3 sm:px-4">
                        {record ? (
                            <p className="flex min-h-10 items-center gap-1.5 text-sm text-[var(--gm-text-2)]">
                                <LockKeyhole aria-hidden className="size-3.5" />
                                本次打光参数已锁定
                            </p>
                        ) : (
                            <>
                                <GammaButton size="sm" variant="ghost" disabled={!sourceUrl || draftLocked} icon={<RotateCcw className="size-3.5" />} onClick={() => setDraft({ url: sourceUrl, settings: DEFAULT_LIGHTING })}>
                                    重置
                                </GammaButton>
                                <GammaButton icon={progress ? <span aria-hidden className={styles.waiting} /> : <Sun aria-hidden className="size-4" />} disabled={!sourceUrl || submissionBlocked} onClick={generate}>
                                    生成打光结果
                                </GammaButton>
                            </>
                        )}
                    </div>
                </div>
                <section aria-label="打光结果" className="min-w-0 rounded-xl border border-[var(--gm-border)] bg-[var(--gm-surface)]">
                    <div className="flex h-12 items-center justify-between gap-2 border-b border-[var(--gm-border)] px-3 sm:px-4">
                        <h2 className="shrink-0 text-sm font-semibold">打光结果</h2>
                        {image ? (
                            <div className="flex items-center gap-1">
                                <a className={tabClass} href={originalImageDownloadUrl(image.url)} download={`图片打光.${originalImageExtension(image.url, image.mimeType)}`}>
                                    <Download aria-hidden className="size-4" />
                                    下载
                                </a>
                                <GammaButton size="sm" variant="outline" icon={<Save aria-hidden className="size-4" />} loading={saving} disabled={Boolean(record && saved.includes(record.id))} onClick={() => void save()}>
                                    {record && saved.includes(record.id) ? "已保存" : "保存素材"}
                                </GammaButton>
                            </div>
                        ) : record?.needsReview ? (
                            <GammaButton size="sm" variant="outline" disabled={Boolean(checkingId)} loading={checkingId === record.id} onClick={() => void checkStatus()}>
                                检查状态
                            </GammaButton>
                        ) : null}
                    </div>
                    <div className={`${styles.stage} ${styles.resultStage}`}>
                        {progress ? (
                            <div className={styles.resultNotice} role="status">
                                <span className={styles.noticeIcon}>
                                    <span aria-hidden className={styles.waiting} />
                                </span>
                                <div>
                                    <p className="font-medium">{progress}</p>
                                    <p className="text-xs text-[var(--gm-text-2)]">{statusError ? "暂时读不到进度，任务会在后台继续。" : "离开页面后仍会继续"}</p>
                                </div>
                            </div>
                        ) : image ? (
                            <LightingResult key={image.url} image={image} />
                        ) : (
                            <div className={styles.resultNotice} role={resultError ? "alert" : undefined}>
                                <span className={styles.noticeIcon}>{resultError || record?.needsReview ? <CircleAlert aria-hidden className="size-4 text-[var(--gm-danger)]" /> : <ImageIcon aria-hidden className="size-4 text-[var(--gm-text-2)]" />}</span>
                                <div className="min-w-0">
                                    <p className="font-medium">{record ? recordStatus(record) : submissionUnknown ? "提交状态待确认" : error ? "提交失败" : "等待生成"}</p>
                                    <p className="text-xs leading-relaxed break-words text-[var(--gm-text-2)]">
                                        {resultError === "接口地址不允许访问内网或保留地址"
                                            ? "打光渠道地址被拦截，请联系管理员检查渠道或网络设置。"
                                            : resultError || (record?.needsReview ? "检查原任务状态，找回已生成的结果。" : record ? "点击「新建打光」开始下一次。" : "结果将在这里显示。")}
                                    </p>
                                </div>
                            </div>
                        )}
                    </div>
                </section>
            </div>
            <Drawer title="打光历史" open={historyOpen} onClose={() => setHistoryOpen(false)} size="min(400px, 100vw)" destroyOnHidden rootClassName="motion-reduce:animate-none!" afterOpenChange={restoreHistoryFocus}>
                {records.length ? (
                    <ul className="divide-y divide-[var(--gm-border)]">
                        {records.map((item) => (
                            <li key={item.id}>
                                <button
                                    type="button"
                                    className="flex w-full min-w-0 items-center gap-3 rounded-lg px-2 py-2.5 text-left transition-colors hover:bg-[var(--gm-wash)] focus-visible:outline-2 focus-visible:outline-[var(--gm-accent)] aria-current:bg-[var(--gm-wash)] motion-reduce:transition-none"
                                    aria-current={record?.id === item.id ? "true" : undefined}
                                    onClick={() => selectRecord(item)}
                                >
                                    {/* eslint-disable-next-line @next/next/no-img-element */}
                                    <img src={imagePreviewUrl(item.image?.url ?? item.sourceUrl, 96)} alt="" width={52} height={52} loading="lazy" decoding="async" className="size-[52px] shrink-0 rounded-md bg-[var(--gm-wash)] object-cover" />
                                    <span className="min-w-0 flex-1">
                                        <span className="block text-sm font-medium">
                                            {lightingDirection(item.settings)} · {item.settings.brightness}%
                                        </span>
                                        <time className="block text-xs text-[var(--gm-text-2)] tabular-nums" dateTime={new Date(item.createdAt).toISOString()}>
                                            {historyDate.format(item.createdAt)}
                                        </time>
                                    </span>
                                    <span className={`shrink-0 text-xs ${item.status === "error" ? "text-[var(--gm-danger)]" : "text-[var(--gm-text-2)]"}`}>{recordStatus(item)}</span>
                                    <ChevronRight aria-hidden className="size-4 shrink-0 text-[var(--gm-text-2)]" />
                                </button>
                            </li>
                        ))}
                    </ul>
                ) : (
                    <p role="status" className="py-4 text-center text-sm text-[var(--gm-text-2)]">
                        {historyError ? "历史记录暂时无法读取，请重新打开。" : history ? "还没有打光记录" : "正在读取历史…"}
                    </p>
                )}
            </Drawer>
        </main>
    );
}

function LightingResult({ image }: { image: NonNullable<LightingRecord["image"]> }) {
    const [open, setOpen] = useState(false);
    const alt = "图片打光结果";
    return (
        <div className={styles.resultMedia} style={image.width > 0 && image.height > 0 ? { width: `min(100%, ${image.width}px, calc(var(--stage-height) * ${image.width / image.height}))` } : undefined}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
                src={imagePreviewUrl(image.url, 640)}
                srcSet={`${imagePreviewUrl(image.url, 640)} 640w, ${imagePreviewUrl(image.url, 1280)} 1280w`}
                sizes="(min-width: 1440px) 480px, (min-width: 1152px) 35vw, 100vw"
                width={image.width || undefined}
                height={image.height || undefined}
                alt={alt}
                decoding="async"
                className={styles.resultImage}
                onDoubleClick={() => setOpen(true)}
            />
            <ImageLightbox
                src={open ? originalImageSourceUrl(image.url) : null}
                alt={alt}
                onOpen={() => setOpen(true)}
                onClose={() => setOpen(false)}
                trigger={
                    <button type="button" className={styles.resultExpand} aria-label="放大预览" title="放大预览">
                        <Expand aria-hidden className="size-4" />
                    </button>
                }
            />
        </div>
    );
}

function LightingPreview({ url, alt }: { url: string; alt: string }) {
    return (
        // eslint-disable-next-line @next/next/no-img-element
        <img key={url} src={url} srcSet={`${imagePreviewUrl(url, 640)} 640w, ${imagePreviewUrl(url, 1280)} 1280w`} sizes="(min-width: 1280px) 36vw, (min-width: 640px) 50vw, 100vw" alt={alt} className={styles.stageImage} decoding="async" />
    );
}

const tabClass =
    "inline-flex min-h-8 items-center gap-1.5 rounded-md px-2.5 text-sm text-[var(--gm-text-2)] transition-colors hover:bg-[var(--gm-wash)] aria-pressed:bg-[var(--gm-wash)] aria-pressed:text-[var(--gm-text)] disabled:opacity-50 motion-reduce:transition-none";
const choiceClass =
    "min-h-9 rounded-md border border-[var(--gm-border)] px-2.5 py-1 text-sm text-[var(--gm-text-2)] transition-colors enabled:hover:bg-[var(--gm-wash)] aria-pressed:border-[var(--gm-accent)] aria-pressed:text-[var(--gm-accent)] motion-reduce:transition-none";
