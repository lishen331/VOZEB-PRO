import { withMediaDiagnosticScope, traceMediaException } from "./media-task-trace";
import { randomUUID } from "node:crypto";

import { generationTaskNextPollAt, claimDueGenerationTasks, releaseGenerationTaskLease, renewGenerationTaskLeases, scheduleGenerationTask, withGenerationConcurrencyLimit, type GenerationTaskLease } from "@/lib/server/generation-task-scheduler";
import { createQueuedPracticeVideoTaskUpstreamStep, failVideoTaskFromWorker, persistVideoTaskResult, queryVideoTaskUpstream, VideoQueryAuthError } from "@/lib/server/video-task-runtime";
import { isVideoProviderMediaUrl } from "@/lib/server/video-provider-response";
import { getVideoTask, type VideoTask } from "@/lib/server/video-task-store";
import { createAudioTaskUpstreamStep, markAudioTaskFailed, persistAudioTaskResult, prepareAudioTaskAutomaticRetry, queryAudioTaskUpstreamStep } from "@/lib/server/audio-task-runtime";
import { getAudioTask, updateAudioTask, type AudioTask } from "@/lib/server/audio-task-store";
import { createImageTaskUpstreamStep, markImageTaskFailed, persistImageTaskResult, prepareImageTaskAutomaticRetry, queryCancelledImageTaskUpstreamStep, queryImageTaskUpstreamStep } from "@/lib/server/image-task-runtime";
import { getImageTask, updateImageTask, type ImageTask } from "@/lib/server/image-task-store";
import { getTextTask, transitionTextTask, updateTextTask } from "@/lib/server/text-task-store";
import { markTextTaskFailed, prepareTextTaskAutomaticRetry, queryCancelledTextTaskUpstreamStep, runTextTaskStep } from "@/lib/server/text-task-runtime";
import { materializeDramaLabStoryTask } from "@/lib/server/drama-lab-story-generation-service";
import { executeAgentRun } from "@/lib/server/agent-run-executor";
import { processAgentRunReview } from "@/lib/server/agent-run-execution";
import { getAgentRun, updateAgentRunById, type AgentRun } from "@/lib/server/agent-run-store";
import { hasCancellableUpstreamTaskId, isCancellationExecutionPhase, requestUpstreamGenerationCancellation, type GenerationCancellationTarget } from "@/lib/server/generation-task-cancellation-service";
import { resolveModelRequestTimeoutMs } from "@/lib/server/model-request-policy";
import { refundAudioTask } from "@/lib/server/audio-task-refund";
import { refundImageTask } from "@/lib/server/image-task-refund";
import { refundTextTask } from "@/lib/server/text-task-refund";
import { refundVideoTask } from "@/lib/server/video-task-refund";
import { toSafeGenerationErrorMessage, toSafeGenerationReviewReason } from "@/lib/server/generation-errors";
import { upstreamErrorDetail } from "@/lib/server/generation-attempt";
import { getAuthSettings } from "@/lib/auth/store";
import { validateGenerationContextIpReferences } from "@/lib/server/ip-library-reference-service";
import { SchoolServiceError } from "@/lib/server/school-access-service";
import { maintenanceWorkerContext } from "@/lib/server/maintenance-auth";
import { executeDramaLabFinalVideoTask, DRAMA_LAB_FINAL_VIDEO_TASK_KIND } from "@/lib/server/drama-lab-final-video-service";

type RecoveryResult = "pending" | "result_ready" | "completed" | "failed" | "needs_review" | "deferred";

export async function runGenerationTaskRecoveryBatch(input: { origin: string; publicOrigin?: string; cookie?: string; limit?: number; taskIds?: string[]; workerId?: string; userRequested?: boolean }) {
    const workerId = input.workerId?.trim().slice(0, 160) || `generation-worker:${process.pid}:${randomUUID()}`;
    const leases = await claimDueGenerationTasks({ workerId, limit: input.limit, taskIds: input.taskIds, leaseMs: 90_000 });
    if (!leases.length) return { claimed: 0, pending: 0, resultReady: 0, completed: 0, failed: 0, needsReview: 0, deferred: 0 };

    const taskIds = leases.map((lease) => lease.id);
    const heartbeat = setInterval(() => {
        void renewGenerationTaskLeases(workerId, taskIds, 90_000).catch((error) => console.error("Generation worker lease heartbeat failed", { workerId, error }));
    }, 25_000);
    try {
        const persistence = leases.filter(needsPersistence);
        const queries = leases.filter((lease) => !needsPersistence(lease));
        const results = [
            ...(await runWithConcurrency(queries, 20, (lease) => processGenerationTaskLease(lease, workerId, input.origin, input.publicOrigin || input.origin, input.cookie || "", input.userRequested === true))),
            ...(await runWithConcurrency(persistence, 4, (lease) => processGenerationTaskLease(lease, workerId, input.origin, input.publicOrigin || input.origin, input.cookie || "", input.userRequested === true))),
        ];
        return summarize(results);
    } finally {
        clearInterval(heartbeat);
    }
}

async function processGenerationTaskLease(lease: GenerationTaskLease, workerId: string, origin: string, publicOrigin: string, cookie: string, userRequested: boolean): Promise<RecoveryResult> {
    if (lease.type === "image" || lease.type === "video")
        return withMediaDiagnosticScope(
            lease.type,
            { ...lease.payload, id: lease.id, userId: lease.userId, surface: typeof lease.payload.surface === "string" ? lease.payload.surface : undefined, projectId: typeof lease.payload.projectId === "string" ? lease.payload.projectId : undefined },
            "recovery",
            () => processObservedGenerationTaskLease(lease, workerId, origin, publicOrigin, cookie, userRequested),
        );
    return processObservedGenerationTaskLease(lease, workerId, origin, publicOrigin, cookie, userRequested);
}

async function processObservedGenerationTaskLease(lease: GenerationTaskLease, workerId: string, origin: string, publicOrigin: string, cookie: string, userRequested: boolean): Promise<RecoveryResult> {
    if (lease.status === "cancelled" && isCancellationExecutionPhase(lease.executionPhase)) return processCancelledLease(lease, workerId, origin);
    if (lease.executionProfile === "open-source-practice" && lease.executionPhase === "queued" && ["image", "video", "audio", "text"].includes(lease.type)) {
        const settings = await getAuthSettings();
        const limit = Number(settings.generationConcurrency?.[lease.type as "image" | "video" | "audio" | "text"] || 1);
        const admitted = await withGenerationConcurrencyLimit(
            lease.userId,
            lease.type,
            practiceQueueStaleMs(lease.type),
            limit,
            () => processGenerationTaskLeaseCore(lease, workerId, origin, publicOrigin, cookie, userRequested),
            lease.id,
            "practice-queue:" + lease.id,
        );
        if (admitted === null) {
            await releaseGenerationTaskLease(lease.type, lease.id, workerId, {
                executionPhase: "queued",
                nextPollAt: generationTaskNextPollAt({ now: Date.now() }),
                lastPollAt: Date.now(),
                lastUpstreamStatus: "capacity_wait",
            });
            return "pending";
        }
        return admitted;
    }
    return processGenerationTaskLeaseCore(lease, workerId, origin, publicOrigin, cookie, userRequested);
}

function practiceQueueStaleMs(type: GenerationTaskLease["type"]) {
    if (type === "video") return 30 * 60_000;
    if (type === "text") return 5 * 60_000;
    return 10 * 60_000;
}

async function processGenerationTaskLeaseCore(lease: GenerationTaskLease, workerId: string, origin: string, publicOrigin: string, cookie: string, userRequested: boolean): Promise<RecoveryResult> {
    if (lease.type === "text") return processTextLease(lease, workerId, origin, publicOrigin, cookie, userRequested);
    if (lease.type === "image") return processImageLease(lease, workerId, origin, publicOrigin, cookie, userRequested);
    if (lease.type === "audio") return processAudioLease(lease, workerId, origin, cookie, userRequested);
    if (lease.type === "agent") return processAgentLease(lease, workerId, origin, cookie);
    if (lease.type === "render") {
        if (lease.payload?.taskKind === DRAMA_LAB_FINAL_VIDEO_TASK_KIND) return processDramaLabFinalVideoLease(lease, workerId, origin, cookie);
        if (lease.payload?.taskKind === "one-click-film-workflow") return processOneClickFilmLease(lease, workerId, origin, cookie);
        return processDramaWorkflowLease(lease, workerId, origin, cookie);
    }
    if (lease.type !== "video") {
        await releaseGenerationTaskLease(lease.type, lease.id, workerId, { executionPhase: "needs_review", nextPollAt: undefined, lastUpstreamStatus: "worker_handler_missing" });
        return "needs_review";
    }
    return processVideoLease(lease, workerId, origin, cookie, userRequested);
}

