import { randomUUID } from "node:crypto";
import { Client } from "pg";

import { expect, test, type APIRequestContext, type APIResponse, type BrowserContext, type Page } from "@playwright/test";

import type { AdminSchoolMemberBatchPointsAdjustmentInput, AdminSchoolMemberPoints, AdminSchoolMemberPointsAdjustmentResult, CreateSchoolInput, PageResult, SchoolDetail, SchoolMember } from "../src/lib/school-domain";
import { expectDialogWithinViewport, expectNoHorizontalOverflow, expectVisibleControlsWithinViewport } from "./responsive-helpers";
import { createAuthenticatedE2EContext, e2eProjectContextOptions } from "./support";
import { adminMenuPermission } from "../src/components/admin/admin-sections";

const BASE_URL = `http://127.0.0.1:${Number(process.env.VOZEB_PRO_E2E_PORT || 3100)}`;
const PASSWORD = "SchoolMemberPointsE2E!2026";

test.use({ actionTimeout: 15_000 });

test("平台管理员按学校管理成员个人永久积分", async ({ browser, page }, testInfo) => {
    test.setTimeout(240_000);
    const suffix = `${testInfo.project.name.replace(/\W/g, "").slice(0, 5)}${randomUUID().replaceAll("-", "").slice(0, 8)}`.toLowerCase();
    const names = {
        schoolA: `成员积分学校 A ${suffix}`,
        schoolB: `成员积分学校 B ${suffix}`,
        managerA: `mp_mgr_a_${suffix}`,
        managerB: `mp_mgr_b_${suffix}`,
        student: `mp_student_${suffix}`,
        limitedAdmin: `mp_limited_${suffix}`,
    };
    const contexts: BrowserContext[] = [];
    try {
        const adminRequest = page.context().request;
        const schoolA = await createSchool(adminRequest, names.schoolA, names.managerA);
        const schoolB = await createSchool(adminRequest, names.schoolB, names.managerB);
        const managerA = await createAuthenticatedE2EContext(browser, BASE_URL, { username: names.managerA, password: PASSWORD }, e2eProjectContextOptions(testInfo.project.name));
        const managerB = await createAuthenticatedE2EContext(browser, BASE_URL, { username: names.managerB, password: PASSWORD }, e2eProjectContextOptions(testInfo.project.name));
        contexts.push(managerA, managerB);
        const members = await apiData<SchoolMember[]>(await managerA.request.post("/api/school/members", { data: { rows: [{ username: names.student, displayName: `积分学生 ${suffix}`, password: PASSWORD, role: "student" }] } }));
        const schoolMember = members.find((item) => item.username === names.student);
        expect(schoolMember).toBeTruthy();
        const student = await createAuthenticatedE2EContext(browser, BASE_URL, { username: names.student, password: PASSWORD }, e2eProjectContextOptions(testInfo.project.name));
        contexts.push(student);

        const baseline = await findMember(adminRequest, schoolA.id, schoolMember!.id);
        expect(baseline.accountId).toBeTruthy();
        const creditKey = `school-member-points:${schoolA.id}:${schoolMember!.id}:${suffix}`;
        const credit = await adjust(adminRequest, schoolA.id, schoolMember!.id, { operation: "credit", amount: 12.5, reason: "E2E 首次调账", idempotencyKey: creditKey });
        expect(credit.member.permanentPoints).toBe(baseline.permanentPoints + 12.5);
        expect(credit.member.dailyPoints).toBe(baseline.dailyPoints);
        const replay = await adjust(adminRequest, schoolA.id, schoolMember!.id, { operation: "credit", amount: 12.5, reason: "E2E 首次调账", idempotencyKey: creditKey });
        expect(replay.adjustment.recordId).toBe(credit.adjustment.recordId);
        expect(replay.member.permanentPoints).toBe(credit.member.permanentPoints);
        await expectStatus(adminRequest.post(`/api/admin/schools/${schoolA.id}/members/${schoolMember!.id}/points-adjustments`, { data: { operation: "credit", amount: 12.75, reason: "E2E 首次调账", idempotencyKey: creditKey } }), 409);

        const debit = await adjust(adminRequest, schoolA.id, schoolMember!.id, { operation: "debit", amount: 2.25, reason: "E2E 扣减", idempotencyKey: `${creditKey}:debit` });
        expect(debit.adjustment).toMatchObject({ balanceBefore: credit.member.permanentPoints, balanceAfter: credit.member.permanentPoints - 2.25, amount: 2.25, operation: "debit" });
        expect(debit.member.dailyPoints).toBe(baseline.dailyPoints);

        await expectStatus(adminRequest.get(`/api/admin/schools/${schoolB.id}/members/${schoolMember!.id}/points-adjustments`), 405);
        await expectStatus(adminRequest.post(`/api/admin/schools/${schoolB.id}/members/${schoolMember!.id}/points-adjustments`, { data: { operation: "credit", amount: 1, reason: "跨校", idempotencyKey: `${creditKey}:cross-school` } }), 404);
        await expectStatus(managerA.request.get(`/api/admin/schools/${schoolA.id}/members`), 403);
        await expectStatus(managerA.request.post(`/api/admin/schools/${schoolA.id}/members/${schoolMember!.id}/points-adjustments`, { data: { operation: "credit", amount: 1, reason: "越权", idempotencyKey: `${creditKey}:manager` } }), 403);
        await expectStatus(student.request.get(`/api/admin/schools/${schoolA.id}/members`), 403);
        await expectStatus(student.request.post(`/api/admin/schools/${schoolA.id}/members/${schoolMember!.id}/points-adjustments`, { data: { operation: "credit", amount: 1, reason: "越权", idempotencyKey: `${creditKey}:student` } }), 403);

        await createAdmin(adminRequest, names.limitedAdmin);
        const limitedContext = await createAuthenticatedE2EContext(browser, BASE_URL, { username: names.limitedAdmin, password: PASSWORD }, e2eProjectContextOptions(testInfo.project.name));
        contexts.push(limitedContext);
        await expectStatus(limitedContext.request.get(`/api/admin/schools/${schoolA.id}/members?page=1&pageSize=20`), 403);
        await expectStatus(limitedContext.request.post("/api/admin/schools", { data: { name: "越权学校", administrator: { username: `forbidden_${suffix}`, password: PASSWORD } } }), 403);
        await verifyLimitedAdminUi(limitedContext);

        const disabled = await adminRequest.patch(`/api/admin/users/${debit.member.userId}`, { data: { status: "disabled" } });
        expect(disabled.status(), await disabled.text()).toBe(400);
        // Disabled-account coverage is a test fixture, not permission to change a school user through user operations.
        const connectionString = process.env.VOZEB_PRO_E2E_DATABASE_URL;
        if (!connectionString) throw new Error("Disabled-account RBAC fixture requires the dedicated E2E PostgreSQL database");
        const fixture = new Client({ connectionString });
        await fixture.connect();
        try {
            const seeded = await fixture.query("UPDATE vozeb_pro_users SET status = 'disabled' WHERE id = $1 RETURNING id", [debit.member.userId]);
            expect(seeded.rowCount).toBe(1);
        } finally {
            await fixture.end();
        }
        const disabledResult = await adjust(adminRequest, schoolA.id, schoolMember!.id, { operation: "credit", amount: 1, reason: "停用账号修正", idempotencyKey: `${creditKey}:disabled` });
        expect(disabledResult.member.accountStatus).toBe("disabled");
        expect(disabledResult.member.permanentPoints).toBe(debit.member.permanentPoints + 1);

        let browserBalance = disabledResult.member.permanentPoints;
        for (const theme of ["light", "dark"] as const) browserBalance = await verifyAdminUi(page, names.schoolA, disabledResult.member.accountId, browserBalance, theme, testInfo.project.name);
    } finally {
        await Promise.all(contexts.map((context) => context.close()));
    }
});

