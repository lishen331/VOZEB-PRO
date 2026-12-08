import { createHash, randomUUID } from "node:crypto";

import { MAX_POINT_AMOUNT } from "@/lib/auth/store-normalizers";
import type { SchoolPointsBatchInput } from "@/lib/school-points-batch";
import { ensurePostgresSchema, isPostgresDatabaseEnabled, postgresQuery, withPostgresTransaction } from "./database";
import { SCHOOL_POINTS_BATCH_ENQUEUED_CHANNEL, SCHOOL_POINTS_BATCH_NOTIFY_CHANNEL, SchoolPointsBatchRepository, type BatchPageQuery } from "./database/school-points-batch-repository";
import { subscribePostgresNotification } from "./database/postgres";
import { adjustPermanentPointsInPostgresTransaction } from "./points-wallet-service";
import { requirePlatformAdmin, SchoolServiceError } from "./school-access-service";
import { createSchoolDomainRepository } from "./school-domain-repository";

const permissions = ["education.manage", "billing.manage"] as const;

async function authorize(actorId: string) {
    const actor = await requirePlatformAdmin(actorId, permissions);
    if (!isPostgresDatabaseEnabled()) throw new SchoolServiceError(409, "按范围批量调整需要 PostgreSQL");
    await ensurePostgresSchema();
    return actor;
}

export async function createSchoolPointsPreview(actorId: string, schoolId: string, input: SchoolPointsBatchInput) {
    const actor = await authorize(actorId);
    const { scope, operation } = input;
    const reason = typeof input.reason === "string" ? input.reason.trim() : "";
    if (scope !== "all" && scope !== "teacher" && scope !== "student" && scope !== "selected") throw new SchoolServiceError(400, "请选择有效的账号范围");
    if (operation !== "credit" && operation !== "debit" && operation !== "reset") throw new SchoolServiceError(400, "积分操作类型无效");
    let amount: number | null = null;
    if (input.operation !== "reset") {
        const value = input.amount;
        if (typeof value !== "number" || !/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(String(value)) || value <= 0 || value > MAX_POINT_AMOUNT) throw new SchoolServiceError(400, "请输入有效积分，每人最多两位小数且不超过积分上限");
        amount = operation === "credit" ? value : -value;
    }
    if (!reason) throw new SchoolServiceError(400, "请填写调账原因");
    let membershipIds: string[] | undefined;
    if (scope === "selected") {
        if (!Array.isArray(input.membershipIds) || !input.membershipIds.length || input.membershipIds.some((id) => typeof id !== "string" || !id.trim())) throw new SchoolServiceError(400, "请先勾选学校成员");
        membershipIds = [...new Set(input.membershipIds.map((id) => id.trim()))];
    }
    return withPostgresTransaction(async (client) => {
        const school = await createSchoolDomainRepository(client).getSchool(schoolId, true);
        if (!school) throw new SchoolServiceError(404, "学校不存在");
        if (school.status !== "active") throw new SchoolServiceError(409, "学校已停用");
        const repository = new SchoolPointsBatchRepository(client);
        const id = randomUUID();
        const { matched, included } = await repository.createPreview({
            id,
            schoolId,
            schoolName: school.name,
            actorId,
            actorName: actor.username,
            scope,
            amount,
            reason,
            membershipIds,
            maximum: MAX_POINT_AMOUNT,
        });
        if (membershipIds && matched !== membershipIds.length) throw new SchoolServiceError(409, "勾选名单中存在已离校或不属于该校的成员，请刷新后重选");
        if (!included) throw new SchoolServiceError(409, "当前范围没有有效成员");
        return requiredBatch(repository, schoolId, id, actorId);
    });
}

export async function confirmSchoolPointsBatch(actorId: string, schoolId: string, id: string) {
    await authorize(actorId);
    return withPostgresTransaction(async (client) => {
        const repository = new SchoolPointsBatchRepository(client);
        await repository.confirm(schoolId, id, actorId);
        const batch = await repository.get(schoolId, id, actorId);
        if (!batch || batch.actorId !== actorId || batch.status === "preview") throw new SchoolServiceError(404, "未找到可确认的批次");
        return batch;
    });
}

export async function listSchoolPointsBatches(actorId: string, schoolId: string, query: BatchPageQuery = {}) {
    await authorize(actorId);
    return new SchoolPointsBatchRepository({ query: postgresQuery }).list(schoolId, query);
}

export async function getSchoolPointsBatch(actorId: string, schoolId: string, id: string, query: BatchPageQuery = {}) {
    await authorize(actorId);
    return withPostgresTransaction(async (client) => {
        await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
        const repository = new SchoolPointsBatchRepository(client);
        return { batch: await requiredBatch(repository, schoolId, id, actorId), items: await repository.items(id, query) };
    });
}