async function processOneClickFilmLease(lease: GenerationTaskLease, workerId: string, origin: string, cookie: string): Promise<RecoveryResult> {
    const now = Date.now();
    try {
        const { advanceOneClickFilm, createOneClickFilmExecutor } = await import("@/lib/server/one-click-film/worker");
        const task = await advanceOneClickFilm(lease.id, lease.userId, createOneClickFilmExecutor({ origin, cookie: cookie || maintenanceWorkerContext(lease.userId) }));
        if (!task) {
            await releaseGenerationTaskLease("render", lease.id, workerId, { executionPhase: "completed", nextPollAt: undefined, lastPollAt: now, lastUpstreamStatus: "one_click_missing" });
            return "failed";
        }
        if (["success", "error", "cancelled"].includes(task.status)) {
            await releaseGenerationTaskLease("render", lease.id, workerId, { executionPhase: "completed", nextPollAt: undefined, lastPollAt: now, lastUpstreamStatus: `one_click_${task.status}` });
            return task.status === "error" ? "failed" : "completed";
        }
        await releaseGenerationTaskLease("render", lease.id, workerId, { executionPhase: "polling", nextPollAt: generationTaskNextPollAt({ submittedAt: lease.submittedAt || now }), lastPollAt: now, lastUpstreamStatus: `one_click_${task.status}` });
        return "pending";
    } catch (error) {
        await traceMediaException(error);
        await releaseGenerationTaskLease("render", lease.id, workerId, { executionPhase: "polling", nextPollAt: generationTaskNextPollAt({ submittedAt: lease.submittedAt || now }), lastPollAt: now, lastUpstreamStatus: "one_click_error" });
        console.warn("One click film recovery deferred", { taskId: lease.id, error: safeError(error) });
        return "deferred";
    }
}
/** Execute the dedicated final-video snapshot through the same durable render lease. */
async function processDramaLabFinalVideoLease(lease: GenerationTaskLease, workerId: string, origin: string, cookie: string): Promise<RecoveryResult> {
    const now = Date.now();
    try {
        const task = await executeDramaLabFinalVideoTask(lease.id);
        if (["success", "error", "cancelled", "needs_review"].includes(task.status)) {
            await releaseGenerationTaskLease("render", lease.id, workerId, { executionPhase: "completed", nextPollAt: undefined, lastPollAt: now, lastUpstreamStatus: `final_video_${task.status}` });
            return task.status === "success" || task.status === "cancelled" ? "completed" : task.status === "needs_review" ? "needs_review" : "failed";
        }
        await releaseGenerationTaskLease("render", lease.id, workerId, { executionPhase: "polling", nextPollAt: generationTaskNextPollAt({ submittedAt: lease.submittedAt || now }), lastPollAt: now, lastUpstreamStatus: `final_video_${task.status}` });
        return "pending";
    } catch (error) {
        await traceMediaException(error);
        await releaseGenerationTaskLease("render", lease.id, workerId, { executionPhase: "polling", nextPollAt: generationTaskNextPollAt({ submittedAt: lease.submittedAt || now }), lastPollAt: now, lastUpstreamStatus: "final_video_error" });
        console.warn("Drama Lab final video recovery deferred", { taskId: lease.id, error: safeError(error) });
        return "deferred";
    }
}

/**
 * Drama Lab workflow parents use the shared generation-task scheduler as a
 * durable wake-up mechanism, but they do not have an upstream provider of
 * their own.  Advance the persisted state machine here so a browser closing
 * after starting a run does not strand the parent at its first step.
 */
async function processDramaWorkflowLease(lease: GenerationTaskLease, workerId: string, origin: string, cookie: string): Promise<RecoveryResult> {
    const now = Date.now();
    try {
        const { advanceDramaLabWorkflow } = await import("@/lib/server/drama-lab-workflow-task-service");
        const credential = cookie || maintenanceWorkerContext(lease.userId);
        const task = await advanceDramaLabWorkflow({ userId: lease.userId, taskId: lease.id, origin, cookie: credential });
        if (!task) {
            await releaseGenerationTaskLease("render", lease.id, workerId, { executionPhase: "completed", nextPollAt: undefined, lastPollAt: now, lastUpstreamStatus: "workflow_missing" });
            return "failed";
        }
        if (task.status === "success" || task.status === "error" || task.status === "cancelled") {
            await releaseGenerationTaskLease("render", lease.id, workerId, { executionPhase: "completed", nextPollAt: undefined, lastPollAt: now, lastUpstreamStatus: `workflow_${task.status}` });
            return task.status === "success" || task.status === "cancelled" ? "completed" : "failed";
        }
        await releaseGenerationTaskLease("render", lease.id, workerId, {
            executionPhase: "polling",
            nextPollAt: generationTaskNextPollAt({ submittedAt: lease.submittedAt || now }),
            lastPollAt: now,
            lastUpstreamStatus: `workflow_${task.status}`,
        });
        return "pending";
    } catch (error) {
        await traceMediaException(error);
        const count = errorCount(lease.lastUpstreamStatus) + 1;
        await releaseGenerationTaskLease("render", lease.id, workerId, {
            executionPhase: "polling",
            nextPollAt: generationTaskNextPollAt({ submittedAt: lease.submittedAt || now, consecutiveErrors: count }),
            lastPollAt: now,
            lastUpstreamStatus: `workflow_error:${count}`,
        });
        console.warn("Drama workflow recovery deferred", { taskId: lease.id, error: safeError(error) });
        return "deferred";
    }
}

async function processCancelledLease(lease: GenerationTaskLease, workerId: string, origin: string): Promise<RecoveryResult> {
    const target = await cancelledTaskTarget(lease);
    if (!target) {
        await releaseGenerationTaskLease(lease.type, lease.id, workerId, { executionPhase: "completed", nextPollAt: undefined, lastUpstreamStatus: "cancelled_task_missing" }, { cancellation: true });
        return "completed";
    }
    const now = Date.now();
    const requestedAt = cancellationRequestedAt(lease, now);
    if (lease.executionPhase === "cancel_requested") {
        if (!hasCancellableUpstreamTaskId(target.upstreamTaskId)) {
            const status = target.executionPhase === "created" ? "cancelled_before_submission" : "cancel_unconfirmed";
            await finishCancelledLease(target, lease, workerId, status);
            return "completed";
        }
        const cancellation = await requestUpstreamGenerationCancellation(target, origin, "", target.userId);
        if (cancellation === "not_submitted") {
            await finishCancelledLease(target, lease, workerId, "cancelled_before_submission");
            return "completed";
        }
        await releaseGenerationTaskLease(
            lease.type,
            lease.id,
            workerId,
            {
                executionPhase: "cancel_polling",
                nextPollAt: generationTaskNextPollAt({ submittedAt: requestedAt, now }),
                lastPollAt: now,
                lastUpstreamStatus: cancellation === "accepted" ? "cancel_accepted_polling" : cancellation === "unsupported" ? "cancel_unsupported_polling" : "cancel_deferred_polling",
                resultPayload: { ...lease.resultPayload, cancellationRequestedAt: requestedAt },
            },
            { cancellation: true },
        );
        return cancellation === "deferred" ? "deferred" : "pending";
    }
    if (now - requestedAt >= resolveModelRequestTimeoutMs(target.config, target.type)) {
        await finishCancelledLease(target, lease, workerId, "cancel_unconfirmed");
        return "completed";
    }
    try {
        const status = await queryCancelledUpstream(target, origin);
        if (status.state === "terminal") {
            await finishCancelledLease(target, lease, workerId, `cancelled_upstream_${status.status}`);
            return "completed";
        }
        await releaseGenerationTaskLease(
            lease.type,
            lease.id,
            workerId,
            {
                executionPhase: "cancel_polling",
                nextPollAt: generationTaskNextPollAt({ submittedAt: requestedAt, now }),
                lastPollAt: now,
                lastUpstreamStatus: `cancel_polling:${status.status}`,
                resultPayload: { ...lease.resultPayload, cancellationRequestedAt: requestedAt },
            },
            { cancellation: true },
        );
        return "pending";
    } catch (error) {
        await traceMediaException(error);
        const count = errorCount(lease.lastUpstreamStatus) + 1;
        await releaseGenerationTaskLease(
            lease.type,
            lease.id,
            workerId,
            {
                executionPhase: "cancel_polling",
                nextPollAt: generationTaskNextPollAt({ submittedAt: requestedAt, consecutiveErrors: count }),
                lastPollAt: now,
                lastUpstreamStatus: `cancel_query_error:${count}`,
                resultPayload: { ...lease.resultPayload, cancellationRequestedAt: requestedAt },
            },
            { cancellation: true },
        );
        console.warn("Cancelled generation task reconciliation deferred", { taskId: lease.id, type: lease.type, error: safeError(error) });
        return "deferred";
    }
}

