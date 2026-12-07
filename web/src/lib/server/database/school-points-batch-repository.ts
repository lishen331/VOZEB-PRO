import type { SchoolPointsBatchItem, SchoolPointsBatchScope, SchoolPointsBatchSummary } from "@/lib/school-points-batch";
import type { QueryExecutor } from "./postgres";

export type BatchPageQuery = { page?: number; id?: string; from?: string; to?: string; filter?: "issues" | "failed" };
export const SCHOOL_POINTS_BATCH_ENQUEUED_CHANNEL = "vozeb_school_points_batch_enqueued";
export const SCHOOL_POINTS_BATCH_NOTIFY_CHANNEL = "vozeb_school_points_batch_completed";
export const SCHOOL_POINTS_BATCH_PAGE_SIZE = 20;

type BatchRecord = {
    id: string;
    school_id: string;
    school_name: string;
    actor_id: string;
    actor_name: string;
    scope: SchoolPointsBatchScope;
    amount: string | null;
    reason: string;
    created_at: Date;
    confirmed_at: Date | null;
    completed_at: Date | null;
    excluded: number;
};

type ItemRecord = {
    user_id: string;
    membership_id: string;
    account_id: string;
    username: string;
    display_name: string;
    preview_balance: string;
    preview_issue: string | null;
    status: SchoolPointsBatchItem["status"];
    before_balance: string | null;
    after_balance: string | null;
    failure: string | null;
    record_id: string | null;
    executed_at: Date | null;
};

type SummaryRecord = BatchRecord & { total: number; estimated: number; already_zero: number; planned: string; estimated_delta: string; successful: number; failed: number; actual: string };

const SUMMARY = `SELECT b.*, s.* FROM targets b CROSS JOIN LATERAL (
    SELECT count(*)::int AS total,
           count(*) FILTER (WHERE preview_issue IS NULL AND (b.amount IS NOT NULL OR preview_balance > 0))::int AS estimated,
           count(*) FILTER (WHERE preview_issue IS NULL AND b.amount IS NULL AND preview_balance = 0)::int AS already_zero,
           coalesce(count(*) * b.amount, -sum(greatest(preview_balance, 0)), 0)::text AS planned,
           coalesce(sum(CASE WHEN b.amount IS NULL THEN -greatest(preview_balance, 0) WHEN b.amount < 0 THEN greatest(b.amount, -greatest(preview_balance, 0)) ELSE b.amount END)
               FILTER (WHERE preview_issue IS NULL), 0)::text AS estimated_delta,
           count(*) FILTER (WHERE status = 'success')::int AS successful,
           count(*) FILTER (WHERE status = 'failed')::int AS failed,
           coalesce(sum(after_balance - before_balance) FILTER (WHERE status = 'success'), 0)::text AS actual
    FROM school_points_batch_items WHERE batch_id = b.id
) s`;

export class SchoolPointsBatchRepository {
    constructor(private readonly db: QueryExecutor) {}

    async createPreview(input: { id: string; schoolId: string; schoolName: string; actorId: string; actorName: string; scope: SchoolPointsBatchScope; amount: number | null; reason: string; membershipIds?: string[]; maximum: number }) {
        await this.db.query("INSERT INTO school_points_batches (id, school_id, school_name, actor_id, actor_name, scope, amount, reason) VALUES ($1,$2,$3,$4,$5,$6,$7::numeric,$8)", [
            input.id,
            input.schoolId,
            input.schoolName,
            input.actorId,
            input.actorName,
            input.scope,
            input.amount,
            input.reason,
        ]);
        const { rows } = await this.db.query<{ matched: number; included: number }>(
            `WITH members AS (
                SELECT m.id, m.user_id, m.status AS member_status, u.status AS account_status, u.account_id, u.username, u.display_name, u.points_balance
                FROM school_memberships m JOIN users u ON u.id = m.user_id
                WHERE m.school_id = $2 AND ($3::text IS NULL OR m.role = $3) AND ($4::text[] IS NULL OR m.id = ANY($4))
            ), inserted AS (
                INSERT INTO school_points_batch_items (batch_id, user_id, membership_id, account_id, username, display_name, preview_balance, preview_issue)
                SELECT $1, user_id, id, account_id::text, username, display_name, points_balance,
                    CASE
                        WHEN $5::numeric IS NULL AND points_balance < 0 THEN '个人永久积分余额为负数'
                        WHEN coalesce(points_balance + $5::numeric, points_balance) > $6::numeric THEN '个人永久积分超出上限'
                    END
                FROM members WHERE member_status = 'active' AND account_status = 'active'
                RETURNING 1
            ) SELECT (SELECT count(*)::int FROM members) AS matched, (SELECT count(*)::int FROM inserted) AS included`,
            [input.id, input.schoolId, input.scope === "teacher" || input.scope === "student" ? input.scope : null, input.membershipIds ?? null, input.amount, input.maximum],
        );
        const { matched, included } = rows[0];
        await this.db.query("UPDATE school_points_batches SET excluded = $2 WHERE id = $1", [input.id, matched - included]);
        return { matched, included };
    }

