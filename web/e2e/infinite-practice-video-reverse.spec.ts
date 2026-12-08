import { randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { basename } from "node:path";
import { expect, test } from "@playwright/test";
import type { AuthSettings } from "../src/lib/auth/store";
import type { VideoReverseRecord } from "../src/lib/practice-video-reverse";
import { ffmpegAvailable, runFfmpeg } from "../src/lib/server/ffmpeg";
import { createAuthenticatedE2EContext, E2E_PRACTICE_PASSWORD, E2E_PROTOCOL_ORIGIN, e2eProjectContextOptions, e2eSettingsPatch, protocolFixtureState } from "./support";

const model = "e2e-video-reverse-vision";
const endpoint = "/api/practice/video-reverse-prompt";

test("视频反推上传、逐镜定位、复制与刷新恢复", async ({ browser, page, baseURL }, testInfo) => {
    test.skip(!(await ffmpegAvailable()), "需要 FFmpeg 和 FFprobe");
    await mkdir(testInfo.outputDir, { recursive: true });
    const clip = process.env.VOZEB_VIDEO_REVERSE_TEST_CLIP || testInfo.outputPath("two-cuts.mp4");
    const longClip = testInfo.outputPath("too-long.mp4");
    if (!process.env.VOZEB_VIDEO_REVERSE_TEST_CLIP) {
        await runFfmpeg(["-v", "error", "-f", "lavfi", "-i", "color=red:s=320x180:d=1", "-f", "lavfi", "-i", "color=blue:s=320x180:d=1", "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0", "-c:v", "libx264", clip]);
    }
    await runFfmpeg(["-v", "error", "-f", "lavfi", "-i", "color=red:s=320x180:d=16", "-c:v", "libx264", longClip]);
    const clipName = basename(clip);
    const admin = page.request;
    const before = (await (await admin.get("/api/admin/settings")).json()) as { settings: AuthSettings; settingsRevision: number };
    const source = before.settings.systemChannels.find((channel) => channel.id === "e2e-primary");
    expect(source?.baseUrl).toBe(`${E2E_PROTOCOL_ORIGIN}/v1`);
    const template = e2eSettingsPatch().systemChannels[0];
    const channel = {
        ...template,
        id: model,
        name: model,
        apiKey: "local-video-reverse-fixture",
        enabled: false,
        practiceEnabled: true,
        purpose: "open-source-practice",
        models: [model],
        advancedConfig: { ...template.advancedConfig, modelCapabilities: { [model]: "text" }, modelConfigs: { [model]: { ...template.advancedConfig.operationConfigs.text, supportsImageInput: true } } },
    };
    const configured = await admin.patch("/api/admin/settings", {
        data: {
            settingsRevision: before.settingsRevision,
            systemChannels: [...before.settings.systemChannels.map((existing) => (existing.advancedConfig?.protocol === "runninghub" ? existing : { ...existing, practiceEnabled: false })), channel],
            logicalModels: [...before.settings.logicalModels, { id: model, name: model, capability: "text", enabled: true, bindings: [{ id: model, channelId: model, upstreamModel: model, enabled: true, priority: 1 }] }],
        },
    });
    expect(configured.ok(), await configured.text()).toBe(true);
    try {
        const enabled = await admin.patch("/api/admin/practice-model-pool", { data: { pool: "vision", updates: { [model]: true } } });
        expect(enabled.ok(), await enabled.text()).toBe(true);
        const userName = `video_reverse_${randomUUID().slice(0, 8)}`;
        const school = await admin.post("/api/admin/schools", { data: { name: userName, administrator: { username: userName, displayName: userName, password: E2E_PRACTICE_PASSWORD } } });
        expect(school.ok(), await school.text()).toBe(true);
        const context = await createAuthenticatedE2EContext(browser, baseURL!, { username: userName, password: E2E_PRACTICE_PASSWORD }, e2eProjectContextOptions(testInfo.project.name));
        try {
            const practice = await context.newPage();
            await practice.goto("/practice/video-reverse-prompt");
            await expect(practice.getByRole("button", { name: "开始分析" })).toBeDisabled();
            const uploads: string[] = [];
            practice.on("request", (request) => {
                if (request.method() === "POST" && new URL(request.url()).pathname === "/api/reference-assets") uploads.push(request.url());
            });
            const file = practice.locator('input[type="file"]');
            const sourcePanel = practice.getByRole("region", { name: "参考视频" });
            const resultPanel = practice.getByRole("region", { name: "镜头拆解", exact: true });
            const desktop = testInfo.project.name === "chromium";
            async function expectAlignedPanels() {
                const source = (await sourcePanel.boundingBox())!;
                const result = (await resultPanel.boundingBox())!;
                expect(Math.abs(source.y - result.y)).toBeLessThanOrEqual(1);
                expect(Math.abs(source.y + source.height - result.y - result.height)).toBeLessThanOrEqual(1);
            }
            await expect(sourcePanel.getByRole("button", { name: /点击或拖入视频/ })).toBeEnabled();
            if (desktop) {
                await expectAlignedPanels();
            } else {
                const source = (await sourcePanel.boundingBox())!;
                const result = (await resultPanel.boundingBox())!;
                expect(result.y).toBeGreaterThan(source.y + source.height);
                expect(result.height).toBeLessThan(225);
            }
            await file.setInputFiles(clip);
            await expect(practice.getByText(clipName, { exact: true })).toBeVisible();
            await expect.poll(() => practice.locator("video").evaluate((element) => element.duration)).toBe(2);
            expect(uploads).toHaveLength(0);
            await practice.getByRole("button", { name: "移除视频" }).click();
            await expect(practice.getByRole("button", { name: "开始分析" })).toBeDisabled();
            await file.setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("not a clip") });
            await expect(sourcePanel.getByRole("alert")).toHaveText("请选择 MP4、MOV 或 WebM 视频");
            await file.setInputFiles(longClip);
            await expect(sourcePanel.getByRole("alert")).toHaveText("请选择 15 秒以内的视频");
            await expect(practice.getByRole("button", { name: "开始分析" })).toBeDisabled();
            await practice.getByRole("button", { name: "移除视频" }).click();
            expect(uploads).toHaveLength(0);
            await file.setInputFiles(clip);
            await practice.getByLabel("你想重点观察什么？", { exact: false }).fill("画面何时切换？");
            let duplicateId: string | undefined;
            await practice.route(
                `**${endpoint}`,
                async (route) => {
                    const data = route.request().postDataJSON();
                    const [first, second] = await Promise.all([context.request.post(endpoint, { data }), context.request.post(endpoint, { data })]);
                    expect(second.ok(), await second.text()).toBe(true);
                    duplicateId = (await second.json()).data.id;
                    await route.fulfill({ response: first });
                },
                { times: 1 },
            );
            const submit = practice.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname === endpoint);
            const prior = (await protocolFixtureState(admin)).requests.filter((item) => item.model === model).length;
            const startedAt = performance.now();
            await practice.getByRole("button", { name: "开始分析" }).click();
            const accepted = await submit;
            expect(accepted.ok(), await accepted.text()).toBe(true);
            const acceptedAt = performance.now();
            const { data: task } = await accepted.json();
            expect(uploads).toHaveLength(1);
            expect(duplicateId).toBe(task.id);
            if (Number(process.env.VOZEB_PRO_PROTOCOL_FIXTURE_DELAY_MS) > 0) {
                await expect(practice.getByRole("button", { name: "正在分析" })).toBeDisabled();
                await expect(resultPanel.getByRole("status")).toContainText("刷新后可继续查看进度");
                const waiting = resultPanel.getByRole("status").getByText(/正在准备分析|正在拆分镜头并观察画面/);
                expect.soft(await waiting.evaluate((element) => getComputedStyle(element).animationName)).not.toBe("none");
                await practice.emulateMedia({ reducedMotion: "reduce" });
                await expect(waiting).toHaveCSS("animation-name", "none");
                await expect(waiting).toBeVisible();
                await practice.emulateMedia({ reducedMotion: "no-preference" });
                await resultPanel.screenshot({ path: testInfo.outputPath("video-reverse-waiting.png") });
                if (desktop) await expectAlignedPanels();
                await practice.route(
                    (url) => url.pathname === endpoint && url.searchParams.has("id"),
                    (route) => route.abort(),
                    { times: 1 },
                );
            }
            await practice.reload();
            if (Number(process.env.VOZEB_PRO_PROTOCOL_FIXTURE_DELAY_MS) > 0) {
                await expect(sourcePanel.getByRole("alert")).toHaveText("暂时无法读取进度，可以继续查看这条任务");
                await sourcePanel.getByRole("button", { name: "查看进度" }).click();
            }
            const shot = practice.getByRole("button", { name: /镜头 2/ });
            await expect(shot).toBeVisible({ timeout: 60_000 });
            const results = resultPanel.getByRole("region", { name: "分镜与提示词" });
            await expect.soft(results).not.toHaveCSS("animation-name", "none");
            if (desktop) await expectAlignedPanels();
            await testInfo.attach("video-reverse-timings", { body: JSON.stringify({ acceptedMs: Math.round(acceptedAt - startedAt), visibleMs: Math.round(performance.now() - startedAt) }), contentType: "application/json" });
            await shot.click();
            await expect.poll(() => practice.locator("video").evaluate((element) => element.currentTime)).toBe(1);
            await expect(practice.getByLabel("视频提示词")).toHaveValue(/红色全屏.*蓝色全屏/s);
            await practice.getByLabel("视频提示词").fill("学生改写的提示词");
            await practice.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async () => {} } }));
            await practice.getByRole("button", { name: "复制提示词" }).click();
            await expect(practice.getByRole("button", { name: "已复制" })).toBeVisible();
            await practice.emulateMedia({ reducedMotion: "reduce" });
            await expect(results).toHaveCSS("animation-name", "none");
            await expect(practice.getByLabel("视频提示词")).toHaveValue("学生改写的提示词");
            await practice.screenshot({ path: testInfo.outputPath("video-reverse-result.png"), animations: "disabled" });
            expect(await practice.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(await practice.evaluate(() => innerWidth));

            const newPractice = await context.newPage();
            await newPractice.goto("/practice");
            await newPractice.getByRole("button", { name: /视频反推提示词/ }).click();
            await expect(newPractice).toHaveURL(/\/practice\/video-reverse-prompt$/);
            await expect(newPractice.getByRole("button", { name: /点击或拖入视频/ })).toBeEnabled();
            await expect(newPractice.getByLabel("视频提示词", { exact: true })).toHaveCount(0);
            await newPractice.screenshot({ path: testInfo.outputPath("video-reverse-new.png"), animations: "disabled" });
            await newPractice.close();

            if (desktop) {
                await practice.route(
                    `**${endpoint}`,
                    async (route) => {
                        const response = await route.fetch();
                        const body = (await response.json()) as { data: VideoReverseRecord[] };
                        const result = body.data.find((item) => item.id === task.id)!.result!;
                        const examples = result.shots;
                        result.shots = Array.from({ length: 12 }, (_, index) => ({ ...examples[index % examples.length], start: index / 6, end: (index + 1) / 6 }));
                        await route.fulfill({ response, json: body });
                    },
                    { times: 1 },
                );
                await practice.reload();
                const scrollArea = resultPanel.getByRole("region", { name: "分镜与提示词" });
                await expect(scrollArea.getByRole("button", { name: /镜头 12/ })).toBeAttached();
                await expectAlignedPanels();
                const title = resultPanel.getByRole("heading", { name: "镜头拆解" });
                const titleY = (await title.boundingBox())!.y;
                await scrollArea.hover();
                await practice.mouse.wheel(0, 450);
                await expect.poll(() => scrollArea.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
                await scrollArea.focus();
                await scrollArea.press("End");
                await expect(scrollArea.getByRole("button", { name: "复制提示词" })).toBeInViewport();
                expect((await title.boundingBox())!.y).toBe(titleY);
                await expectAlignedPanels();
            }

            await practice.getByRole("button", { name: "练习记录" }).click();
            const history = practice.getByRole("dialog", { name: "练习记录" });
            await expect(history).toBeVisible();
            const current = history.getByRole("button").filter({ hasText: clipName });
            await expect(current).toHaveAttribute("aria-current", "true");
            await expect(current).toContainText("已完成");
            await expect(current.locator("time")).toHaveAttribute("datetime", /\d{4}-\d{2}-\d{2}T/);
            await practice.keyboard.press("Escape");
            await expect(history).toBeHidden();
            await expect(practice.getByRole("button", { name: "练习记录" })).toBeFocused();
            await practice.getByRole("button", { name: "练习记录" }).click();
            await current.click();
            await expect(practice.getByLabel("视频提示词")).toHaveValue(/红色全屏.*蓝色全屏/s);
            // Exercise reopening the review state and rechecking the original task after the result has arrived.
            await practice.route(
                `**${endpoint}`,
                async (route) => {
                    const response = await route.fetch();
                    const body = await response.json();
                    const finished = body.data.find((item: { id: string }) => item.id === task.id);
                    expect(finished).toBeDefined();
                    Object.assign(finished, { status: "running", needsReview: true, result: undefined });
                    await route.fulfill({ response, json: body });
                },
                { times: 1 },
            );
            await practice.reload();
            await expect(practice.getByText("模型还没返回结果，稍后可以检查原任务。")).toBeVisible();
            const checked = practice.waitForResponse((response) => new URL(response.url()).pathname === `/api/text-tasks/${task.id}` && response.request().method() === "POST");
            await practice.getByRole("button", { name: "检查状态" }).click();
            expect((await checked).ok()).toBe(true);
            await expect(practice.getByLabel("视频提示词")).toHaveValue(/红色全屏.*蓝色全屏/s);
            expect((await protocolFixtureState(admin)).requests.filter((item) => item.model === model)).toHaveLength(prior + 1);
            await expect.poll(async () => (await (await context.request.get("/api/practice/stats")).json()).data?.total).toBe(1);

            const previousName = "自由画布 1_原野夕阳中的猫_从草地远景到跟拍近景_第十二次练习记录.mp4";
            await practice.route(
                `**${endpoint}`,
                async (route) => {
                    const response = await route.fetch();
                    const body = await response.json();
                    const latest = body.data[0];
                    body.data.push({ ...latest, id: "visual-history-failed-attempt", fileName: previousName, status: "error", createdAt: latest.createdAt - 60_000, result: undefined, error: "视频分析失败" });
                    await route.fulfill({ response, json: body });
                },
                { times: 1 },
            );
            await practice.reload();
            await practice.getByRole("button", { name: "练习记录" }).click();
            const previous = history.getByRole("button").filter({ hasText: previousName });
            await expect(previous).toContainText("分析失败");
            await expect.poll(() => history.evaluate((panel) => Math.round(panel.getBoundingClientRect().right))).toBeLessThanOrEqual(await practice.evaluate(() => innerWidth));
            expect(await previous.evaluate((row) => row.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
            await practice.screenshot({ path: testInfo.outputPath("video-reverse-history.png"), animations: "disabled" });
            await previous.click();
            await expect(history).toBeHidden();
            await expect(sourcePanel.getByText(previousName, { exact: true })).toBeVisible();
            await expect(sourcePanel.getByRole("alert")).toHaveText("视频分析失败");

            const uploadVideo = sourcePanel.getByRole("button", { name: /点击或拖入视频/ });
            await practice.getByRole("button", { name: "新建反推" }).click();
            await expect(uploadVideo).toBeEnabled();
            await expect(sourcePanel.getByRole("alert")).toHaveCount(0);
            await practice.getByRole("button", { name: "练习记录" }).click();
            await current.click();
            const note = practice.getByLabel("你想重点观察什么？", { exact: false });
            await expect(note).toHaveValue("画面何时切换？");
            await expect(practice.getByLabel("视频提示词", { exact: true })).toHaveValue(/红色全屏.*蓝色全屏/s);
            await practice.getByRole("button", { name: "新建反推" }).click();
            await expect(uploadVideo).toBeFocused();
            await expect(note).toHaveValue("");
            await expect(practice.getByLabel("视频提示词", { exact: true })).toHaveCount(0);
            await expect(practice).toHaveURL(/\/practice\/video-reverse-prompt$/);
            await practice.reload();
            await expect(uploadVideo).toBeEnabled();
            await practice.getByRole("button", { name: "练习记录" }).click();
            await expect(current).toContainText("已完成");
            await expect(current).not.toHaveAttribute("aria-current", "true");
            expect((await protocolFixtureState(admin)).requests.filter((item) => item.model === model)).toHaveLength(prior + 1);

            await practice.keyboard.press("Escape");
            await expect(history).toBeHidden();
            const nextName = "切换历史时继续分析.mp4";
            await file.setInputFiles({ name: nextName, mimeType: "video/mp4", buffer: await readFile(clip) });
            await note.fill("第二次练习");
            const submissionGate = Promise.withResolvers<void>();
            const pollGate = Promise.withResolvers<void>();
            await practice.route(
                `**${endpoint}`,
                async (route) => {
                    await submissionGate.promise;
                    await route.continue();
                },
                { times: 1 },
            );
            await practice.route(
                (url) => url.pathname === endpoint && url.searchParams.has("id"),
                async (route) => {
                    await pollGate.promise;
                    await route.continue();
                },
            );

            try {
                const submitted = practice.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname === endpoint);
                await practice.getByRole("button", { name: "开始分析" }).click();
                await expect(resultPanel.getByRole("status")).toHaveText("正在提交分析");
                await practice.getByRole("button", { name: "练习记录" }).click();
                await expect(current).toBeDisabled();
                submissionGate.resolve();
                const nextResponse = await submitted;
                expect(nextResponse.ok(), await nextResponse.text()).toBe(true);
                const { data: nextTask } = await nextResponse.json();
                const nextRow = history.getByRole("button").filter({ hasText: nextName });
                await expect(nextRow).toContainText(/排队中|分析中/);
                await expect(current).toBeEnabled();
                await current.click();
                await expect(sourcePanel.getByText(clipName, { exact: true })).toBeVisible();
                await expect(note).toHaveValue("画面何时切换？");
                await expect(practice.getByLabel("视频提示词", { exact: true })).toHaveValue(/红色全屏.*蓝色全屏/s);
                await expect(practice.getByRole("button", { name: "新建反推" })).toBeDisabled();

                await practice.getByRole("button", { name: "练习记录" }).click();
                await expect(nextRow).toContainText(/排队中|分析中/);
                await nextRow.click();
                await expect(note).toHaveValue("第二次练习");
                await expect(resultPanel.getByRole("status")).toContainText("刷新后可继续查看进度");
                await practice.getByRole("button", { name: "练习记录" }).click();
                await current.click();
                await practice.getByLabel("视频提示词", { exact: true }).fill("回看时修改的提示词");
                await practice.getByRole("button", { name: "练习记录" }).click();
                pollGate.resolve();
                await expect(nextRow).toContainText("已完成", { timeout: 60_000 });
                await expect(current).toHaveAttribute("aria-current", "true");
                await expect(practice).toHaveURL(new RegExp(`id=${task.id}$`));
                await expect(practice.getByLabel("视频提示词", { exact: true })).toHaveValue("回看时修改的提示词");
                await nextRow.click();
                await expect(practice).toHaveURL(new RegExp(`id=${nextTask.id}$`));
                await expect(note).toHaveValue("第二次练习");
                await expect(practice.getByLabel("视频提示词", { exact: true })).toHaveValue(/红色全屏.*蓝色全屏/s);
                expect((await protocolFixtureState(admin)).requests.filter((item) => item.model === model)).toHaveLength(prior + 2);
            } finally {
                submissionGate.resolve();
                pollGate.resolve();
            }
        } finally {
            await context.close();
        }
    } finally {
        const latest = (await (await admin.get("/api/admin/settings")).json()) as { settingsRevision: number };
        const restored = await admin.patch("/api/admin/settings", {
            data: {
                settingsRevision: latest.settingsRevision,
                systemChannels: before.settings.systemChannels,
                logicalModels: before.settings.logicalModels,
                practiceModelPool: before.settings.practiceModelPool,
            },
        });
        expect(restored.ok(), await restored.text()).toBe(true);
    }
});