async function cancelledTaskTarget(lease: GenerationTaskLease): Promise<GenerationCancellationTarget | null> {
    const submissionPhase = cancellationSubmissionPhase(lease);
    if (lease.type === "image") {
        const task = await getImageTask(lease.id);
        return task ? { type: "image", taskId: task.id, userId: task.userId, executionPhase: submissionPhase, upstreamTaskId: task.upstream?.id || lease.upstreamTaskId, queryPath: task.config.advancedConfig?.queryPath, config: task.config } : null;
    }
    if (lease.type === "video") {
        const task = await getVideoTask(lease.id);
        return task
            ? {
                  type: "video",
                  taskId: task.id,
                  userId: task.userId,
                  executionPhase: submissionPhase,
                  upstreamTaskId: task.upstream.id || lease.upstreamTaskId,
                  queryPath: task.upstream.queryPath || task.config.advancedConfig?.queryPath,
                  config: task.config,
              }
            : null;
    }
    if (lease.type === "audio") {
        const task = await getAudioTask(lease.id);
        return task ? { type: "audio", taskId: task.id, userId: task.userId, executionPhase: submissionPhase, upstreamTaskId: task.upstream?.id || lease.upstreamTaskId, queryPath: task.config.advancedConfig?.queryPath, config: task.config } : null;
    }
    if (lease.type === "text") {
        const task = await getTextTask(lease.id);
        return task ? { type: "text", taskId: task.id, userId: task.userId, executionPhase: submissionPhase, upstreamTaskId: task.upstream?.id || lease.upstreamTaskId, queryPath: task.config.advancedConfig?.queryPath, config: task.config } : null;
    }
    return null;
}

async function queryCancelledUpstream(target: GenerationCancellationTarget, origin: string) {
    if (target.type === "image") {
        const task = await getImageTask(target.taskId);
        return task ? queryCancelledImageTaskUpstreamStep(task, origin, "", target.userId) : { state: "terminal" as const, status: "missing" };
    }
    if (target.type === "video") {
        const task = await getVideoTask(target.taskId);
        if (!task) return { state: "terminal" as const, status: "missing" };
        const step = await queryVideoTaskUpstream(task, origin, "", target.userId);
        return step.state === "pending" ? { state: "pending" as const, status: step.status } : { state: "terminal" as const, status: step.status };
    }
    if (target.type === "audio") {
        const task = await getAudioTask(target.taskId);
        if (!task) return { state: "terminal" as const, status: "missing" };
        const step = await queryAudioTaskUpstreamStep(task, origin, "", target.userId);
        return step.state === "pending" ? { state: "pending" as const, status: step.status } : { state: "terminal" as const, status: "status" in step ? step.status : "completed" };
    }
    const task = await getTextTask(target.taskId);
    return task ? queryCancelledTextTaskUpstreamStep(task, origin, maintenanceWorkerContext(target.userId)) : { state: "terminal" as const, status: "missing" };
}

async function finishCancelledLease(target: GenerationCancellationTarget, lease: GenerationTaskLease, workerId: string, status: string) {
    if (status !== "cancel_unconfirmed" && status !== "cancelled_task_missing") await refundCancelledTask(target);
    await releaseGenerationTaskLease(lease.type, lease.id, workerId, { executionPhase: "completed", nextPollAt: undefined, lastPollAt: Date.now(), lastUpstreamStatus: status }, { cancellation: true });
    await redactCancelledTaskSecret(target).catch((error) => console.warn("Cancelled generation task secret cleanup failed", { taskId: target.taskId, type: target.type, error: safeError(error) }));
}

async function refundCancelledTask(target: GenerationCancellationTarget) {
    if (target.type === "image") {
        const task = await getImageTask(target.taskId);
        if (task) await refundImageTask(task);
        return;
    }
    if (target.type === "video") {
        const task = await getVideoTask(target.taskId);
        if (task) await refundVideoTask(task);
        return;
    }
    if (target.type === "audio") {
        const task = await getAudioTask(target.taskId);
        if (task) await refundAudioTask(task);
        return;
    }
    const task = await getTextTask(target.taskId);
    if (task) await refundTextTask(task);
}

async function redactCancelledTaskSecret(target: GenerationCancellationTarget) {
    if (target.type === "video") return;
    if (target.type === "image") {
        const task = await getImageTask(target.taskId);
        if (task) await updateImageTask(target.taskId, { config: { ...task.config, apiKey: "" } });
        return;
    }
    if (target.type === "audio") {
        const task = await getAudioTask(target.taskId);
        if (task) await updateAudioTask(target.taskId, { config: { ...task.config, apiKey: "" } });
        return;
    }
    const task = await getTextTask(target.taskId);
    if (task) await updateTextTask(target.taskId, { config: { ...task.config, apiKey: "" } });
}

function cancellationRequestedAt(lease: GenerationTaskLease, fallback: number) {
    const value = Number(lease.resultPayload?.cancellationRequestedAt);
    return Number.isFinite(value) && value > 0 ? value : lease.lastPollAt || lease.submittedAt || fallback;
}

function cancellationSubmissionPhase(lease: GenerationTaskLease) {
    const value = lease.resultPayload?.submissionPhase;
    return value === "created" ? value : undefined;
}

async function processAgentLease(lease: GenerationTaskLease, workerId: string, origin: string, cookie: string): Promise<RecoveryResult> {
    const run = await getAgentRun(lease.id);
    if (run?.status === "completed" && !run.reviewed && (lease.executionPhase === "review_pending" || lease.executionPhase === "reviewing")) {
        const result = await processAgentRunReview(run, origin, cookie || maintenanceWorkerContext(run.userId));
        await releaseGenerationTaskLease("agent", run.id, workerId, {
            executionPhase: result.status === "unavailable" ? "review_unavailable" : "completed",
            nextPollAt: undefined,
            lastUpstreamStatus: result.status === "unavailable" ? "review_unavailable" : "review_completed",
        });
        return "completed";
    }
    if (!run || run.status === "completed" || run.status === "partial_success" || run.status === "failed" || run.status === "cancelled" || run.status === "paused") {
        await releaseGenerationTaskLease("agent", lease.id, workerId, { executionPhase: "completed", nextPollAt: undefined, lastUpstreamStatus: run?.status || "missing" });
        return run?.status === "completed" || run?.status === "partial_success" ? "completed" : "failed";
    }
    try {
        const childTaskIds = pendingAgentChildTaskIds(run);
        if (childTaskIds.length) {
            const batchSize = (await getAuthSettings()).dataLifecycle.maintenanceBatchSize;
            for (let offset = 0; offset < childTaskIds.length; offset += batchSize) {
                const taskIds = childTaskIds.slice(offset, offset + batchSize);
                await runGenerationTaskRecoveryBatch({
                    origin,
                    cookie: cookie || maintenanceWorkerContext(run.userId),
                    limit: taskIds.length,
                    taskIds,
                    workerId: `${workerId}:children`.slice(0, 160),
                });
            }
        }
        if (!run.tasks.length) {
            try {
                await validateGenerationContextIpReferences(run.userId, { surface: run.surface, projectId: run.projectId });
            } catch (error) {
                await traceMediaException(error);
                if (!(error instanceof SchoolServiceError)) throw error;
                await updateAgentRunById(run.id, { status: "failed", executionId: undefined }, { type: "run.failed", data: { message: error.message } }, ["planning", "running"]);
                await releaseGenerationTaskLease("agent", run.id, workerId, { executionPhase: "completed", nextPollAt: undefined, lastUpstreamStatus: "ip_authorization_failed" });
                return "failed";
            }
        }
        await executeAgentRun(run, origin, cookie || maintenanceWorkerContext(run.userId));
        const latest = await getAgentRun(run.id);
        if (!latest || latest.status === "completed" || latest.status === "partial_success" || latest.status === "failed" || latest.status === "cancelled" || latest.status === "paused") {
            await releaseGenerationTaskLease("agent", run.id, workerId, { executionPhase: "completed", nextPollAt: undefined, lastUpstreamStatus: latest?.status || "missing" });
            return latest?.status === "completed" || latest?.status === "partial_success" ? "completed" : "failed";
        }
        await releaseGenerationTaskLease("agent", run.id, workerId, {
            executionPhase: "polling",
            nextPollAt: generationTaskNextPollAt({ submittedAt: lease.submittedAt || run.createdAt }),
            lastPollAt: Date.now(),
            lastUpstreamStatus: latest.status,
        });
        return "pending";
    } catch (error) {
        await traceMediaException(error);
        const latest = await getAgentRun(run.id);
        if (latest?.status === "failed") {
            await releaseGenerationTaskLease("agent", run.id, workerId, { executionPhase: "completed", nextPollAt: undefined, lastUpstreamStatus: "failed" });
            return "failed";
        }
        const count = errorCount(lease.lastUpstreamStatus) + 1;
        await releaseGenerationTaskLease("agent", run.id, workerId, {
            executionPhase: "polling",
            nextPollAt: generationTaskNextPollAt({ consecutiveErrors: count }),
            lastPollAt: Date.now(),
            lastUpstreamStatus: `query_error:${count}`,
        });
        console.warn("Agent task recovery deferred", { runId: run.id, error: safeError(error) });
        return "deferred";
    }
}

