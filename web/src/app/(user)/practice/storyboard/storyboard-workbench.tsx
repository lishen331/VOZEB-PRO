"use client";

import { useEffect, useRef, useState, type CSSProperties, type DragEvent, type ReactNode } from "react";
import Link from "next/link";
import { ArrowLeft, ArrowRight, Check, ChevronRight, Download, Film, History, ImagePlus, LayoutGrid, Maximize2, Plus, ScanLine, Sparkles, X } from "lucide-react";
import { GammaButton } from "@/components/gamma-ui/gamma-button";
import { Drawer } from "@/components/gamma-ui/gamma-ant-modal";
import { ImageLightbox } from "@/components/gamma-ui/gamma-ant-image";
import { Input } from "@/components/gamma-ui/gamma-ant-input";
import { imagePreviewUrl, originalImageDownloadUrl } from "@/lib/media-image-url";
import { cn } from "@/lib/utils";
import { STORYBOARD_MODES, STORYBOARD_STAGES, STORYBOARD_TITLE, type StoryboardAction, type StoryboardAsset, type StoryboardDraft, type StoryboardHistoryEntry, type StoryboardJob } from "@/lib/practice-storyboard";
import { storyboardApi } from "@/services/api/practice-storyboard";
import { uploadImage } from "@/services/image-storage";
import { usePracticeImageInput } from "../components/use-practice-image-input";
import { useStoryboardDraft } from "./use-storyboard-draft";
import styles from "./storyboard.module.css";

const card = "rounded-[var(--gm-radius-lg)] border border-[var(--gm-border)] bg-[var(--gm-surface)]";
const muted = "text-sm leading-relaxed text-[var(--gm-text-2)]";
const textAreaStyle = { variant: "borderless", className: styles.textArea } as const;
const icons = [ImagePlus, ScanLine, LayoutGrid, Film];
const stepCopy = {
    0: "上传一张开场或结尾图片就能开始。两张图都有，也可以一起上传。",
    1: "看看画面里有哪些线索，再选一个你想尝试的方向。",
    3: "先看看事情是怎样一步步发生的，再确认交给 AI 绘图的提示词。",
    4: "",
};

