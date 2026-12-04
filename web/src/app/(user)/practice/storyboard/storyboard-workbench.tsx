"use client";

import { useEffect, useRef, useState, type CSSProperties, type DragEvent, type ReactNode } from "react";
import Link from "next/link";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Check, ChevronRight, Clapperboard, Download, Film, History, ImagePlus, LayoutGrid, Maximize2, Plus, ScanLine, Sparkles, X } from "lucide-react";
import { GammaButton } from "@/components/gamma-ui/gamma-button";
import { Drawer } from "@/components/gamma-ui/gamma-ant-modal";
import { ImageLightbox } from "@/components/gamma-ui/gamma-ant-image";
import { Input } from "@/components/gamma-ui/gamma-ant-input";
import { Select } from "@/components/gamma-ui/gamma-ant-select";
import { imagePreviewUrl, originalImageDownloadUrl } from "@/lib/media-image-url";
import { cn } from "@/lib/utils";
import { STORYBOARD_MODES, STORYBOARD_STAGES, STORYBOARD_TITLE, type StoryboardAction, type StoryboardAsset, type StoryboardBoard, type StoryboardDraft, type StoryboardHistoryEntry, type StoryboardJob } from "@/lib/practice-storyboard";
import { storyboardBoardPrompts } from "@/lib/practice-storyboard-prompts";
import { storyboardApi } from "@/services/api/practice-storyboard";
import { uploadImage } from "@/services/image-storage";
import { usePracticeImageInput } from "../components/use-practice-image-input";
import { useStoryboardDraft } from "./use-storyboard-draft";
import styles from "./storyboard.module.css";

const card = "rounded-[var(--gm-radius-lg)] border border-[var(--gm-border)] bg-[var(--gm-surface)]";
const muted = "text-sm leading-relaxed text-[var(--gm-text-2)]";
const textAreaStyle = { variant: "borderless", className: styles.textArea } as const;
const icons = [ImagePlus, ScanLine, Clapperboard, LayoutGrid, Film];
const stepCopy = [
    ["准备素材", "按顺序上传两张图，可以补充画面背景或剧情。"],
    ["确认素材解读", "核对模型看到的内容，选择一个方向，也可以补充你自己的判断。"],
    ["编辑分镜方案", "检查格位中的镜头和动作，确认人物、道具与场景能连起来。"],
    ["确认整板提示词", "这里展示每张分镜板实际使用的提示词。确认后将连同两张原图提交生图。"],
    ["九宫格结果", "每个段落交付一张完整的九宫格图片。"],
];