test("既有批量调整 API 保持整批一致", async ({ browser, page }, testInfo) => {
    const suffix = randomUUID().slice(0, 8);
    const request = page.request;
    const schoolName = `批量调账学校 ${suffix}`;
    const school = await createSchool(request, schoolName, `batch_mgr_${suffix}`);
    const otherSchool = await createSchool(request, `其他学校 ${suffix}`, `other_mgr_${suffix}`);
    const manager = await createAuthenticatedE2EContext(browser, BASE_URL, { username: `batch_mgr_${suffix}`, password: PASSWORD }, e2eProjectContextOptions(testInfo.project.name));
    const studentPrefix = `batch_std_${suffix}`;
    let members: SchoolMember[];
    try {
        members = await apiData<SchoolMember[]>(
            await manager.request.post("/api/school/members", {
                data: { rows: ["a", "b"].map((label) => ({ username: `${studentPrefix}_${label}`, password: PASSWORD, role: "student" })) },
            }),
        );
        await expectStatus(
            manager.request.post(`/api/admin/schools/${school.id}/members`, {
                data: { membershipIds: members.map(({ id }) => id), operation: "credit", amount: 1, reason: "越权", idempotencyKey: randomUUID() },
            }),
            403,
        );
    } finally {
        await manager.close();
    }
    const baseline = await Promise.all(members.map(({ id }) => findMember(request, school.id, id)));
    const endpoint = `/api/admin/schools/${school.id}/members`;
    const memberIds = members.map(({ id }) => id);
    const outsider = (await apiData<PageResult<AdminSchoolMemberPoints>>(await request.get(`/api/admin/schools/${otherSchool.id}/members`))).items[0];
    const amount = 2.25;

    const input: AdminSchoolMemberBatchPointsAdjustmentInput = { membershipIds: memberIds, operation: "credit", amount, reason: "批量测试奖励", idempotencyKey: randomUUID() };
    const credited = await apiData<{ items: AdminSchoolMemberPointsAdjustmentResult[] }>(await request.post(endpoint, { data: input }));
    const assertBalances = async (delta: number) => {
        for (const previous of baseline) {
            const member = await findMember(request, school.id, previous.id);
            expect(member.permanentPoints).toBe(previous.permanentPoints + delta);
            expect(member.dailyPoints).toBe(previous.dailyPoints);
        }
    };
    await assertBalances(amount);

    const replay = await apiData<{ items: AdminSchoolMemberPointsAdjustmentResult[] }>(await request.post(endpoint, { data: { ...input, membershipIds: [memberIds[1], memberIds[0], memberIds[1]] } }));
    expect(replay.items.map(({ adjustment }) => adjustment.recordId)).toEqual(credited.items.map(({ adjustment }) => adjustment.recordId));
    await expectStatus(request.post(endpoint, { data: { ...input, membershipIds: [memberIds[0]] } }), 409);
    await expectStatus(request.post(endpoint, { data: { ...input, membershipIds: [memberIds[0], outsider.id], idempotencyKey: randomUUID() } }), 404);
    await assertBalances(amount);

    const [first, second] = [...baseline].sort((left, right) => left.userId.localeCompare(right.userId));
    const firstExtra = Math.max(1, second.permanentPoints - first.permanentPoints + 1);
    await adjust(request, school.id, first.id, { operation: "credit", amount: firstExtra, reason: "准备部分余额不足场景", idempotencyKey: randomUUID() });
    await expectStatus(request.post(endpoint, { data: { ...input, operation: "debit", amount: second.permanentPoints + amount + 0.01, idempotencyKey: randomUUID() } }), 409);
    expect((await findMember(request, school.id, first.id)).permanentPoints).toBe(first.permanentPoints + amount + firstExtra);
    expect((await findMember(request, school.id, second.id)).permanentPoints).toBe(second.permanentPoints + amount);
    await apiData(await request.post(endpoint, { data: { ...input, operation: "debit", amount: 0.25, idempotencyKey: randomUUID() } }));
    expect((await findMember(request, school.id, first.id)).permanentPoints).toBe(first.permanentPoints + 2 + firstExtra);
    expect((await findMember(request, school.id, second.id)).permanentPoints).toBe(second.permanentPoints + 2);
});

