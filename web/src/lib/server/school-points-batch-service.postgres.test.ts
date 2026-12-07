import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("./school-access-service", async (load) => ({ ...(await load<typeof import("./school-access-service")>()), requirePlatformAdmin: vi.fn(async () => ({ username: "auditor" })) }));

import { initializePostgresSchema, postgresQuery } from "./database";
import * as notifications from "./database/postgres";
import { runSchoolPointsBatchWhenReady, confirmSchoolPointsBatch, createSchoolPointsPreview, getSchoolPointsBatch, listSchoolPointsBatches, runSchoolPointsBatch } from "./school-points-batch-service";

const describePostgres = process.env.RUN_SCHOOL_POINTS_BATCH_POSTGRES === "1" ? describe : describe.skip;

describePostgres("school points batches on PostgreSQL", () => {
    beforeAll(initializePostgresSchema);

    it("freezes the full eligible range, resumes pending accounts, and ties results to ledger entries", async () => {
        const actor = randomUUID();
        const school = await insertSchool();
        const other = await insertSchool();
        const funded = await insertMember(school, 10);
        const poor = await insertMember(school, 1);
        const zero = await insertMember(school, 0);
        await Promise.all(Array.from({ length: 7 }, () => insertMember(school, 10)));
        const transferred = await insertMember(school, 10);
        const disabled = await insertMember(school, 10, "teacher", "disabled");
        const teacher = await insertMember(school, 10, "teacher");
        const external = await insertMember(other, 10);
        const preview = await createSchoolPointsPreview(actor, school, { scope: "student", operation: "debit", amount: 2.25, reason: "活动修正" });
        expect(preview).toMatchObject({ total: 11, excluded: 0, plannedDelta: -24.75, estimatedCount: 11, estimatedDelta: -21.25, status: "preview" });
        expect(await balance(funded.userId)).toBe(10);
        expect((await getSchoolPointsBatch(actor, school, preview.id, { filter: "issues" })).items.total).toBe(0);
        await expect(getSchoolPointsBatch(actor, other, preview.id)).rejects.toMatchObject({ status: 404 });
        await expect(createSchoolPointsPreview(actor, school, { scope: "selected", membershipIds: [external.id], operation: "credit", amount: 1, reason: "无效学校" })).rejects.toMatchObject({ status: 409 });
        await postgresQuery("UPDATE school_memberships SET school_id=$1 WHERE id=$2", [other, transferred.id]);
        const newcomer = await insertMember(school, 20);
        await postgresQuery("UPDATE users SET points_balance=12 WHERE id=$1", [funded.userId]);
        await postgresQuery("UPDATE users SET points_balance=0.75 WHERE id=$1", [poor.userId]);
        await Promise.all([confirmSchoolPointsBatch(actor, school, preview.id), confirmSchoolPointsBatch(actor, school, preview.id)]);
        expect(await runSchoolPointsBatch(10)).toEqual({ claimed: 10 });
        expect((await getSchoolPointsBatch(actor, school, preview.id)).batch).toMatchObject({ status: "running", pending: 1 });
        await Promise.all([runSchoolPointsBatch(10), runSchoolPointsBatch(10)]);
        await runSchoolPointsBatch(10);
        const detail = await getSchoolPointsBatch(actor, school, preview.id);
        expect(detail.batch).toMatchObject({ actorId: actor, schoolId: school, reason: "活动修正", status: "completed", successful: 10, failed: 1, pending: 0, actualDelta: -18.75 });
        const success = detail.items.items.find((item) => item.userId === funded.userId);
        expect(success).toMatchObject({ beforeBalance: 12, afterBalance: 9.75, recordId: expect.any(String), executedAt: expect.any(String) });
        expect((await postgresQuery("SELECT amount, description FROM point_records WHERE id=$1 AND user_id=$2", [success?.recordId, funded.userId])).rows).toEqual([{ amount: "-2.25", description: "活动修正" }]);
        expect((await postgresQuery("SELECT id FROM point_records WHERE user_id=$1", [funded.userId])).rowCount).toBe(1);
        expect((await getSchoolPointsBatch(actor, school, preview.id, { filter: "failed" })).items.total).toBe(1);
        expect((await listSchoolPointsBatches(actor, school, { id: preview.id })).total).toBe(1);
        expect((await listSchoolPointsBatches(actor, other, { id: preview.id })).total).toBe(0);
        expect(detail.items.items.find((item) => item.userId === poor.userId)).toMatchObject({ status: "success", beforeBalance: 0.75, afterBalance: 0, recordId: expect.any(String) });
        expect(detail.items.items.find((item) => item.userId === zero.userId)).toMatchObject({ status: "success", beforeBalance: 0, afterBalance: 0, recordId: null, executedAt: expect.any(String) });
        expect((await postgresQuery("SELECT id FROM point_records WHERE user_id=$1", [zero.userId])).rowCount).toBe(0);
        expect(await Promise.all([poor, transferred, disabled, teacher, external, newcomer].map(({ userId }) => balance(userId)))).toEqual([0, 10, 10, 10, 10, 20]);
    });

    it("wakes an idle request after confirmation and commits each account once", async () => {
        const actor = randomUUID();
        const school = await insertSchool();
        const member = await insertMember(school, 2);
        const preview = await createSchoolPointsPreview(actor, school, { scope: "all", operation: "credit", amount: 1.15, reason: "即时调度" });
        const { promise: ready, resolve: listening } = Promise.withResolvers<void>();
        const subscribe = notifications.subscribePostgresNotification;
        const delivered = vi.fn();
        let listeners = 0;
        const spy = vi.spyOn(notifications, "subscribePostgresNotification").mockImplementation(async (channel, receive, reconnect) => {
            const release = await subscribe(
                channel,
                (id) => {
                    delivered(id);
                    receive(id);
                },
                reconnect,
            );
            if (++listeners === 2) listening();
            return release;
        });
        const controller = new AbortController();
        try {
            const waiting = [runSchoolPointsBatchWhenReady(10, controller.signal), runSchoolPointsBatchWhenReady(10, controller.signal)];
            await ready;
            await confirmSchoolPointsBatch(actor, school, preview.id);
            const result = await Promise.all(waiting);
            expect(result.map(({ claimed }) => claimed).sort()).toEqual([0, 1]);
            expect(delivered.mock.calls).toEqual([[preview.id], [preview.id]]);
            await expect(confirmSchoolPointsBatch(actor, school, preview.id)).resolves.toMatchObject({ id: preview.id, status: "completed" });
            expect(await balance(member.userId)).toBe(3.15);
            expect((await postgresQuery("SELECT id FROM point_records WHERE user_id=$1", [member.userId])).rowCount).toBe(1);
        } finally {
            controller.abort();
            spy.mockRestore();
        }
    });

    it("sweeps persisted work when a notification is lost and releases cancelled waits", async () => {
        const actor = randomUUID();
        const school = await insertSchool();
        const member = await insertMember(school, 2);
        const preview = await createSchoolPointsPreview(actor, school, { scope: "all", operation: "debit", amount: 1, reason: "兜底检查" });
        const fallback = new AbortController();
        const { promise: listening, resolve } = Promise.withResolvers<void>();
        const release = vi.fn();
        const signalTimeout = vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(fallback.signal);
        const subscription = vi.spyOn(notifications, "subscribePostgresNotification").mockImplementationOnce(async () => {
            resolve();
            return release;
        });
        const controller = new AbortController();
        try {
            const waiting = runSchoolPointsBatchWhenReady(10, controller.signal);
            await listening;
            await confirmSchoolPointsBatch(actor, school, preview.id);
            fallback.abort();
            expect(await waiting).toMatchObject({ claimed: 1 });
            expect(await balance(member.userId)).toBe(1);
            expect(release).toHaveBeenCalledOnce();

            const nextRelease = vi.fn();
            subscription.mockImplementationOnce(async () => {
                controller.abort();
                return nextRelease;
            });
            expect(await runSchoolPointsBatchWhenReady(10, controller.signal)).toMatchObject({ claimed: 0 });
            expect(nextRelease).toHaveBeenCalledOnce();
        } finally {
            controller.abort();
            subscription.mockRestore();
            signalTimeout.mockRestore();
        }
    });

    it("resets only permanent balances for the frozen range, using the live balance once", async () => {
        const actor = randomUUID();
        const school = await insertSchool();
        const other = await insertSchool();
        const funded = await insertMember(school, 7.45);
        const zero = await insertMember(school, 0);
        const transferred = await insertMember(school, 3.25);
        const negative = await insertMember(school, -2);
        const overLimit = await insertMember(school, 1_000_001);
        const teacher = await insertMember(school, 12, "teacher");
        const external = await insertMember(other, 3);
        await postgresQuery("INSERT INTO daily_plan_point_wallets (user_id, date, plan_id, granted_points, remaining_points) VALUES ($1, CURRENT_DATE, 'free', 11.75, 9.5)", [funded.userId]);
        const preview = await createSchoolPointsPreview(actor, school, { scope: "student", operation: "reset", reason: "学期结算" });
        expect(preview).toMatchObject({ operation: "reset", total: 5, estimatedCount: 2, alreadyZeroCount: 1, estimatedDelta: -10.7, status: "preview" });
        expect(await balance(funded.userId)).toBe(7.45);
        await postgresQuery("UPDATE users SET points_balance=8.65 WHERE id=$1", [funded.userId]);
        await postgresQuery("UPDATE school_memberships SET school_id=$1 WHERE id=$2", [other, transferred.id]);
        const newcomer = await insertMember(school, 6.25);
        await Promise.all([confirmSchoolPointsBatch(actor, school, preview.id), confirmSchoolPointsBatch(actor, school, preview.id)]);
        expect(await runSchoolPointsBatch(1)).toEqual({ claimed: 1 });
        expect(await runSchoolPointsBatch(20)).toEqual({ claimed: 4 });
        const result = await getSchoolPointsBatch(actor, school, preview.id);
        expect(result.batch).toMatchObject({ operation: "reset", status: "completed", actualDelta: -8.65, successful: 2, failed: 3 });
        expect(result.items.items.find((item) => item.userId === funded.userId)).toMatchObject({ beforeBalance: 8.65, afterBalance: 0, recordId: expect.any(String) });
        expect(result.items.items.find((item) => item.userId === zero.userId)).toMatchObject({ beforeBalance: 0, afterBalance: 0, recordId: null });
        expect(await Promise.all([funded, zero, teacher, transferred, newcomer, external, negative, overLimit].map((item) => balance(item.userId)))).toEqual([0, 0, 12, 3.25, 6.25, 3, -2, 1_000_001]);
        expect((await getSchoolPointsBatch(actor, school, preview.id, { filter: "issues" })).items.total).toBe(2);
        await postgresQuery("UPDATE users SET points_balance=2.15 WHERE id=$1", [funded.userId]);
        await confirmSchoolPointsBatch(actor, school, preview.id);
        expect(await runSchoolPointsBatch(20)).toEqual({ claimed: 0 });
        expect(await balance(funded.userId)).toBe(2.15);
        expect((await postgresQuery("SELECT remaining_points FROM daily_plan_point_wallets WHERE user_id=$1", [funded.userId])).rows).toEqual([{ remaining_points: "9.50" }]);
        expect((await listSchoolPointsBatches(actor, school, { id: preview.id })).items[0]).toMatchObject({ operation: "reset", amount: null });
        expect((await postgresQuery("SELECT amount, description FROM point_records WHERE user_id=$1", [funded.userId])).rows).toEqual([{ amount: "-8.65", description: "学期结算" }]);
        expect((await postgresQuery("SELECT id FROM point_records WHERE user_id=$1", [zero.userId])).rowCount).toBe(0);
    });

    it("previews all pages and excludes disabled memberships or accounts", async () => {
        const actor = randomUUID();
        const school = await insertSchool();
        await Promise.all(Array.from({ length: 23 }, () => insertMember(school, 2)));
        await insertMember(school, 4, "student", "disabled");
        const account = await insertMember(school, 4);
        await postgresQuery("UPDATE users SET status='disabled' WHERE id=$1", [account.userId]);
        const preview = await createSchoolPointsPreview(actor, school, { scope: "all", operation: "credit", amount: 1.15, reason: "开通" });
        expect(preview).toMatchObject({ total: 23, excluded: 2, plannedDelta: 26.45, estimatedDelta: 26.45 });
        expect((await getSchoolPointsBatch(actor, school, preview.id, { page: 2 })).items.items).toHaveLength(3);
    });
});

async function insertSchool() {
    const id = randomUUID();
    await postgresQuery("INSERT INTO schools (id, name) VALUES ($1,$2)", [id, `fixture-${id}`]);
    return id;
}

async function insertMember(schoolId: string, points: number, role = "student", status = "active") {
    const userId = randomUUID();
    const id = randomUUID();
    await postgresQuery("INSERT INTO users (id, username, display_name, password_hash, status, points_balance) VALUES ($1,$1,'积分测试','fixture','active',$2::numeric)", [userId, points]);
    await postgresQuery("INSERT INTO school_memberships (id,school_id,user_id,role,status) VALUES ($1,$2,$3,$4,$5)", [id, schoolId, userId, role, status]);
    return { id, userId };
}

async function balance(userId: string) {
    return Number((await postgresQuery("SELECT points_balance FROM users WHERE id=$1", [userId])).rows[0].points_balance);
}