export default function StoryboardWorkbench() {
    const { draft, loading, saving, error, edit, open, retry, checkpoint } = useStoryboardDraft();
    const [view, setView] = useState<number | null>(null);
    const [boardIndex, setBoard] = useState(0);
    const [panelIndex, setPanel] = useState(0);
    const [uploading, setUploading] = useState<number | null>(null);
    const uploadLock = useRef(false);
    const [uploadError, setUploadError] = useState("");
    const [history, setHistory] = useState<StoryboardHistoryEntry[] | null>(null);
    const [historyOpen, setHistoryOpen] = useState(false);
    const [historyError, setHistoryError] = useState("");
    const heading = useRef<HTMLHeadingElement>(null);
    const scroll = useRef<HTMLElement>(null);
    const stage = view ?? draft.stage;
    const locked = draft.stage === 4;
    const pending = Object.values(draft.jobs).some((job) => job && !job.error);
    const readonly = locked || pending;
    const canEditAssets = stage === 0 && !readonly;
    const isBusy = loading || uploading !== null;
    const boards = draft.plan?.boards || [];
    const selected = Math.min(boardIndex, Math.max(0, boards.length - 1));
    const board = boards[selected];
    const labels = draft.mode === "transition" ? ["上一段尾帧", "下一段首帧"] : ["故事首帧", "故事尾帧"];
    const bothUploaded = draft.assets.every(Boolean);
    const completedBoards = draft.results.filter(Boolean).length;
    const selectedAnchor = isAnchor(selected, panelIndex, boards.length);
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
        if (!loading) scroll.current?.scrollTo({ top: 0 });
    }, [stage, loading]);

    function navigate(next: number) {
        setView(next === draft.stage ? null : next);
        setBoard(0);
        setPanel(0);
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
            if (Object.values(value.jobs).some((job) => job && !job.error)) return value;
            const next = action === "analysis" ? invalidate(value, {}) : { ...value, prompts: [], results: [], jobs: {} };
            return { ...next, jobs: { [action]: { requestId: crypto.randomUUID() } } };
        });
        setView(null);
    }

    function confirmPlan() {
        commit((value) => (value.plan ? { ...value, stage: 3, prompts: storyboardBoardPrompts(value.plan, value.mode), results: [], jobs: {} } : value));
        setView(null);
    }

    function generate() {
        commit((value) => {
            if (value.stage !== 3 || !value.prompts.every((text) => text.trim())) return value;
            const jobs: StoryboardDraft["jobs"] = {};
            value.prompts.forEach((_, i) => {
                jobs[boardAction(i)] = { requestId: crypto.randomUUID() };
            });
            return { ...value, stage: 4, results: value.prompts.map(() => null), jobs };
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
        setBoard(0);
        setPanel(0);
        setUploadError("");
        setHistoryOpen(false);
        void open(id, draft.mode);
    }

    function updateBoard(update: (board: StoryboardBoard) => StoryboardBoard) {
        commit(
            (value) =>
                value.plan
                    ? {
                          ...value,
                          stage: 2,
                          prompts: [],
                          plan: { ...value.plan, boards: value.plan.boards.map((item, i) => (i === selected ? update(item) : item)) },
                      }
                    : value,
            false,
        );
    }

    function changeBeat(index: number, text: string) {
        commit(
            (value) =>
                value.plan
                    ? {
                          ...value,
                          stage: 2,
                          prompts: [],
                          plan: { ...value.plan, beats: value.plan.beats.map((beat, i) => (i === index ? text : beat)) },
                      }
                    : value,
            false,
        );
    }

    function moveBeat(index: number, direction: -1 | 1) {
        commit((value) => {
            if (!value.plan) return value;
            const beats = [...value.plan.beats];
            [beats[index], beats[index + direction]] = [beats[index + direction], beats[index]];
            return { ...value, stage: 2, prompts: [], plan: { ...value.plan, beats } };
        });
    }

    const boardTabs = boards.length > 1 && (
        <div className="flex flex-wrap gap-2" aria-label="分镜段落">
            {boards.map((item, i) => (
                <button
                    key={i}
                    className={styles.tab}
                    type="button"
                    aria-pressed={selected === i}
                    onClick={() => {
                        setBoard(i);
                        setPanel(0);
                    }}
                >
                    第 {i + 1} 板 <span>{item.title}</span>
                </button>
            ))}
        </div>
    );
    const planValid = boards.length > 0 && boards.every((item, i) => item.panels.every((panel, index) => isAnchor(i, index, boards.length) || (panel.shot.trim() && panel.description.trim())));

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

                <nav className={styles.steps} aria-label="推演阶段" style={{ "--active-step": stage } as CSSProperties}>
                    {STORYBOARD_STAGES.map((name, i) => {
                        const Icon = icons[i];
                        return (
                            <button key={name} type="button" disabled={loading || i > draft.stage || uploading !== null} aria-current={i === stage ? "step" : undefined} onClick={() => navigate(i)}>
                                <span className={styles.stepIcon}>{i < draft.stage && i !== stage ? <Check size={17} /> : <Icon size={17} />}</span>
                                <span>{name}</span>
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
                                                <span className={muted}>等待上传</span>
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

                        <section key={stage} className={cn(card, styles.stage)} aria-labelledby="storyboard-stage" tabIndex={0}>
                            <div className={styles.stageBody}>
                                <div className={styles.stageHeader}>
                                    <h2 ref={heading} tabIndex={-1} id="storyboard-stage" className="text-xl font-semibold tracking-tight outline-none">
                                        {stepCopy[stage][0]}
                                    </h2>
                                    <p className={cn(muted, "mt-1")}>{stepCopy[stage][1]}</p>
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
                                                        onClick={() => commit((value) => (value.mode === mode ? value : invalidate(value, { mode, boardCount: 0 })))}
                                                    >
                                                        <span className={styles.modeIcon}>
                                                            <Icon size={19} aria-hidden />
                                                        </span>
                                                        <div>
                                                            <strong>{STORYBOARD_MODES[mode]}</strong>
                                                            <p>{mode === "transition" ? "把两个相邻片段接顺，生成一张分镜板。" : "从首尾画面补齐剧情，按段落生成分镜板。"}</p>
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
                                                placeholder={draft.mode === "story" ? "写下你已确定的情节、人物关系，或留空让模型构思。" : "例如两个画面发生在同一个地点，人物一直站在原地。"}
                                            />
                                        </label>
                                        {draft.mode === "story" && (
                                            <label className={styles.field}>
                                                分镜板数量
                                                <Select
                                                    aria-label="分镜板数量"
                                                    className="max-w-[220px]"
                                                    value={draft.boardCount}
                                                    disabled={readonly}
                                                    onChange={(boardCount) => commit((value) => invalidate(value, { boardCount }))}
                                                    options={[
                                                        { value: 0, label: "由情节决定" },
                                                        { value: 1, label: "1 张" },
                                                        { value: 2, label: "2 张" },
                                                        { value: 3, label: "3 张" },
                                                    ]}
                                                />
                                            </label>
                                        )}
                                        <JobFeedback job={draft.jobs.analysis} waiting="正在解读两张参考图" onRetry={() => retryJob("analysis")} />
                                        <div className={styles.actions}>
                                            {draft.analysis && (
                                                <GammaButton variant="ghost" onClick={() => navigate(1)}>
                                                    查看当前解读
                                                </GammaButton>
                                            )}
                                            {!locked && !draft.jobs.analysis && (
                                                <GammaButton disabled={!bothUploaded || isBusy} trailingIcon={<ArrowRight size={16} />} onClick={() => start("analysis")}>
                                                    {draft.analysis ? "重新解析素材" : "解析素材"}
                                                </GammaButton>
                                            )}
                                        </div>
                                    </>
                                )}

                                {stage === 1 && draft.analysis && (
                                    <>
                                        <div className={styles.twoColumns}>
                                            {[draft.analysis.start, draft.analysis.end].map((frame, index) => (
                                                <div className={styles.note} key={index}>
                                                    <h3>{labels[index]}</h3>
                                                    <ul>
                                                        {frame.observations.map((text, i) => (
                                                            <li key={i}>{text}</li>
                                                        ))}
                                                    </ul>
                                                    {frame.uncertainties.length > 0 && (
                                                        <p className="mt-3">
                                                            <strong>待确认 </strong>
                                                            {frame.uncertainties.join("；")}
                                                        </p>
                                                    )}
                                                </div>
                                            ))}
                                        </div>
                                        <div className={styles.note}>
                                            <h3>两帧之间的变化</h3>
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
                                            创作方向和画面纠正 <span>选填</span>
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
                                                placeholder="也可以留空，交给模型选择接法。"
                                            />
                                        </label>
                                        <JobFeedback job={draft.jobs.plan} waiting="正在将创作方向编排成分镜" onRetry={() => retryJob("plan")} />
                                        <div className={styles.actions}>
                                            <GammaButton variant="ghost" onClick={() => navigate(0)}>
                                                上一步
                                            </GammaButton>
                                            {draft.plan ? (
                                                <GammaButton onClick={() => navigate(2)}>查看分镜方案</GammaButton>
                                            ) : (
                                                !draft.jobs.plan && (
                                                    <GammaButton disabled={isBusy} trailingIcon={<ArrowRight size={16} />} onClick={() => start("plan")}>
                                                        生成分镜方案
                                                    </GammaButton>
                                                )
                                            )}
                                        </div>
                                    </>
                                )}

                                {stage === 2 && draft.plan && board && (
                                    <>
                                        <p className={styles.planSummary}>{draft.plan.summary}</p>
                                        {draft.plan.beats.length > 0 && (
                                            <details className={styles.disclosure}>
                                                <summary>
                                                    剧情节拍 <span>{draft.plan.beats.length} 段</span>
                                                </summary>
                                                <div className="grid gap-2">
                                                    {draft.plan.beats.map((beat, i) => (
                                                        <div key={i} className={styles.beat}>
                                                            <Input.TextArea
                                                                {...textAreaStyle}
                                                                aria-label={`情节 ${i + 1}`}
                                                                rows={2}
                                                                maxLength={220}
                                                                value={beat}
                                                                readOnly={readonly}
                                                                onBlur={saveField}
                                                                onChange={(event) => changeBeat(i, event.target.value)}
                                                            />
                                                            {!locked && (
                                                                <div className="flex flex-wrap gap-1">
                                                                    <GammaButton size="sm" variant="ghost" ariaLabel={`上移情节 ${i + 1}`} icon={<ArrowUp size={16} />} disabled={i === 0 || pending} onClick={() => moveBeat(i, -1)} />
                                                                    <GammaButton
                                                                        size="sm"
                                                                        variant="ghost"
                                                                        ariaLabel={`下移情节 ${i + 1}`}
                                                                        icon={<ArrowDown size={16} />}
                                                                        disabled={i === draft.plan!.beats.length - 1 || pending}
                                                                        onClick={() => moveBeat(i, 1)}
                                                                    />
                                                                </div>
                                                            )}
                                                        </div>
                                                    ))}
                                                    {!locked && !draft.jobs.plan && (
                                                        <GammaButton variant="outline" className="justify-self-start" disabled={isBusy || draft.plan.beats.some((beat) => !beat.trim())} onClick={() => start("plan")}>
                                                            按当前节拍重排分镜
                                                        </GammaButton>
                                                    )}
                                                </div>
                                            </details>
                                        )}
                                        <JobFeedback job={draft.jobs.plan} waiting="正在按当前节拍重排分镜" onRetry={() => retryJob("plan")} />
                                        {boardTabs}
                                        <div className={styles.editor}>
                                            <div className={styles.grid} aria-label="九宫格镜头">
                                                {board.panels.map((panel, i) => {
                                                    const anchor = isAnchor(selected, i, boards.length);
                                                    return (
                                                        <button
                                                            key={i}
                                                            className={styles.cell}
                                                            type="button"
                                                            data-anchor={anchor ? true : undefined}
                                                            aria-pressed={panelIndex === i}
                                                            aria-label={`镜头 ${i + 1}${anchor ? "，原图" : ""}`}
                                                            onClick={() => setPanel(i)}
                                                        >
                                                            <span>{String(i + 1).padStart(2, "0")}</span>
                                                            {anchor && draft.assets[anchor - 1] ? <SourceImage url={draft.assets[anchor - 1]!.url} label={labels[anchor - 1]} /> : <strong>{panel.shot}</strong>}
                                                        </button>
                                                    );
                                                })}
                                            </div>
                                            <div className={styles.shotDetail}>
                                                <h3 className={styles.shotHeading}>
                                                    镜头 {panelIndex + 1}
                                                    {selectedAnchor !== 0 && <span>{labels[selectedAnchor - 1]} · 原图锚点</span>}
                                                </h3>
                                                <label className={styles.field}>
                                                    景别与机位
                                                    <Input.TextArea
                                                        {...textAreaStyle}
                                                        rows={2}
                                                        maxLength={80}
                                                        value={board.panels[panelIndex].shot}
                                                        readOnly={readonly || Boolean(selectedAnchor)}
                                                        onBlur={saveField}
                                                        onChange={(event) => {
                                                            const shot = event.target.value;
                                                            updateBoard((item) => ({ ...item, panels: item.panels.map((panel, i) => (i === panelIndex ? { ...panel, shot } : panel)) }));
                                                        }}
                                                    />
                                                </label>
                                                <label className={styles.field}>
                                                    画面与连戏
                                                    <Input.TextArea
                                                        {...textAreaStyle}
                                                        rows={6}
                                                        maxLength={600}
                                                        value={board.panels[panelIndex].description}
                                                        readOnly={readonly || Boolean(selectedAnchor)}
                                                        onBlur={saveField}
                                                        onChange={(event) => {
                                                            const description = event.target.value;
                                                            updateBoard((item) => ({ ...item, panels: item.panels.map((panel, i) => (i === panelIndex ? { ...panel, description } : panel)) }));
                                                        }}
                                                    />
                                                </label>
                                            </div>
                                        </div>
                                        <details className={cn(styles.disclosure, "text-sm text-[var(--gm-text-2)]")}>
                                            <summary>查看本板连戏依据</summary>
                                            <p className="mt-2">{board.continuity}</p>
                                            <p className="mt-2">入场 · {board.entryState}</p>
                                            <p>出场 · {board.exitState}</p>
                                        </details>
                                        <div className={styles.actions}>
                                            <GammaButton variant="ghost" onClick={() => navigate(1)}>
                                                上一步
                                            </GammaButton>
                                            {locked || draft.stage === 3 ? (
                                                <GammaButton onClick={() => navigate(3)}>查看整板提示词</GammaButton>
                                            ) : (
                                                <GammaButton disabled={!planValid || isBusy || !!draft.jobs.plan} trailingIcon={<ArrowRight size={16} />} onClick={confirmPlan}>
                                                    查看整板提示词
                                                </GammaButton>
                                            )}
                                        </div>
                                    </>
                                )}

                                {stage === 3 && board && (
                                    <>
                                        {boardTabs}
                                        <label className={styles.field}>
                                            第 {selected + 1} 板 · {board.title}
                                            <Input.TextArea
                                                {...textAreaStyle}
                                                key={selected}
                                                rows={15}
                                                maxLength={20000}
                                                value={draft.prompts[selected] ?? ""}
                                                readOnly={locked}
                                                onBlur={saveField}
                                                onChange={(event) => {
                                                    const prompt = event.target.value;
                                                    commit((value) => ({ ...value, prompts: value.prompts.map((text, i) => (i === selected ? prompt : text)) }), false);
                                                }}
                                            />
                                        </label>
                                        <div className={styles.actions}>
                                            <GammaButton variant="ghost" onClick={() => navigate(2)}>
                                                上一步
                                            </GammaButton>
                                            {locked ? (
                                                <GammaButton onClick={() => navigate(4)}>查看生成结果</GammaButton>
                                            ) : (
                                                <GammaButton icon={<Sparkles size={17} />} disabled={isBusy || !draft.prompts.length || draft.prompts.some((prompt) => !prompt.trim())} onClick={generate}>
                                                    确认并生成 {boards.length} 张分镜板
                                                </GammaButton>
                                            )}
                                        </div>
                                    </>
                                )}

                                {stage === 4 && (
                                    <>
                                        <div className={styles.resultToolbar}>
                                            <div className={styles.resultProgress}>
                                                <span className={muted} role="status">
                                                    已完成 {completedBoards} / {boards.length} 板
                                                </span>
                                                <progress aria-label="分镜板生成进度" value={completedBoards} max={boards.length} />
                                            </div>
                                            <GammaButton variant="ghost" size="sm" onClick={() => navigate(3)}>
                                                回看提示词
                                            </GammaButton>
                                        </div>
                                        {boards.map((item, index) => {
                                            const result = draft.results[index];
                                            const action = boardAction(index);
                                            return (
                                                <article key={index} className={styles.result}>
                                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                                        <div>
                                                            <h3 className="font-semibold">
                                                                第 {index + 1} 板 · {item.title}
                                                            </h3>
                                                            <p className={muted}>{item.summary}</p>
                                                        </div>
                                                        {result && (
                                                            <a className={styles.back} href={originalImageDownloadUrl(result.url)} download>
                                                                <Download size={16} aria-hidden /> 下载整张
                                                            </a>
                                                        )}
                                                    </div>
                                                    {result ? <BoardPreview url={result.url} label={`第 ${index + 1} 张九宫格`} /> : <JobFeedback job={draft.jobs[action]} waiting={`正在绘制第 ${index + 1} 张九宫格`} onRetry={() => retryJob(action)} />}
                                                    <details>
                                                        <summary className="cursor-pointer text-sm text-[var(--gm-text-2)]">本板生成提示词</summary>
                                                        <pre className="mt-2 font-sans text-sm whitespace-pre-wrap break-words">{draft.prompts[index]}</pre>
                                                    </details>
                                                </article>
                                            );
                                        })}
                                    </>
                                )}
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
                                        {STORYBOARD_MODES[item.mode]} · {STORYBOARD_STAGES[item.stage]} · {new Date(item.updatedAt).toLocaleString("zh-CN")}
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

function isAnchor(board: number, cell: number, count: number) {
    return board === 0 && cell === 0 ? 1 : board === count - 1 && cell === 8 ? 2 : 0;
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
