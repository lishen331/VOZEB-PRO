import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";

import { createAuthenticatedE2EContext, E2E_PRACTICE_PASSWORD, e2eProjectContextOptions } from "./support";

const practiceCanvasUrl = /\/practice\/canvas\/[^/?]+$/;

test("practice canvas fills the viewport and returns to Infinite Practice", async ({ page, browser, baseURL }, testInfo) => {
    const username = `canvas_${randomUUID().slice(0, 8)}`;
    const school = await page.request.post("/api/admin/schools", {
        data: { name: `画布全屏验收 ${username}`, administrator: { username, displayName: username, password: E2E_PRACTICE_PASSWORD } },
    });
    expect(school.ok(), await school.text()).toBe(true);
    const context = await createAuthenticatedE2EContext(browser, baseURL!, { username, password: E2E_PRACTICE_PASSWORD }, e2eProjectContextOptions(testInfo.project.name));
    try {
        const practice = await context.newPage();
        const workspaceShell = practice.locator(".workspace-shell");
        const surface = practice.locator("[data-canvas-surface]");
        const menu = practice.getByRole("button", { name: "打开画布菜单" });
        const assertFullscreen = async () => {
            await expect(surface).toBeVisible();
            await expect(workspaceShell).toHaveCount(0);
            await expect(practice.getByRole("button", { name: "打开导航菜单" })).toHaveCount(0);
            await expect(menu).toBeVisible();
            await expect(practice.getByRole("slider", { name: "放大/缩小画布" })).toBeVisible();
            await expect
                .poll(() =>
                    surface.evaluate((element) => {
                        const { x, y, width, height } = element.getBoundingClientRect();
                        return [Math.abs(x), Math.abs(y), Math.abs(width - window.innerWidth), Math.abs(height - window.innerHeight)].every((delta) => delta <= 1);
                    }),
                )
                .toBe(true);
        };

        // New test installations hide the practice canvas entry by default.
        await practice.route("**/api/practice/modules", async (route) => {
            const response = await route.fetch();
            expect(response.ok()).toBe(true);
            const payload = await response.json();
            await route.fulfill({ response, json: { ...payload, data: { ...payload.data, projects: { ...payload.data.projects, canvas: true } } } });
        });
        await practice.goto("/practice");
        await expect(workspaceShell).toBeVisible();
        const createButton = practice.locator('[data-practice-project-card="canvas"]').getByRole("button", { name: "新建", exact: true });
        await expect(createButton).toBeVisible();
        await createButton.click();
        await expect(practice).toHaveURL(practiceCanvasUrl);
        await assertFullscreen();

        await practice.reload();
        await assertFullscreen();
        await menu.click();
        await practice.getByRole("menuitem", { name: "返回无限练习" }).click();
        await expect(practice).toHaveURL(/\/practice$/);
        await expect(practice.locator("[data-practice-home]")).toBeVisible();
        await expect(workspaceShell).toBeVisible();
    } finally {
        await context.close();
    }
});
