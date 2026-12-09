import { createHash } from "node:crypto";

import { getAuthSettings } from "@/lib/auth/store";
import { VIDEO_REVERSE_MAX_BYTES, VIDEO_REVERSE_TOOL, readVideoReverseResult, type VideoReverseRecord, type VideoReverseSource } from "@/lib/practice-video-reverse";
import { hasHealthyRuntimeCandidate } from "@/lib/server/channel-runtime-health";
import { toSystemGenerationChannel } from "@/lib/server/generation-channel";
import { scheduleGenerationTask } from "@/lib/server/generation-task-scheduler";
import { getStoredGenerationTaskRecord, queryStoredGenerationTasks } from "@/lib/server/generation-task-store";
import type { GenerationTaskExecutionState } from "@/lib/server/generation-task-types";
import { getLocalMediaRegistration, isLocalMediaRegistrationExpired } from "@/lib/server/local-media-registry";
import { practiceCanvasVirtualModel, resolvePracticeGenerationCandidates } from "@/lib/server/runninghub-workflow-runtime";
import { strictJsonObjectText } from "@/lib/server/structured-model-output";
import { recordTextTaskLog } from "@/lib/server/text-task-log";
import { createTextTask, getTextTask, type TextTask } from "@/lib/server/text-task-store";
import { checkGenerationRateLimit } from "@/lib/server/security";

type Scope = { userId: string; schoolId: string };

export class VideoReverseError extends Error {
    constructor(
        message: string,
        readonly status: number,
    ) {
        super(message);
    }
}

export async function requireVideoReverseSource(sourceKey: unknown, userId: string) {
    if (typeof sourceKey !== "string" || !/^permanent\/\d{4}\/\d{2}\/\d{2}\/videos\/[\w.-]+$/.test(sourceKey)) throw new VideoReverseError("请先上传一段视频", 400);
    const media = await getLocalMediaRegistration(sourceKey);
    if (!media || media.ownerUserId !== userId || media.scope !== "reference" || media.type !== "video" || isLocalMediaRegistrationExpired(media)) throw new VideoReverseError("视频已失效，请重新上传", 404);
    if (media.bytes > VIDEO_REVERSE_MAX_BYTES) throw new VideoReverseError("请选择 24 MB 以内的视频", 413);
    return media;
}

export function recordVideoReverse(task: TextTask & GenerationTaskExecutionState): VideoReverseRecord {
    const source = task.frameSnapshot as VideoReverseSource;
    const content = task.status === "success" ? strictJsonObjectText(task.result?.content) : "";
    return {
        id: task.id,
        sourceKey: source.sourceKey,
        fileName: source.fileName,
        note: source.note,
        createdAt: task.createdAt,
        status: task.status,
        needsReview: task.status === "running" && task.executionPhase === "needs_review",
        result: content ? (readVideoReverseResult(JSON.parse(content)) ?? undefined) : undefined,
        error: task.error,
    };
}

export async function listVideoReversals(scope: Scope) {
    const tasks = await queryStoredGenerationTasks<TextTask>("text", { userId: scope.userId, videoReverseSchoolId: scope.schoolId });
    return tasks.map(recordVideoReverse);
}

export async function getVideoReversal(scope: Scope, id: string) {
    const task = await getTextTask(id);
    if (!task || task.userId !== scope.userId || task.schoolId !== scope.schoolId || task.executionProfile !== "open-source-practice" || task.practiceImageTool !== VIDEO_REVERSE_TOOL) throw new VideoReverseError("找不到这条练习记录", 404);
    return recordVideoReverse(task);
}

export async function submitVideoReversal(request: Request, scope: Scope, user: { username: string; displayName: string }, input: { sourceKey?: unknown; note?: unknown; requestId?: unknown }) {
    if (typeof input.requestId !== "string" || !/^[\w-]{8,80}$/.test(input.requestId) || (input.note !== undefined && (typeof input.note !== "string" || input.note.length > 2000))) {
        throw new VideoReverseError("练习参数无效，请重试", 400);
    }
    const id = createHash("sha256")
        .update(JSON.stringify([VIDEO_REVERSE_TOOL, scope.schoolId, scope.userId, input.requestId]))
        .digest("hex");
    const note = typeof input.note === "string" ? input.note.trim() : "";
    let task: TextTask | null = await getTextTask(id);
    if (!task) {
        const media = await requireVideoReverseSource(input.sourceKey, scope.userId);
        if (!(await checkGenerationRateLimit(scope.userId, request, "text")).allowed) throw new VideoReverseError("提交太频繁，请稍后重试", 429);
        const settings = await getAuthSettings();
        const context = { ...scope, surface: "canvas", executionProfile: "open-source-practice", practiceImageTool: VIDEO_REVERSE_TOOL } as const;
        const candidates = resolvePracticeGenerationCandidates(settings, "text", practiceCanvasVirtualModel("text"), context).map((candidate) => ({ ...toSystemGenerationChannel(candidate), systemPrompt: "" }));
        if (!(await hasHealthyRuntimeCandidate(candidates, "text"))) throw new VideoReverseError("当前没有可用的练习识图模型，请联系老师", 503);
        task = await createTextTask({ ...context, config: candidates[0], candidateConfigs: candidates.slice(1), messages: [], frameSnapshot: { sourceKey: media.storageKey, fileName: media.originalName || "参考视频", note } }, id);
    }
    if (task.frameSnapshot?.sourceKey !== input.sourceKey || task.frameSnapshot?.note !== note) throw new VideoReverseError("这条练习的素材或说明已变化，请重新提交", 409);
    if (task.status === "pending") {
        const scheduled = await getStoredGenerationTaskRecord("text", task.id);
        if (!scheduled?.nextPollAt) {
            await recordTextTaskLog(task, user, "pending").catch((error) => console.warn("Video reverse task log creation failed", { taskId: task.id, error }));
            await scheduleGenerationTask("text", task.id, { channelId: task.config.channelId, nextPollAt: Date.now() });
        }
    }
    return recordVideoReverse(task);
}
