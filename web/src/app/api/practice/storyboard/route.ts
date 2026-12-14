import { NextResponse } from "next/server";
import { readJsonBodyResult } from "@/lib/auth/request";
import { getCurrentUser } from "@/lib/auth/session";
import { isStoryboardId, readStoryboardAnalysis, readStoryboardPlan, type StoryboardDraft } from "@/lib/practice-storyboard";
import { requirePracticeAccess } from "@/lib/server/practice-access-service";
import { isStoryboardAction, StoryboardError, submitStoryboardJob } from "@/lib/server/practice-storyboard-service";
import { getStoryboard, listStoryboards, saveStoryboard } from "@/lib/server/practice-storyboard-store";

export const runtime = "nodejs";

const reply = (data: unknown) => NextResponse.json({ code: 0, data, msg: "" }, { headers: { "Cache-Control": "private, no-store" } });
function failure(msg: string, status: number) {
    return NextResponse.json({ code: status, data: null, msg }, { status });
}

async function authorized(request: Request, run: (scope: { userId: string; schoolId: string }) => Promise<Response>) {
    const user = await getCurrentUser(request);
    if (!user) return failure("请先登录", 401);
    let schoolId: string;
    try {
        ({ schoolId } = await requirePracticeAccess(user));
    } catch {
        return failure("当前账号没有无限练习权限", 403);
    }
    try {
        return await run({ userId: user.id, schoolId });
    } catch (error) {
        if (error instanceof StoryboardError) return failure(error.message, error.status);
        return failure("分镜工作台暂时无法连接，请重试", 503);
    }
}

export async function GET(request: Request) {
    return authorized(request, async (scope) => {
        const id = new URL(request.url).searchParams.get("id");
        if (id === null) return reply(await listStoryboards(scope));
        if (!isStoryboardId(id)) return failure("分镜记录标识无效", 400);
        const draft = await getStoryboard(scope, id);
        return draft ? reply(draft) : failure("找不到这条分镜记录", 404);
    });
}

export async function PUT(request: Request) {
    return authorized(request, async (scope) => {
        const parsed = await readJsonBodyResult<StoryboardDraft>(request, 128 * 1024);
        if (!parsed.ok) return failure(parsed.message, parsed.status);
        const draft = parsed.data;
        try {
            validateDraft(draft);
        } catch {
            return failure("草稿格式有误，请刷新后重试", 400);
        }
        if ((draft.plan?.boards.length ?? 0) > 1 || draft.prompts.length > 1 || draft.results.length > 1 || draft.jobs["board-1"] || draft.jobs["board-2"]) {
            const existing = draft.stage === 4 ? await getStoryboard(scope, draft.id) : null;
            if (existing?.stage !== 4 || (existing.plan?.boards.length ?? 0) <= 1) return failure("每次练习只生成一张九宫格", 400);
        }
        const saved = await saveStoryboard(scope, draft);
        return saved ? reply(saved) : failure("草稿已在其他页面更新，请重新打开", 409);
    });
}

export async function POST(request: Request) {
    return authorized(request, async (scope) => {
        const parsed = await readJsonBodyResult<{ id?: unknown; action?: unknown }>(request);
        if (!parsed.ok) return failure(parsed.message, parsed.status);
        const { id, action } = parsed.data || {};
        if (!isStoryboardId(id) || !isStoryboardAction(action)) return failure("分镜任务参数无效", 400);
        const draft = await getStoryboard(scope, id);
        if (!draft) return failure("找不到这条分镜记录", 404);
        return reply(await submitStoryboardJob(request, scope, draft, action));
    });
}

function validateDraft(draft: StoryboardDraft) {
    const isText = (value: unknown): value is string => typeof value === "string";
    const validUrl = (value: unknown, prefix: string) => isText(value) && value.startsWith(prefix) && !/[?#\\]/.test(value);
    if (!draft || !isStoryboardId(draft.id) || !Number.isSafeInteger(draft.revision) || draft.revision < 0 || ![0, 1, 2, 3, 4].includes(draft.stage)) throw new Error();
    if (!["transition", "story"].includes(draft.mode) || !isText(draft.brief) || !isText(draft.guidance)) throw new Error();
    if (!Array.isArray(draft.assets) || draft.assets.length !== 2 || draft.assets.some((asset) => asset !== null && (!validUrl(asset?.url, "/api/reference-assets/permanent/") || !isText(asset.storageKey) || !isText(asset.mimeType)))) throw new Error();
    if (draft.analysis !== undefined) readStoryboardAnalysis(draft.analysis, draft.assets);
    if (draft.plan !== undefined) readStoryboardPlan(draft.plan, 3);
    if (!Array.isArray(draft.prompts) || draft.prompts.length > 3 || draft.prompts.some((value) => !isText(value))) throw new Error();
    if (
        !Array.isArray(draft.results) ||
        draft.results.length > 3 ||
        draft.results.some((result) => result !== null && ((!validUrl(result?.url, "/api/generation-log-assets/permanent/") && !validUrl(result?.url, "/api/reference-assets/permanent/")) || (result.model !== undefined && !isText(result.model))))
    )
        throw new Error();
    if (!draft.jobs || typeof draft.jobs !== "object" || Array.isArray(draft.jobs)) throw new Error();
    for (const [action, job] of Object.entries(draft.jobs)) {
        if (!isStoryboardAction(action) || !job || !isStoryboardId(job.requestId)) throw new Error();
        if (job.task && (!isText(job.task.id) || !isText(job.task.model) || job.task.type !== (action.startsWith("board-") ? "image" : "text"))) throw new Error();
        if (job.error !== undefined && !isText(job.error)) throw new Error();
    }
}
