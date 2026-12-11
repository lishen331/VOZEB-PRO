import type { OutpaintingSnapshot } from "@/lib/practice-outpainting";
import type { LightingSnapshot } from "@/lib/practice-image-lighting";
import type { CanvasEmotionSelection } from "@/app/(user)/canvas/utils/canvas-emotion-prompt";
import { randomUUID } from "crypto";

import type { LogicalModelCapabilityProfile, SystemChannelAdvancedConfig } from "@/lib/auth/store";
import type { PracticeExecutionProfile } from "@/lib/practice-domain";
import type { GenerationAttempt } from "@/lib/server/generation-attempt";
import type { GenerationLogSource } from "@/lib/server/generation-log-store";
import { countActiveStoredGenerationTasks, createStoredGenerationTask, getStoredGenerationTask, mutateStoredGenerationTask, touchStoredGenerationTask, transitionStoredGenerationTask, type GenerationTaskContext } from "@/lib/server/generation-task-store";
import { GENERATION_TASK_RETENTION_MS } from "@/lib/server/generation-task-retention";
import type { StoredTaskBilling } from "@/lib/server/generation-task-types";

type ImageTaskKind = "generation" | "edit";
type ImageTaskStatus = "pending" | "running" | "success" | "error" | "cancelled";

export type ImageTaskConfig = {
    executionProfile?: PracticeExecutionProfile;
    apiSource?: "system" | "custom";
    baseUrl: string;
    apiKey: string;
    apiFormat: "openai" | "gemini";
    model: string;
    channelId?: string;
    logicalModel?: string;
    capabilityProfile?: LogicalModelCapabilityProfile;
    // 借用其它逻辑模型的渠道（本模型满载时的溢出路线），计费仍按 logicalModel 记。
    overflow?: true;
    // 溢出路线实际所属的逻辑模型，只用于代理校验绑定。
    routeLogicalModel?: string;
    quality?: string;
    /** 清晰度 1k/2k/4k，独立于画质；未设置时由画质推导（旧行为）。 */
    resolution?: string;
    size?: string;
    outputBackground?: "opaque" | "transparent";
    outputMode?: "layers";
    systemPrompt?: string;
    advancedConfig?: SystemChannelAdvancedConfig;
};

export type ImageTaskReference = {
    id?: string;
    name?: string;
    type?: string;
    dataUrl: string;
    url?: string;
    remoteUrl?: string;
    serverUrl?: string;
    inputKey?: string;
};

export type StoredImageTaskMediaResult = {
    dataUrl: string;
    remoteUrl?: string;
    serverUrl?: string;
    width?: number;
    height?: number;
    bytes?: number;
    mimeType?: string;
};

export type ImageTask = GenerationTaskContext & {
    id: string;
    userId: string;
    username: string;
    displayName: string;
    kind: ImageTaskKind;
    source: GenerationLogSource;
    canvasDirect?: boolean;
    title?: string;
    status: ImageTaskStatus;
    createdAt: number;
    updatedAt: number;
    config: ImageTaskConfig;
    prompt: string;
    upstreamPrompt?: string;
    practiceExpression?: CanvasEmotionSelection;
    practiceOutpainting?: OutpaintingSnapshot & { sourceUrl: string };
    practiceLighting?: LightingSnapshot;
    /** 无限练习工作流参数（width/height 等），提交 RunningHub 时并入 businessInput。 */
    workflowInput?: Record<string, unknown>;
    references: ImageTaskReference[];
    referenceRoles?: Record<string, ("original" | "identity" | "clothing" | "skin" | "style" | "pose" | "composition" | "scene" | "lighting" | "product" | "prop" | "face")[]>;
    mask?: ImageTaskReference;
    result?: StoredImageTaskMediaResult & { results?: StoredImageTaskMediaResult[] };
    upstream?: { id: string; mediaBaseUrl: string; pollBaseUrl: string; explicitPollUrl?: string };
    billing?: StoredTaskBilling;
    error?: string;
    retryable?: boolean;
    pointsRemaining?: number;
    candidateConfigs?: ImageTaskConfig[];
    attempts?: GenerationAttempt[];
    attemptNo?: number;
};

const TASK_STALE_MS = 3 * 60 * 1000;
export async function createImageTask(input: Omit<ImageTask, "id" | "status" | "createdAt" | "updatedAt">, id: string = randomUUID()) {
    const now = Date.now();
    const task: ImageTask = {
        ...input,
        config: { ...input.config, executionProfile: input.executionProfile || input.config.executionProfile },
        id,
        status: "pending",
        createdAt: now,
        updatedAt: now,
    };
    return createStoredGenerationTask("image", task, GENERATION_TASK_RETENTION_MS);
}

export async function getImageTask(id: string) {
    return getStoredGenerationTask<ImageTask>("image", id);
}

export function countActiveImageTasksForUser(userId: string) {
    return countActiveStoredGenerationTasks(userId, "image", TASK_STALE_MS);
}

export function transitionImageTask(
    task: ImageTask,
    allowedStatuses: ImageTaskStatus[],
    patch: Partial<Pick<ImageTask, "result" | "error" | "pointsRemaining" | "retryable" | "config" | "billing">> & { status: ImageTaskStatus },
    executionPatch?: import("@/lib/server/generation-task-scheduler").GenerationTaskSchedulePatch,
) {
    return transitionStoredGenerationTask<ImageTask>("image", task.id, task.userId, allowedStatuses, patch, GENERATION_TASK_RETENTION_MS, executionPatch);
}

export function touchImageTask(id: string) {
    return touchStoredGenerationTask("image", id, Date.now(), GENERATION_TASK_RETENTION_MS);
}

export async function updateImageTask(id: string, patch: Partial<Pick<ImageTask, "config" | "candidateConfigs" | "attempts" | "attemptNo" | "upstream" | "billing" | "result" | "retryable" | "upstreamPrompt">>) {
    return mutateStoredGenerationTask<ImageTask>("image", id, GENERATION_TASK_RETENTION_MS, (task) => ({ ...task, ...patch }));
}