test("按范围清零个人永久积分并保留未选中的余额", async ({ browser, page }, testInfo) => {
    test.skip(!process.env.VOZEB_PRO_E2E_DATABASE_URL, "按范围调账使用 PostgreSQL");
    const request = page.request;
    const suffix = randomUUID().slice(0, 8);
    const username = `reset_manager_${suffix}`;
    const school = await createSchool(request, `清零验收学校 ${suffix}`, username);
    const manager = await createAuthenticatedE2EContext(browser, BASE_URL, { username, password: PASSWORD }, e2eProjectContextOptions(testInfo.project.name));
    try {
        const students = await apiData<SchoolMember[]>(
            await manager.request.post("/api/school/members", {
                data: {
                    rows: [
                        { username: `reset_funded_${suffix}`, displayName: "待清零学生", password: PASSWORD, role: "student" },
                        { username: `reset_zero_${suffix}`, displayName: "零余额学生", password: PASSWORD, role: "student" },
                    ],
                },
            }),
        );
        const funded = students.find((student) => student.displayName === "待清零学生")!;
        const zero = students.find((student) => student.displayName === "零余额学生")!;
        for (const [member, expected] of [
            [funded, 8.75],
            [zero, 0],
        ] as const) {
            const before = (await findMember(request, school.id, member.id)).permanentPoints;
            if (before !== expected) await adjust(request, school.id, member.id, { operation: before > expected ? "debit" : "credit", amount: Math.abs(before - expected), reason: "清零验收准备", idempotencyKey: randomUUID() });
        }
        const endpoint = `/api/admin/schools/${school.id}/points-batches`;
        await expectStatus(manager.request.post(endpoint, { data: { scope: "student", operation: "reset", reason: "未授权" } }), 403);
        await page.goto("/admin?section=schools");
        await expect(page.locator("[data-hydrated='true']")).toBeVisible();
        await page.getByPlaceholder("搜索学校名称").filter({ visible: true }).fill(school.name);
        await page.locator("tbody tr, [data-school-card]").filter({ hasText: school.name }).getByRole("button", { name: "成员", exact: true }).filter({ visible: true }).click();
        await page.getByRole("button", { name: "批量调整积分", exact: true }).click();
        const form = page.getByRole("dialog", { name: "批量调整个人永久积分" });
        await form.getByRole("combobox", { name: "调整方向" }).click();
        await page.getByRole("option", { name: "清零", exact: true }).click();
        await expect(form.getByRole("spinbutton")).toHaveCount(0);
        await expect(form.getByRole("button", { name: "预览调整" })).toBeDisabled();
        await form.getByRole("combobox", { name: "账号范围" }).click();
        await page.getByRole("option", { name: "仅学生", exact: true }).click();
        await form.getByRole("textbox", { name: "调整原因" }).fill("学期清零验收");
        await form.getByRole("button", { name: "预览调整" }).click();
        const preview = page.getByRole("dialog", { name: "预览积分调整" });
        await expectDialogWithinViewport(preview);
        await expect(preview.getByRole("group", { name: "批次汇总" })).toContainText("预计清零 1 人 · 已为零 1 人 · 预计扣减 8.75 积分");
        await expect(preview.getByText(/跨校成员使用同一份余额/)).toBeVisible();
        expect((await findMember(request, school.id, funded.id)).permanentPoints).toBe(8.75);
        await preview.getByRole("button", { name: "确认清零" }).click();
        const result = page.getByRole("dialog", { name: "积分批次结果" });
        await expect(result.getByRole("group", { name: "批次汇总" })).toContainText("成功 2 · 失败 0 · 实际变更 -8.75 积分");
        await expect(result.getByText("无需变更", { exact: true })).toBeVisible();
        expect((await findMember(request, school.id, funded.id)).permanentPoints).toBe(0);
    } finally {
        await manager.close();
    }
});

