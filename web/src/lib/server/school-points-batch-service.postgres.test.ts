import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("./school-access-service", async (load) => ({ ...(await load<typeof import("./school-access-service")>()), requirePlatformAdmin: vi.fn(async () => ({ username: "auditor" })) }));

import { initializePostgresSchema, postgresQuery } from "./database";
import { confirmSchoolPointsBatch, createSchoolPointsPreview, getSchoolPointsBatch, listSchoolPointsBatches, runSchoolPointsBatch } from "./school-points-batch-service";

const describePostgres = process.env.RUN_SCHOOL_POINTS_BATCH_POSTGRES === "1" ? describe : describe.skip;

describePostgres("school points batches on PostgreSQL", () => {
    beforeAll(initializePostgresSchema);

    it("freezes the full eligible range, resumes pending accounts, and ties results to ledger entries", async () => {
        const actor = randomUUID();
        const school = await insertSchool();
        const other = await insertSchool();
        const funded = await insertMember(school, 10);
        const poor = await insertMember(school, 1);
        const transferred = await insertMember(school, 10);
        const disabled = await insertMember(school, 10, "teacher", "disabled");
        const teacher = await insertMember(school, 10, "teacher");
        const external = await insertMember(other, 10);
        const preview = await createSchoolPointsPreview(actor, school, { scope: "student", operation: "debit", amount: 2.25, reason: "活动修正" });
        expect(preview).toMatchObject({ total: 3, excluded: 0, plannedDelta: -6.75, estimatedCount: 2, estimatedDelta: -4.5, status: "preview" });
        expect(await balance(funded.userId)).toBe(10);
        expect((await getSchoolPointsBatch(actor, school, preview.id, { filter: "issues" })).items.total).toBe(1);
        await expect(getSchoolPointsBatch(actor, other, preview.id)).rejects.toMatchObject({ status: 404 });
        await expect(createSchoolPointsPreview(actor, school, { scope: "selected", membershipIds: [external.id], operation: "credit", amount: 1, reason: "无效学校" })).rejects.toMatchObject({ status: 409 });
        await postgresQuery("UPDATE school_memberships SET school_id=$1 WHERE id=$2", [other, transferred.id]);
        const newcomer = await insertMember(school, 20);
        await postgresQuery("UPDATE users SET points_balance=12 WHERE id=$1", [funded.userId]);
        await Promise.all([confirmSchoolPointsBatch(actor, school, preview.id), confirmSchoolPointsBatch(actor, school, preview.id)]);
        expect(await runSchoolPointsBatch(1)).toEqual({ claimed: 1 });
        expect((await getSchoolPointsBatch(actor, school, preview.id)).batch).toMatchObject({ status: "running", pending: 2 });
        await Promise.all([runSchoolPointsBatch(10), runSchoolPointsBatch(10)]);
        await runSchoolPointsBatch(10);
        const detail = await getSchoolPointsBatch(actor, school, preview.id);
        expect(detail.batch).toMatchObject({ actorId: actor, schoolId: school, reason: "活动修正", status: "completed", successful: 1, failed: 2, pending: 0, actualDelta: -2.25 });
        const success = detail.items.items.find((item) => item.userId === funded.userId);
        expect(success).toMatchObject({ beforeBalance: 12, afterBalance: 9.75, recordId: expect.any(String), executedAt: expect.any(String) });
        expect((await postgresQuery("SELECT amount, description FROM point_records WHERE id=$1 AND user_id=$2", [success?.recordId, funded.userId])).rows).toEqual([{ amount: "-2.25", description: "活动修正" }]);
        expect((await postgresQuery("SELECT id FROM point_records WHERE user_id=$1", [funded.userId])).rowCount).toBe(1);
        expect((await getSchoolPointsBatch(actor, school, preview.id, { filter: "failed" })).items.total).toBe(2);
        expect((await listSchoolPointsBatches(actor, school, { id: preview.id })).total).toBe(1);
        expect((await listSchoolPointsBatches(actor, other, { id: preview.id })).total).toBe(0);
        expect(await Promise.all([poor, transferred, disabled, teacher, external, newcomer].map(({ userId }) => balance(userId)))).toEqual([1, 10, 10, 10, 10, 20]);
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