export default function StoryboardWorkbench() {
    const { draft, loading, saving, error, edit, open, retry, checkpoint } = useStoryboardDraft();
    const [view, setView] = useState<(typeof STORYBOARD_STAGES)[number]["id"] | null>(null);
    const [uploading, setUploading] = useState<number | null>(null);
    const uploadLock = useRef(false);
    const [uploadError, setUploadError] = useState("");
    const [history, setHistory] = useState<StoryboardHistoryEntry[] | null>(null);
    const [historyOpen, setHistoryOpen] = useState(false);
    const [historyError, setHistoryError] = useState("");
    const heading = useRef<HTMLHeadingElement>(null);
    const scroll = useRef<HTMLElement>(null);
    const stageBody = useRef<HTMLElement>(null);
    const stage = view ?? draft.stage;
    const activeStep = STORYBOARD_STAGES.findIndex(({ id }) => id === stage);
    const currentStep = STORYBOARD_STAGES[activeStep];
    const locked = draft.stage === 4;
    const pending = Object.values(draft.jobs).some((job) => job && !job.error);
    const readonly = locked || pending;
    const canEditAssets = stage === 0 && !readonly;
    const isBusy = loading || uploading !== null;
    const boards = draft.plan?.boards || [];
    const labels = draft.mode === "transition" ? ["上一段尾帧", "下一段首帧"] : ["故事首帧", "故事尾帧"];
    const hasImage = draft.assets.some(Boolean);
    const missingFrame = hasImage && (!draft.assets[0] ? "开场画面" : !draft.assets[1] ? "结尾画面" : null);
    const commit = (value: Parameters<typeof edit>[0], save = true) => {
        void edit(value, save).catch(() => undefined);
    };
    const saveField = () => {
        void checkpoint().catch(() => undefined);
    };
    const retryJob = (action: StoryboardAction) => {
        void retry(action).catch(() => undefined);
    };

    useEffect(() => {
        if (!loading) {
            scroll.current?.scrollTo({ top: 0 });
            stageBody.current?.scrollTo({ top: 0 });
        }
    }, [stage, loading]);

    function navigate(next: (typeof STORYBOARD_STAGES)[number]["id"]) {
        setView(next === draft.stage ? null : next);
        requestAnimationFrame(() => heading.current?.focus({ preventScroll: true }));
    }

    function invalidate(value: StoryboardDraft, patch: Partial<StoryboardDraft>): StoryboardDraft {
        return { ...value, analysis: undefined, plan: undefined, guidance: "", prompts: [], results: [], jobs: {}, stage: 0, ...patch };
    }

    function updateAsset(index: number, asset: StoryboardAsset | null) {
        setView(null);
        return edit((value) => {
            const assets = [...value.assets] as StoryboardDraft["assets"];
            assets[index] = asset;
            return invalidate(value, { assets });
        });
    }

    function removeAsset(index: number) {
        if (!canEditAssets || uploadLock.current || !draft.assets[index]) return;
        setUploadError("");
        void updateAsset(index, null).catch(() => undefined);
    }

    async function upload(index: number, file: File) {
        if (!canEditAssets || uploadLock.current) return;
        uploadLock.current = true;
        setUploading(index);
        setUploadError("");
        try {
            const { url, storageKey, mimeType } = await uploadImage(file);
            await updateAsset(index, { url, storageKey, mimeType });
        } catch (cause) {
            setUploadError(cause instanceof Error ? cause.message : "素材上传失败，请重试");
        } finally {
            uploadLock.current = false;
            setUploading(null);
        }
    }

    function start(action: "analysis" | "plan") {
        commit((value) => {
            if (!value.assets.some(Boolean)) return value;
            if (Object.values(value.jobs).some((job) => job && !job.error)) return value;
            const next = action === "analysis" ? invalidate(value, {}) : { ...value, prompts: [], results: [], jobs: {} };
            return { ...next, jobs: { [action]: { requestId: crypto.randomUUID() } } };
        });
        setView(null);
    }

    function generate() {
        commit((value) => {
            if (value.stage !== 3 || value.plan?.boards.length !== 1 || value.prompts.length !== 1 || !value.prompts[0]?.trim()) return value;
            return { ...value, stage: 4, results: [null], jobs: { "board-0": { requestId: crypto.randomUUID() } } };
        });
        setView(null);
    }

    async function showHistory() {
        setHistoryOpen(true);
        setHistoryError("");
        try {
            setHistory(await storyboardApi.list());
        } catch (cause) {
            setHistoryError(cause instanceof Error ? cause.message : "历史记录读取失败");
        }
    }

    function switchDraft(id?: string) {
        setView(null);
        setUploadError("");
        setHistoryOpen(false);
        void open(id, draft.mode);
    }

    return (
        <main ref={scroll} className={styles.shell} onDragOver={preventFileNavigation} onDrop={preventFileNavigation}>
            <div className={styles.container}>
                <header className="flex flex-wrap items-end justify-between gap-4">
                    <div>
                        <Link href="/practice" className={styles.back}>
                            <ArrowLeft size={15} aria-hidden /> 无限练习
                        </Link>
                        <h1 className="mt-2 text-2xl font-semibold tracking-tight sm:text-3xl">{STORYBOARD_TITLE}</h1>
                    </div>
                    <div className="flex flex-wrap gap-2">
                        <GammaButton
                            variant="ghost"
                            icon={<History size={16} />}
                            onClick={() => {
                                void showHistory();
                            }}
                        >
                            历史记录
                        </GammaButton>
                        <GammaButton variant="outline" icon={<Plus size={16} />} disabled={isBusy || !draft.id} onClick={() => switchDraft()}>
                            新建推演
                        </GammaButton>
                    </div>
                </header>

                <nav className={styles.steps} aria-label="推演阶段" style={{ "--active-step": activeStep } as CSSProperties}>
                    {STORYBOARD_STAGES.map(({ id, title }, i) => {
                        const Icon = icons[i];
                        return (
                            <button key={id} type="button" disabled={isBusy || id > draft.stage} aria-current={id === stage ? "step" : undefined} onClick={() => navigate(id)}>
                                <span className={styles.stepIcon}>{id < draft.stage && id !== stage ? <Check size={17} /> : <Icon size={17} />}</span>
                                <span>{title}</span>
                            </button>
                        );
                    })}
                </nav>

                {error && (
                    <div className={styles.error} role="alert">
                        <span>{error}</span>
                        {draft.id && (
                            <GammaButton variant="outline" size="sm" onClick={saveField} disabled={saving}>
                                重试保存
                            </GammaButton>
                        )}
                    </div>
                )}
                {loading ? (
                    <div className={cn(card, "p-6")}>
                        <Waiting>正在读取分镜记录</Waiting>
                    </div>
                ) : (
                    <div className={styles.layout}>
                        <aside className={cn(card, styles.rail)} aria-label="参考素材">
                            <div className="flex items-center gap-2 text-sm font-semibold">
                                <Film size={16} aria-hidden /> 参考素材
                            </div>
                            {canEditAssets && (
                                <p id="storyboard-upload-help" className="text-xs leading-relaxed text-[var(--gm-text-2)]">
                                    可拖入图片，或按 Tab 选中槽位后粘贴。
                                </p>
                            )}
                            <div className={styles.sources}>
                                {labels.map((label, index) => (
                                    <div key={index} className="min-w-0">
                                        <div className="mb-2 flex items-center gap-2 text-[13px]">
                                            <span className={styles.referenceTag}>{index === 0 ? "A" : "B"}</span>
                                            {label}
                                        </div>
                                        {canEditAssets ? (
                                            <ReferenceUpload label={label} asset={draft.assets[index]} disabled={uploading !== null} uploading={uploading === index} onUpload={(file) => void upload(index, file)} onRemove={() => removeAsset(index)} />
                                        ) : draft.assets[index] ? (
                                            <div className={styles.media}>
                                                <SourceImage url={draft.assets[index].url} label={label} />
                                            </div>
                                        ) : (
                                            <div className={styles.media}>
                                                <span className={muted}>由 AI 补齐</span>
                                            </div>
                                        )}
                                    </div>
                                ))}
                            </div>
                            {uploadError && (
                                <p className="text-sm text-[var(--gm-danger)]" role="alert">
                                    {uploadError}
                                </p>
                            )}
                            {stage > 0 && !locked && (
                                <GammaButton variant="ghost" size="sm" className="self-start" disabled={pending} onClick={() => navigate(0)}>
                                    返回准备素材
                                </GammaButton>
                            )}
                        </aside>

                        <section ref={stageBody} key={stage} className={cn(card, styles.stage)} aria-labelledby="storyboard-stage" tabIndex={0}>
                            <div className={styles.stageBody}>
                                <div className={styles.stageHeader}>
                                    <h2 ref={heading} tabIndex={-1} id="storyboard-stage" className="text-xl font-semibold tracking-tight outline-none">
                                        {currentStep?.title}
                                    </h2>
                                    {currentStep && stepCopy[currentStep.id] && <p className={cn(muted, "mt-1")}>{stepCopy[currentStep.id]}</p>}
                                </div>

                                {stage === 0 && (
                                    <>
                                        <div className={styles.modeGrid} aria-label="创作模式">
                                            {(Object.keys(STORYBOARD_MODES) as Array<keyof typeof STORYBOARD_MODES>).map((mode) => {
                                                const Icon = mode === "transition" ? Film : Sparkles;
                                                return (
                                                    <button
                                                        className={styles.mode}
                                                        key={mode}
                                                        type="button"
                                                        aria-pressed={mode === draft.mode}
                                                        disabled={readonly || isBusy}
                                                        onClick={() => commit((value) => (value.mode === mode ? value : invalidate(value, { mode })))}
                                                    >
                                                        <span className={styles.modeIcon}>
                                                            <Icon size={19} aria-hidden />
                                                        </span>
                                                        <div>
                                                            <strong>{STORYBOARD_MODES[mode]}</strong>
                                                            <p>{mode === "transition" ? "想一想前后的动作或镜头怎样接得顺。" : "想一想角色遇到了什么，又做了什么选择。"}</p>
                                                        </div>
                                                    </button>
                                                );
                                            })}
                                        </div>
                                        <label className={styles.field}>
                                            背景或剧情 <span>选填</span>
                                            <Input.TextArea
                                                {...textAreaStyle}
                                                rows={4}
                                                maxLength={3000}
                                                value={draft.brief}
                                                readOnly={readonly}
                                                onChange={(event) => {
                                                    const brief = event.target.value;
                                                    if (brief !== draft.brief) commit((value) => invalidate(value, { brief }), false);
                                                }}
                                                onBlur={saveField}
                                                placeholder={missingFrame ? `你希望${missingFrame}发生什么？可以写下你的设定，也可以留空让 AI 提议。` : "故事发生在哪里？你希望人物做什么？写下你已经想好的部分。"}
                                            />
                                        </label>
                                        <JobFeedback job={draft.jobs.analysis} waiting="正在找画面里的线索" onRetry={() => retryJob("analysis")} />
                                        <div className={styles.actions}>
                                            {draft.analysis && (
                                                <GammaButton variant="ghost" onClick={() => navigate(1)}>
                                                    回看画面线索
                                                </GammaButton>
                                            )}
                                            {!locked && !draft.jobs.analysis && (
                                                <GammaButton disabled={!hasImage || isBusy} trailingIcon={<ArrowRight size={16} />} onClick={() => start("analysis")}>
                                                    {draft.analysis ? "重新找线索" : "看看画面线索"}
                                                </GammaButton>
                                            )}
                                        </div>
                                    </>
                                )}

                                {stage === 1 && draft.analysis && (
                                    <>
                                        <div className={styles.twoColumns}>
                                            {[draft.analysis.start, draft.analysis.end].map(
                                                (frame, index) =>
                                                    draft.assets[index] && (
                                                        <div className={styles.note} key={index}>
                                                            <h3>{labels[index]}</h3>
                                                            <ul>
                                                                {frame.observations.map((text, i) => (
                                                                    <li key={i}>{text}</li>
                                                                ))}
                                                            </ul>
                                                            {frame.uncertainties.length > 0 && (
                                                                <div className="mt-4 border-t border-[var(--gm-border)] pt-3">
                                                                    <strong>你可以想一想</strong>
                                                                    <ul className="mt-2">
                                                                        {frame.uncertainties.map((question, i) => (
                                                                            <li key={i}>{question}</li>
                                                                        ))}
                                                                    </ul>
                                                                </div>
                                                            )}
                                                        </div>
                                                    ),
                                            )}
                                        </div>
                                        <div className={styles.note}>
                                            <h3>{missingFrame ? `${missingFrame}可以怎么想？` : "两个画面有什么变化？"}</h3>
                                            <p className="whitespace-pre-line">{draft.analysis.difference}</p>
                                        </div>
                                        <div className="grid gap-3">
                                            <h3 className="font-medium">{draft.analysis.question}</h3>
                                            {draft.analysis.options.map((option, i) => {
                                                const answer = option.title + "。 " + option.description;
                                                return (
                                                    <button
                                                        key={i}
                                                        className={styles.option}
                                                        type="button"
                                                        disabled={readonly}
                                                        aria-pressed={draft.guidance === answer}
                                                        onClick={() => commit((value) => ({ ...value, guidance: answer, stage: 1, plan: undefined, prompts: [], jobs: {} }))}
                                                    >
                                                        <strong>{option.title}</strong>
                                                        <span>{option.description}</span>
                                                    </button>
                                                );
                                            })}
                                        </div>
                                        <label className={styles.field}>
                                            你的想法 <span>选填</span>
                                            <Input.TextArea
                                                {...textAreaStyle}
                                                rows={3}
                                                maxLength={3000}
                                                value={draft.guidance}
                                                readOnly={readonly}
                                                onChange={(event) => {
                                                    const guidance = event.target.value;
                                                    commit((value) => ({ ...value, guidance, stage: 1, plan: undefined, prompts: [], jobs: {} }), false);
                                                }}
                                                onBlur={saveField}
                                                placeholder="你还注意到什么？也可以写下自己的拍法或故事走向。"
                                            />
                                        </label>
                                        <JobFeedback job={draft.jobs.plan} waiting="正在把你的想法排成九个画面" onRetry={() => retryJob("plan")} />
                                        <div className={styles.actions}>
                                            <GammaButton variant="ghost" onClick={() => navigate(0)}>
                                                返回准备素材
                                            </GammaButton>
                                            {draft.stage >= 3 ? (
                                                <GammaButton onClick={() => navigate(3)}>查看提示词</GammaButton>
                                            ) : (
                                                !draft.jobs.plan && (
                                                    <GammaButton disabled={isBusy} trailingIcon={<ArrowRight size={16} />} onClick={() => start("plan")}>
                                                        生成绘图提示词
                                                    </GammaButton>
                                                )
                                            )}
                                        </div>
                                    </>
                                )}

                                {stage === 3 && draft.plan && (
                                    <>
                                        {draft.plan.beats.length > 0 && (
                                            <section className={styles.note} aria-labelledby="storyboard-beats">
                                                <h3 id="storyboard-beats">剧情节拍</h3>
                                                <ol className={styles.beats}>
                                                    {draft.plan.beats.map((beat, i) => (
                                                        <li key={i}>{beat}</li>
                                                    ))}
                                                </ol>
                                            </section>
                                        )}
                                        {draft.prompts.map((prompt, index) => (
                                            <label key={index} className={styles.field}>
                                                {boards.length > 1 ? boards[index]?.title : "绘图提示词"}
                                                <Input.TextArea
                                                    {...textAreaStyle}
                                                    rows={10}
                                                    maxLength={20000}
                                                    value={prompt}
                                                    readOnly={locked}
                                                    onBlur={locked ? undefined : saveField}
                                                    onChange={(event) => {
                                                        const text = event.target.value;
                                                        commit((value) => ({ ...value, prompts: [text] }), false);
                                                    }}
                                                />
                                            </label>
                                        ))}
                                        <div className={styles.actions}>
                                            <GammaButton variant="ghost" onClick={() => navigate(1)}>
                                                返回画面线索
                                            </GammaButton>
                                            {locked ? (
                                                <GammaButton onClick={() => navigate(4)}>查看结果</GammaButton>
                                            ) : (
                                                <GammaButton icon={<Sparkles size={17} />} disabled={isBusy || !draft.prompts[0]?.trim()} onClick={generate}>
                                                    确认并生成九宫格
                                                </GammaButton>
                                            )}
                                        </div>
                                    </>
                                )}

                                {stage === 4 &&
                                    boards.map((item, index) => {
                                        const result = draft.results[index];
                                        const action = boardAction(index);
                                        return (
                                            <article key={index} className={styles.result}>
                                                {result ? (
                                                    <>
                                                        <div className="flex flex-wrap items-center justify-between gap-2">
                                                            <h3 className="font-semibold">{item.title}</h3>
                                                            <a className={styles.back} href={originalImageDownloadUrl(result.url)} download>
                                                                <Download size={16} aria-hidden /> 下载图片
                                                            </a>
                                                        </div>
                                                        <BoardPreview url={result.url} label={item.title || "九宫格"} />
                                                    </>
                                                ) : (
                                                    <JobFeedback job={draft.jobs[action]} waiting="正在绘制九宫格" onRetry={() => retryJob(action)} />
                                                )}
                                            </article>
                                        );
                                    })}
                            </div>
                        </section>
                    </div>
                )}
            </div>
            <Drawer open={historyOpen} onClose={() => setHistoryOpen(false)} title="推演历史" size="min(420px, 100vw)">
                {historyError ? (
                    <div className={styles.error} role="alert">
                        {historyError}
                        <GammaButton
                            variant="outline"
                            onClick={() => {
                                void showHistory();
                            }}
                        >
                            重试
                        </GammaButton>
                    </div>
                ) : !history ? (
                    <Waiting>正在读取历史记录</Waiting>
                ) : history.length === 0 ? (
                    <p className={muted}>准备素材后，草稿和生成记录会显示在这里。</p>
                ) : (
                    <div className="grid gap-2">
                        {history.map((item) => (
                            <button key={item.id} className={styles.historyItem} type="button" disabled={isBusy} onClick={() => switchDraft(item.id)}>
                                <span className="min-w-0">
                                    <strong className="block truncate">{item.title}</strong>
                                    <small>
                                        {STORYBOARD_MODES[item.mode]} · {STORYBOARD_STAGES.find(({ id }) => id === item.stage)?.title ?? "草稿"} · {new Date(item.updatedAt).toLocaleString("zh-CN")}
                                    </small>
                                </span>
                                <ChevronRight size={16} className="shrink-0" aria-hidden />
                            </button>
                        ))}
                    </div>
                )}
            </Drawer>
        </main>
    );
}

