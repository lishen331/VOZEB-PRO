import { jsonrepair } from "jsonrepair";

export const STORYBOARD_TITLE = "剧情/场景推演";
export const STORYBOARD_PATH = "/practice/storyboard";
export const STORYBOARD_MODES = { transition: "镜头衔接", story: "故事推演" } as const;
export const STORYBOARD_STAGES = ["准备素材", "素材解读", "编辑分镜", "确认提示词", "生成结果"] as const;

export type StoryboardMode = keyof typeof STORYBOARD_MODES;
export type StoryboardAsset = { url: string; storageKey: string; mimeType: string };
export type StoryboardAnalysis = {
    start: { observations: string[]; uncertainties: string[] };
    end: { observations: string[]; uncertainties: string[] };
    difference: string;
    question: string;
    options: { title: string; description: string }[];
};
export type StoryboardPanel = { position: number; shot: string; description: string };
export type StoryboardBoard = {
    title: string;
    summary: string;
    continuity: string;
    entryState: string;
    exitState: string;
    panels: StoryboardPanel[];
};
export type StoryboardPlan = { summary: string; beats: string[]; boards: StoryboardBoard[] };
export type StoryboardAction = "analysis" | "plan" | `board-${number}`;
export type StoryboardTask = { id: string; type: "text" | "image"; model: string };
export type StoryboardJob = { requestId: string; task?: StoryboardTask; error?: string; mayRetry?: boolean; needsReview?: boolean; connectionLost?: boolean };
export type StoryboardResult = { url: string; model?: string };
export type StoryboardDraft = {
    id: string;
    revision: number;
    mode: StoryboardMode;
    stage: number;
    assets: [StoryboardAsset | null, StoryboardAsset | null];
    brief: string;
    guidance: string;
    boardCount: 0 | 1 | 2 | 3;
    analysis?: StoryboardAnalysis;
    plan?: StoryboardPlan;
    prompts: string[];
    results: (StoryboardResult | null)[];
    jobs: Partial<Record<StoryboardAction, StoryboardJob>>;
};
export type StoryboardHistoryEntry = { id: string; title: string; mode: StoryboardMode; stage: number; updatedAt: number };

export function emptyStoryboard(id: string, mode: StoryboardMode = "transition"): StoryboardDraft {
    return { id, revision: 0, mode, stage: 0, assets: [null, null], brief: "", guidance: "", boardCount: 0, prompts: [], results: [], jobs: {} };
}

export function isStoryboardId(value: unknown): value is string {
    return typeof value === "string" && /^[a-f0-9-]{36}$/.test(value);
}

function object(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("分镜内容格式有误");
    return value as Record<string, unknown>;
}

function required(value: unknown): string {
    if (typeof value !== "string" || !value.trim()) throw new Error("分镜内容缺少必要字段");
    return value.trim();
}

function strings(value: unknown, maximum: number) {
    if (!Array.isArray(value) || value.length > maximum) throw new Error("分镜内容条目有误");
    return value.map(required);
}

function readStoryboardDifference(value: unknown) {
    if (typeof value === "string") return required(value);
    if (Array.isArray(value)) return required(value.map(required).join("\n"));
    const comparison = object(value);
    const observations = required(strings(comparison.observations, 10).join("\n"));
    const uncertainties = strings(comparison.uncertainties, 10);
    return [observations, ...uncertainties.map((note) => `待确认 ${note}`)].join("\n");
}

export function readStoryboardAnalysis(value: unknown): StoryboardAnalysis {
    const item = object(value);
    function frame(value: unknown) {
        const frame = object(value);
        const observations = strings(frame.observations, 10);
        if (!observations.length) throw new Error("参考图缺少画面解读");
        return { observations, uncertainties: strings(frame.uncertainties, 10) };
    }
    if (!Array.isArray(item.options) || !item.options.length || item.options.length > 2) throw new Error("解读缺少可选方向");
    return {
        start: frame(item.start),
        end: frame(item.end),
        difference: readStoryboardDifference(item.difference),
        question: required(item.question),
        options: item.options.map((value) => {
            const option = object(value);
            return { title: required(option.title), description: required(option.description) };
        }),
    };
}

export function readStoryboardPlan(value: unknown, mode: StoryboardMode, count: number): StoryboardPlan {
    const item = object(value);
    const expectedCount = mode === "transition" ? 1 : count;
    if (!Array.isArray(item.boards) || !item.boards.length || item.boards.length > 3 || (expectedCount && item.boards.length !== expectedCount)) throw new Error("分镜板数量与当前设置不符");
    const beats = item.beats === undefined && mode === "transition" ? [] : strings(item.beats, 9);
    if (mode === "story" && !beats.length) throw new Error("故事推演缺少情节");
    return {
        summary: required(item.summary),
        beats,
        boards: item.boards.map((value) => {
            const board = object(value);
            if (!Array.isArray(board.panels) || board.panels.length !== 9) throw new Error("每张分镜板需要九格");
            return {
                title: required(board.title),
                summary: required(board.summary),
                continuity: required(board.continuity),
                entryState: required(board.entryState),
                exitState: required(board.exitState),
                panels: board.panels.map((value, index) => {
                    const panel = object(value);
                    if (panel.position !== index + 1) throw new Error("分镜格位顺序有误");
                    return { position: index + 1, shot: required(panel.shot), description: required(panel.description) };
                }),
            };
        }),
    };
}

export function readStoryboardModelJson(text: string): unknown {
    const json = text
        .trim()
        .replace(/^```(?:json)?\s*/i, "")
        .replace(/\s*```$/, "");
    try {
        return JSON.parse(json);
    } catch {
        return JSON.parse(jsonrepair(json));
    }
}

export function storyboardHistoryEntry(draft: StoryboardDraft, updatedAt: number): StoryboardHistoryEntry {
    return { id: draft.id, title: draft.plan?.boards[0]?.title || draft.brief.trim().slice(0, 42) || STORYBOARD_MODES[draft.mode], mode: draft.mode, stage: draft.stage, updatedAt };
}