    async get(schoolId: string, id: string, actorId: string) {
        const { rows } = await this.db.query<SummaryRecord>(`WITH targets AS (SELECT * FROM school_points_batches WHERE school_id = $1 AND id = $2 AND (confirmed_at IS NOT NULL OR actor_id = $3)) ${SUMMARY}`, [schoolId, id, actorId]);
        return rows[0] ? summary(rows[0]) : null;
    }

    async list(schoolId: string, query: BatchPageQuery) {
        const page = Math.max(1, query.page ?? 1);
        const values = [schoolId, query.id || null, query.from || null, query.to || null];
        const where = "WHERE school_id = $1 AND confirmed_at IS NOT NULL AND ($2::text IS NULL OR id = $2) AND ($3::timestamptz IS NULL OR created_at >= $3) AND ($4::timestamptz IS NULL OR created_at < $4)";
        const { rows } = await this.db.query<SummaryRecord>(`WITH targets AS (SELECT * FROM school_points_batches ${where} ORDER BY created_at DESC, id DESC LIMIT $5 OFFSET $6) ${SUMMARY} ORDER BY b.created_at DESC, b.id DESC`, [
            ...values,
            SCHOOL_POINTS_BATCH_PAGE_SIZE,
            (page - 1) * SCHOOL_POINTS_BATCH_PAGE_SIZE,
        ]);
        const count = await this.db.query<{ total: number }>(`SELECT count(*)::int AS total FROM school_points_batches ${where}`, values);
        return { items: rows.map(summary), total: count.rows[0].total, page, pageSize: SCHOOL_POINTS_BATCH_PAGE_SIZE };
    }

    async items(id: string, query: BatchPageQuery) {
        const page = Math.max(1, query.page ?? 1);
        const where = "WHERE batch_id = $1 AND ($2::text IS NULL OR ($2 = 'issues' AND preview_issue IS NOT NULL) OR ($2 = 'failed' AND status = 'failed'))";
        const values = [id, query.filter ?? null];
        const { rows } = await this.db.query<ItemRecord>(`SELECT * FROM school_points_batch_items ${where} ORDER BY user_id LIMIT $3 OFFSET $4`, [...values, SCHOOL_POINTS_BATCH_PAGE_SIZE, (page - 1) * SCHOOL_POINTS_BATCH_PAGE_SIZE]);
        const count = await this.db.query<{ total: number }>(`SELECT count(*)::int AS total FROM school_points_batch_items ${where}`, values);
        return { items: rows.map(item), total: count.rows[0].total, page, pageSize: SCHOOL_POINTS_BATCH_PAGE_SIZE };
    }

    async confirm(schoolId: string, id: string, actorId: string) {
        const { rowCount } = await this.db.query("UPDATE school_points_batches SET confirmed_at = now() WHERE school_id = $1 AND id = $2 AND actor_id = $3 AND confirmed_at IS NULL", [schoolId, id, actorId]);
        if (rowCount) await this.db.query("SELECT pg_notify($1, $2)", [SCHOOL_POINTS_BATCH_ENQUEUED_CHANNEL, id]);
    }

