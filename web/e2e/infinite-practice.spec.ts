import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { createAuthenticatedE2EContext, E2E_PRACTICE_PASSWORD, E2E_PROTOCOL_ORIGIN, pollTask, protocolFixtureState } from "./support";

import type { AuthSettings } from "../src/lib/auth/store-types";

const baseURL = `http://127.0.0.1:${Number(process.env.VOZEB_PRO_E2E_PORT || 3100)}`;
const tools = [
    ["storyboard", "剧情/场景推演"],
    ["reverse-prompt", "图片反推提示词"],
    ["video-reverse-prompt", "视频反推提示词"],
    ["local-edit", "局部编辑"],
    ["expression-reference", "表情参考"],
    ["image-lighting", "图片打光"],
    ["multi-angle", "多角度练习"],
    ["director-desk", "选择一个导演台开始摆场景"],
    ["ai-outpainting", "AI 扩图"],
] as const;

test("学校账号可打开练习工具，旧超分直链仍可使用", async ({ browser, page }, testInfo) => {
    const suffix = randomUUID().replaceAll("-", "").slice(0, 10);
    const username = `newtools_${suffix}`;
    const response = await page.request.post("/api/admin/schools", {
        data: { name: `练习工具验收 ${suffix}`, profile: { purpose: "e2e-practice-tools" }, administrator: { username, displayName: `练习管理员 ${suffix}`, password: E2E_PRACTICE_PASSWORD } },
    });
    expect(response.ok(), await response.text()).toBe(true);
    const context = await createAuthenticatedE2EContext(browser, baseURL, { username, password: E2E_PRACTICE_PASSWORD }, { viewport: testInfo.project.use.viewport });
    try {
        const toolPage = await context.newPage();
        await toolPage.goto("/practice");
        const cards = toolPage.locator("[data-practice-tool]");
        await expect(toolPage.getByText("9 项专项练习，各自进入独立练习页面", { exact: true })).toBeVisible();
        await expect(cards).toHaveCount(tools.length);
        await expect(cards.nth(4)).toContainText("标签参考");
        await expect.poll(() => cards.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-practice-tool")))).toEqual(tools.map(([slug]) => slug));
        const grid = await cards.evaluateAll((nodes) => {
            const parent = nodes[0].parentElement!;
            const positions = nodes.map((node) => node.getBoundingClientRect());
            return {
                display: getComputedStyle(parent).display,
                columnCount: new Set(positions.map(({ x }) => x)).size,
                rowCount: new Set(positions.map(({ y }) => y)).size,
                fits: positions.every(({ left, right, width }) => left >= 0 && right <= window.innerWidth && width > 0) && document.documentElement.scrollWidth <= window.innerWidth,
            };
        });
        const desktop = testInfo.project.name === "chromium";
        expect(grid).toEqual({ display: "grid", columnCount: desktop ? 3 : 1, rowCount: desktop ? 3 : 9, fits: true });
        for (const [slug, heading] of tools) {
            await toolPage.goto("/practice");
            await toolPage.locator(`[data-practice-tool="${slug}"]`).click();
            await expect(toolPage).toHaveURL(`/practice/${slug}`);
            await expect(toolPage.getByRole("heading", { name: heading, exact: true })).toBeVisible();
            if (slug === "director-desk") {
                const create = toolPage.getByRole("button", { name: "新建导演台", exact: true });
                await expect(create).toBeEnabled();
                if (testInfo.project.name === "chromium") {
                    await create.click();
                    const desk = toolPage.getByRole("combobox", { name: "选择导演台" });
                    const firstDeskName = await desk.innerText();
                    await toolPage.getByRole("button", { name: "新建", exact: true }).click();
                    await expect(desk).not.toHaveText(firstDeskName);
                    await desk.click();
                    await toolPage.getByRole("listbox").getByRole("option", { name: firstDeskName, exact: true }).click();
                    await expect(desk).toHaveText(firstDeskName);
                    await toolPage.getByRole("button", { name: "打开运镜工作台" }).click();
                    await toolPage.getByRole("button", { name: "导出运镜", exact: true }).click();
                    const quality = toolPage.getByRole("combobox", { name: "参考视频画质" });
                    const fps = toolPage.getByRole("combobox", { name: "参考视频帧率" });
                    await quality.click();
                    await toolPage.getByRole("listbox").getByRole("option", { name: "1080p" }).click();
                    await fps.click();
                    await toolPage.getByRole("listbox").getByRole("option", { name: "60 FPS" }).click();
                    await expect(quality).toHaveText("1080p");
                    await expect(fps).toHaveText("60 FPS");
                }
            }
            if (slug === "reverse-prompt") {
                const focus = toolPage.getByRole("combobox", { name: "分析重点" });
                await expect(focus).toHaveText("完整描述");
                await focus.press("ArrowDown");
                const listbox = toolPage.getByRole("listbox");
                await expect(listbox.getByRole("option")).toHaveText(["完整描述", "风格分析", "细节拆解"]);
                await toolPage.keyboard.press("ArrowDown");
                await toolPage.keyboard.press("Enter");
                await expect(focus).toHaveText("风格分析");
            }
        }
        await toolPage.goto("/practice/super-resolution");
        await expect(toolPage.getByRole("heading", { name: "超分放大", exact: true })).toBeVisible();
        const generationRequests: string[] = [];
        toolPage.on("request", (request) => {
            const pathname = new URL(request.url()).pathname;
            if (request.method() === "POST" && ["/api/practice/image-tools", "/api/image-tasks", "/api/text-tasks"].includes(pathname)) generationRequests.push(pathname);
        });
        const file = { name: "practice-fixture.png", mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=", "base64") };
        await toolPage.locator('input[type="file"]').setInputFiles(file);
        await expect(toolPage.getByRole("img", { name: "练习源图" })).toBeVisible();
        await toolPage.getByRole("combobox", { name: "目标长边" }).click();
        await toolPage.getByRole("listbox").getByRole("option", { name: "1K · 1024px" }).click();
        await toolPage.getByRole("combobox", { name: "算法" }).click();
        await toolPage.getByRole("listbox").getByRole("option", { name: "最近邻（像素风）" }).click();
        await expect(toolPage.getByRole("combobox", { name: "算法" })).toHaveText("最近邻（像素风）");
        await toolPage.getByRole("button", { name: "开始本地放大" }).click();
        const result = toolPage.getByRole("img", { name: "超分放大结果" });
        await expect(result).toBeVisible();
        await expect.poll(() => result.evaluate((node: HTMLImageElement) => node.naturalWidth)).toBe(1024);
        expect(generationRequests).toEqual([]);
        await expect(toolPage.getByRole("link", { name: /下载/ })).toBeVisible();
    } finally {
        await context.close();
    }
});

test("公共提示词库按每页 24 条请求数据", async ({ page }) => {
    await page.route(/\/api\/prompts(?:\?.*)?$/, (route) => route.fulfill({ json: { items: [], tags: [], categories: [], total: 0 } }));
    const request = page.waitForRequest((req) => new URL(req.url()).pathname === "/api/prompts" && req.method() === "GET");
    await page.goto("/prompts");
    await expect(page.getByRole("heading", { name: "提示词库", exact: true })).toBeVisible();
    const params = new URL((await request).url()).searchParams;
    expect(params.get("page")).toBe("1");
    expect(params.get("pageSize")).toBe("24");
});

test("练习视觉与蒙版工具通过独立模型发到本地夹具", async ({ browser, page }, testInfo) => {
    test.skip(testInfo.project.name !== "chromium", "同一后端链路已在桌面覆盖；移动端 UI 另行验证");
    const admin = page.request;
    const beforeResponse = await admin.get("/api/admin/settings");
    expect(beforeResponse.ok()).toBe(true);
    const before = (await beforeResponse.json()) as { settings: AuthSettings; settingsRevision: number };
    const source = before.settings.systemChannels.find((channel) => channel.id === "e2e-primary");
    expect(source?.baseUrl).toBe(`${E2E_PROTOCOL_ORIGIN}/v1`);
    const id = "e2e-standalone-tools";
    const vision = "e2e-standalone-vision";
    const edit = "e2e-standalone-edit";
    const textUpstream = "mock-text";
    const imageUpstream = "gpt-image-1";
    const advanced = source!.advancedConfig!;
    const channel = {
        ...source!,
        id,
        name: "E2E 练习工具专用",
        apiKey: "e2e-standalone-routing-fixture",
        enabled: false,
        practiceEnabled: true,
        purpose: "open-source-practice",
        models: [textUpstream, imageUpstream],
        advancedConfig: { ...advanced, modelConfigs: { [textUpstream]: advanced.modelConfigs!["e2e-text"], [imageUpstream]: advanced.modelConfigs!["e2e-image"] } },
    };
    const settingsPatch = await admin.patch("/api/admin/settings", {
        data: {
            settingsRevision: before.settingsRevision,
            systemChannels: [...before.settings.systemChannels.map((existing) => (existing.advancedConfig?.protocol === "runninghub" ? existing : { ...existing, practiceEnabled: false })), channel],
            logicalModels: [
                ...before.settings.logicalModels,
                { id: vision, name: vision, capability: "text", enabled: true, bindings: [{ id: `${id}-text`, channelId: id, upstreamModel: textUpstream, enabled: true, priority: 1, capabilityProfile: { supportsImageInput: true } }] },
                { id: edit, name: edit, capability: "image", enabled: true, bindings: [{ id: `${id}-image`, channelId: id, upstreamModel: imageUpstream, enabled: true, priority: 1 }] },
            ],
        },
    });
    expect(settingsPatch.ok(), await settingsPatch.text()).toBe(true);
    try {
        const username = `tool_fixture_${randomUUID().replaceAll("-", "").slice(0, 8)}`;
        const school = await admin.post("/api/admin/schools", { data: { name: username, administrator: { username, displayName: username, password: E2E_PRACTICE_PASSWORD } } });
        expect(school.ok(), await school.text()).toBe(true);
        const context = await createAuthenticatedE2EContext(browser, baseURL, { username, password: E2E_PRACTICE_PASSWORD });
        try {
            const upload = async (name: string) => {
                const response = await context.request.post("/api/reference-assets", {
                    multipart: { type: "image", persistent: "true", file: { name, mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=", "base64") } },
                });
                expect(response.ok(), await response.text()).toBe(true);
                return ((await response.json()) as { url: string }).url;
            };
            const sourceUrl = await upload("source.png");
            const maskUrl = await upload("mask.png");
            const expression = { face: { x: 0.1, y: 0.2, width: 0.2, height: 0.2 }, expressionId: "smile", intensity: "strong", excitement: 0.8, affinity: 0.2 };
            for (const toolId of ["reverse-prompt", "expression-reference", "local-edit"] as const) {
                const response = await context.request.post("/api/practice/image-tools", {
                    data: { toolId, sourceUrl, ...(toolId === "local-edit" ? { maskUrl } : {}), ...(toolId === "expression-reference" ? { expression } : {}), clientRequestId: randomUUID(), prompt: "fixture only" },
                });
                expect(response.ok(), await response.text()).toBe(true);
                const { task } = (await response.json()) as { task: { id: string; type: string } };
                expect(task.type).toBe(toolId === "reverse-prompt" ? "text" : "image");
                const result = await pollTask(context.request, `/api/${task.type}-tasks/${task.id}`);
                expect(result.status, JSON.stringify(result)).toBe("success");
            }
            const fixture = await protocolFixtureState(admin);
            const requests = fixture.requests.filter((item: { authorization: string }) => item.authorization === "Bearer e2e-standalone-routing-fixture");
            expect(requests.some((item: { path: string }) => item.path.endsWith("/chat/completions"))).toBe(true);
            expect(requests.filter((item: { path: string; contentType: string }) => item.path.endsWith("/images/edits") && item.contentType.startsWith("multipart/form-data"))).toHaveLength(2);
        } finally {
            await context.close();
        }
    } finally {
        const latest = (await (await admin.get("/api/admin/settings")).json()) as { settingsRevision: number };
        const restored = await admin.patch("/api/admin/settings", {
            data: { settingsRevision: latest.settingsRevision, systemChannels: before.settings.systemChannels, logicalModels: before.settings.logicalModels },
        });
        expect(restored.ok(), await restored.text()).toBe(true);
    }
});