test("按范围预览、执行并查询学校积分批次", async ({ browser, page }, testInfo) => {
    const request = page.request;
    test.skip(!process.env.VOZEB_PRO_E2E_DATABASE_URL, "按范围调账使用 PostgreSQL");
    const suffix = randomUUID().slice(0, 8);
    const username = `bp_manager_${suffix}`;
    const school = await createSchool(request, `范围积分学校 ${suffix}`, username);
    const manager = await createAuthenticatedE2EContext(browser, BASE_URL, { username, password: PASSWORD }, e2eProjectContextOptions(testInfo.project.name));
    try {
        const students = await apiData<SchoolMember[]>(
            await manager.request.post("/api/school/members", {
                data: {
                    rows: [
                        { username: `funded_${suffix}`, displayName: "可扣减学生", password: PASSWORD, role: "student" },
                        { username: `poor_${suffix}`, displayName: "余额不足学生", password: PASSWORD, role: "student" },
                    ],
                },
            }),
        );
        const funded = students.find((student) => student.username.startsWith("funded_"))!;
        const poor = students.find((student) => student.username.startsWith("poor_"))!;
        for (const [student, balance] of [
            [funded, 10],
            [poor, 1],
        ] as const) {
            const current = (await findMember(request, school.id, student.id)).permanentPoints;
            if (current !== balance) await adjust(request, school.id, student.id, { operation: current > balance ? "debit" : "credit", amount: Math.abs(current - balance), reason: "验收准备", idempotencyKey: randomUUID() });
        }
        const endpoint = `/api/admin/schools/${school.id}/points-batches`;
        await expectStatus(manager.request.get(endpoint), 403);
        await page.goto("/admin?section=schools");
        await expect(page.locator("[data-hydrated='true']")).toBeVisible();
        await page.getByPlaceholder("搜索学校名称").filter({ visible: true }).fill(school.name);
        await page.locator("tbody tr, [data-school-card]").filter({ hasText: school.name }).getByRole("button", { name: "成员", exact: true }).filter({ visible: true }).click();
        const batchButton = page.getByRole("button", { name: /^批量调整积分(?:\s*（\d+）)?$/ });
        await expect(batchButton).toHaveCount(1);
        await expect(batchButton).toBeEnabled();
        await expect(page.getByRole("button", { name: "按范围调整积分", exact: true })).toHaveCount(0);
        await batchButton.click();
        const form = page.getByRole("dialog", { name: "批量调整个人永久积分" });
        await expectDialogWithinViewport(form);
        await form.getByRole("spinbutton").fill("2.25");
        await form.getByRole("textbox", { name: "调整原因" }).fill("课时活动核对");
        await expect(form.getByRole("button", { name: "预览调整" })).toBeDisabled();
        await form.getByRole("combobox", { name: "账号范围" }).click();
        for (const name of ["全校有效成员", "仅教师", "仅学生"]) await expect(page.getByRole("option", { name, exact: true })).toBeVisible();
        await page.getByRole("option", { name: "仅学生", exact: true }).click();
        await expect(form.getByRole("button", { name: "预览调整" })).toBeEnabled();
        await form.getByRole("button", { name: "关闭", exact: true }).last().click();

        await page
            .getByRole("combobox")
            .filter({ hasText: /^学校角色$/ })
            .click();
        await page.getByRole("option", { name: "学生", exact: true }).click();
        await expect(page.getByText(/bp_manager_/).filter({ visible: true })).toHaveCount(0);
        await page.getByRole("checkbox", { name: "全选本页" }).check();
        await expect(batchButton).toHaveText(/^批量调整积分\s*（2）$/);
        await batchButton.click();
        await expect(form.getByRole("combobox", { name: "账号范围" })).toHaveText("已勾选成员");
        await form.getByRole("combobox", { name: "调整方向" }).click();
        await page.getByRole("option", { name: "扣减", exact: true }).click();
        await form.getByRole("spinbutton").fill("2.25");
        await form.getByRole("textbox", { name: "调整原因" }).fill("课时活动核对");
        const posted = page.waitForResponse((response) => new URL(response.url()).pathname === endpoint && response.request().method() === "POST");
        await form.getByRole("button", { name: "预览调整" }).click();
        const response = await posted;
        expect(response.request().postDataJSON()).toMatchObject({ scope: "selected", membershipIds: expect.arrayContaining([funded.id, poor.id]) });
        expect(response.request().postDataJSON().membershipIds).toHaveLength(2);
        const previewData = await apiData<{ id: string }>(response);
        const preview = page.getByRole("dialog", { name: "预览积分调整" });
        await expect(preview.getByRole("group", { name: "批次汇总" })).toContainText("预计可调整 2 人 · 预计失败 0 人 · 预计变更 -3.25 积分");
        const fundedAccount = await findMember(request, school.id, funded.id);
        expect(fundedAccount.permanentPoints).toBe(10);
        const eventsPath = `${endpoint}/${previewData.id}/events`;
        await expectStatus(manager.request.get(eventsPath), 403);
        await expectStatus(request.get(eventsPath), 409);
        const lockedAccount = new Client({ connectionString: process.env.VOZEB_PRO_E2E_DATABASE_URL });
        await lockedAccount.connect();
        try {
            await lockedAccount.query("BEGIN");
            const locked = await lockedAccount.query("SELECT id FROM vozeb_pro_users WHERE id = $1 FOR UPDATE", [fundedAccount.userId]);
            expect(locked.rowCount).toBe(1);
            const listening = page.waitForResponse((event) => new URL(event.url()).pathname === eventsPath && event.ok());
            const confirm = preview.getByRole("button", { name: "确认执行" });
            await confirm.click();
            await listening;
            await expect(confirm).toHaveAttribute("aria-busy", "true");
            await expect(page.getByRole("dialog", { name: "积分批次结果" })).toHaveCount(0);
            await expect(preview.getByText(/处理中|待处理/)).toHaveCount(0);
            if (testInfo.project.name === "chromium") {
                await preview.getByRole("button", { name: "关闭", exact: true }).last().click();
                await page.getByRole("button", { name: "积分批次记录" }).click();
                const runningHistory = page.getByRole("dialog", { name: "积分批次记录" });
                await runningHistory.getByRole("textbox", { name: "批次号" }).fill(previewData.id);
                await runningHistory.getByRole("button", { name: "查询" }).click();
                const reconnecting = page.waitForResponse((event) => new URL(event.url()).pathname === eventsPath && event.ok());
                await runningHistory.getByRole("button", { name: "查看明细" }).click();
                await reconnecting;
                await expect(page.getByRole("dialog", { name: "积分批次结果" })).toHaveCount(0);
            }
        } finally {
            await lockedAccount.end();
        }
        const result = page.getByRole("dialog", { name: "积分批次结果" });
        await expect(result).toBeVisible({ timeout: 30_000 });
        await expect(result.getByRole("status")).toContainText("成功 2 · 失败 0 · 实际变更 -3.25 积分");
        await expect(result.getByText(/处理中|待处理/)).toHaveCount(0);
        await expect(result.getByText("变更前 10 · 变更后 7.75")).toBeVisible();
        await expect(result.getByText("变更前 1 · 变更后 0")).toBeVisible();
        await result.getByRole("checkbox", { name: "仅看失败账号" }).check();
        await expect(result.getByText("暂无匹配明细")).toBeVisible();
        await expect(result.getByRole("article")).toHaveCount(0);
        await expectDialogWithinViewport(result);
        const detailSummary = await result.getByRole("group", { name: "批次汇总" }).locator("p").allTextContents();
        await result.getByRole("button", { name: "关闭", exact: true }).last().click();
        await page.getByRole("button", { name: "积分批次记录" }).click();
        const history = page.getByRole("dialog", { name: "积分批次记录" });
        await history.getByRole("textbox", { name: "批次号" }).fill(previewData.id);
        await history.getByRole("button", { name: "查询" }).click();
        const historySummary = history.getByRole("group", { name: "批次汇总" });
        await expect(historySummary.locator("p")).toHaveText(detailSummary.map((line) => line.trim()));
        await expectDialogWithinViewport(history);
        await history.getByRole("button", { name: "查看明细" }).click();
        await expect(result.getByText("变更前 10 · 变更后 7.75")).toBeVisible();
        await expect(result.getByText("变更前 1 · 变更后 0")).toBeVisible();
        await expect(result.getByText(/流水号/)).toHaveCount(2);
        await expect(result.getByRole("status")).toContainText("已完成");
        await expectNoHorizontalOverflow(page, `${testInfo.project.name} school points batch`);
    } finally {
        await manager.close();
    }
});