    async claimNext() {
        const { rows } = await this.db.query<BatchRecord>("SELECT * FROM school_points_batches WHERE confirmed_at IS NOT NULL AND completed_at IS NULL ORDER BY confirmed_at, id LIMIT 1 FOR UPDATE SKIP LOCKED");
        const batch = rows[0];
        if (!batch) return null;
        const { rows: pending } = await this.db.query<ItemRecord>("SELECT * FROM school_points_batch_items WHERE batch_id = $1 AND status = 'pending' ORDER BY user_id LIMIT 1", [batch.id]);
        if (!pending[0]) throw new Error("Confirmed school points batch has no pending item");
        return { batch, item: pending[0] };
    }

    async currentTarget(schoolId: string, membershipId: string, userId: string) {
        const { rows } = await this.db.query<{ school_status: string; membership_status: string; role: string; user_status: string; points_balance: string }>(
            `SELECT s.status AS school_status, m.status AS membership_status, m.role, u.status AS user_status, u.points_balance
             FROM schools s JOIN school_memberships m ON m.school_id = s.id JOIN users u ON u.id = m.user_id
             WHERE s.id = $1 AND m.id = $2 AND u.id = $3 FOR SHARE OF s FOR UPDATE OF m, u`,
            [schoolId, membershipId, userId],
        );
        return rows[0];
    }

    async finish(batchId: string, userId: string, result: { failure: string; before?: number } | { before: number; after: number; recordId: string | null; executedAt?: string }) {
        const failed = "failure" in result;
        await this.db.query(
            `UPDATE school_points_batch_items SET status = $3, failure = $4, before_balance = $5::numeric, after_balance = $6::numeric,
             record_id = $7, executed_at = coalesce($8::timestamptz, now()) WHERE batch_id = $1 AND user_id = $2`,
            [batchId, userId, failed ? "failed" : "success", failed ? result.failure : null, result.before ?? null, failed ? (result.before ?? null) : result.after, failed ? null : result.recordId, failed ? null : (result.executedAt ?? null)],
        );
        const { rowCount } = await this.db.query("UPDATE school_points_batches SET completed_at = now() WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM school_points_batch_items WHERE batch_id = $1 AND status = 'pending')", [batchId]);
        if (rowCount) await this.db.query("SELECT pg_notify($1, $2)", [SCHOOL_POINTS_BATCH_NOTIFY_CHANNEL, batchId]);
    }
}

function summary(row: SummaryRecord): SchoolPointsBatchSummary {
    const amount = row.amount === null ? null : Number(row.amount);
    return {
        id: row.id,
        schoolId: row.school_id,
        schoolName: row.school_name,
        actorId: row.actor_id,
        actorName: row.actor_name,
        scope: row.scope,
        operation: amount === null ? "reset" : amount < 0 ? "debit" : "credit",
        amount,
        reason: row.reason,
        createdAt: row.created_at.toISOString(),
        confirmedAt: row.confirmed_at?.toISOString() ?? null,
        status: row.completed_at ? "completed" : row.confirmed_at ? "running" : "preview",
        total: row.total,
        excluded: row.excluded,
        plannedDelta: Number(row.planned),
        estimatedCount: row.estimated,
        alreadyZeroCount: row.already_zero,
        estimatedDelta: Number(row.estimated_delta),
        pending: row.total - row.successful - row.failed,
        successful: row.successful,
        failed: row.failed,
        actualDelta: Number(row.actual),
    };
}

function item(row: ItemRecord): SchoolPointsBatchItem {
    return {
        userId: row.user_id,
        accountId: row.account_id,
        username: row.username,
        displayName: row.display_name,
        previewBalance: Number(row.preview_balance),
        previewIssue: row.preview_issue,
        status: row.status,
        beforeBalance: row.before_balance === null ? null : Number(row.before_balance),
        afterBalance: row.after_balance === null ? null : Number(row.after_balance),
        failure: row.failure,
        recordId: row.record_id,
        executedAt: row.executed_at?.toISOString() ?? null,
    };
}