export function pendingAgentChildTaskIds(run: Pick<AgentRun, "tasks">) {
    return Array.from(
        new Set(
            run.tasks.flatMap((task) => {
                if (task.status !== "running" && task.status !== "needs_review") return [];
                if (task.childTasks?.length) return task.childTasks.filter((child) => child.status === "pending" || child.status === "needs_review").map((child) => child.id);
                return task.taskIds?.length ? task.taskIds : task.taskId ? [task.taskId] : [];
            }),
        ),
    );
}

async function processTextLease(lease: GenerationTaskLease, workerId: string, origin: string, publicOrigin: string, cookie: string, userRequested: boolean): Promise<RecoveryResult> {
    const task = await getTextTask(lease.id);
    if (!task || task.status === "success" || task.status === "error" || task.status === "cancelled") {
        if (task?.status === "success" && task.storyBatch) {
            try {
                await materializeDramaLabStoryTask(task);
            } catch (error) {
                await traceMediaException(error);
                // The text result is durable even if project persistence is
                // temporarily unavailable. The story task endpoint retries
                // materialization on the next poll.
                console.warn("Drama story result materialization deferred", { taskId: task.id, error: safeError(error) });
            }
            const latest = await getTextTask(task.id);
            if (latest?.storyBatch && !["completed", "error", "cancelled"].includes(latest.storyBatch.status)) {
                await releaseGenerationTaskLease("text", lease.id, workerId, {
                    executionPhase: "persisting",
                    nextPollAt: Date.now() + 5_000,
                    lastPollAt: Date.now(),
                    lastUpstreamStatus: "story_persistence_pending",
                });
                return "deferred";
            }
        }
        await releaseGenerationTaskLease("text", lease.id, workerId, { executionPhase: "completed", nextPollAt: undefined });
        return task?.status === "success" ? "completed" : "failed";
    }
    if (lease.executionPhase === "submitting" && task.status === "running" && !task.upstream?.id) {
        await markTextTaskFailed(task, "文本任务在提交阶段中断，未取得上游任务 ID");
        await releaseGenerationTaskLease("text", lease.id, workerId, { executionPhase: "completed", nextPollAt: undefined, lastPollAt: Date.now(), lastUpstreamStatus: "submission_interrupted_without_upstream_id" });
        return "failed";
    }
    if (!task.upstream?.id) {
        try {
            await validateGenerationContextIpReferences(task.userId, task);
        } catch (error) {
            await traceMediaException(error);
            if (!(error instanceof SchoolServiceError)) throw error;
            const failed = await transitionTextTask(task, ["pending", "running"], { status: "error", error: error.message, config: { ...task.config, apiKey: "" } });
            if (failed) await refundTextTask(failed);
            await releaseGenerationTaskLease("text", task.id, workerId, { executionPhase: "completed", nextPollAt: undefined, lastUpstreamStatus: "ip_authorization_failed" });
            return "failed";
        }
        await scheduleGenerationTask("text", task.id, {
            executionPhase: "submitting",
            channelId: task.config.channelId,
            provider: task.config.advancedConfig?.protocol || task.config.apiFormat,
            queryPath: task.config.advancedConfig?.queryPath,
            nextPollAt: lease.nextPollAt,
            lastUpstreamStatus: "submitting",
        });
    }
    try {
        const step = await runTextTaskStep(task, origin, cookie || maintenanceWorkerContext(task.userId), publicOrigin);
        if (step.state === "completed") {
            const completedTask = await getTextTask(task.id);
            if (completedTask?.storyBatch) await materializeDramaLabStoryTask(completedTask);
            await releaseGenerationTaskLease("text", task.id, workerId, { executionPhase: "completed", nextPollAt: undefined, lastUpstreamStatus: "completed" });
            return "completed";
        }
        if (step.state === "failed") {
            if (!userRequested && step.retryReason === "upstream_failed") {
                const retry = await prepareTextTaskAutomaticRetry(task, step.error);
                if (retry) {
                    await releaseGenerationTaskLease(
                        "text",
                        task.id,
                        workerId,
                        {
                            executionPhase: "created",
                            channelId: retry.config.channelId,
                            provider: retry.config.advancedConfig?.protocol || retry.config.apiFormat,
                            queryPath: retry.config.advancedConfig?.queryPath,
                            nextPollAt: Date.now(),
                            lastPollAt: Date.now(),
                            lastUpstreamStatus: "automatic_retry_after_upstream_failure",
                        },
                        { resetUpstreamIdentity: true },
                    );
                    return "pending";
                }
            }
            await markTextTaskFailed((await getTextTask(task.id)) || task, step.error);
            await releaseGenerationTaskLease("text", task.id, workerId, { executionPhase: "completed", nextPollAt: undefined, lastUpstreamStatus: "failed" });
            return "failed";
        }
        if (step.state === "needs_review") {
            await markTextTaskFailed((await getTextTask(task.id)) || task, step.error);
            await releaseGenerationTaskLease("text", task.id, workerId, { executionPhase: "completed", nextPollAt: undefined, lastPollAt: Date.now(), lastUpstreamStatus: "submission_failed_without_upstream_id" });
            return "failed";
        }
        const latest = (await getTextTask(task.id)) || task;
        const submittedAt = lease.submittedAt || Date.now();
        const now = Date.now();
        if (automaticQueryWindowExpired(lease, latest.config, "text", now, userRequested)) {
            await releaseGenerationTaskLease("text", task.id, workerId, {
                executionPhase: "needs_review",
                upstreamTaskId: step.upstreamTaskId,
                nextPollAt: undefined,
                lastPollAt: now,
                lastUpstreamStatus: `query_window_elapsed:${step.status}`,
                resultPayload: reviewPayload(lease, queryWindowReviewReason("文本")),
            });
            return "needs_review";
        }
        await releaseGenerationTaskLease("text", task.id, workerId, {
            executionPhase: lease.submittedAt ? "polling" : "submitted",
            upstreamTaskId: step.upstreamTaskId,
            channelId: latest.config.channelId,
            provider: latest.config.advancedConfig?.protocol || latest.config.apiFormat,
            queryPath: latest.config.advancedConfig?.queryPath,
            submittedAt,
            nextPollAt: generationTaskNextPollAt({ submittedAt }),
            lastPollAt: Date.now(),
            lastUpstreamStatus: step.status,
        });
        return "pending";
    } catch (error) {
        await traceMediaException(error);
        const latest = await getTextTask(task.id);
        const upstreamTaskId = latest?.upstream?.id || lease.upstreamTaskId;
        const count = errorCount(lease.lastUpstreamStatus) + 1;
        const now = Date.now();
        if (upstreamTaskId && automaticQueryWindowExpired(lease, latest?.config || task.config, "text", now, userRequested)) {
            await releaseGenerationTaskLease("text", task.id, workerId, {
                executionPhase: "needs_review",
                upstreamTaskId,
                nextPollAt: undefined,
                lastPollAt: now,
                lastUpstreamStatus: "query_window_elapsed:error",
                resultPayload: reviewPayload(lease, queryWindowReviewReason("文本")),
            });
            return "needs_review";
        }
        if (!upstreamTaskId) {
            await markTextTaskFailed(latest || task, toSafeGenerationErrorMessage(error, "文本任务创建失败"), upstreamErrorDetail(error));
            await releaseGenerationTaskLease("text", task.id, workerId, { executionPhase: "completed", nextPollAt: undefined, lastPollAt: now, lastUpstreamStatus: "submission_failed_without_upstream_id" });
            console.warn("Text task submission failed without upstream id", { taskId: task.id, error: safeError(error) });
            return "failed";
        }
        await releaseGenerationTaskLease("text", task.id, workerId, {
            executionPhase: "polling",
            upstreamTaskId,
            nextPollAt: generationTaskNextPollAt({ submittedAt: lease.submittedAt, consecutiveErrors: count }),
            lastPollAt: now,
            lastUpstreamStatus: `query_error:${count}`,
        });
        console.warn("Text task recovery deferred", { taskId: task.id, error: safeError(error) });
        return "deferred";
    }
}

