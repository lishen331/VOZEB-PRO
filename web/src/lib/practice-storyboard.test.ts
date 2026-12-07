import { describe, expect, it } from "vitest";
import { emptyStoryboard, readStoryboardAnalysis, readStoryboardModelJson, readStoryboardModelPlan, readStoryboardPlan, type StoryboardDraft } from "./practice-storyboard";
import { storyboardImagePrompt, storyboardTextInstruction } from "./practice-storyboard-prompts";

const asset = { url: "/api/reference-assets/permanent/student/frame.png", storageKey: "permanent/student/frame.png", mimeType: "image/png" };
const frame = { observations: ["灯塔的窗户亮着"], uncertainties: ["你觉得是谁点亮了窗户？"] };
const plan = {
    summary: "点亮灯塔",
    beats: ["发现熄灭的灯", "点亮灯塔"],
    boards: [
        {
            title: "灯塔",
            summary: "让船看到灯塔",
            continuity: "同一座灯塔和港口",
            entryState: "灯塔还没有亮起来",
            exitState: "港口里的船看到了灯光",
            panels: Array.from({ length: 9 }, (_, index) => ({ position: index + 1, shot: "中景", description: `画面 ${index + 1}` })),
        },
    ],
};

describe("student storyboard", () => {
    it.each([
        { assets: [asset, null], present: "A", missing: "B", missingFrame: "end", missingCell: "右下格", brief: "船看到灯光后改变船头方向" },
        { assets: [null, asset], present: "B", missing: "A", missingFrame: "start", missingCell: "左上格", brief: "从没有亮灯的海岸开场" },
    ] as const)("anchors only uploaded frame $present", ({ assets, present, missing, missingFrame, missingCell, brief }) => {
        const draft: StoryboardDraft = { ...emptyStoryboard(crypto.randomUUID(), "story"), assets: [...assets], brief };
        const analysis = readStoryboardAnalysis({ start: frame, end: frame, difference: "灯亮了", question: "为什么要点灯？", options: [{ title: "遇到危险", description: "用灯光引导船只" }] }, draft.assets);
        expect(analysis[missingFrame]).toEqual({ observations: [], uncertainties: [] });
        expect(storyboardTextInstruction("plan", draft)).toContain(brief);
        expect(storyboardTextInstruction("analysis", draft)).toContain(`唯一上传的参考图是 ${present}`);
        const prompt = storyboardImagePrompt(readStoryboardPlan(plan), draft.mode, draft.assets);
        expect(prompt).toContain(`锁定参考图 ${present}`);
        expect(prompt).not.toContain(`锁定参考图 ${missing}`);
        expect(prompt).toContain(`${missingCell}按分镜方案绘制`);
    });

    it("locks both uploaded endpoints and accepts one board for new plans", () => {
        const prompt = storyboardImagePrompt(readStoryboardPlan(plan), "transition", [asset, asset]);
        expect(prompt).toContain("锁定参考图 A");
        expect(prompt).toContain("锁定参考图 B");
        expect(prompt).toContain("一张完整图片");
        const oldPlan = { ...plan, boards: [...plan.boards, ...plan.boards] };
        expect(() => readStoryboardPlan(oldPlan)).toThrow();
        expect(readStoryboardPlan(oldPlan, 3).boards).toHaveLength(2);
    });

    it("accepts the only board when the model omits the surrounding array", () => {
        const output = readStoryboardModelJson(JSON.stringify({ ...plan, boards: plan.boards[0] }));
        expect(readStoryboardModelPlan(output)).toEqual(plan);
        expect(() => readStoryboardPlan(output, 3)).toThrow("分镜板数量与当前设置不符");
    });

    it("still requires one full board and a list of story beats in the model result", () => {
        const [board] = plan.boards;
        expect(readStoryboardModelPlan(plan)).toEqual(plan);
        expect(() => readStoryboardModelPlan({ ...plan, boards: [board, board] })).toThrow("分镜板数量与当前设置不符");
        expect(() => readStoryboardModelPlan({ ...plan, boards: { ...board, panels: board.panels.slice(0, 8) } })).toThrow("每张分镜板需要九格");
        expect(() => readStoryboardModelPlan({ ...plan, beats: [] })).toThrow("缺少剧情节拍");
    });
});