async function createSchool(request: APIRequestContext, name: string, username: string) {
    return apiData<SchoolDetail>(await request.post("/api/admin/schools", { data: { name, profile: { source: "admin-school-member-points-e2e" }, administrator: { username, displayName: username, password: PASSWORD } } satisfies CreateSchoolInput }));
}

async function findMember(request: APIRequestContext, schoolId: string, membershipId: string) {
    const result = await apiData<PageResult<AdminSchoolMemberPoints>>(await request.get(`/api/admin/schools/${encodeURIComponent(schoolId)}/members?page=1&pageSize=20`));
    const member = result.items.find((item) => item.id === membershipId);
    expect(member).toBeTruthy();
    return member!;
}

async function adjust(request: APIRequestContext, schoolId: string, membershipId: string, data: { operation: "credit" | "debit"; amount: number; reason: string; idempotencyKey: string }) {
    return apiData<AdminSchoolMemberPointsAdjustmentResult>(await request.post(`/api/admin/schools/${encodeURIComponent(schoolId)}/members/${encodeURIComponent(membershipId)}/points-adjustments`, { data }));
}

async function createAdmin(request: APIRequestContext, username: string) {
    const roleResponse = await request.post("/api/admin/rbac/roles", { data: { name: username, permissions: [adminMenuPermission("users")] } });
    expect(roleResponse.ok(), await roleResponse.text()).toBe(true);
    const { role } = (await roleResponse.json()) as { role: { key: string } };
    const response = await request.post("/api/admin/rbac/administrators", { data: { username, displayName: username, password: PASSWORD, roleKey: role.key } });
    const body = await response.text();
    expect(response.ok(), body).toBe(true);
    const payload = JSON.parse(body) as { administrator?: { id: string } };
    expect(payload.administrator).toBeTruthy();
    return payload.administrator!;
}