async function processImageLease(lease: GenerationTaskLease, workerId: string, origin: string, publicOrigin: string, cookie: string, userRequested: boolean): Promise<RecoveryResult> {
    let task = await getImageTask(lease.id);
    if (!task || task.status === "success" || task.status === "cancelled") {
        await releaseGenerationTaskLease("image", lease.id, workerId, { executionPhase: "completed", nextPollAt: undefined });
        return "completed";
    }
    if (!task.upstream?.id && lease.upstreamTaskId) {
        const providerBase = task.config.baseUrl.startsWith("/") ? new URL(task.config.baseUrl, origin).toString() : task.config.baseUrl;
        const restored = await updateImageTask(task.id, {
            upstream: {
                id: lease.upstreamTaskId,
                mediaBaseUrl: providerBase,
                pollBaseUrl: providerBase,
                explicitPollUrl: lease.queryPath,
            },
        });
        if (!restored?.upstream?.id) {
            await releaseGenerationTaskLease("image", lease.id, workerId, {
                executionPhase: "needs_review",
                nextPollAt: undefined,
                lastUpstreamStatus: "upstream_identity_restore_failed",
                resultPayload: reviewPayload(lease, "图片任务的上游身份无法恢复，请重新检查任务状态"),
            });
            return "needs_review";
        }
        task = restored;
    }
    if (lease.executionPhase === "submitting" && !lease.upstreamTaskId && task.status === "running") {
        if (task.upstream?.id) {
            const submittedAt = lease.submittedAt || Date.now();
            await releaseGenerationTaskLease("image", lease.id, workerId, {
                executionPhase: "submitted",
                upstreamTaskId: task.upstream.id,
                channelId: task.config.channelId,
                provider: task.config.advancedConfig?.protocol || task.config.apiFormat,
                queryPath: task.upstream.explicitPollUrl || task.config.advancedConfig?.queryPath,
                submittedAt,
                nextPollAt: submittedAt,
                lastUpstreamStatus: "recovered_submitted",
            });
            return "pending";
        }
        await markImageTaskFailed(task, "图片任务在提交阶段中断，未取得上游任务 ID");
        await releaseGenerationTaskLease("image", lease.id, workerId, { executionPhase: "completed", nextPollAt: undefined, lastPollAt: Date.now(), lastUpstreamStatus: "submission_interrupted_without_upstream_id" });
        return "failed";
    }
    if (needsPersistence(lease)) return persistImageLease(task, lease, workerId, origin, cookie, userRequested);
    if (!task.upstream?.id) {
        try {
            await validateGenerationContextIpReferences(task.userId, task);
        } catch (error) {
            await traceMediaException(error);
            if (!(error instanceof SchoolServiceError)) throw error;
            await markImageTaskFailed(task, error.message);
            await releaseGenerationTaskLease("image", task.id, workerId, { executionPhase: "completed", nextPollAt: undefined, lastUpstreamStatus: "ip_authorization_failed" });
            return "failed";
        }
    }
    try {
        const step = task.upstream?.id ? await queryImageTaskUpstreamStep(task, origin, cookie, cookie ? "" : task.userId) : await createImageTaskUpstreamStep(task, origin, publicOrigin, cookie, cookie ? "" : task.userId);
        const now = Date.now();
        if (step.state === "failed") {
            if (step.retryReason === "upstream_failed") {
                const retry = await prepareImageTaskAutomaticRetry(task, step.error);
                if (retry) {
                    await releaseGenerationTaskLease(
                        "image",
                        task.id,
                        workerId,
                        {
                            executionPhase: "created",
                            channelId: retry.config.channelId,
                            provider: retry.config.advancedConfig?.protocol || retry.config.apiFormat,
                            nextPollAt: now,
                            lastPollAt: now,
                            lastUpstreamStatus: "automatic_retry_after_upstream_failure",
                        },
                        { resetUpstreamIdentity: true },
                    );
                    return "pending";
                }
            }
            await markImageTaskFailed(task, step.error);
            await releaseGenerationTaskLease("image", task.id, workerId, { executionPhase: "completed", nextPollAt: undefined, lastPollAt: now, lastUpstreamStatus: step.status });
            return "failed";
        }
        if (step.state === "needs_review") {
            const latest = (await getImageTask(task.id)) || task;
            await releaseGenerationTaskLease("image", task.id, workerId, {
                executionPhase: "needs_review",
                upstreamTaskId: latest.upstream?.id || lease.upstreamTaskId,
                channelId: latest.config.channelId,
                provider: latest.config.advancedConfig?.protocol || latest.config.apiFormat,
                queryPath: latest.config.advancedConfig?.queryPath,
                nextPollAt: undefined,
                lastPollAt: now,
                lastUpstreamStatus: `${step.status}:${step.reason}`.slice(0, 500),
                resultPayload: reviewPayload(lease, step.reason),
            });
            return "needs_review";
        }
        if (step.state === "completed") {
            await releaseGenerationTaskLease("image", task.id, workerId, { executionPhase: "completed", nextPollAt: undefined, lastUpstreamStatus: "persisted" });
            return "completed";
        }
        if (step.state === "result_ready") {
            await releaseGenerationTaskLease("image", task.id, workerId, { executionPhase: "result_ready", nextPollAt: now, lastPollAt: now, lastUpstreamStatus: step.status, resultPayload: { url: step.resultUrl } });
            return "result_ready";
        }
        const latest = (await getImageTask(task.id)) || task;
        if (automaticQueryWindowExpired(lease, latest.config, "image", now, userRequested)) {
            await releaseGenerationTaskLease("image", task.id, workerId, {
                executionPhase: "needs_review",
                upstreamTaskId: step.upstream.id,
                channelId: latest.config.channelId,
                provider: latest.config.advancedConfig?.protocol || latest.config.apiFormat,
                queryPath: latest.upstream?.explicitPollUrl || latest.config.advancedConfig?.queryPath,
                nextPollAt: undefined,
                lastPollAt: now,
                lastUpstreamStatus: `query_window_elapsed:${step.status}`,
                resultPayload: reviewPayload(lease, queryWindowReviewReason("图片")),
            });
            return "needs_review";
        }
        await releaseGenerationTaskLease("image", task.id, workerId, {
            executionPhase: latest.upstream?.id ? "polling" : "submitted",
            upstreamTaskId: step.upstream.id,
            channelId: latest.config.channelId,
            provider: latest.config.advancedConfig?.protocol || latest.config.apiFormat,
            queryPath: latest.config.advancedConfig?.queryPath,
            submittedAt: lease.submittedAt || now,
            nextPollAt: generationTaskNextPollAt({ submittedAt: lease.submittedAt || now, now }),
            lastPollAt: latest.upstream?.id ? now : undefined,
            lastUpstreamStatus: step.status,
        });
        return "pending";
    } catch (error) {
        await traceMediaException(error);
        const latest = await getImageTask(task.id);
        const count = errorCount(lease.lastUpstreamStatus) + 1;
        const upstreamTaskId = latest?.upstream?.id || lease.upstreamTaskId;
        const submitted = Boolean(upstreamTaskId);
        const now = Date.now();
        if (submitted && automaticQueryWindowExpired(lease, latest?.config || task.config, "image", now, userRequested)) {
            await releaseGenerationTaskLease("image", task.id, workerId, {
                executionPhase: "needs_review",
                upstreamTaskId,
                channelId: latest?.config.channelId,
                provider: latest ? latest.config.advancedConfig?.protocol || latest.config.apiFormat : undefined,
                queryPath: latest?.upstream?.explicitPollUrl || latest?.config.advancedConfig?.queryPath || lease.queryPath,
                nextPollAt: undefined,
                lastPollAt: now,
                lastUpstreamStatus: "query_window_elapsed:error",
                resultPayload: reviewPayload(lease, queryWindowReviewReason("图片")),
            });
            return "needs_review";
        }
        if (!submitted) {
            await markImageTaskFailed(latest || task, error instanceof Error && error.message ? error.message : "图片任务创建失败");
            await releaseGenerationTaskLease("image", task.id, workerId, { executionPhase: "completed", nextPollAt: undefined, lastPollAt: now, lastUpstreamStatus: "submission_failed_without_upstream_id" });
            console.warn("Image task submission failed without upstream id", { taskId: task.id, error: safeError(error) });
            return "failed";
        }
        await releaseGenerationTaskLease("image", task.id, workerId, {
            executionPhase: "polling",
            upstreamTaskId,
            channelId: latest?.config.channelId,
            provider: latest ? latest.config.advancedConfig?.protocol || latest.config.apiFormat : undefined,
            queryPath: latest?.upstream?.explicitPollUrl || latest?.config.advancedConfig?.queryPath,
            nextPollAt: generationTaskNextPollAt({ consecutiveErrors: count }),
            lastPollAt: now,
            lastUpstreamStatus: `query_error:${count}`,
        });
        console.warn("Image task step deferred", { taskId: task.id, error: safeError(error) });
        return "deferred";
    }
}

