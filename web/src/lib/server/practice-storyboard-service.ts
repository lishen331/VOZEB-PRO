import { getAuthSettings } from "@/lib/auth/store";
import { isStoryboardId, STORYBOARD_TITLE, type StoryboardAction, type StoryboardDraft, type StoryboardTask } from "@/lib/practice-storyboard";
import { storyboardTextInstruction } from "@/lib/practice-storyboard-prompts";
import type { StoryboardScope } from "@/lib/server/database/practice-storyboard-repository";
import { trustedPracticeTaskHeaders } from "@/lib/server/generation-execution-policy";
import { toSafeGenerationErrorMessage } from "@/lib/server/generation-errors";
import { getStoredGenerationTaskByRequest } from "@/lib/server/generation-task-store";
import { generationModelId } from "@/lib/server/generation-channel";
import type { ImageTask } from "@/lib/server/image-task-store";
import { fetchInternalApi, resolveInternalOrigin } from "@/lib/server/internal-origin";
import { getLocalMediaRegistration, isLocalMediaRegistrationExpired } from "@/lib/server/local-media-registry";
import { resolvePracticeGenerationCandidates } from "@/lib/server/runninghub-workflow-runtime";
import type { TextTask } from "@/lib/server/text-task-store";

export class StoryboardError extends Error {
    constructor(
        message: string,
        readonly status: number,
    ) {
        super(message);
    }
}

export function isStoryboardAction(value: unknown): value is StoryboardAction {
    return typeof value === "string" && /^(?:analysis|plan|board-[0-2])$/.test(value);
}

export async function submitStoryboardJob(request: Request, scope: StoryboardScope, draft: StoryboardDraft, action: StoryboardAction): Promise<StoryboardTask> {
    const job = draft.jobs[action];
    if (!job || !isStoryboardId(job.requestId)) throw new StoryboardError("请先保存分镜任务", 409);
    const type = action === "analysis" || action === "plan" ? "text" : "image";
    const index = Number(action.slice("board-".length));
    if (action === "plan" && !draft.analysis) throw new StoryboardError("请先完成素材解读", 400);
    if (type === "image" && (draft.stage !== 4 || !draft.plan?.boards[index] || !draft.prompts[index]?.trim())) throw new StoryboardError("请先确认分镜板提示词", 400);
    const assets = draft.assets.filter((asset) => asset !== null);
    if (!assets.length) throw new StoryboardError("先上传一张开场或结尾图片", 400);
    const existing = await getStoredGenerationTaskByRequest<TextTask | ImageTask>(type, scope.userId, job.requestId, undefined, scope.schoolId);
    if (existing) return { id: existing.id, type, model: generationModelId(existing.config) };

    const references = await Promise.all(
        assets.map(async (asset) => {
            const key = asset.storageKey;
            if (!/^permanent\/(?:[\w.-]+\/)*[\w.-]+$/.test(key) || key.split("/").some((part) => part === "." || part === "..")) throw new StoryboardError("这张图片已失效，请重新上传", 400);
            const media = await getLocalMediaRegistration(key);
            if (!media || media.ownerUserId !== scope.userId || media.scope !== "reference" || media.type !== "image" || isLocalMediaRegistrationExpired(media)) throw new StoryboardError("参考图已失效，请重新上传", 400);
            const url = "/api/reference-assets/" + key.split("/").map(encodeURIComponent).join("/");
            return { type: media.mimeType, url };
        }),
    );

    const settings = await getAuthSettings();
    const model = type === "text" ? settings.practiceDefaultModels.visionModel : settings.practiceDefaultModels.imageModel;
    const context = {
        surface: "canvas" as const,
        executionProfile: "open-source-practice" as const,
        schoolId: scope.schoolId,
        practiceImageTool: "storyboard" as const,
        clientRequestId: job.requestId,
    };
    if (!model || !resolvePracticeGenerationCandidates(settings, type, model, context, references.length).length) {
        throw new StoryboardError(type === "text" ? "暂时没有可用的看图模型，请联系老师或管理员" : `暂时没有能使用 ${references.length} 张参考图的绘图模型，请联系老师或管理员`, 503);
    }
    const body =
        action === "analysis" || action === "plan"
            ? {
                  config: { model },
                  context,
                  messages: [{ role: "user", content: [{ type: "text", text: storyboardTextInstruction(action, draft) }, ...references.map(({ url }) => ({ type: "image_url", image_url: { url } }))] }],
              }
            : { config: { model, size: "auto", quality: "auto" }, context, kind: "edit", source: "practice", title: STORYBOARD_TITLE, prompt: draft.prompts[index], references };
    const headers = new Headers({ "Content-Type": "application/json", ...trustedPracticeTaskHeaders(scope.userId, scope.schoolId, job.requestId) });
    const cookie = request.headers.get("cookie");
    if (cookie) headers.set("cookie", cookie);
    const response = await fetchInternalApi(new URL(`/api/${type}-tasks`, resolveInternalOrigin(new URL(request.url).origin)), { method: "POST", headers, body: JSON.stringify(body) });
    const payload = (await response.json().catch(() => ({}))) as { task?: { id?: string; model?: string }; error?: string };
    if (!response.ok || !payload.task?.id) throw new StoryboardError(toSafeGenerationErrorMessage(payload.error || "任务提交失败，请重试", "任务提交失败，请重试"), response.ok ? 502 : response.status);
    return { id: payload.task.id, type, model: payload.task.model || model };
}