function boardAction(index: number): StoryboardAction {
    return `board-${index}`;
}

function SourceImage({ url, label }: { url: string; label: string }) {
    // The managed media route authenticates the current user's private references.
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={url} alt={label} />;
}

function preventFileNavigation(event: DragEvent<HTMLElement>) {
    if (event.dataTransfer.types.includes("Files")) event.preventDefault();
}

function BoardPreview({ url, label }: { url: string; label: string }) {
    const [open, setOpen] = useState(false);

    return (
        <ImageLightbox
            src={open ? url : null}
            alt={label}
            containerClassName="px-0"
            onOpen={() => setOpen(true)}
            onClose={() => setOpen(false)}
            trigger={
                <button className={styles.resultFrame} type="button" aria-label={`放大预览${label}`}>
                    <SourceImage url={imagePreviewUrl(url, 960)} label={label} />
                    <span aria-hidden>
                        <Maximize2 size={16} /> 放大
                    </span>
                </button>
            }
        />
    );
}

function ReferenceUpload({ label, asset, disabled, uploading, onUpload, onRemove }: { label: string; asset: StoryboardAsset | null; disabled: boolean; uploading: boolean; onUpload: (file: File) => void; onRemove: () => void }) {
    const slot = useRef<HTMLDivElement>(null);
    const input = useRef<HTMLInputElement>(null);
    const dropActive = usePracticeImageInput({ onFile: onUpload, scope: slot, disabled });

    return (
        <div ref={slot} className={styles.upload} data-filled={Boolean(asset) || undefined} data-dragging={dropActive || undefined} aria-busy={uploading || undefined}>
            <input
                ref={input}
                aria-label={label}
                aria-describedby="storyboard-upload-help"
                type="file"
                accept="image/*"
                disabled={disabled}
                onChange={(event) => {
                    const file = event.currentTarget.files?.[0];
                    event.currentTarget.value = "";
                    if (file) onUpload(file);
                }}
            />
            {asset && <SourceImage url={asset.url} label={label} />}
            <span className={styles.uploadCaption} aria-hidden>
                <ImagePlus size={18} />
                {uploading ? "正在上传" : asset ? "更换图片" : "选择图片"}
            </span>
            {dropActive && <span className={styles.dropCaption}>{asset ? "松开替换图片" : "松开上传图片"}</span>}
            {asset && (
                <button
                    type="button"
                    className={styles.removeAsset}
                    aria-label={`删除${label}`}
                    disabled={disabled}
                    onClick={() => {
                        onRemove();
                        input.current?.focus();
                    }}
                >
                    <X size={16} aria-hidden />
                </button>
            )}
        </div>
    );
}

function JobFeedback({ job, waiting, onRetry }: { job?: StoryboardJob; waiting: string; onRetry: () => void }) {
    if (!job) return null;
    if (!job.error) return <Waiting detail="刷新页面后会继续跟踪当前任务。">{waiting}</Waiting>;
    return (
        <div className={styles.error} role="alert">
            <span>{job.error}</span>
            <GammaButton variant="outline" size="sm" onClick={onRetry}>
                {job.task && !job.mayRetry ? "查询原任务" : "重试"}
            </GammaButton>
        </div>
    );
}

function Waiting({ children, detail }: { children: ReactNode; detail?: string }) {
    return (
        <div className={styles.waiting} role="status">
            <span className={styles.waitGrid} aria-hidden>
                {Array.from({ length: 9 }, (_, i) => (
                    <i key={i} style={{ animationDelay: `${i * 85}ms` }} />
                ))}
            </span>
            <span className={styles.waitCopy}>
                <strong>{children}</strong>
                {detail && <small>{detail}</small>}
            </span>
        </div>
    );
}