async function persistImageLease(task: ImageTask, lease: GenerationTaskLease, workerId: string, origin: string, cookie: string, userRequested: boolean): Promise<RecoveryResult> {
    const resultUrl = typeof lease.resultPayload?.url === "string" ? lease.resultPayload.url.trim() : "";
    if (!resultUrl) {
        await markImageTaskFailed(task, "图片任务已完成但没有返回图片地址");
        await releaseGenerationTaskLease("image", task.id, workerId, { executionPhase: "completed", nextPollAt: undefined, lastUpstreamStatus: "result_url_missing" });
        return "failed";
    }
    await scheduleGenerationTask("image", task.id, { executionPhase: "persisting", nextPollAt: lease.nextPollAt });
    try {
        const completed = await persistImageTaskResult(task, origin, resultUrl, cookie, cookie ? "" : task.userId);
        if (completed?.status === "error") {
            await releaseGenerationTaskLease("image", task.id, workerId, { executionPhase: "completed", nextPollAt: undefined, lastUpstreamStatus: "transparent_output_invalid" });
            return "failed";
        }
        if (!completed || completed.status !== "success") throw new Error("图片结果保存后未进入成功状态");
        await releaseGenerationTaskLease("image", task.id, workerId, { executionPhase: "completed", nextPollAt: undefined, lastUpstreamStatus: "persisted" });
        return "completed";
    } catch (error) {
        await traceMediaException(error);
        const count = errorCount(lease.lastUpstreamStatus) + 1;
        const now = Date.now();
        const persistenceStartedAt = persistenceRecoveryStartedAt(lease, now);
        if (persistenceWindowExpired(lease, task.config, "image", now, userRequested)) {
            await releaseGenerationTaskLease("image", task.id, workerId, {
                executionPhase: "needs_review",
                nextPollAt: undefined,
                lastUpstreamStatus: "persist_window_elapsed",
                resultPayload: reviewPayload({ ...lease, resultPayload: { ...lease.resultPayload, persistenceStartedAt } }, persistenceWindowReviewReason("图片")),
            });
            return "needs_review";
        }
        await releaseGenerationTaskLease("image", task.id, workerId, {
            executionPhase: "persisting",
            nextPollAt: generationTaskNextPollAt({ consecutiveErrors: count }),
            lastUpstreamStatus: `persist_error:${count}`,
            resultPayload: { ...lease.resultPayload, persistenceStartedAt },
        });
        console.warn("Image result persistence deferred", { taskId: task.id, error: safeError(error) });
        return "deferred";
    }
}

async function processAudioLease(lease: GenerationTaskLease, workerId: string, origin: string, cookie: string, userRequested: boolean): Promise<RecoveryResult> {
    let task = await getAudioTask(lease.id);
    if (!task || task.status === "success" || task.status === "cancelled") {
        await releaseGenerationTaskLease("audio", lease.id, workerId, { executionPhase: "completed", nextPollAt: undefined });
        return "completed";
    }
    if (lease.executionPhase === "submitting" && !lease.upstreamTaskId && task.status === "running") {
        if (task.upstream?.id) {
            const submittedAt = lease.submittedAt || Date.now();
            await releaseGenerationTaskLease("audio", lease.id, workerId, {
                executionPhase: "submitted",
                upstreamTaskId: task.upstream.id,
                channelId: task.config.channelId,
                provider: task.config.advancedConfig?.protocol || task.config.apiFormat,
                queryPath: task.config.advancedConfig?.queryPath,
                submittedAt,
                nextPollAt: submittedAt,
                lastUpstreamStatus: "recovered_submitted",
            });
            return "pending";
        }
        await releaseGenerationTaskLease("audio", lease.id, workerId, {
            executionPhase: "needs_review",
            nextPollAt: undefined,
            lastUpstreamStatus: "submission_outcome_unknown",
            resultPayload: reviewPayload(lease, "音频任务在提交阶段中断，未取得上游任务 ID"),
        });
        return "needs_review";
    }
    if (needsPersistence(lease)) return persistAudioLease(task, lease, workerId, origin, cookie, userRequested);
    // A scheduler row may retain the provider task id even when the audio
    // task payload was not persisted before the worker/request was
    // interrupted. Restore that identity before polling; never submit a
    // second upstream task in this recovery path.
    if (!task.upstream?.id && lease.upstreamTaskId) {
        const restored = await updateAudioTask(task.id, {
            upstream: {
                id: lease.upstreamTaskId,
                createPath: task.config.advancedConfig?.createPath?.trim() || "/audio/speech",
            },
        });
        if (!restored?.upstream?.id) {
            await releaseGenerationTaskLease("audio", lease.id, workerId, {
                executionPhase: "needs_review",
                nextPollAt: undefined,
                lastUpstreamStatus: "upstream_identity_restore_failed",
                resultPayload: reviewPayload(lease, "音频任务的上游身份无法恢复，请重新检查任务状态"),
            });
            return "needs_review";
        }
        task = restored;
    }
    if (!task.upstream?.id) {
        try {
            await validateGenerationContextIpReferences(task.userId, task);
        } catch (error) {
            await traceMediaException(error);
            if (!(error instanceof SchoolServiceError)) throw error;
            await markAudioTaskFailed(task, error.message);
            await releaseGenerationTaskLease("audio", task.id, workerId, { executionPhase: "completed", nextPollAt: undefined, lastUpstreamStatus: "ip_authorization_failed" });
            return "failed";
        }
    }
    try {
        const step = task.upstream?.id ? await queryAudioTaskUpstreamStep(task, origin, cookie, cookie ? "" : task.userId) : await createAudioTaskUpstreamStep(task, origin, cookie, cookie ? "" : task.userId);
        const now = Date.now();
        if (step.state === "failed") {
            if (step.retryReason === "upstream_failed") {
                const retry = await prepareAudioTaskAutomaticRetry(task, step.error);
                if (retry) {
                    await releaseGenerationTaskLease(
                        "audio",
                        task.id,
                        workerId,
                        {
                            executionPhase: "created",
                            channelId: retry.config.channelId,
                            provider: retry.config.advancedConfig?.protocol || retry.config.apiFormat,
                            nextPollAt: now,
                            lastPollAt: now,
                            lastUpstreamStatus: "automatic_retry_after_upstream_failure",
                        },
                        { resetUpstreamIdentity: true },
                    );
                    return "pending";
                }
            }
            await markAudioTaskFailed(task, step.error);
            await releaseGenerationTaskLease("audio", task.id, workerId, { executionPhase: "completed", nextPollAt: undefined, lastPollAt: now, lastUpstreamStatus: step.status });
            return "failed";
        }
        if (step.state === "completed") {
            await releaseGenerationTaskLease("audio", task.id, workerId, { executionPhase: "completed", nextPollAt: undefined, lastUpstreamStatus: "persisted" });
            return "completed";
        }
        if (step.state === "result_ready") {
            await releaseGenerationTaskLease("audio", task.id, workerId, { executionPhase: "result_ready", nextPollAt: now, lastPollAt: now, lastUpstreamStatus: step.status, resultPayload: { url: step.resultUrl } });
            return "result_ready";
        }
        const latest = (await getAudioTask(task.id)) || task;
        if (automaticQueryWindowExpired(lease, latest.config, "audio", now, userRequested)) {
            await releaseGenerationTaskLease("audio", task.id, workerId, {
                executionPhase: "needs_review",
                upstreamTaskId: step.upstreamTaskId,
                channelId: latest.config.channelId,
                provider: latest.config.advancedConfig?.protocol || latest.config.apiFormat,
                queryPath: latest.config.advancedConfig?.queryPath || step.createPath,
                nextPollAt: undefined,
                lastPollAt: now,
                lastUpstreamStatus: `query_window_elapsed:${step.status}`,
                resultPayload: reviewPayload(lease, queryWindowReviewReason("音频")),
            });
            return "needs_review";
        }
        await releaseGenerationTaskLease("audio", task.id, workerId, {
            executionPhase: latest.upstream?.id ? "polling" : "submitted",
            upstreamTaskId: step.upstreamTaskId,
            channelId: latest.config.channelId,
            provider: latest.config.advancedConfig?.protocol || latest.config.apiFormat,
            queryPath: latest.config.advancedConfig?.queryPath || step.createPath,
            submittedAt: lease.submittedAt || now,
            nextPollAt: generationTaskNextPollAt({ submittedAt: lease.submittedAt || now, now }),
            lastPollAt: latest.upstream?.id ? now : undefined,
            lastUpstreamStatus: step.status,
        });
        return "pending";
    } catch (error) {
        await traceMediaException(error);
        const latest = await getAudioTask(task.id);
        const upstreamTaskId = latest?.upstream?.id || lease.upstreamTaskId;
        const count = errorCount(lease.lastUpstreamStatus) + 1;
        const now = Date.now();
        if (upstreamTaskId && automaticQueryWindowExpired(lease, latest?.config || task.config, "audio", now, userRequested)) {
            await releaseGenerationTaskLease("audio", task.id, workerId, {
                executionPhase: "needs_review",
                upstreamTaskId,
                channelId: latest?.config.channelId,
                provider: latest ? latest.config.advancedConfig?.protocol || latest.config.apiFormat : undefined,
                queryPath: latest?.config.advancedConfig?.queryPath || lease.queryPath,
                nextPollAt: undefined,
                lastPollAt: now,
                lastUpstreamStatus: "query_window_elapsed:error",
                resultPayload: reviewPayload(lease, queryWindowReviewReason("音频")),
            });
            return "needs_review";
        }
        await releaseGenerationTaskLease("audio", task.id, workerId, {
            executionPhase: upstreamTaskId ? "polling" : "needs_review",
            upstreamTaskId,
            channelId: latest?.config.channelId,
            provider: latest ? latest.config.advancedConfig?.protocol || latest.config.apiFormat : undefined,
            queryPath: latest?.config.advancedConfig?.queryPath,
            nextPollAt: upstreamTaskId ? generationTaskNextPollAt({ consecutiveErrors: count }) : undefined,
            lastPollAt: Date.now(),
            lastUpstreamStatus: upstreamTaskId ? `query_error:${count}` : "submission_outcome_unknown",
            ...(!upstreamTaskId ? { resultPayload: reviewPayload(lease, safeReviewReason(error, "音频任务创建结果未知")) } : {}),
        });
        return upstreamTaskId ? "deferred" : "needs_review";
    }
}

