import type { StoryboardDraft, StoryboardHistoryEntry } from "@/lib/practice-storyboard";
import type { QueryExecutor } from "./postgres";

export type StoryboardScope = { userId: string; schoolId: string };

export class PracticeStoryboardRepository {
    constructor(
        private readonly db: QueryExecutor,
        private readonly scope: StoryboardScope,
    ) {}

    async get(id: string) {
        const { rows } = await this.db.query<{ draft: StoryboardDraft }>("SELECT draft FROM practice_storyboard_drafts WHERE user_id = $1 AND school_id = $2 AND id = $3", [this.scope.userId, this.scope.schoolId, id]);
        return rows[0]?.draft ?? null;
    }

    async list() {
        const { rows } = await this.db.query<{ id: string; title: string; mode: StoryboardDraft["mode"]; stage: number; updated_at: Date }>(
            "SELECT id, title, draft->>'mode' AS mode, (draft->>'stage')::int AS stage, updated_at FROM practice_storyboard_drafts WHERE user_id = $1 AND school_id = $2 ORDER BY updated_at DESC, id DESC",
            [this.scope.userId, this.scope.schoolId],
        );
        return rows.map(({ updated_at, ...row }) => ({ ...row, updatedAt: updated_at.getTime() }));
    }

    async save(draft: StoryboardDraft, entry: StoryboardHistoryEntry) {
        const values = [this.scope.userId, this.scope.schoolId, draft.id, entry.title, draft.revision + 1, JSON.stringify({ ...draft, revision: draft.revision + 1 })];
        const statement =
            draft.revision === 0
                ? "INSERT INTO practice_storyboard_drafts (user_id, school_id, id, title, revision, draft) VALUES ($1, $2, $3, $4, $5, $6::jsonb) ON CONFLICT DO NOTHING RETURNING draft"
                : "UPDATE practice_storyboard_drafts SET title = $4, revision = $5, draft = $6::jsonb, updated_at = now() WHERE user_id = $1 AND school_id = $2 AND id = $3 AND revision = $5::integer - 1 RETURNING draft";
        const { rows } = await this.db.query<{ draft: StoryboardDraft }>(statement, values);
        return rows[0]?.draft ?? null;
    }
}
