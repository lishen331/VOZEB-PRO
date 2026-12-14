import { createPostgresRepositories, ensurePostgresSchema, getDatabaseProvider } from "@/lib/server/database";
import { readGenerationLogDb } from "./generation-log-repository";
import { readFileTasks } from "./generation-task-store";
import { listLibraryAssets } from "./library-asset-store";
import { completedPracticeImageTool } from "./practice-image-completion";
import { countFilePracticeSessions } from "./practice-session-service";
import { countCompletedFileStoryboards } from "./practice-storyboard-store";
import { requirePracticeTenant } from "./practice-tenant-scope";
import type { PracticeActor } from "./practice-access-service";

export async function getPracticeStats(user: PracticeActor) {
    const scope = await requirePracticeTenant(user);
    if (getDatabaseProvider() === "postgres") {
        await ensurePostgresSchema();
        return { total: await createPostgresRepositories().practice.countPracticeTotal(scope) };
    }

    const { ownerUserId, schoolId } = scope;
    const [tasks, logs, assets, storyboards] = await Promise.all([readFileTasks(), readGenerationLogDb(), listLibraryAssets(ownerUserId), countCompletedFileStoryboards({ userId: ownerUserId, schoolId })]);
    const successfulImageTasks = new Set<string>();
    const imageCompletions = new Set<string>();
    let reverse = 0;
    for (const task of tasks) {
        if (task.userId !== ownerUserId || task.schoolId !== schoolId || task.status !== "success" || task.executionProfile !== "open-source-practice") continue;
        if (task.type === "image") {
            successfulImageTasks.add(task.id);
            if (completedPracticeImageTool(task.payload)) imageCompletions.add(task.id);
        }
        if (task.type === "text" && task.payload.practiceImageTool === "reverse-prompt") {
            const result = task.payload.result as { content?: unknown } | undefined;
            if (typeof result?.content === "string" && result.content.trim()) reverse += 1;
        }
    }
    for (const log of logs.logs) {
        if (log.userId !== ownerUserId || log.kind !== "image" || log.status !== "success" || !log.taskId) continue;
        if (log.source === "practice" && log.id === `image-task:${log.taskId}`) successfulImageTasks.add(log.taskId);
        if (log.schoolId === schoolId && completedPracticeImageTool(log)) imageCompletions.add(log.taskId);
    }
    const directorBatches = new Set<string>();
    for (const asset of assets) {
        const batch = asset.metadata?.directorDeskPractice as { batchId?: unknown; schoolId?: unknown } | undefined;
        if (asset.kind === "image" && batch?.schoolId === schoolId && typeof batch.batchId === "string") directorBatches.add(batch.batchId);
    }
    const sessions = await countFilePracticeSessions(scope, successfulImageTasks);
    const videoReverse = new Set(
        logs.logs.filter((log) => log.userId === ownerUserId && log.schoolId === schoolId && log.kind === "text" && log.status === "success" && log.practiceImageTool === "video-reverse-prompt" && log.taskId).map((log) => log.taskId),
    );
    return { total: sessions + imageCompletions.size + reverse + storyboards + directorBatches.size + videoReverse.size };
}
