import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";

const mocks = vi.hoisted(() => ({
    runCustom: vi.fn(),
    pollCustom: vi.fn(),
    runGemini: vi.fn(),
    runOpenAi: vi.fn(),
    pollOpenAi: vi.fn(),
    getTask: vi.fn(),
    updateTask: vi.fn(),
    transitionTask: vi.fn(),
    schedule: vi.fn(),
    writeLog: vi.fn(),
    inlineResult: vi.fn(),
    directResult: vi.fn(),
    resolveMedia: vi.fn(() => ({})),
    referenceDataUrl: vi.fn(),
    mediaHeaders: vi.fn(() => ({ "x-media-auth": "signed" })),
    normalizeAssets: vi.fn(),
    deleteAsset: vi.fn(),
    getSettings: vi.fn(),
    register: vi.fn(),
    refund: vi.fn(),
    QueryContractError: class extends Error {},
    UpstreamTerminalError: class extends Error {},
}));

vi.mock("@/app/api/image-tasks/image-task-custom", () => ({ runCustomImageTask: mocks.runCustom, pollCustomImageTask: mocks.pollCustom }));
vi.mock("@/app/api/image-tasks/image-task-gemini", () => ({ runGeminiImageTask: mocks.runGemini }));
vi.mock("@/app/api/image-tasks/image-task-openai", () => ({ runOpenAiImageTask: mocks.runOpenAi }));
vi.mock("@/app/api/image-tasks/image-task-support", () => ({
    directRemoteImageResult: mocks.directResult,
    imageReferenceToDataUrl: mocks.referenceDataUrl,
    imageUnits: vi.fn(() => 1),
    ImageQueryContractError: mocks.QueryContractError,
    ImageUpstreamTerminalError: mocks.UpstreamTerminalError,
    inlineRemoteImageResult: mocks.inlineResult,
    pollOpenAiImageTask: mocks.pollOpenAi,
    resolveProxiedMediaSource: mocks.resolveMedia,
}));
vi.mock("@/app/api/image-tasks/image-task-runner", () => ({ stableMediaUrl: vi.fn((value: string) => (value && !value.startsWith("data:") ? value : "")), writeImageGenerationLog: mocks.writeLog }));
vi.mock("@/lib/auth/store", () => ({ getAuthSettings: mocks.getSettings }));
vi.mock("@/lib/server/generation-charge-service", () => ({ refundGenerationCharge: mocks.refund }));
vi.mock("@/lib/server/creative-runtime-service", () => ({ registerGenerationTaskAssetsForUser: mocks.register }));
vi.mock("@/lib/server/generation-task-scheduler", () => ({ scheduleGenerationTask: mocks.schedule }));
vi.mock("@/lib/server/generation-log-repository", () => ({ normalizeAssets: mocks.normalizeAssets, deleteLocalAsset: mocks.deleteAsset }));
vi.mock("@/lib/server/image-task-store", () => ({
    getImageTask: mocks.getTask,
    updateImageTask: mocks.updateTask,
    transitionImageTask: mocks.transitionTask,
}));
vi.mock("@/lib/server/maintenance-auth", () => ({ maintenanceWorkerContext: vi.fn(() => "worker-context") }));
vi.mock("@/lib/server/generation-media-authorization", () => ({ generationMediaProxyHeaders: mocks.mediaHeaders }));

import { channelInFlight, reserveChannelSlot, resetChannelConcurrency } from "./channel-concurrency";
import { resetChannelRateLimits, takeChannelRateToken } from "./channel-rate-limit";
import { GenerationSubmissionSafeFailure } from "./generation-submission-error";
import { emptyAdvancedConfig } from "@/lib/channel-protocol-registry";
import { createImageTaskUpstreamStep, markImageTaskFailed, persistImageTaskResult, prepareImageTaskAutomaticRetry, queryImageTaskUpstreamStep } from "./image-task-runtime";
import type { ImageTask } from "./image-task-store";