async function persistAudioLease(task: AudioTask, lease: GenerationTaskLease, workerId: string, origin: string, cookie: string, userRequested: boolean): Promise<RecoveryResult> {
    const resultUrl = typeof lease.resultPayload?.url === "string" ? lease.resultPayload.url.trim() : "";
    if (!resultUrl) {
        await markAudioTaskFailed(task, "音频任务已完成但没有返回音频地址");
        await releaseGenerationTaskLease("audio", task.id, workerId, { executionPhase: "completed", nextPollAt: undefined, lastUpstreamStatus: "result_url_missing" });
        return "failed";
    }
    await scheduleGenerationTask("audio", task.id, { executionPhase: "persisting", nextPollAt: lease.nextPollAt });
    try {
        const completed = await persistAudioTaskResult(task, origin, resultUrl, cookie, cookie ? "" : task.userId);
        if (!completed || completed.status !== "success") throw new Error("音频结果保存后未进入成功状态");
        await releaseGenerationTaskLease("audio", task.id, workerId, { executionPhase: "completed", nextPollAt: undefined, lastUpstreamStatus: "persisted" });
        return "completed";
    } catch (error) {
        await traceMediaException(error);
        const count = errorCount(lease.lastUpstreamStatus) + 1;
        const now = Date.now();
        const persistenceStartedAt = persistenceRecoveryStartedAt(lease, now);
        if (persistenceWindowExpired(lease, task.config, "audio", now, userRequested)) {
            await releaseGenerationTaskLease("audio", task.id, workerId, {
                executionPhase: "needs_review",
                nextPollAt: undefined,
                lastUpstreamStatus: "persist_window_elapsed",
                resultPayload: reviewPayload({ ...lease, resultPayload: { ...lease.resultPayload, persistenceStartedAt } }, persistenceWindowReviewReason("音频")),
            });
            return "needs_review";
        }
        await releaseGenerationTaskLease("audio", task.id, workerId, {
            executionPhase: "persisting",
            nextPollAt: generationTaskNextPollAt({ consecutiveErrors: count }),
            lastUpstreamStatus: `persist_error:${count}`,
            resultPayload: { ...lease.resultPayload, persistenceStartedAt },
        });
        console.warn("Audio result persistence deferred", { taskId: task.id, error: safeError(error) });
        return "deferred";
    }
}

async function processVideoLease(lease: GenerationTaskLease, workerId: string, origin: string, cookie: string, userRequested: boolean): Promise<RecoveryResult> {
    const task = await getVideoTask(lease.id);
    if (!task || task.status === "success" || task.status === "cancelled") {
        await releaseGenerationTaskLease("video", lease.id, workerId, { executionPhase: "completed", nextPollAt: undefined });
        return "completed";
    }
    if (lease.executionPhase === "submitting" && !lease.upstreamTaskId) {
        if (task.upstream.id) {
            const submittedAt = lease.submittedAt || Date.now();
            await releaseGenerationTaskLease("video", lease.id, workerId, {
                executionPhase: "submitted",
                upstreamTaskId: task.upstream.id,
                channelId: task.config.channelId,
                provider: task.config.advancedConfig?.protocol || task.config.apiFormat,
                queryPath: task.upstream.queryPath || task.config?.advancedConfig?.queryPath,
                submittedAt,
                nextPollAt: submittedAt,
                lastUpstreamStatus: "recovered_submitted",
            });
            return "pending";
        }
        await failVideoTaskFromWorker(task, "视频任务在提交阶段中断，未取得上游任务 ID", true);
        await releaseGenerationTaskLease("video", lease.id, workerId, { executionPhase: "completed", nextPollAt: undefined, lastPollAt: Date.now(), lastUpstreamStatus: "submission_interrupted_without_upstream_id" });
        return "failed";
    }
    // A previous release could have persisted a provider's human-readable
    // failure text as `resultPayload.url`. Ignore that stale lease payload and
    // query the original upstream task again so we retain its real status and
    // reason instead of treating the text as a terminal media result.
    if (needsPersistence(lease)) return persistVideoLease(task, lease, workerId, origin, cookie, userRequested);

    try {
        const queuedSubmission = lease.executionPhase === "queued" && !task.upstream.id;
        const step = queuedSubmission ? await createQueuedPracticeVideoTaskUpstreamStep(task, origin, cookie, cookie ? "" : task.userId) : await queryVideoTaskUpstream(task, origin, cookie, cookie ? "" : task.userId);
        const now = Date.now();
        if (step.state === "failed") {
            await failVideoTaskFromWorker(task, step.error, true);
            await releaseGenerationTaskLease("video", task.id, workerId, { executionPhase: "completed", nextPollAt: undefined, lastPollAt: now, lastUpstreamStatus: step.status });
            return "failed";
        }
        if (step.state === "result_ready") {
            await releaseGenerationTaskLease("video", task.id, workerId, {
                executionPhase: "result_ready",
                nextPollAt: now,
                lastPollAt: now,
                lastUpstreamStatus: step.status,
                queryPath: task.upstream.queryPath || task.config?.advancedConfig?.queryPath,
                resultPayload: { url: step.resultUrl },
            });
            return "result_ready";
        }
        if (automaticQueryWindowExpired(lease, task.config, "video", now, userRequested)) {
            await releaseGenerationTaskLease("video", task.id, workerId, {
                executionPhase: "needs_review",
                upstreamTaskId: task.upstream.id || lease.upstreamTaskId,
                queryPath: task.upstream.queryPath || task.config?.advancedConfig?.queryPath,
                nextPollAt: undefined,
                lastPollAt: now,
                lastUpstreamStatus: `query_window_elapsed:${step.status}`,
                resultPayload: reviewPayload(lease, queryWindowReviewReason("视频")),
            });
            return "needs_review";
        }
        const latest = queuedSubmission ? (await getVideoTask(task.id)) || task : task;
        await releaseGenerationTaskLease("video", task.id, workerId, {
            executionPhase: "polling",
            upstreamTaskId: step.upstreamTaskId || latest.upstream.id || lease.upstreamTaskId,
            queryPath: latest.upstream.queryPath || latest.config?.advancedConfig?.queryPath,
            submittedAt: lease.submittedAt || now,
            nextPollAt: generationTaskNextPollAt({ submittedAt: lease.submittedAt || now, now }),
            lastPollAt: now,
            lastUpstreamStatus: step.status,
        });
        return "pending";
    } catch (error) {
        await traceMediaException(error);
        // 如果是鉴权错误且没有提供 cookie，使用 workerUserId 重试一次
        if (error instanceof Error && error.name === "VideoQueryAuthError" && !cookie) {
            try {
                const step = await queryVideoTaskUpstream(task, origin, "", task.userId);
                const now = Date.now();
                if (step.state === "failed") {
                    await failVideoTaskFromWorker(task, step.error, true);
                    await releaseGenerationTaskLease("video", task.id, workerId, { executionPhase: "completed", nextPollAt: undefined, lastPollAt: now, lastUpstreamStatus: step.status });
                    return "failed";
                }
                if (step.state === "result_ready") {
                    await releaseGenerationTaskLease("video", task.id, workerId, {
                        executionPhase: "result_ready",
                        nextPollAt: now,
                        lastPollAt: now,
                        lastUpstreamStatus: step.status,
                        queryPath: task.upstream.queryPath || task.config?.advancedConfig?.queryPath,
                        resultPayload: { url: step.resultUrl },
                    });
                    return "result_ready";
                }
                if (automaticQueryWindowExpired(lease, task.config, "video", now, userRequested)) {
                    await releaseGenerationTaskLease("video", task.id, workerId, {
                        executionPhase: "needs_review",
                        upstreamTaskId: task.upstream.id || lease.upstreamTaskId,
                        queryPath: task.upstream.queryPath || task.config?.advancedConfig?.queryPath,
                        nextPollAt: undefined,
                        lastPollAt: now,
                        lastUpstreamStatus: `query_window_elapsed:${step.status}`,
                        resultPayload: reviewPayload(lease, queryWindowReviewReason("视频")),
                    });
                    return "needs_review";
                }
                await releaseGenerationTaskLease("video", task.id, workerId, {
                    executionPhase: "polling",
                    upstreamTaskId: task.upstream.id || lease.upstreamTaskId,
                    queryPath: task.upstream.queryPath || task.config?.advancedConfig?.queryPath,
                    nextPollAt: generationTaskNextPollAt({ submittedAt: lease.submittedAt, now }),
                    lastPollAt: now,
                    lastUpstreamStatus: step.status,
                });
                return "pending";
            } catch (retryError) {
                // 重试也失败，继续走原有的错误处理逻辑
                error = retryError instanceof Error ? retryError : error;
            }
        }

        const count = errorCount(lease.lastUpstreamStatus) + 1;
        const now = Date.now();
        if (automaticQueryWindowExpired(lease, task.config, "video", now, userRequested)) {
            await releaseGenerationTaskLease("video", task.id, workerId, {
                executionPhase: "needs_review",
                upstreamTaskId: task.upstream.id || lease.upstreamTaskId,
                queryPath: task.upstream.queryPath || task.config?.advancedConfig?.queryPath,
                nextPollAt: undefined,
                lastPollAt: now,
                lastUpstreamStatus: "query_window_elapsed:error",
                resultPayload: reviewPayload(lease, queryWindowReviewReason("视频")),
            });
            return "needs_review";
        }
        await releaseGenerationTaskLease("video", task.id, workerId, {
            executionPhase: "polling",
            upstreamTaskId: task.upstream.id || lease.upstreamTaskId,
            queryPath: task.upstream.queryPath || task.config?.advancedConfig?.queryPath,
            nextPollAt: generationTaskNextPollAt({ submittedAt: lease.submittedAt, consecutiveErrors: count }),
            lastPollAt: Date.now(),
            lastUpstreamStatus: `query_error:${count}`,
        });
        console.warn("Video task query deferred", { taskId: task.id, error: safeError(error) });
        return "deferred";
    }
}