async function verifyLimitedAdminUi(context: BrowserContext) {
    const page = await context.newPage();
    try {
        await page.goto(`/admin?section=schools`, { waitUntil: "domcontentloaded" });
        await expect(page.locator("[data-hydrated='true']")).toBeVisible();
        // User operations cannot read education operations; preserve the existing server-side permission boundary.
        await expect(page.getByPlaceholder("搜索学校名称")).toHaveCount(0);
        await expect(page.getByRole("button", { name: "成员", exact: true })).toHaveCount(0);
        await expect(page.getByRole("button", { name: "新建学校", exact: true })).toHaveCount(0);
        await expect(page.getByRole("button", { name: "详情", exact: true })).toHaveCount(0);
        await expect(page.getByRole("button", { name: "编辑", exact: true })).toHaveCount(0);
    } finally {
        await page.close();
    }
}

async function verifyAdminUi(page: Page, schoolName: string, accountId: string, permanentPoints: number, theme: "light" | "dark", projectName: string): Promise<number> {
    await page.addInitScript((nextTheme) => localStorage.setItem("vozeb-pro:theme_store", JSON.stringify({ state: { theme: nextTheme }, version: 0 })), theme);
    await page.goto("/admin?section=schools", { waitUntil: "domcontentloaded" });
    await expect(page.locator("[data-hydrated='true']")).toBeVisible();
    if (theme === "dark") await expect(page.locator("html")).toHaveClass(/dark/);
    else await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
    const schoolSearch = page.getByPlaceholder("搜索学校名称").filter({ visible: true });
    await expect(schoolSearch).toHaveCount(1);
    await schoolSearch.fill(schoolName);
    const memberButton = page.locator("tbody tr, [data-school-card]").filter({ hasText: schoolName }).getByRole("button", { name: "成员", exact: true }).filter({ visible: true });
    await memberButton.click();
    await expect(page.locator("[data-school-members]")).toBeVisible();
    await page.getByPlaceholder("搜索账号 ID、用户名、姓名或邮箱").fill(accountId);
    await expect(page.getByText(`账号 ID：${accountId}`, { exact: false }).filter({ visible: true })).toBeVisible();
    await expect(page.getByText("停用账号当前不能生成", { exact: true }).filter({ visible: true })).toBeVisible();
    const member = projectName.startsWith("mobile-") ? page.locator("[data-school-member-card]").filter({ hasText: `账号 ID：${accountId}` }) : page.locator("tbody tr").filter({ hasText: `账号 ID：${accountId}` });
    await member.getByRole("button", { name: "调整积分", exact: true }).click();
    const modal = page.getByRole("dialog", { name: new RegExp(`调整 ${accountId} 的个人永久积分`) });
    await expect(modal).toBeVisible();
    await expectDialogWithinViewport(modal);
    await modal.getByText("扣减", { exact: true }).click();
    await modal.getByRole("spinbutton").fill("2.25");
    await modal.getByRole("textbox").fill("浏览器验收扣减");
    await expect(modal.getByText(`调整后：${formatPoints(permanentPoints - 2.25)}`, { exact: true })).toBeVisible();
    await modal.getByRole("button", { name: "确认调整", exact: true }).click();
    await expect(modal).toBeHidden();
    await expect(
        page
            .getByText(formatPoints(permanentPoints - 2.25), { exact: true })
            .filter({ visible: true })
            .first(),
    ).toBeVisible();
    await expectNoHorizontalOverflow(page, `${projectName} ${theme} school member points`);
    await expectVisibleControlsWithinViewport(page, `${projectName} ${theme} school member points`);
    return permanentPoints - 2.25;
}

function formatPoints(value: number) {
    return new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 }).format(value);
}

async function expectStatus(responsePromise: Promise<APIResponse>, status: number) {
    const response = await responsePromise;
    expect(response.status(), await response.text()).toBe(status);
}

async function apiData<T = unknown>(response: APIResponse): Promise<T> {
    const body = await response.text();
    expect(response.ok(), body).toBe(true);
    const payload = JSON.parse(body) as { code?: number; data?: T; msg?: string };
    expect(payload.code, payload.msg || body).toBe(0);
    return payload.data as T;
}