describe("image task runtime submission safety", () => {
    let state: ImageTask;

    beforeEach(() => {
        vi.clearAllMocks();
        vi.stubEnv("VOZEB_PRO_DATABASE_PROVIDER", "file");
        resetChannelConcurrency();
        resetChannelRateLimits();
        state = imageTask();
        mocks.getTask.mockImplementation(async () => state);
        mocks.updateTask.mockImplementation(async (_id: string, patch: Partial<ImageTask>) => {
            state = { ...state, ...patch };
            return state;
        });
        mocks.transitionTask.mockImplementation(async (_task: ImageTask, allowed: string[], patch: Partial<ImageTask>) => {
            if (!allowed.includes(state.status)) return null;
            state = { ...state, ...patch };
            return state;
        });
        mocks.getSettings.mockResolvedValue({ generationPointMultipliers: { imageQuality: {} } });
        mocks.inlineResult.mockImplementation(async (dataUrl: string) => ({ dataUrl }));
        mocks.referenceDataUrl.mockImplementation(async (reference: { dataUrl: string }) => reference.dataUrl);
        mocks.normalizeAssets.mockImplementation(async (assets: Array<{ url: string; remoteUrl?: string }>) => {
            const source = assets[0];
            const name = source.url.includes("first") ? "first" : source.url.includes("second") ? "second" : `asset-${mocks.normalizeAssets.mock.calls.length}`;
            const serverUrl = `/api/generation-log-assets/${name}.png`;
            return [{ type: "image", url: serverUrl, serverUrl, remoteUrl: source.remoteUrl, mimeType: "image/png", width: 4, height: 4, bytes: 128 }];
        });
        mocks.deleteAsset.mockResolvedValue(undefined);
        mocks.register.mockResolvedValue(undefined);
        // scheduleGenerationTask 是 async；D6 5.3 在未知提交路径对其结果链了 .catch，
        // mock 必须返回 promise。
        mocks.schedule.mockResolvedValue(undefined);
    });

    it("does not resubmit after a safe request rejection", async () => {
        mocks.runCustom.mockRejectedValueOnce(new GenerationSubmissionSafeFailure("参数不受支持", 422));

        const step = await createImageTaskUpstreamStep(state, "http://internal", "https://public.example");
        expect(step).toMatchObject({ state: "failed", error: "参数不受支持" });
        expect(step).not.toHaveProperty("retryReason");
        expect(mocks.runCustom).toHaveBeenCalledTimes(1);
        expect(mocks.runGemini).not.toHaveBeenCalled();
        expect(state.config.channelId).toBe("channel-one");
        expect(state.candidateConfigs).toHaveLength(1);
        expect(state.attempts?.map(({ status }) => status)).toEqual(["failed"]);
    });

    it("switches once when a channel we overflowed to rejects the request", async () => {
        state = { ...state, config: { ...state.config, overflow: true } };
        mocks.runCustom.mockRejectedValueOnce(new GenerationSubmissionSafeFailure("不支持 response_format", 400));

        const step = await createImageTaskUpstreamStep(state, "http://internal", "https://public.example");
        expect(step).toMatchObject({ state: "failed", status: "overflow_rejected", retryReason: "upstream_failed" });
        await expect(prepareImageTaskAutomaticRetry(state, "不支持 response_format")).resolves.toMatchObject({ config: { channelId: "channel-two" }, candidateConfigs: [], attemptNo: 1 });

        mocks.runGemini.mockRejectedValueOnce(new GenerationSubmissionSafeFailure("第二家也拒绝", 400));
        await expect(createImageTaskUpstreamStep(state, "http://internal", "https://public.example")).resolves.not.toHaveProperty("retryReason");
        await expect(prepareImageTaskAutomaticRetry(state, "第二家也拒绝")).resolves.toBeNull();
    });

    it("does not switch on a content-policy rejection from an overflow channel", async () => {
        state = { ...state, config: { ...state.config, overflow: true } };
        mocks.runCustom.mockRejectedValueOnce(new GenerationSubmissionSafeFailure("内容未通过安全审核：x", 451));

        const step = await createImageTaskUpstreamStep(state, "http://internal", "https://public.example");
        expect(step).toMatchObject({ state: "failed" });
        expect(step).not.toHaveProperty("retryReason");
    });

    it("does not switch when the overflow channel was the last candidate", async () => {
        state = { ...state, config: { ...state.config, overflow: true }, candidateConfigs: [] };
        mocks.runCustom.mockRejectedValueOnce(new GenerationSubmissionSafeFailure("参数不受支持", 422));

        await expect(createImageTaskUpstreamStep(state, "http://internal", "https://public.example")).resolves.not.toHaveProperty("retryReason");
    });

    it("shares the single retry budget when an upstream error is followed by an overflow rejection", async () => {
        const third = { baseUrl: "https://three.example", apiKey: "three", apiFormat: "openai" as const, model: "image-three", channelId: "channel-three" };
        state = { ...state, candidateConfigs: [{ ...state.candidateConfigs![0], overflow: true }, third] };
        mocks.runCustom.mockRejectedValueOnce(new mocks.UpstreamTerminalError("HTTP 504"));
        await createImageTaskUpstreamStep(state, "http://internal", "https://public.example");
        await prepareImageTaskAutomaticRetry(state, "HTTP 504");
        state = { ...state, candidateConfigs: [third] };

        mocks.runGemini.mockRejectedValueOnce(new GenerationSubmissionSafeFailure("溢出渠道拒绝", 400));
        await createImageTaskUpstreamStep(state, "http://internal", "https://public.example");
        await expect(prepareImageTaskAutomaticRetry(state, "溢出渠道拒绝")).resolves.toBeNull();
    });

    it("prepares exactly one new attempt after an explicit upstream generation failure", async () => {
        mocks.runCustom.mockRejectedValueOnce(new mocks.UpstreamTerminalError("上游生成失败"));

        const step = await createImageTaskUpstreamStep(state, "http://internal", "https://public.example");
        expect(step).toMatchObject({ state: "failed", error: "上游生成失败", retryReason: "upstream_failed" });

        await expect(prepareImageTaskAutomaticRetry(state, "上游生成失败")).resolves.toMatchObject({ config: { channelId: "channel-two" }, candidateConfigs: [], attemptNo: 1 });
        expect(state.attempts).toEqual([expect.objectContaining({ attemptNo: 1, status: "failed", error: "上游生成失败" })]);
        expect(state.upstream).toBeUndefined();

        mocks.runGemini.mockResolvedValueOnce({ dataUrl: "", pending: { id: "upstream-two", mediaBaseUrl: "https://two.example", pollBaseUrl: "https://two.example" } });
        await expect(createImageTaskUpstreamStep(state, "http://internal", "https://public.example")).resolves.toMatchObject({ state: "pending", upstream: { id: "upstream-two" } });
        expect(mocks.runGemini.mock.calls[0]?.[0]).toMatchObject({ attemptNo: 2, config: { channelId: "channel-two" } });
        expect(state.attempts).toEqual([expect.objectContaining({ attemptNo: 1, status: "failed" }), expect.objectContaining({ attemptNo: 2, status: "running" })]);

        await expect(prepareImageTaskAutomaticRetry(state, "再次失败")).resolves.toBeNull();
    });

    it.each(["local-edit", "ai-outpainting"] as const)("retries standalone %s on the selected model, not the next model in the pool", async (practiceImageTool) => {
        state = { ...state, source: "practice", executionProfile: "open-source-practice", practiceImageTool };
        mocks.runCustom.mockRejectedValueOnce(new mocks.UpstreamTerminalError("上游生成失败"));
        await createImageTaskUpstreamStep(state, "http://internal", "https://public.example");
        await expect(prepareImageTaskAutomaticRetry(state, "上游生成失败")).resolves.toMatchObject({ config: { channelId: "channel-one", model: "image-one" }, candidateConfigs: [] });
    });

    describe("channel concurrency limits", () => {
        beforeEach(() => {
            vi.stubEnv("VOZEB_PRO_DATABASE_PROVIDER", "file");
            resetChannelConcurrency();
            state.config = { ...state.config, capabilityProfile: { concurrencyLimit: 1 } };
            state.candidateConfigs = (state.candidateConfigs || []).map((config) => ({ ...config, capabilityProfile: { concurrencyLimit: 1 } }));
        });
        afterEach(() => vi.unstubAllEnvs());

        it("moves to the next channel when the first one is full, keyed by the upstream model", async () => {
            await reserveChannelSlot("image", "channel-one", "image-one", "someone-else", 1);
            mocks.runGemini.mockResolvedValueOnce({ dataUrl: "", pending: { id: "upstream-two", mediaBaseUrl: "https://two.example", pollBaseUrl: "https://two.example" } });

            await expect(createImageTaskUpstreamStep(state, "http://internal", "https://public.example")).resolves.toMatchObject({ state: "pending", upstream: { id: "upstream-two" } });
            expect(mocks.runCustom).not.toHaveBeenCalled();
            expect(state.config.channelId).toBe("channel-two");
            expect(state.attempts).toEqual([expect.objectContaining({ attemptNo: 1, channelId: "channel-two", status: "running", reservationId: "image:image-one#1" })]);
            expect(channelInFlight("image", "channel-two", "image-two")).toBe(1);
        });

        it("diverts to the next channel when the first one has spent this second's request budget", async () => {
            state.config = { ...state.config, capabilityProfile: { concurrencyLimit: 1, requestsPerMinute: 60, burstLimit: 1 } };
            await takeChannelRateToken("image", "channel-one", "image-one", { requestsPerMinute: 60, burst: 1 });
            mocks.runGemini.mockResolvedValueOnce({ dataUrl: "", pending: { id: "upstream-two", mediaBaseUrl: "https://two.example", pollBaseUrl: "https://two.example" } });

            await expect(createImageTaskUpstreamStep(state, "http://internal", "https://public.example")).resolves.toMatchObject({ state: "pending", upstream: { id: "upstream-two" } });
            expect(mocks.runCustom).not.toHaveBeenCalled();
            expect(state.config.channelId).toBe("channel-two");
            expect(channelInFlight("image", "channel-one", "image-one")).toBe(0);
        });

        it("waits for the next token instead of failing when every channel is momentarily rate limited", async () => {
            const limit = { concurrencyLimit: 5, requestsPerMinute: 120, burstLimit: 1 };
            state.config = { ...state.config, capabilityProfile: limit };
            state.candidateConfigs = (state.candidateConfigs || []).map((config) => ({ ...config, capabilityProfile: limit }));
            await takeChannelRateToken("image", "channel-one", "image-one", { requestsPerMinute: 120, burst: 1 });
            await takeChannelRateToken("image", "channel-two", "image-two", { requestsPerMinute: 120, burst: 1 });
            mocks.runCustom.mockResolvedValueOnce({ dataUrl: "", pending: { id: "upstream-one", mediaBaseUrl: "https://one.example", pollBaseUrl: "https://one.example" } });

            const startedAt = Date.now();
            await expect(createImageTaskUpstreamStep(state, "http://internal", "https://public.example")).resolves.toMatchObject({ state: "pending" });
            expect(Date.now() - startedAt).toBeGreaterThanOrEqual(150);
            expect(Date.now() - startedAt).toBeLessThan(2_000);
        });

        it("does not cap in-flight tasks when the model has no concurrency limit configured", async () => {
            state.config = { ...state.config, capabilityProfile: {} };
            for (let index = 0; index < 60; index += 1) await reserveChannelSlot("image", "channel-one", "image-one", `other-${index}`, 1000);
            mocks.runCustom.mockResolvedValueOnce({ dataUrl: "", pending: { id: "upstream-one", mediaBaseUrl: "https://one.example", pollBaseUrl: "https://one.example" } });

            await expect(createImageTaskUpstreamStep(state, "http://internal", "https://public.example")).resolves.toMatchObject({ state: "pending", upstream: { id: "upstream-one" } });
            expect(state.config.channelId).toBe("channel-one");
        });

        it("fails as model unavailable after the short wait when every channel stays full", async () => {
            await reserveChannelSlot("image", "channel-one", "image-one", "other-1", 1);
            await reserveChannelSlot("image", "channel-two", "image-two", "other-2", 1);

            const startedAt = Date.now();
            const step = await createImageTaskUpstreamStep(state, "http://internal", "https://public.example");
            expect(Date.now() - startedAt).toBeGreaterThanOrEqual(1_700);
            expect(step).toMatchObject({ state: "failed", status: "channel_saturated", error: "当前模型暂时不可用，请切换模型后重试" });
            expect(step).not.toHaveProperty("retryReason");
            expect(mocks.runCustom).not.toHaveBeenCalled();
            expect(mocks.runGemini).not.toHaveBeenCalled();
            expect(state.attempts || []).toHaveLength(0);
        });

        it("releases the slot as soon as the attempt fails", async () => {
            mocks.runCustom.mockRejectedValueOnce(new GenerationSubmissionSafeFailure("参数不受支持", 422));

            await createImageTaskUpstreamStep(state, "http://internal", "https://public.example");
            expect(channelInFlight("image", "channel-one", "image-one")).toBe(0);
        });
    });

    it("keeps the submitting phase unavailable until the configured image deadline", async () => {
        vi.spyOn(Date, "now").mockReturnValue(10_000);
        state.config = { ...state.config, capabilityProfile: { timeoutMs: 150_000 } };
        state.candidateConfigs = [];
        mocks.runCustom.mockResolvedValueOnce({ dataUrl: "", pending: { id: "upstream-one", mediaBaseUrl: "https://one.example", pollBaseUrl: "https://one.example" } });

        await createImageTaskUpstreamStep(state, "http://internal", "https://public.example");

        expect(mocks.schedule).toHaveBeenNthCalledWith(1, "image", "image-one", expect.objectContaining({ executionPhase: "submitting", submittedAt: 10_000, nextPollAt: 160_000 }));
    });

    it("routes Yumeng image tasks through the declarative async runtime", async () => {
        state.config = { ...state.config, advancedConfig: { ...state.config.advancedConfig!, protocol: "yumeng", createPath: "/kyyReactApiServer/v2/model-center/tasks", queryPath: "/kyyReactApiServer/v2/model-center/tasks/:task_id" } };
        state.candidateConfigs = [];
        mocks.runCustom.mockResolvedValueOnce({ dataUrl: "", pending: { id: "yumeng-task", mediaBaseUrl: "https://zcbservice.aizfw.cn/kyyReactApiServer", pollBaseUrl: "https://zcbservice.aizfw.cn/kyyReactApiServer" } });

        await expect(createImageTaskUpstreamStep(state, "http://internal", "https://public.example")).resolves.toMatchObject({ state: "pending", upstream: { id: "yumeng-task" } });
        expect(mocks.runCustom).toHaveBeenCalledOnce();
        expect(mocks.runOpenAi).not.toHaveBeenCalled();
        expect(mocks.runGemini).not.toHaveBeenCalled();
    });

    it("keeps declarative media resolution separate from system-proxy polling", async () => {
        state.config = { ...state.config, baseUrl: "/api/ai/system/channel-one", advancedConfig: { ...emptyAdvancedConfig(), protocol: "custom", queryPath: "/jobs/:task_id" } };
        state.upstream = {
            id: "upstream-one",
            mediaBaseUrl: "https://provider.example/v1/images",
            pollBaseUrl: "http://internal/api/ai/system/channel-one/images",
        };
        mocks.pollCustom.mockResolvedValueOnce({ dataUrl: "", pending: state.upstream });

        await expect(queryImageTaskUpstreamStep(state, "http://internal")).resolves.toMatchObject({ state: "pending" });
        expect(mocks.pollCustom).toHaveBeenCalledWith(state, "upstream-one", "https://provider.example/v1/images", "http://internal/api/ai/system/channel-one/images", "worker-context", true);
    });

    it("fails an unknown submission outcome for one automatic retry without switching candidates inline", async () => {
        mocks.runCustom.mockRejectedValueOnce(new Error("socket closed"));

        await expect(createImageTaskUpstreamStep(state, "http://internal", "https://public.example")).resolves.toEqual({
            state: "failed",
            error: "socket closed",
            status: "submission_failed_without_upstream_id",
            retryReason: "upstream_failed",
        });
        expect(mocks.runGemini).not.toHaveBeenCalled();
        expect(state.config.channelId).toBe("channel-one");
        expect(state.candidateConfigs).toHaveLength(1);
        expect(state.attempts?.map(({ status }) => status)).toEqual(["running"]);
    });

    it("keeps an OpenAI id-only response for manual review without trying another channel", async () => {
        state.config = { ...state.config, advancedConfig: { ...emptyAdvancedConfig(), protocol: "openai" } };
        mocks.runOpenAi.mockResolvedValueOnce({
            dataUrl: "",
            needsReview: {
                upstream: { id: "upstream-one", mediaBaseUrl: "http://internal", pollBaseUrl: "http://internal" },
                reason: "OpenAI 图片接口未返回图片，且渠道没有声明异步查询路径",
            },
            pointsCost: 1,
            billingReceiptId: "school:batch-a",
        });

        await expect(createImageTaskUpstreamStep(state, "http://internal", "https://public.example")).resolves.toMatchObject({ state: "needs_review", status: "query_contract_missing" });
        expect(mocks.runGemini).not.toHaveBeenCalled();
        expect(state.upstream?.id).toBe("upstream-one");
        expect(state.billing).toMatchObject({ billingReceiptId: "school:batch-a", refunded: false });
        expect(mocks.schedule).toHaveBeenLastCalledWith(
            "image",
            "image-one",
            expect.objectContaining({
                executionPhase: "needs_review",
                upstreamTaskId: "upstream-one",
                channelId: "channel-one",
                nextPollAt: undefined,
                resultPayload: { reviewReason: "OpenAI 图片接口未返回图片，且渠道没有声明异步查询路径" },
            }),
        );
        expect(mocks.refund).not.toHaveBeenCalled();
    });

    it("does not refund when success wins the failure transition race", async () => {
        state = { ...imageTask(), status: "running", billing: { pointsCost: 2, billingReceiptId: "receipt-race", refunded: false } };
        mocks.transitionTask.mockImplementationOnce(async () => {
            state = { ...state, status: "success" };
            return null;
        });

        await expect(markImageTaskFailed(state, "late failure")).resolves.toMatchObject({ status: "success" });
        expect(mocks.refund).not.toHaveBeenCalled();
        expect(mocks.writeLog).not.toHaveBeenCalled();
    });

    it("commits the image error state before refunding", async () => {
        state = { ...imageTask(), status: "running", billing: { pointsCost: 2, billingReceiptId: "receipt-failed", refunded: false } };
        mocks.refund.mockImplementationOnce(async () => {
            expect(state.status).toBe("error");
            return undefined;
        });
        mocks.writeLog.mockResolvedValueOnce(undefined);

        await expect(markImageTaskFailed(state, "provider failed")).resolves.toMatchObject({ status: "error", billing: { refunded: true } });
        expect(mocks.refund).toHaveBeenCalledOnce();
    });

    it("commits image success before writing the generation log", async () => {
        state = { ...imageTask(), status: "running", result: { dataUrl: "data:image/png;base64,c2FmZQ==" } };
        mocks.writeLog.mockImplementationOnce(async () => {
            expect(state.status).toBe("success");
            return undefined;
        });

        await expect(persistImageTaskResult(state, "http://internal", "inline://image-task-result")).resolves.toMatchObject({ status: "success" });
        expect(mocks.writeLog).toHaveBeenCalledOnce();
    });

    it("fails a corrupt synchronous image result before publishing it as ready", async () => {
        state = imageTask();
        state.config = { ...state.config, advancedConfig: { ...emptyAdvancedConfig(), protocol: "openai" } };
        state.candidateConfigs = [];
        mocks.runOpenAi.mockResolvedValueOnce({ dataUrl: "data:image/png;base64,broken", pointsCost: 1, billingReceiptId: "school:batch-a" });
        mocks.normalizeAssets.mockRejectedValueOnce(new Error("pngload_buffer: libspng read error"));

        const step = await createImageTaskUpstreamStep(state, "http://internal", "https://public.example");
        expect(step).toMatchObject({ state: "failed", error: expect.stringContaining("pngload_buffer") });
        expect(mocks.schedule).not.toHaveBeenCalledWith("image", "image-one", expect.objectContaining({ executionPhase: "result_ready" }));
        expect(state.result).toBeUndefined();
    });

    it("stores only stable media references before scheduling a synchronous result", async () => {
        state.config = { ...state.config, advancedConfig: { ...emptyAdvancedConfig(), protocol: "openai" } };
        state.candidateConfigs = [];
        mocks.runOpenAi.mockResolvedValueOnce({ dataUrl: "data:image/png;base64,c2FmZQ==", pointsCost: 1, billingReceiptId: "receipt-one" });

        const step = await createImageTaskUpstreamStep(state, "http://internal", "https://public.example");

        expect(step).toMatchObject({ state: "result_ready", resultUrl: expect.stringContaining("/api/generation-log-assets/") });
        expect(JSON.stringify(state.result)).not.toContain("data:image");
        expect(state.result?.dataUrl).toMatch(/^\/api\/generation-log-assets\//);
        expect(mocks.schedule).toHaveBeenLastCalledWith("image", "image-one", expect.objectContaining({ executionPhase: "result_ready", resultPayload: { url: state.result?.dataUrl }, lastUpstreamStatus: "completed" }));
    });

    it("resumes a prepared result without creating the upstream task again", async () => {
        const serverUrl = "/api/generation-log-assets/prepared.png";
        state = { ...imageTask(), status: "running", result: { dataUrl: serverUrl, serverUrl, results: [{ dataUrl: serverUrl, serverUrl }] } };

        await expect(createImageTaskUpstreamStep(state, "http://internal", "https://public.example")).resolves.toMatchObject({ state: "result_ready", resultUrl: serverUrl });

        expect(mocks.runCustom).not.toHaveBeenCalled();
        expect(mocks.runOpenAi).not.toHaveBeenCalled();
        expect(mocks.runGemini).not.toHaveBeenCalled();
        expect(mocks.schedule).toHaveBeenLastCalledWith("image", "image-one", expect.objectContaining({ executionPhase: "result_ready", resultPayload: { url: serverUrl } }));
    });

    it("removes a newly prepared asset when cancellation wins the persistence race", async () => {
        state.config = { ...state.config, advancedConfig: { ...emptyAdvancedConfig(), protocol: "openai" } };
        state.candidateConfigs = [];
        mocks.runOpenAi.mockResolvedValueOnce({ dataUrl: "data:image/png;base64,c2FmZQ==", pointsCost: 1, billingReceiptId: "receipt-one" });
        mocks.normalizeAssets.mockImplementationOnce(async () => {
            state = { ...state, status: "cancelled" };
            const serverUrl = "/api/generation-log-assets/cancelled.png";
            return [{ type: "image", url: serverUrl, serverUrl }];
        });

        await expect(createImageTaskUpstreamStep(state, "http://internal", "https://public.example")).resolves.toMatchObject({ state: "failed", status: "cancelled" });

        expect(mocks.deleteAsset).toHaveBeenCalledWith("/api/generation-log-assets/cancelled.png");
        expect(state.result).toBeUndefined();
    });

    it("downloads system-proxied image results with task-bound media authorization", async () => {
        state.config = { ...state.config, baseUrl: "/api/ai/system/channel-one", advancedConfig: { ...emptyAdvancedConfig(), protocol: "openai" } };
        state.candidateConfigs = [];
        const remoteUrl = "https://provider.example/media/result.png";
        const proxyUrl = `/api/ai/system/channel-one/_media?url=${encodeURIComponent(remoteUrl)}`;
        mocks.resolveMedia.mockReturnValueOnce({ remoteUrl, proxyUrl });
        mocks.runOpenAi.mockResolvedValueOnce({ dataUrl: proxyUrl, remoteUrl });
        mocks.inlineResult.mockResolvedValueOnce({ dataUrl: "data:image/png;base64,c2FmZQ==", remoteUrl });
        mocks.writeLog.mockResolvedValueOnce({ asset: { url: "/api/generation-log-assets/asset-one", remoteUrl } });

        const step = await createImageTaskUpstreamStep(state, "http://internal", "https://public.example");
        if (step.state !== "result_ready") throw new Error("image result was not ready");
        await expect(persistImageTaskResult(state, "http://internal", step.resultUrl)).resolves.toMatchObject({ status: "success" });

        expect(mocks.mediaHeaders).toHaveBeenCalledWith({ userId: "user-one", taskType: "image", taskId: "image-one", channelId: "channel-one", upstreamModel: "image-one", url: remoteUrl });
        expect(mocks.inlineResult).toHaveBeenCalledWith(proxyUrl, "http://internal", "worker-context", remoteUrl, { "x-media-auth": "signed" });
        expect(mocks.directResult).not.toHaveBeenCalled();
    });

    it("persists and registers every image returned by one upstream task", async () => {
        state.config = { ...state.config, advancedConfig: { ...emptyAdvancedConfig(), protocol: "openai" } };
        state.candidateConfigs = [];
        mocks.runOpenAi.mockResolvedValueOnce({
            dataUrl: "https://provider.example/first.png",
            remoteUrl: "https://provider.example/first.png",
            results: [
                { dataUrl: "https://provider.example/first.png", remoteUrl: "https://provider.example/first.png" },
                { dataUrl: "https://provider.example/second.png", remoteUrl: "https://provider.example/second.png" },
            ],
        });
        mocks.directResult.mockImplementation((url?: string) => (url ? { dataUrl: url, remoteUrl: url } : null));
        mocks.normalizeAssets.mockImplementationOnce(async (assets: Array<{ url: string; remoteUrl?: string }>) =>
            assets.map((asset) => ({
                type: "image",
                url: asset.url.includes("first") ? "/api/generation-log-assets/first.png" : "/api/generation-log-assets/second.png",
                serverUrl: asset.url.includes("first") ? "/api/generation-log-assets/first.png" : "/api/generation-log-assets/second.png",
                remoteUrl: asset.remoteUrl,
                mimeType: "image/png",
                width: 4,
                height: 4,
                bytes: 128,
            })),
        );
        mocks.writeLog.mockResolvedValueOnce({
            assets: [
                { type: "image", url: "/api/generation-log-assets/first.png", serverUrl: "/api/generation-log-assets/first.png" },
                { type: "image", url: "/api/generation-log-assets/second.png", serverUrl: "/api/generation-log-assets/second.png" },
            ],
        });

        const step = await createImageTaskUpstreamStep(state, "http://internal", "https://public.example");
        if (step.state !== "result_ready") throw new Error("image result was not ready");
        await persistImageTaskResult(state, "http://internal", step.resultUrl);

        expect(state.result?.results?.map((item) => item.serverUrl)).toEqual(["/api/generation-log-assets/first.png", "/api/generation-log-assets/second.png"]);
        expect(mocks.register).toHaveBeenCalledWith(
            "user-one",
            expect.objectContaining({
                assets: expect.arrayContaining([expect.objectContaining({ type: "image", url: "/api/generation-log-assets/first.png" }), expect.objectContaining({ type: "image", url: "/api/generation-log-assets/second.png" })]),
            }),
        );
    });

    it("fails and refunds a charged transparent task when the provider returns an opaque image", async () => {
        const opaque = await sharp({ create: { width: 4, height: 4, channels: 3, background: "#ef4444" } })
            .png()
            .toBuffer();
        state = {
            ...imageTask(),
            status: "running",
            config: { ...imageTask().config, outputBackground: "transparent" },
            billing: { pointsCost: 3, billingReceiptId: "receipt-transparent", refunded: false },
            result: { dataUrl: `data:image/png;base64,${opaque.toString("base64")}` },
        };
        mocks.writeLog.mockResolvedValue(undefined);

        await expect(persistImageTaskResult(state, "http://internal", "inline://image-task-result")).resolves.toMatchObject({ status: "error", billing: { refunded: true } });
        expect(mocks.refund).toHaveBeenCalledWith(expect.objectContaining({ userId: "user-one", receiptId: "receipt-transparent", usageKind: "image" }));
        expect(mocks.register).not.toHaveBeenCalled();
    });

    it("rejects a layer task when upstream returns only a composed image", async () => {
        const opaque = await sharp({ create: { width: 4, height: 4, channels: 3, background: "#ef4444" } })
            .png()
            .toBuffer();
        state = {
            ...imageTask(),
            status: "running",
            kind: "edit",
            config: { ...imageTask().config, outputMode: "layers" },
            billing: { pointsCost: 3, billingReceiptId: "receipt-layer", refunded: false },
            references: [{ dataUrl: dataUrl(opaque) }],
            result: { dataUrl: dataUrl(opaque) },
        };

        await expect(persistImageTaskResult(state, "http://internal", "inline://image-task-result")).resolves.toMatchObject({
            status: "error",
            error: expect.stringContaining("上游未返回完整分层"),
            billing: { refunded: true },
        });
        expect(mocks.writeLog).toHaveBeenCalledWith(expect.any(Object), "failed", "", expect.any(Number), expect.stringContaining("上游未返回完整分层"));
        expect(mocks.register).not.toHaveBeenCalled();
    });

    it("accepts one upstream layer task containing transparent elements and a clean background", async () => {
        const { source, foreground, background } = await exactLayerFixture();
        state = {
            ...imageTask(),
            status: "running",
            kind: "edit",
            config: { ...imageTask().config, outputMode: "layers" },
            references: [{ dataUrl: source }],
            result: { dataUrl: foreground, results: [{ dataUrl: foreground }, { dataUrl: background }] },
        };
        mocks.writeLog.mockResolvedValueOnce({
            assets: [
                { type: "image", url: "/api/generation-log-assets/foreground.png", serverUrl: "/api/generation-log-assets/foreground.png" },
                { type: "image", url: "/api/generation-log-assets/background.png", serverUrl: "/api/generation-log-assets/background.png" },
            ],
        });

        await expect(persistImageTaskResult(state, "http://internal", "inline://image-task-result")).resolves.toMatchObject({ status: "success", result: { results: expect.any(Array) } });
        expect(state.result?.results).toHaveLength(2);
        expect(mocks.writeLog).toHaveBeenCalledOnce();
        expect(mocks.register).toHaveBeenCalledOnce();
    });

    it("rejects duplicate images in a layer task instead of dropping them", async () => {
        const { source, foreground, background } = await exactLayerFixture();
        state = {
            ...imageTask(),
            status: "running",
            kind: "edit",
            config: { ...imageTask().config, outputMode: "layers" },
            billing: { pointsCost: 3, billingReceiptId: "receipt-duplicate-layer", refunded: false },
            references: [{ dataUrl: source }],
            result: { dataUrl: foreground, results: [{ dataUrl: foreground }, { dataUrl: foreground }, { dataUrl: background }] },
        };

        await expect(persistImageTaskResult(state, "http://internal", "inline://image-task-result")).resolves.toMatchObject({
            status: "error",
            error: expect.stringContaining("重复像素"),
            billing: { refunded: true },
        });
        expect(mocks.register).not.toHaveBeenCalled();
    });
});

function dataUrl(bytes: Buffer) {
    return `data:image/png;base64,${bytes.toString("base64")}`;
}

async function exactLayerFixture() {
    const foregroundBytes = await sharp({ create: { width: 4, height: 4, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
        .composite([
            {
                input: await sharp({ create: { width: 2, height: 2, channels: 4, background: "#ef4444" } })
                    .png()
                    .toBuffer(),
                left: 1,
                top: 1,
            },
        ])
        .png()
        .toBuffer();
    const backgroundBytes = await sharp({ create: { width: 4, height: 4, channels: 3, background: "#dbeafe" } })
        .png()
        .toBuffer();
    const sourceBytes = await sharp(backgroundBytes)
        .composite([
            {
                input: await sharp({ create: { width: 2, height: 2, channels: 4, background: "#ef4444" } })
                    .png()
                    .toBuffer(),
                left: 1,
                top: 1,
            },
        ])
        .png()
        .toBuffer();
    return { source: dataUrl(sourceBytes), foreground: dataUrl(foregroundBytes), background: dataUrl(backgroundBytes) };
}

function imageTask(): ImageTask {
    const second = { baseUrl: "https://two.example", apiKey: "two", apiFormat: "gemini" as const, model: "image-two", channelId: "channel-two" };
    return {
        id: "image-one",
        userId: "user-one",
        username: "user",
        displayName: "User",
        kind: "generation",
        source: "image-workbench",
        status: "pending",
        createdAt: 1,
        updatedAt: 1,
        config: {
            baseUrl: "https://one.example",
            apiKey: "one",
            apiFormat: "openai",
            model: "image-one",
            channelId: "channel-one",
            advancedConfig: { ...emptyAdvancedConfig(), protocol: "custom", createPath: "/images", requestTemplate: "{}", resultField: "url" },
        },
        candidateConfigs: [second],
        prompt: "test",
        references: [],
    };
}