async function persistVideoLease(task: VideoTask, lease: GenerationTaskLease, workerId: string, origin: string, cookie: string, userRequested: boolean): Promise<RecoveryResult> {
    const resultUrl = typeof lease.resultPayload?.url === "string" ? lease.resultPayload.url.trim() : "";
    if (!isVideoProviderMediaUrl(resultUrl)) {
        const reason = resultUrl && resultUrl.length <= 300 ? `上游返回了无效视频地址：${resultUrl}` : "视频任务已完成但没有返回有效视频地址";
        await failVideoTaskFromWorker(task, reason, true);
        await releaseGenerationTaskLease("video", task.id, workerId, { executionPhase: "completed", nextPollAt: undefined, lastUpstreamStatus: "invalid_result_url" });
        return "failed";
    }
    try {
        // Keep the scheduler transition inside the same bounded recovery
        // block as the media write. A scheduler/storage failure must release
        // the claimed lease and either retry or move to manual review; it
        // must never strand the task in `persisting` with an active lease.
        await scheduleGenerationTask("video", task.id, { executionPhase: "persisting", nextPollAt: lease.nextPollAt });
        const completed = await persistVideoTaskResult(task, resultUrl, origin, cookie, cookie ? "" : task.userId);
        if (!completed || completed.status !== "success") throw new Error("视频结果保存后未进入成功状态");
        await releaseGenerationTaskLease("video", task.id, workerId, { executionPhase: "completed", nextPollAt: undefined, lastUpstreamStatus: "persisted" });
        return "completed";
    } catch (error) {
        await traceMediaException(error);
        const count = errorCount(lease.lastUpstreamStatus) + 1;
        const now = Date.now();
        const persistenceStartedAt = persistenceRecoveryStartedAt(lease, now);
        if (persistenceWindowExpired(lease, task.config, "video", now, userRequested)) {
            await releaseGenerationTaskLease("video", task.id, workerId, {
                executionPhase: "needs_review",
                nextPollAt: undefined,
                lastUpstreamStatus: "persist_window_elapsed",
                resultPayload: reviewPayload({ ...lease, resultPayload: { ...lease.resultPayload, persistenceStartedAt } }, persistenceWindowReviewReason("视频")),
            });
            return "needs_review";
        }
        await releaseGenerationTaskLease("video", task.id, workerId, {
            executionPhase: "persisting",
            nextPollAt: generationTaskNextPollAt({ consecutiveErrors: count }),
            lastUpstreamStatus: `persist_error:${count}`,
            resultPayload: { ...lease.resultPayload, persistenceStartedAt },
        });
        console.warn("Video result persistence deferred", { taskId: task.id, error: safeError(error) });
        return "deferred";
    }
}

function needsPersistence(lease: GenerationTaskLease) {
    if (lease.executionPhase !== "result_ready" && lease.executionPhase !== "persisting") return false;
    const resultUrl = typeof lease.resultPayload?.url === "string" ? lease.resultPayload.url.trim() : "";
    return isVideoProviderMediaUrl(resultUrl);
}

async function runWithConcurrency<T, R>(items: T[], limit: number, run: (item: T) => Promise<R>) {
    const results: R[] = [];
    let cursor = 0;
    await Promise.all(
        Array.from({ length: Math.min(limit, items.length) }, async () => {
            while (cursor < items.length) {
                const index = cursor++;
                results[index] = await run(items[index]);
            }
        }),
    );
    return results;
}

function summarize(results: RecoveryResult[]) {
    return {
        claimed: results.length,
        pending: results.filter((item) => item === "pending").length,
        resultReady: results.filter((item) => item === "result_ready").length,
        completed: results.filter((item) => item === "completed").length,
        failed: results.filter((item) => item === "failed").length,
        needsReview: results.filter((item) => item === "needs_review").length,
        deferred: results.filter((item) => item === "deferred").length,
    };
}

function errorCount(status?: string) {
    // Workflow parents use the same lease status field as media tasks. Keep
    // their retry counter monotonic instead of restarting at one after every
    // worker exception.
    const count = Number(status?.match(/(?:query|persist|cancel_query|workflow)_error:(\d+)/)?.[1] || 0);
    return Number.isFinite(count) ? Math.max(0, count) : 0;
}

function safeError(error: unknown) {
    return error instanceof Error ? error.message.slice(0, 300) : "unknown";
}

function safeReviewReason(error: unknown, fallback: string) {
    return toSafeGenerationReviewReason(error, fallback).slice(0, 500);
}

function automaticQueryWindowExpired(lease: GenerationTaskLease, config: Parameters<typeof resolveModelRequestTimeoutMs>[0], capability: "text" | "image" | "video" | "audio", now: number, userRequested: boolean) {
    if (userRequested) return false;
    const startedAt = Number(lease.submittedAt);
    return Number.isFinite(startedAt) && startedAt > 0 && now - startedAt >= resolveModelRequestTimeoutMs(config, capability);
}

function persistenceRecoveryStartedAt(lease: GenerationTaskLease, now: number) {
    const startedAt = Number(lease.resultPayload?.persistenceStartedAt);
    return Number.isFinite(startedAt) && startedAt > 0 ? startedAt : now;
}

function persistenceWindowExpired(lease: GenerationTaskLease, config: Parameters<typeof resolveModelRequestTimeoutMs>[0], capability: "image" | "video" | "audio", now: number, userRequested: boolean) {
    if (userRequested) return false;
    const startedAt = Number(lease.resultPayload?.persistenceStartedAt);
    return Number.isFinite(startedAt) && startedAt > 0 && now - startedAt >= resolveModelRequestTimeoutMs(config, capability);
}

function queryWindowReviewReason(label: string) {
    return `${label}任务已超过当前模型的自动查询时间，原上游任务已保留，请使用“检查状态”继续追回结果`;
}

function persistenceWindowReviewReason(label: string) {
    return `${label}结果已返回，但在当前模型处理时限内未能完成本地保存，请使用“检查状态”继续保存原结果`;
}

function reviewPayload(lease: GenerationTaskLease, reviewReason: string) {
    return { ...(lease.resultPayload || {}), reviewReason: reviewReason.trim().slice(0, 500) || "上游任务状态需要检查" };
}
