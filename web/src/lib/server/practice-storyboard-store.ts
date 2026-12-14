import { createHash } from "node:crypto";
import { storyboardHistoryEntry, type StoryboardDraft, type StoryboardHistoryEntry } from "@/lib/practice-storyboard";
import { readJsonDataFile, withJsonDataFileLock, writeJsonDataFile } from "@/lib/server/data-adapter";
import { ensurePostgresSchema, getDatabaseProvider, postgresQuery } from "@/lib/server/database";
import { PracticeStoryboardRepository, type StoryboardScope } from "@/lib/server/database/practice-storyboard-repository";

function fileName(scope: StoryboardScope) {
    const owner = createHash("sha256")
        .update(JSON.stringify([scope.userId, scope.schoolId]))
        .digest("hex");
    return `practice-storyboards/${owner}.json`;
}

type FileEntry = { entry: StoryboardHistoryEntry; draft: StoryboardDraft };
function readFile(scope: StoryboardScope) {
    return readJsonDataFile<Record<string, FileEntry>>(fileName(scope), {});
}

export async function getStoryboard(scope: StoryboardScope, id: string) {
    if (getDatabaseProvider() === "postgres") {
        await ensurePostgresSchema();
        return new PracticeStoryboardRepository({ query: postgresQuery }, scope).get(id);
    }
    return (await readFile(scope))[id]?.draft ?? null;
}

export async function listStoryboards(scope: StoryboardScope) {
    if (getDatabaseProvider() === "postgres") {
        await ensurePostgresSchema();
        return new PracticeStoryboardRepository({ query: postgresQuery }, scope).list();
    }
    return Object.values(await readFile(scope))
        .map((value) => value.entry)
        .sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function countCompletedFileStoryboards(scope: StoryboardScope) {
    return Object.values(await readFile(scope)).filter(({ draft }) => draft.results?.some((result) => result?.url)).length;
}

export async function saveStoryboard(scope: StoryboardScope, draft: StoryboardDraft) {
    const entry = storyboardHistoryEntry(draft, Date.now());
    if (getDatabaseProvider() === "postgres") {
        await ensurePostgresSchema();
        return new PracticeStoryboardRepository({ query: postgresQuery }, scope).save(draft, entry);
    }
    const name = fileName(scope);
    return withJsonDataFileLock(name, async () => {
        const data = await readFile(scope);
        if ((data[draft.id]?.draft.revision ?? 0) !== draft.revision) return null;
        const saved = { ...draft, revision: draft.revision + 1 };
        data[draft.id] = { entry, draft: saved };
        await writeJsonDataFile(name, data);
        return saved;
    });
}
