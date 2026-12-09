import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { expectDialogWithinViewport, expectNoHorizontalOverflow } from "./responsive-helpers";

test("提示词运营只保留一个添加提示词入口", async ({ page }) => {
    await page.goto("/admin?section=prompts");
    const addPrompt = page.getByRole("button", { name: "添加提示词", exact: true });
    await expect(addPrompt).toHaveCount(1);
    await expect(page.getByRole("button", { name: /^添\s*加$/ })).toHaveCount(0);
    const search = page.getByRole("textbox", { name: "搜索标题、分类、标签或提示词内容" });
    await expect(search).toBeVisible();
    await addPrompt.click();
    const dialog = page.getByRole("dialog", { name: "添加公共提示词", exact: true });
    await expect(dialog.getByRole("textbox", { name: "提示词标题" })).toBeVisible();
    await dialog.getByRole("button", { name: "关闭", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(search).toBeVisible();
});

test("编辑公共提示词并下架后重新上架", async ({ page, request, browser, baseURL }, testInfo) => {
    page.setDefaultTimeout(10_000);
    const key = `运营-${randomUUID().slice(0, 8)}`;
    const editedTitle = `${key} 已编辑`;
    const created = await request.post("/api/admin/prompts", { data: { title: key, prompt: "原始正文", category: key, tags: [key] } });
    expect(created.ok(), await created.text()).toBe(true);
    const { prompt } = await created.json();
    const path = `/api/admin/prompts/${prompt.id}`;
    const noSession = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
    try {
        expect((await noSession.request.patch(path, { data: { published: false } })).status()).toBe(401);
        const getPublic = async (random = false) => await (await noSession.request.get(`/api/prompts?category=${encodeURIComponent(key)}${random ? "&random=1" : ""}`)).json();
        expect((await getPublic()).items).toEqual([expect.objectContaining({ id: prompt.id, title: key })]);
        await page.goto("/admin?section=prompts");
        const search = page.getByRole("textbox", { name: "搜索标题、分类、标签或提示词内容", exact: true });
        await search.fill(key);
        await page.getByRole("button", { name: `编辑提示词 ${key}`, exact: true }).click();
        const dialog = page.getByRole("dialog", { name: "编辑公共提示词" });
        await expectDialogWithinViewport(dialog);
        await expect(dialog.getByRole("textbox", { name: "提示词标题" })).toHaveValue(key);
        await expect(dialog.getByRole("textbox", { name: "提示词内容" })).toHaveValue("原始正文");
        await dialog.getByRole("textbox", { name: "提示词标题" }).fill(editedTitle);
        await dialog.getByRole("textbox", { name: "提示词内容" }).fill("更新后的正文");
        await dialog.getByRole("button", { name: "保存提示词" }).click();
        await expect(dialog).toBeHidden();
        const unpublish = page.getByRole("button", { name: `下架提示词 ${editedTitle}`, exact: true });
        await expect(unpublish).toBeVisible();
        expect((await getPublic()).items).toEqual([expect.objectContaining({ id: prompt.id, title: editedTitle, prompt: "更新后的正文" })]);
        await unpublish.click();
        await page.getByRole("button", { name: "下架", exact: true }).click();
        await expect(page.getByText("已下架", { exact: true }).filter({ visible: true })).toBeVisible();
        expect(await getPublic(true)).toMatchObject({ items: [], total: 0, tags: [] });
        expect((await getPublic()).categories).not.toContain(key);
        await page.reload();
        await search.fill(key);
        await expect(page.getByText("已下架", { exact: true }).filter({ visible: true })).toBeVisible();
        await page.getByRole("button", { name: `上架提示词 ${editedTitle}`, exact: true }).click();
        await page.getByRole("button", { name: "上架", exact: true }).click();
        await expect(unpublish).toBeVisible();
        expect((await getPublic(true)).items).toEqual([expect.objectContaining({ id: prompt.id, prompt: "更新后的正文" })]);
        await expectNoHorizontalOverflow(page, `${testInfo.project.name} prompt operations`);
    } finally {
        await noSession.close();
        await request.delete(path);
    }
});

test("查看已上架和已下架提示词的完整详情", async ({ page, request }, testInfo) => {
    page.setDefaultTimeout(10_000);
    const key = `详情-${randomUUID().slice(0, 8)}`;
    const content = `第一行\n${"long-prompt".repeat(80)}\n最后一行 ${key}`;
    const note = "适合用于分镜草稿。";
    const created = await request.post("/api/admin/prompts", { data: { title: key, prompt: content, coverUrl: "/logo.svg", category: key, tags: ["回归标签"], preview: note } });
    expect(created.ok(), await created.text()).toBe(true);
    const { prompt } = await created.json();
    const path = `/api/admin/prompts/${prompt.id}`;
    const mutations: string[] = [];
    page.on("request", (entry) => {
        if (new URL(entry.url()).pathname.startsWith("/api/admin/prompts") && !["GET", "HEAD"].includes(entry.method())) mutations.push(entry.method());
    });
    try {
        for (const published of [true, false]) {
            if (!published) {
                const response = await request.patch(path, { data: { published } });
                expect(response.ok(), await response.text()).toBe(true);
            }
            await page.goto("/admin?section=prompts");
            await page.getByRole("textbox", { name: "搜索标题、分类、标签或提示词内容", exact: true }).fill(key);
            await page.getByRole("button", { name: `详情 ${key}`, exact: true }).click();
            const details = page.getByRole("dialog", { name: "提示词详情", exact: true });
            await expectDialogWithinViewport(details);
            await expect(details.getByRole("heading", { name: key })).toBeVisible();
            await expect(details.getByText(published ? "已上架" : "已下架", { exact: true })).toBeVisible();
            await expect(details.getByText("回归标签", { exact: true })).toBeVisible();
            const cover = details.getByRole("img", { name: `${key} 封面` });
            await expect(cover).toBeVisible();
            await expect.poll(() => cover.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
            const openOriginal = details.getByRole("button", { name: "查看原图", exact: true });
            const openPages = page.context().pages().length;
            const detailUrl = page.url();
            if (published) await cover.click();
            else await openOriginal.press("Enter");
            const preview = page.getByRole("dialog", { name: "原图预览", exact: true });
            await expect(preview).toBeVisible();
            expect(page.context().pages()).toHaveLength(openPages);
            await expect(page).toHaveURL(detailUrl);
            const original = preview.getByRole("img", { name: `${key} 原图` });
            await expect(original).toHaveAttribute("src", "/logo.svg");
            await expect.poll(() => original.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
            await expectDialogWithinViewport(preview);
            await original.click();
            await expect(preview).toBeVisible();
            if (published) await preview.click({ position: { x: 8, y: 8 } });
            else await page.keyboard.press("Escape");
            await expect(preview).toBeHidden();
            await expect(details).toBeVisible();
            await expect(openOriginal).toBeFocused();
            if (published) {
                await openOriginal.click();
                await preview.getByRole("button", { name: "关闭预览", exact: true }).click();
                await expect(preview).toBeHidden();
                await expect(details).toBeVisible();
            }
            const coverBox = await cover.evaluate((image: HTMLImageElement) => ({ width: image.offsetWidth, height: image.offsetHeight }));
            if (testInfo.project.name === "chromium") expect(coverBox.width).toBe(200);
            expect(coverBox.height).toBeLessThanOrEqual(224);
            await expect(cover).toHaveCSS("object-fit", "contain");
            await expect(details.getByText(note, { exact: true })).toBeVisible();
            const body = details.getByText(content);
            await expect(body).toHaveText(content);
            expect(await body.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
            await expectNoHorizontalOverflow(page, `${testInfo.project.name} prompt details`);
            await details.getByRole("button", { name: "关闭", exact: true }).click();
            await expect(details).toBeHidden();
        }
        expect(mutations).toEqual([]);
    } finally {
        await request.delete(path);
    }
});