export async function getConfirmedSchoolPointsBatch(actorId: string, schoolId: string, id: string) {
    await authorize(actorId);
    const batch = await requiredBatch(new SchoolPointsBatchRepository({ query: postgresQuery }), schoolId, id, actorId);
    if (batch.status === "preview") throw new SchoolServiceError(409, "积分批次尚未确认");
    return batch;
}

export function subscribeSchoolPointsBatchCompletion(id: string, listener: () => void) {
    return subscribePostgresNotification(
        SCHOOL_POINTS_BATCH_NOTIFY_CHANNEL,
        (payload) => {
            if (payload === id) listener();
        },
        listener,
    );
}

async function requiredBatch(repository: SchoolPointsBatchRepository, schoolId: string, id: string, actorId: string) {
    const batch = await repository.get(schoolId, id, actorId);
    if (!batch) throw new SchoolServiceError(404, "积分批次不存在");
    return batch;
}

// Keep the existing idle sweep interval even if a notification is lost.
const SCHOOL_POINTS_IDLE_SWEEP_MS = 10_000;

export async function runSchoolPointsBatchWhenReady(limit: number, signal: AbortSignal) {
    if (signal.aborted) return { claimed: 0 };
    const initial = await runSchoolPointsBatch(limit);
    if (initial.claimed || signal.aborted) return initial;

    const deadline = AbortSignal.any([signal, AbortSignal.timeout(SCHOOL_POINTS_IDLE_SWEEP_MS)]);
    const { promise: wake, resolve } = Promise.withResolvers<void>();
    const wakeWorker = () => resolve();
    deadline.addEventListener("abort", wakeWorker, { once: true });
    let unsubscribe: (() => void) | undefined;
    try {
        try {
            unsubscribe = await subscribePostgresNotification(SCHOOL_POINTS_BATCH_ENQUEUED_CHANNEL, wakeWorker, wakeWorker);
        } catch (error) {
            console.error("School points queue subscription failed", error);
            return initial;
        }
        if (signal.aborted) return initial;
        // LISTEN only sees commits after subscription. Recheck persisted work once attached.
        const attached = await runSchoolPointsBatch(limit);
        if (attached.claimed || signal.aborted) return attached;
        await wake;
    } finally {
        unsubscribe?.();
        deadline.removeEventListener("abort", wakeWorker);
    }
    const result = signal.aborted ? initial : await runSchoolPointsBatch(limit);
    return { ...result, waited: true };
}

export async function runSchoolPointsBatch(limit: number) {
    let claimed = 0;
    for (; claimed < limit; claimed++) {
        const processed = await withPostgresTransaction(async (client) => {
            const repository = new SchoolPointsBatchRepository(client);
            const target = await repository.claimNext();
            if (!target) return false;
            const { batch, item } = target;
            const member = await repository.currentTarget(batch.school_id, item.membership_id, item.user_id);
            const before = Number(member?.points_balance ?? 0);
            const requestedAmount = Number(batch.amount);
            const available = Math.max(0, before);
            const amount = batch.amount === null ? -available : requestedAmount < 0 ? -Math.min(-requestedAmount, available) : requestedAmount;
            const next = Number((before + amount).toFixed(2));
            const failure = !member
                ? "已离校或学校成员已变更"
                : member.school_status !== "active"
                  ? "学校已停用"
                  : member.membership_status !== "active" || member.user_status !== "active"
                    ? "成员身份或平台账号已停用"
                    : (batch.scope === "teacher" || batch.scope === "student") && batch.scope !== member.role
                      ? "成员角色已变化"
                      : batch.amount === null && before < 0
                        ? "个人永久积分余额为负数"
                        : next > MAX_POINT_AMOUNT || Math.abs(amount) > MAX_POINT_AMOUNT
                          ? "个人永久积分超出上限"
                          : "";
            if (failure) {
                await repository.finish(batch.id, item.user_id, { failure, before: member ? before : undefined });
                return true;
            }
            if (amount === 0) {
                await repository.finish(batch.id, item.user_id, { before, after: before, recordId: null });
                return true;
            }
            const wallet = await adjustPermanentPointsInPostgresTransaction(client, {
                userId: item.user_id,
                amount,
                type: "admin-adjust",
                minimumBalance: 0,
                description: batch.reason,
                idempotencyKey: `school-points-batch:${batch.id}:${item.user_id}`,
                requestFingerprint: createHash("sha256")
                    .update(JSON.stringify([batch.id, batch.school_id, item.user_id, amount, batch.reason]))
                    .digest("hex"),
            });
            if (!wallet) throw new Error("School points adjustment did not return a record");
            const after = wallet.record.permanentBalanceAfter;
            await repository.finish(batch.id, item.user_id, { before: Number((after - wallet.record.permanentAmount).toFixed(2)), after, recordId: wallet.record.id, executedAt: wallet.record.createdAt });
            return true;
        });
        if (!processed) break;
    }
    return { claimed };
}
