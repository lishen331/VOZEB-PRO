import { randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import sharp from "sharp";
import { createProtocolFixtureServer } from "../scripts/protocol-fixture-server.mjs";
import type { AuthSettings } from "../src/lib/auth/store-types";
import { DEFAULT_LIGHTING, type LightingRecord } from "../src/lib/practice-image-lighting";
import { createAuthenticatedE2EContext, E2E_PRACTICE_PASSWORD, e2eProjectContextOptions } from "./support";

const endpoint = "/api/practice/image-tools";
const panelSize = (element: Element) => {
    const { width, height } = element.getBoundingClientRect();
    return { width, height };
};

test("图片打光上传、拖动、并发去重、刷新、下载和素材库", async ({ browser, page, baseURL }, testInfo) => {
    const admin = page.request;
    const model = "gpt-image-1";
    const name = `lighting_${randomUUID().slice(0, 8)}`;
    const before = (await (await admin.get("/api/admin/settings")).json()) as { settings: AuthSettings; settingsRevision: number };
    const template = before.settings.systemChannels.find((channel) => channel.id === "e2e-primary")!;
    // RunningHub channels must remain enabled for practice and are excluded by the image-lighting router.
    const isolatedChannels = before.settings.systemChannels.map((item) => (item.advancedConfig?.protocol === "runninghub" ? item : { ...item, practiceEnabled: false }));
    await mkdir(testInfo.outputDir, { recursive: true });
    const returnedImage = testInfo.outputPath("result.png");
    const portrait = testInfo.project.name !== "mobile-430";
    const output = { width: portrait ? 1000 : 1600, height: portrait ? 1600 : 1000 };
    await sharp({ create: { ...output, channels: 3, background: "#5874ae" } })
        .png()
        .toFile(returnedImage);
    let arrived = Promise.withResolvers<void>();
    let release = Promise.withResolvers<void>();
    const fixtureOptions = {
        imagePath: returnedImage,
        failImage: false,
        beforeImageResponse: () => {
            arrived.resolve();
            return release.promise;
        },
    };
    const fixture = createProtocolFixtureServer(fixtureOptions);
    await new Promise<void>((resolve) => fixture.server.listen(0, "127.0.0.1", resolve));
    const address = fixture.server.address();
    if (!address || typeof address === "string") throw new Error("Fixture did not bind to TCP");
    const channel = {
        ...template,
        id: name,
        name,
        apiKey: name,
        baseUrl: `http://127.0.0.1:${address.port}/v1`,
        enabled: false,
        practiceEnabled: true,
        purpose: "open-source-practice",
        models: [model],
        advancedConfig: { ...template.advancedConfig, modelConfigs: { [model]: { ...template.advancedConfig!.modelConfigs!["e2e-image"], protocol: "newapi" } } },
    };
    try {
        const configured = await admin.patch("/api/admin/settings", {
            data: {
                settingsRevision: before.settingsRevision,
                systemChannels: [...isolatedChannels, channel],
                logicalModels: [...before.settings.logicalModels, { id: name, name, capability: "image", enabled: true, bindings: [{ id: name, channelId: name, upstreamModel: model, enabled: true, priority: 1 }] }],
            },
        });
        expect(configured.ok(), await configured.text()).toBe(true);
        const school = await admin.post("/api/admin/schools", { data: { name, administrator: { username: name, displayName: name, password: E2E_PRACTICE_PASSWORD } } });
        expect(school.ok(), await school.text()).toBe(true);
        const mobile = testInfo.project.name.startsWith("mobile");
        const context = await createAuthenticatedE2EContext(browser, baseURL!, { username: name, password: E2E_PRACTICE_PASSWORD }, { ...e2eProjectContextOptions(testInfo.project.name), reducedMotion: mobile ? "reduce" : "no-preference" });
        try {
            const priorPage = await context.newPage();
            await priorPage.goto("/practice/image-lighting");
            const initialGenerate = priorPage.getByRole("button", { name: "生成打光结果" });
            const initialResultPanel = priorPage.getByRole("region", { name: "打光结果" });
            const initialHistory = priorPage.getByRole("button", { name: "打光历史" });
            await expect(initialResultPanel.getByText("等待生成")).toBeVisible();
            const emptyPanelSize = await initialResultPanel.evaluate(panelSize);
            await expect(initialHistory).toBeInViewport();
            await initialHistory.click();
            const initialDrawer = priorPage.getByRole("dialog", { name: "打光历史" });
            await expect(initialDrawer.getByText("还没有打光记录")).toBeVisible();
            expect((await initialDrawer.boundingBox())!.width).toBeLessThanOrEqual(await priorPage.evaluate(() => innerWidth));
            await priorPage.keyboard.press("Escape");
            await expect(initialDrawer).toBeHidden();
            await expect(initialHistory).toBeFocused();
            await expect(initialGenerate).toBeDisabled();
            const source = await sharp({ create: { width: 2048, height: 1536, channels: 3, background: "#9d603e" } })
                .png()
                .toBuffer();
            const uploadStart = performance.now();
            await priorPage.getByLabel("上传打光原图").setInputFiles({ name: "relight-source.png", buffer: source, mimeType: "image/png" });
            await expect(initialGenerate).toBeEnabled();
            const uploadMs = performance.now() - uploadStart;
            const description = "soft\n让边缘光像穿过薄雾";
            const initialDescriptionInput = priorPage.getByRole("textbox", { name: "光影描述" });
            await initialDescriptionInput.click();
            const inputTop = (await initialDescriptionInput.boundingBox())!.y;
            // Give the closed drawer's transition time to finish between keystrokes.
            await initialDescriptionInput.pressSequentially("soft", { delay: 250 });
            await expect(initialDescriptionInput).toBeFocused();
            await expect(initialDescriptionInput).toHaveValue("soft");
            await priorPage.keyboard.press("Enter");
            const ime = await context.newCDPSession(priorPage);
            try {
                await ime.send("Input.imeSetComposition", { text: "rang", selectionStart: 4, selectionEnd: 4 });
                await expect(initialDescriptionInput).toBeFocused();
                await ime.send("Input.insertText", { text: "让边缘光像穿过薄雾" });
            } finally {
                await ime.detach();
            }
            await expect(initialDescriptionInput).toHaveValue(description);
            await expect(initialDescriptionInput).toBeFocused();
            await expect(initialDrawer).toBeHidden();
            expect((await initialDescriptionInput.boundingBox())!.y).toBeCloseTo(inputTop, 0);
            await priorPage.getByRole("button", { name: "右侧", exact: true }).click();
            const sphere = priorPage.getByRole("button", { name: /主光方向示意/ });
            await expect(sphere.getByRole("img", { name: "打光原图" })).toBeVisible();
            const view = priorPage.getByRole("group", { name: "光位视角" });
            const light = sphere.locator("[data-behind]");
            const perspective = await light.boundingBox();
            await view.getByRole("button", { name: "正面", exact: true }).click();
            await expect(view.getByRole("button", { name: "正面", exact: true })).toHaveAttribute("aria-pressed", "true");
            await expect(priorPage.getByText("90° 方位 · 0° 俯仰")).toBeVisible();
            expect((await light.boundingBox())!.x).toBeGreaterThan(perspective!.x);
            await sphere.press("ArrowUp");
            await expect(priorPage.getByText("90° 方位 · 10° 俯仰")).toBeVisible();
            if (!mobile) {
                const box = (await sphere.boundingBox())!;
                await priorPage.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
                await priorPage.mouse.down();
                await priorPage.mouse.move(box.x + box.width / 2 + 20, box.y + box.height / 2, { steps: 12 });
                await expect(priorPage.getByText("130° 方位 · 10° 俯仰")).toBeVisible();
                await priorPage.mouse.up();
                await expect(priorPage.getByText("130° 方位 · 10° 俯仰")).toBeVisible();
            } else {
                await sphere.scrollIntoViewIfNeeded();
                const box = (await sphere.boundingBox())!;
                const touch = await context.newCDPSession(priorPage);
                const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
                try {
                    await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
                    await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ ...point, x: point.x + 20 }] });
                    await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
                    await expect(priorPage.getByText("130° 方位 · 10° 俯仰")).toBeVisible();
                } finally {
                    await touch.detach();
                }
            }
            const frameGaps = await sphere.evaluate(async (element) => {
                const start = { bubbles: true, pointerId: 100, pointerType: "mouse", isPrimary: true };
                const gaps: number[] = [];
                await new Promise<void>((resolve) => {
                    let last = performance.now();
                    function frame(now: number) {
                        element.dispatchEvent(new KeyboardEvent("keydown", { ...start, key: gaps.length % 2 ? "ArrowRight" : "ArrowLeft" }));
                        gaps.push(now - last);
                        last = now;
                        if (gaps.length < 36) requestAnimationFrame(frame);
                        else resolve();
                    }
                    requestAnimationFrame(frame);
                });
                return gaps.slice(1).sort((a, b) => a - b);
            });
            const presets = priorPage.getByRole("group", { name: "风格预设" });
            const samples = presets.locator('[data-style] [aria-hidden="true"]');
            await expect(samples).toHaveCount(4);
            await expect(presets.locator("img")).toHaveCount(0);
            const previews = await samples.evaluateAll((elements) =>
                elements.map((element) => {
                    const { x, y, width, height } = element.getBoundingClientRect();
                    return { x, y, width, height, light: getComputedStyle(element, "::before").backgroundImage };
                }),
            );
            expect(new Set(previews.map(({ light }) => light)).size).toBe(4);
            for (const [index, preview] of previews.entries()) {
                expect(preview.y).toBe(previews[0].y);
                expect(preview.width).toBeGreaterThan(34);
                expect(preview.height).toBeGreaterThan(34);
                expect(preview.light).toContain("radial-gradient");
                if (index > 0) expect(preview.x).toBeGreaterThan(previews[index - 1].x);
            }
            const blue = presets.getByRole("button", { name: "冷蓝逆光", exact: true });
            await blue.click();
            await expect(blue).toHaveAttribute("aria-pressed", "true");
            await expect(priorPage.getByRole("button", { name: "逆光", exact: true })).toHaveAttribute("aria-pressed", "true");
            await expect(priorPage.getByLabel("轮廓光")).toBeChecked();
            await expect(priorPage.getByLabel("光色")).toHaveValue("#85baff");
            await priorPage.getByLabel("亮度", { exact: true }).press("ArrowRight");
            const initialOriginal = priorPage.getByRole("img", { name: "打光原图" });
            const sourceUrl = (await initialOriginal.getAttribute("src"))!;
            const expected = { ...DEFAULT_LIGHTING, azimuth: 180, brightness: 51, rim: true, color: "#85baff", style: "blue", description };
            const editor = priorPage.getByRole("group", { name: "打光设置" });
            const beforeSubmit = await editor.evaluate((element) => ({ top: element.offsetTop, width: element.clientWidth, height: element.clientHeight }));
            const calls = () => fixture.requests.filter((item) => item.headers.authorization === `Bearer ${name}` && item.path.endsWith("/images/edits"));
            expect(calls()).toHaveLength(0);
            const requestBody = { toolId: "image-lighting", sourceUrl, lighting: expected };
            expect((await context.request.post(endpoint, { data: { ...requestBody, sourceUrl: "http://example.test/image.png", clientRequestId: randomUUID() } })).status()).toBe(400);
            const accepted = Promise.withResolvers<{ task: { id: string }; submittedBody: object }>();
            const returnReceipt = Promise.withResolvers<void>();
            let submitCount = 0;
            priorPage.on("request", (request) => {
                if (request.method() === "POST" && new URL(request.url()).pathname === endpoint) submitCount++;
            });
            const historyRequest = /\/api\/practice\/image-tools\?history=image-lighting$/;
            await priorPage.route(historyRequest, (route) => route.fulfill({ json: { records: [] } }));
            await priorPage.route(
                `**${endpoint}`,
                async (route) => {
                    const data = route.request().postDataJSON();
                    expect(data).toMatchObject(requestBody);
                    const [first, second] = await Promise.all([context.request.post(endpoint, { data }), context.request.post(endpoint, { data })]);
                    expect(first.ok(), await first.text()).toBe(true);
                    expect(second.ok(), await second.text()).toBe(true);
                    expect(await second.json()).toEqual(await first.json());
                    const conflict = await context.request.post(endpoint, { data: { ...data, lighting: { ...expected, brightness: 80 } } });
                    expect(conflict.status()).toBe(409);
                    accepted.resolve({ task: (await first.json()).task, submittedBody: data });
                    await returnReceipt.promise;
                    await route.abort("failed");
                },
                { times: 1 },
            );
            const generationStart = performance.now();
            try {
                await initialGenerate.dblclick();
                const { submittedBody } = await accepted.promise;
                await expect(initialGenerate).toBeDisabled();
                await expect(initialResultPanel.getByRole("status")).toContainText("正在提交");
                expect(await initialResultPanel.evaluate(panelSize)).toEqual(emptyPanelSize);
                await expect(initialDescriptionInput).toHaveValue(description);
                await expect(initialDescriptionInput).not.toBeEditable();
                await expect(editor.getByRole("button", { name: "逆光", exact: true })).toBeDisabled();
                expect(await editor.evaluate((element) => ({ top: element.offsetTop, width: element.clientWidth, height: element.clientHeight }))).toEqual(beforeSubmit);
                await priorPage.screenshot({ path: testInfo.outputPath("lighting-waiting.png"), fullPage: true });
                expect(submitCount).toBe(1);
                expect(submittedBody).toMatchObject(requestBody);
            } finally {
                returnReceipt.resolve();
            }
            const { task, submittedBody } = await accepted.promise;
            await expect(initialResultPanel.getByText("提交状态待确认", { exact: true })).toBeVisible();
            expect(await initialResultPanel.evaluate(panelSize)).toEqual(emptyPanelSize);
            await expect(initialGenerate).toBeDisabled();
            await initialHistory.click();
            await expect(initialDrawer.getByRole("button", { name: "确认这次提交" })).toHaveCount(0);
            await priorPage.keyboard.press("Escape");
            await priorPage.getByRole("button", { name: "新建打光" }).click();
            await expect(initialOriginal).toHaveCount(0);
            await expect(initialDescriptionInput).toHaveValue("");
            const nextSource = await sharp({ create: { width: 64, height: 64, channels: 3, background: "#385a80" } })
                .png()
                .toBuffer();
            await priorPage.getByLabel("上传打光原图").setInputFiles({ name: "next-relight-source.png", buffer: nextSource, mimeType: "image/png" });
            await expect(initialOriginal).not.toHaveAttribute("src", sourceUrl);
            const newSourceUrl = await initialOriginal.getAttribute("src");
            await initialDescriptionInput.fill("下一轮调光");
            await expect(initialGenerate).toBeEnabled();
            await arrived.promise;
            const queued = await context.request.get(`${endpoint}?history=image-lighting&id=${task.id}`);
            const pending = (await queued.json()).record as LightingRecord;
            expect(["pending", "running"]).toContain(pending.status);
            await priorPage.unroute(historyRequest);
            await initialHistory.click();
            await expect(initialDrawer.getByRole("button", { name: /逆光.*(?:排队中|生成中)/ })).toBeEnabled();
            await priorPage.keyboard.press("Escape");
            await expect(initialGenerate).toBeEnabled();
            await expect(initialDescriptionInput).toHaveValue("下一轮调光");
            await expect(initialOriginal).toHaveAttribute("src", newSourceUrl!);
            expect(submitCount).toBe(1);
            await priorPage.reload();
            await expect(initialOriginal).toHaveCount(0);
            await expect(initialDescriptionInput).toHaveValue("");
            await initialHistory.click();
            await initialDrawer.getByRole("button", { name: /逆光.*(?:排队中|生成中)/ }).click();
            await expect(initialResultPanel.getByRole("status")).toContainText(/排队中|生成中/);
            expect(await initialResultPanel.evaluate(panelSize)).toEqual(emptyPanelSize);
            expect(submitCount).toBe(1);
            expect(pending.settings).toEqual(expected);
            const pendingDirection = editor.getByRole("button", { name: "逆光", exact: true });
            await expect(pendingDirection).toHaveAttribute("aria-pressed", "true");
            await expect(pendingDirection).toBeDisabled();
            await expect(editor.getByLabel("亮度", { exact: true })).toHaveValue("51");
            await expect(editor.getByLabel("亮度", { exact: true })).toBeDisabled();
            await expect(initialDescriptionInput).toHaveValue(description);
            await expect(initialDescriptionInput).not.toBeEditable();
            await expect(initialGenerate).toHaveCount(0);
            const pendingFrontView = priorPage.getByRole("group", { name: "光位视角" }).getByRole("button", { name: "正面", exact: true });
            await pendingFrontView.click();
            await expect(pendingFrontView).toHaveAttribute("aria-pressed", "true");
            await expect(pendingDirection).toHaveAttribute("aria-pressed", "true");
            await priorPage.screenshot({ path: testInfo.outputPath("lighting-pending-history.png"), fullPage: true });
            await priorPage.getByRole("link", { name: "无限练习", exact: true }).last().click();
            await expect(priorPage).toHaveURL(/\/practice$/);
            await priorPage.close();
            release.resolve();
            await expect
                .poll(
                    async () => {
                        const response = await context.request.get(`${endpoint}?history=image-lighting&id=${task.id}`);
                        return (await response.json()).record?.status;
                    },
                    { timeout: 30_000 },
                )
                .toBe("success");
            const practice = await context.newPage();
            await practice.goto("/practice");
            await practice.getByRole("button", { name: /图片打光/ }).click();
            const generate = practice.getByRole("button", { name: "生成打光结果" });
            const resultPanel = practice.getByRole("region", { name: "打光结果" });
            const original = practice.getByRole("img", { name: "打光原图" });
            const descriptionInput = practice.getByRole("textbox", { name: "光影描述" });
            const history = practice.getByRole("button", { name: "打光历史" });
            const drawer = practice.getByRole("dialog", { name: "打光历史" });
            const result = practice.getByRole("img", { name: "图片打光结果" });
            const parameters = practice.getByRole("group", { name: "打光设置" });
            const newLighting = practice.getByRole("button", { name: "新建打光" });
            await expect(original).toHaveCount(0);
            await expect(result).toHaveCount(0);
            await history.click();
            await drawer.getByRole("button", { name: /逆光.*已完成/ }).click();
            await expect(result).toBeVisible({ timeout: 30_000 });
            await expect.poll(() => result.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBeGreaterThan(0);
            expect(await resultPanel.evaluate(panelSize)).toEqual(emptyPanelSize);
            const generationMs = performance.now() - generationStart;
            const replay = await context.request.post(endpoint, { data: submittedBody });
            expect(replay.ok(), await replay.text()).toBe(true);
            expect(await replay.json()).toEqual({ task });
            const stats = await context.request.get("/api/practice/stats");
            expect(stats.ok(), await stats.text()).toBe(true);
            expect((await stats.json()).data.total).toBe(1);
            await expect(parameters).toContainText("逆光");
            if (mobile) expect(await result.evaluate((element) => getComputedStyle(element).animationName)).toBe("none");
            expect(await practice.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(await practice.evaluate(() => innerWidth));
            await expect(original).toBeVisible();
            await result.evaluate((element) => Promise.all(element.getAnimations().map((animation) => animation.finished)));
            const originalBox = (await original.boundingBox())!;
            const resultBox = (await result.boundingBox())!;
            const mediaBox = (await result.locator("..").boundingBox())!;
            expect(resultBox.width / resultBox.height).toBeCloseTo(output.width / output.height, 2);
            expect(mediaBox.width).toBeCloseTo(resultBox.width, 0);
            expect(mediaBox.height).toBeCloseTo(resultBox.height, 0);
            if (mobile) {
                expect(resultBox.y).toBeGreaterThan(originalBox.y + originalBox.height);
            } else {
                const originalSection = (await practice.getByRole("region", { name: "原图" }).boundingBox())!;
                const resultSection = (await resultPanel.boundingBox())!;
                expect(Math.abs(originalSection.y - resultSection.y)).toBeLessThanOrEqual(1);
                expect(resultBox.x).toBeGreaterThan(originalBox.x + originalBox.width);
            }
            await practice.screenshot({ path: testInfo.outputPath("lighting-result.png"), fullPage: true });
            const expand = resultPanel.getByRole("button", { name: "放大预览" });
            if (mobile) await expand.tap();
            else await result.dblclick();
            const preview = practice.getByRole("dialog", { name: "图片打光结果" });
            await expect(preview).toBeVisible();
            const enlarged = preview.getByRole("img");
            await expect.poll(() => enlarged.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBe(output.width);
            await practice.screenshot({ path: testInfo.outputPath("lighting-preview.png") });
            await practice.keyboard.press("Escape");
            await expect(preview).toBeHidden();
            await expect(expand).toBeFocused();
            await history.click();
            const completed = drawer.getByRole("button", { name: /逆光.*已完成/ });
            await expect(completed).toBeVisible();
            await expect(completed.locator("time")).toHaveAttribute("datetime", /T/);
            await expect.poll(() => completed.locator("img").evaluate((element) => element.naturalWidth)).toBeGreaterThan(0);
            await practice.screenshot({ path: testInfo.outputPath("lighting-history.png") });
            await completed.click();
            await expect(drawer).toBeHidden();
            await expect(result).toBeVisible();
            const recordedDirection = parameters.getByRole("button", { name: "逆光", exact: true });
            const recordedStyle = parameters.getByRole("button", { name: "冷蓝逆光", exact: true });
            const recordedBrightness = parameters.getByLabel("亮度", { exact: true });
            const recordedColor = parameters.getByRole("textbox", { name: "光色", exact: true });
            const recordedRim = parameters.getByLabel("轮廓光", { exact: true });
            await expect(recordedDirection).toHaveAttribute("aria-pressed", "true");
            await expect(recordedStyle).toHaveAttribute("aria-pressed", "true");
            await expect(recordedBrightness).toHaveValue("51");
            await expect(recordedColor).toHaveValue("#85baff");
            await expect(recordedRim).toBeChecked();
            for (const control of [recordedDirection, recordedStyle, recordedBrightness, recordedColor, recordedRim]) {
                await expect(control).toBeDisabled();
            }
            await expect(descriptionInput).toBeVisible();
            await expect(descriptionInput).toHaveValue(description);
            await expect(descriptionInput).not.toBeEditable();
            await expect(generate).toHaveCount(0);
            await expect(practice.getByRole("button", { name: "更换图片" })).toHaveCount(0);
            await expect(practice.getByRole("button", { name: "重置" })).toHaveCount(0);
            await expect(practice.getByRole("button", { name: "从素材库选择" })).toHaveCount(0);
            await expect(practice.getByRole("button", { name: "主光方向示意", exact: true })).toBeDisabled();
            const frontView = practice.getByRole("group", { name: "光位视角" }).getByRole("button", { name: "正面", exact: true });
            await frontView.click();
            await expect(frontView).toHaveAttribute("aria-pressed", "true");
            await expect(recordedDirection).toHaveAttribute("aria-pressed", "true");
            const download = practice.waitForEvent("download");
            await practice.getByRole("link", { name: "下载" }).click();
            const downloaded = await download;
            expect(downloaded.suggestedFilename()).toMatch(/\.png$/);
            expect(await readFile((await downloaded.path())!)).toEqual(await readFile(returnedImage));
            await practice.getByRole("button", { name: "保存素材" }).click();
            await expect(practice.getByRole("button", { name: "已保存" })).toBeDisabled();
            const library = await context.request.get("/api/library-assets?view=my-assets&kind=image");
            expect(await library.text()).toContain("图片打光结果");
            await newLighting.click();
            await expect(original).toHaveCount(0);
            await expect(result).toHaveCount(0);
            await expect(descriptionInput).toHaveValue("");
            await practice.getByRole("button", { name: "从素材库选择" }).click();
            await practice.getByRole("button", { name: "图片打光结果" }).click();
            await expect(original).toBeVisible();
            await practice.getByRole("button", { name: "重置" }).click();
            await expect(practice.getByLabel("亮度", { exact: true })).toHaveValue("50");
            await expect(descriptionInput).toHaveValue("");
            const upstreamBody = calls()[0].body.toString("utf8").replaceAll("\r\n", "\n");
            expect(upstreamBody).toContain(description);
            expect(upstreamBody).toContain('name="image"; filename=');
            expect(upstreamBody).toContain('name="output_format"');
            expect(upstreamBody).not.toContain('name="response_format"');
            expect(calls()).toEqual([expect.objectContaining({ contentType: expect.stringContaining("multipart/form-data"), body: expect.any(Buffer) })]);
            await testInfo.attach("lighting-metrics", {
                contentType: "application/json",
                body: JSON.stringify({
                    uploadMs: Math.round(uploadMs),
                    generationMs: Math.round(generationMs),
                    frameP95Ms: frameGaps[Math.floor(frameGaps.length * 0.95)],
                    beforeReload: pending.status,
                    sourcePixels: 2048 * 1536,
                    requests: calls().length,
                }),
            });
            await practice.screenshot({ path: testInfo.outputPath("lighting-workbench.png"), fullPage: true });
            if (!mobile) {
                const otherName = `${name}_other`;
                const otherSchool = await admin.post("/api/admin/schools", { data: { name: otherName, administrator: { username: otherName, displayName: otherName, password: E2E_PRACTICE_PASSWORD } } });
                expect(otherSchool.ok(), await otherSchool.text()).toBe(true);
                const other = await createAuthenticatedE2EContext(browser, baseURL!, { username: otherName, password: E2E_PRACTICE_PASSWORD });
                try {
                    expect((await other.request.get(`${endpoint}?history=image-lighting&id=${task.id}`)).status()).toBe(404);
                    expect(await (await other.request.get(`${endpoint}?history=image-lighting`)).json()).toEqual({ records: [] });
                    expect((await other.request.post(endpoint, { data: submittedBody })).status()).toBe(400);
                } finally {
                    await other.close();
                }
                const emptyPool = await admin.get("/api/admin/settings");
                const { settingsRevision } = await emptyPool.json();
                const disabled = await admin.patch("/api/admin/settings", { data: { settingsRevision, systemChannels: [...isolatedChannels, { ...channel, practiceEnabled: false }] } });
                expect(disabled.ok(), await disabled.text()).toBe(true);
                await generate.click();
                await expect(resultPanel.getByRole("alert")).toContainText("无限练习图片池没有支持本次操作的模型");
                await expect(generate).toBeEnabled();
                await history.click();
                await expect(drawer.getByRole("button", { name: "确认这次提交" })).toHaveCount(0);
                await practice.keyboard.press("Escape");
                const disabledSettings = await (await admin.get("/api/admin/settings")).json();
                const enabled = await admin.patch("/api/admin/settings", { data: { settingsRevision: disabledSettings.settingsRevision, systemChannels: [...isolatedChannels, channel] } });
                expect(enabled.ok(), await enabled.text()).toBe(true);
                fixtureOptions.failImage = true;
                await generate.click();
                await expect(resultPanel.getByRole("alert")).toContainText("失败", { timeout: 30_000 });
                expect(await resultPanel.evaluate(panelSize)).toEqual(emptyPanelSize);
                await expect(generate).toHaveCount(0);
                await expect(resultPanel.getByRole("link", { name: "下载" })).toHaveCount(0);
                await history.click();
                await drawer.getByRole("button", { name: /逆光.*已完成/ }).click();
                await expect(result).toBeVisible();
                await expect(parameters).toContainText("逆光");
                await history.click();
                await drawer.getByRole("button", { name: /失败/ }).click();
                await expect(resultPanel.getByRole("alert")).toBeVisible();
                fixtureOptions.failImage = false;
                arrived = Promise.withResolvers<void>();
                release = Promise.withResolvers<void>();
                await newLighting.click();
                await practice.getByLabel("上传打光原图").setInputFiles({ name: "new-lighting-source.png", buffer: source, mimeType: "image/png" });
                await expect(generate).toBeEnabled();
                await practice.getByRole("button", { name: "右侧", exact: true }).click();
                const currentLayout = await practice.getByRole("group", { name: "打光设置" }).boundingBox();
                await generate.click();
                await arrived.promise;
                await expect(resultPanel.getByRole("status")).toContainText(/排队中|生成中/);
                expect(await resultPanel.evaluate(panelSize)).toEqual(emptyPanelSize);
                await expect(generate).toHaveCount(0);
                await expect(descriptionInput).toBeVisible();
                await expect(descriptionInput).not.toBeEditable();
                await expect(practice.getByRole("button", { name: "右侧", exact: true })).toBeDisabled();
                expect(await practice.getByRole("group", { name: "打光设置" }).boundingBox()).toEqual(currentLayout);
                await practice.screenshot({ path: testInfo.outputPath("lighting-generating.png"), fullPage: true });
                release.resolve();
                await expect(result).toBeVisible({ timeout: 30_000 });
                expect(await parameters.boundingBox()).toEqual(currentLayout);
                await newLighting.click();
                await practice.getByLabel("上传打光原图").setInputFiles({ name: "late-receipt-source.png", buffer: source, mimeType: "image/png" });
                await expect(generate).toBeEnabled();
                await practice.getByRole("button", { name: "左侧", exact: true }).click();
                arrived = Promise.withResolvers<void>();
                release = Promise.withResolvers<void>();
                const receiptReady = Promise.withResolvers<void>();
                const allowReceipt = Promise.withResolvers<void>();
                await practice.route(
                    `**${endpoint}`,
                    async (route) => {
                        const response = await route.fetch();
                        expect(response.ok()).toBe(true);
                        receiptReady.resolve();
                        await allowReceipt.promise;
                        await route.fulfill({ response });
                    },
                    { times: 1 },
                );
                try {
                    await generate.click();
                    await receiptReady.promise;
                    await newLighting.click();
                    await expect(resultPanel.getByText("等待生成")).toBeVisible();
                    await expect(original).toHaveCount(0);
                    await history.click();
                    await drawer.getByRole("button", { name: /逆光.*已完成/ }).click();
                    await expect(result).toBeVisible();
                    const received = practice.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname === endpoint);
                    allowReceipt.resolve();
                    expect((await received).ok()).toBe(true);
                } finally {
                    allowReceipt.resolve();
                }
                await arrived.promise;
                await history.click();
                await expect(drawer.getByRole("button", { name: /逆光.*已完成/ })).toHaveAttribute("aria-current", "true");
                await expect(generate).toHaveCount(0);
                await drawer.getByRole("button", { name: /左侧光.*(?:排队中|生成中)/ }).click();
                await expect(resultPanel.getByText("离开页面后仍会继续")).toBeVisible();
                await history.click();
                await drawer.getByRole("button", { name: /逆光.*已完成/ }).click();
                await history.click();
                await expect(drawer.getByRole("button", { name: /左侧光.*(?:排队中|生成中)/ })).toBeVisible();
                release.resolve();
                await drawer.getByRole("button", { name: /左侧光.*已完成/ }).click({ timeout: 30_000 });
                await expect(result).toBeVisible({ timeout: 30_000 });
                await expect(parameters.getByRole("button", { name: "左侧", exact: true })).toHaveAttribute("aria-pressed", "true");
                expect(calls()).toHaveLength(4);
            }
        } finally {
            await context.close();
        }
    } finally {
        release.resolve();
        const closed = new Promise<void>((resolve) => fixture.server.close(() => resolve()));
        fixture.server.closeAllConnections();
        await closed;
        const latest = (await (await admin.get("/api/admin/settings")).json()) as { settingsRevision: number };
        const restored = await admin.patch("/api/admin/settings", { data: { settingsRevision: latest.settingsRevision, systemChannels: before.settings.systemChannels, logicalModels: before.settings.logicalModels } });
        expect(restored.ok(), await restored.text()).toBe(true);
    }
});
