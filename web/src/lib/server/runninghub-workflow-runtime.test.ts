import { describe, expect, it, vi } from "vitest";

import type { AuthSettings, RunningHubWorkflowConfig } from "@/lib/auth/store";

import {
    attachPracticeWorkflowToChannel,
    buildRunningHubWorkflowPayload,
    channelModelBoundForPractice,
    generationBusinessCode,
    listPracticeCanvasPoolModels,
    practiceCanvasPoolCapabilityProfile,
    recordWorkflowTaskContext,
    resolvePracticeCanvasPoolCandidates,
    resolvePracticeGenerationCandidates,
    resolvePracticeWorkflowCandidates,
    workflowConfigForTask,
    workflowTaskContextForChannel,
    workflowTimeoutMs,
} from "./runninghub-workflow-runtime";
import { runningHubWorkflowConfigFingerprint } from "./runninghub-workflow-domain";
import { demoRunningHubWorkflowCatalog } from "./runninghub-demo-workflow-catalog";

const config: RunningHubWorkflowConfig = {
    workflowKey: "practice-image",
    workflowName: "练习图片",
    businessCode: "storyboard-image",
    capability: "image",
    providerType: "runninghub",
    channelId: "rh-practice",
    workflowId: "workflow-image",
    version: 3,
    enabled: true,
    createPath: "/openapi/v2/task/create",
    queryPath: "/openapi/v2/task/status/:task_id",
    taskIdField: "data.taskId",
    statusField: "data.status",
    resultField: "data.output",
    requestTemplate: '{"workflowId":"{{workflowId}}","nodeInfoList":"{{nodeInfoList}}","extra":"kept"}',
    inputSchema: [
        { key: "prompt", label: "提示词", type: "textarea", required: true },
        { key: "steps", label: "步数", type: "number", required: true },
        { key: "draft", label: "草稿", type: "boolean", required: true },
        { key: "referenceImage", label: "参考图", type: "image", required: false },
    ],
    nodeMappings: [
        { paramKey: "prompt", nodeId: "87", fieldName: "text", valueType: "STRING", source: "INPUT", inputKey: "prompt" },
        { paramKey: "steps", nodeId: "88", fieldName: "value", valueType: "NUMBER", source: "INPUT", inputKey: "steps" },
        { paramKey: "draft", nodeId: "89", fieldName: "enabled", valueType: "BOOLEAN", source: "INPUT", inputKey: "draft" },
        { paramKey: "referenceImage", nodeId: "90", fieldName: "image", valueType: "STRING", source: "INPUT", inputKey: "referenceImage" },
    ],
    outputMappings: [{ key: "image", label: "图片", nodeId: "90", assetType: "IMAGE", required: true, primary: true }],
    runOptions: { priority: "low", seed: 7 },
    timeoutSeconds: 11,
};

describe("RunningHub workflow runtime", () => {
    it("builds a server-owned workflow payload from typed inputs and references", () => {
        expect(
            buildRunningHubWorkflowPayload({
                config,
                businessInput: { prompt: "  一只猫  ", steps: 12, draft: false },
                references: [{ type: "image", url: "https://cdn.example/reference.png" }],
            }),
        ).toEqual({
            workflowId: "workflow-image",
            nodeInfoList: [
                { nodeId: "87", fieldName: "text", fieldValue: "一只猫" },
                { nodeId: "88", fieldName: "value", fieldValue: 12 },
                { nodeId: "89", fieldName: "enabled", fieldValue: false },
                { nodeId: "90", fieldName: "image", fieldValue: "https://cdn.example/reference.png" },
            ],
            extra: "kept",
            runOptions: { priority: "low", seed: 7 },
        });
    });

    it("rejects missing required input and mappings that reference unknown keys", () => {
        expect(() => buildRunningHubWorkflowPayload({ config, businessInput: { steps: 12, draft: true }, references: [] })).toThrow("提示词");
        expect(() =>
            buildRunningHubWorkflowPayload({
                config: { ...config, nodeMappings: [{ ...config.nodeMappings[0], inputKey: "missing" }] },
                businessInput: { prompt: "x", steps: 1, draft: true },
                references: [],
            }),
        ).toThrow("配置错误");
    });

    it("records the immutable workflow version and upstream id separately from business input", () => {
        expect(recordWorkflowTaskContext(config)).toMatchObject({ workflowKey: "practice-image", workflowVersion: 3, upstreamWorkflowId: "workflow-image", businessCode: "storyboard-image", workflowConfigFingerprint: expect.any(String) });
    });

    it("attaches only the enabled server-side workflow selected by a trusted practice context", () => {
        const channel = {
            channelId: "rh-practice",
            logicalModel: "practice-image",
            baseUrl: "/api/ai/system/rh-practice",
            advancedConfig: {
                protocol: "runninghub" as const,
                createPath: "/legacy",
                queryPath: "/legacy",
                requestTemplate: "{}",
                resultField: "data.result",
                statusField: "data.status",
                textModel: "",
                imageModel: "",
                videoModel: "",
                durationRange: "",
                referenceRule: "",
                supportsReferenceImage: false,
                supportsReferenceVideo: false,
                supportsReferenceAudio: false,
            },
        };
        const attached = attachPracticeWorkflowToChannel(
            channel,
            {
                systemChannels: [
                    {
                        id: "rh-practice",
                        name: "练习",
                        baseUrl: "https://runninghub.example",
                        apiKey: "",
                        apiFormat: "openai",
                        models: ["image"],
                        enabled: true,
                        purpose: "open-source-practice",
                        advancedConfig: { ...channel.advancedConfig, workflowConfigs: { [config.workflowKey]: config } },
                    },
                ],
            },
            { executionProfile: "open-source-practice", businessCode: config.businessCode, workflowKey: config.workflowKey, workflowVersion: config.version },
        );
        expect(attached.advancedConfig).toMatchObject({ createPath: config.createPath, queryPath: config.queryPath, requestTemplate: config.requestTemplate, workflowConfigs: { [config.workflowKey]: config } });
    });

    it("selects an enabled practice workflow when the trusted context omits a client workflow key", () => {
        const channel = { channelId: "rh-practice", advancedConfig: { workflowConfigs: { [config.workflowKey]: config } } } as unknown as Parameters<typeof attachPracticeWorkflowToChannel>[0];
        const attached = attachPracticeWorkflowToChannel(
            channel,
            {
                systemChannels: [
                    {
                        id: "rh-practice",
                        name: "练习",
                        baseUrl: "https://runninghub.example",
                        apiKey: "",
                        apiFormat: "openai",
                        models: [],
                        enabled: true,
                        purpose: "open-source-practice",
                        advancedConfig: {
                            protocol: "runninghub",
                            workflowConfigs: { [config.workflowKey]: config },
                            textModel: "",
                            imageModel: "",
                            videoModel: "",
                            createPath: "",
                            queryPath: "",
                            requestTemplate: "",
                            resultField: "",
                            statusField: "",
                            durationRange: "",
                            referenceRule: "",
                            supportsReferenceImage: false,
                            supportsReferenceVideo: false,
                            supportsReferenceAudio: false,
                        },
                    },
                ],
            },
            { executionProfile: "open-source-practice", businessCode: "storyboard-image" },
        );
        expect(attached.advancedConfig?.workflowConfigs?.[config.workflowKey]).toMatchObject({ version: 3, enabled: true });
    });

    it("allows enabled workflows without using test evidence as a runtime gate", () => {
        const discovered = { ...config, workflowJsonFingerprint: "json-1" };
        const channel = { channelId: "rh-practice", advancedConfig: { workflowConfigs: { [discovered.workflowKey]: discovered } } } as unknown as Parameters<typeof attachPracticeWorkflowToChannel>[0];
        const settings = {
            practiceWorkflowModels: {},
            systemChannels: [
                {
                    id: "rh-practice",
                    name: "练习",
                    baseUrl: "https://runninghub.example",
                    apiKey: "",
                    apiFormat: "openai",
                    models: [],
                    enabled: true,
                    purpose: "open-source-practice",
                    advancedConfig: {
                        ...channel.advancedConfig,
                        protocol: "runninghub",
                        textModel: "",
                        imageModel: "",
                        videoModel: "",
                        createPath: "",
                        queryPath: "",
                        requestTemplate: "",
                        resultField: "",
                        statusField: "",
                        durationRange: "",
                        referenceRule: "",
                        supportsReferenceImage: false,
                        supportsReferenceVideo: false,
                        supportsReferenceAudio: false,
                    },
                },
            ],
        };
        expect(attachPracticeWorkflowToChannel(channel, settings as never, { executionProfile: "open-source-practice", businessCode: config.businessCode }).advancedConfig?.createPath).toBe(config.createPath);
        const tested = { ...discovered, lastTestResult: "success" as const, lastTestConfigFingerprint: runningHubWorkflowConfigFingerprint(discovered) };
        const testedChannel = { ...channel, advancedConfig: { ...channel.advancedConfig, workflowConfigs: { [tested.workflowKey]: tested } } } as Parameters<typeof attachPracticeWorkflowToChannel>[0];
        expect(
            attachPracticeWorkflowToChannel(
                testedChannel,
                { ...settings, systemChannels: [{ ...settings.systemChannels[0], advancedConfig: { ...settings.systemChannels[0].advancedConfig, workflowConfigs: { [tested.workflowKey]: tested } } }] } as never,
                { executionProfile: "open-source-practice", businessCode: config.businessCode },
            ).advancedConfig?.workflowConfigs,
        ).toBeTruthy();
    });

    it("does not resolve a production or stopped workflow from task metadata", () => {
        expect(
            workflowConfigForTask({
                executionProfile: "production",
                workflowKey: config.workflowKey,
                workflowVersion: config.version,
                businessCode: config.businessCode,
                config: { advancedConfig: { workflowConfigs: { [config.workflowKey]: config } } } as never,
            }),
        ).toBeUndefined();
        expect(
            workflowConfigForTask({
                executionProfile: "open-source-practice",
                workflowKey: config.workflowKey,
                workflowVersion: config.version,
                businessCode: config.businessCode,
                config: { advancedConfig: { workflowConfigs: { [config.workflowKey]: { ...config, enabled: false } } } } as never,
            }),
        ).toBeUndefined();
    });

    it("rejects a persisted workflow identity when its configuration fingerprint changed", () => {
        const changed = { ...config, requestTemplate: '{"changed":true}', lastTestResult: "success" as const, lastTestConfigFingerprint: runningHubWorkflowConfigFingerprint({ ...config, requestTemplate: '{"changed":true}' }) };
        const channel = { channelId: "rh-practice", logicalModel: "practice-image", advancedConfig: { workflowConfigs: { [changed.workflowKey]: changed } } };
        const settings = { practiceWorkflowModels: {}, systemChannels: [{ id: "rh-practice", advancedConfig: { ...channel.advancedConfig, protocol: "runninghub" } }] } as never;
        expect(() =>
            attachPracticeWorkflowToChannel(channel as never, settings, {
                executionProfile: "open-source-practice",
                businessCode: config.businessCode,
                workflowKey: config.workflowKey,
                workflowVersion: config.version,
                workflowConfigFingerprint: runningHubWorkflowConfigFingerprint(config),
            }),
        ).toThrow("版本不存在或已停用");
    });

    it("uses workflow timeout when scheduling a RunningHub request", () => {
        expect(workflowTimeoutMs(config, 999)).toBe(11_000);
        expect(workflowTimeoutMs({ ...config, timeoutSeconds: undefined }, 999)).toBe(999);
    });

    it("uses the practice script business code for drama text and tolerates no channels", () => {
        expect(generationBusinessCode("drama", "text")).toBe("script");
        expect(workflowTaskContextForChannel(undefined, "script")).toEqual({});
    });

    it("resolves the persisted workflow version instead of silently switching to the latest version", () => {
        const previous = { ...config, workflowKey: "practice-image-v1", version: 1, lastTestResult: "success" as const, lastTestConfigFingerprint: runningHubWorkflowConfigFingerprint({ ...config, workflowKey: "practice-image-v1", version: 1 }) };
        const latest = {
            ...config,
            workflowKey: "practice-image-v2",
            version: 2,
            workflowId: "workflow-image-v2",
            lastTestResult: "success" as const,
            lastTestConfigFingerprint: runningHubWorkflowConfigFingerprint({ ...config, workflowKey: "practice-image-v2", version: 2, workflowId: "workflow-image-v2" }),
        };
        const channel = { advancedConfig: { workflowConfigs: { [previous.workflowKey]: previous, [latest.workflowKey]: latest } } };

        expect(
            workflowTaskContextForChannel(channel as never, config.businessCode, {
                workflowKey: previous.workflowKey,
                workflowVersion: previous.version,
                workflowConfigFingerprint: runningHubWorkflowConfigFingerprint(previous),
            }),
        ).toMatchObject({ workflowKey: previous.workflowKey, workflowVersion: 1, upstreamWorkflowId: previous.workflowId });
    });
});

describe("RunningHub Demo workflow routing", () => {
    const DEMO_CHANNEL_ID = "rh-demo";
    const emptyAdvanced = {
        textModel: "",
        imageModel: "",
        videoModel: "",
        createPath: "",
        queryPath: "",
        requestTemplate: "",
        resultField: "",
        statusField: "",
        durationRange: "",
        referenceRule: "",
        supportsReferenceImage: false,
        supportsReferenceVideo: false,
        supportsReferenceAudio: false,
    };
    function demoSettings(overrides: (workflow: RunningHubWorkflowConfig) => Partial<RunningHubWorkflowConfig> = () => ({})) {
        const workflowConfigs = Object.fromEntries(demoRunningHubWorkflowCatalog().map((workflow) => [workflow.workflowKey, { ...workflow, channelId: DEMO_CHANNEL_ID, enabled: true, ...overrides(workflow) }]));
        return {
            logicalModels: [],
            systemChannels: [
                {
                    id: DEMO_CHANNEL_ID,
                    name: "Demo",
                    baseUrl: "https://runninghub.example",
                    apiKey: "",
                    apiFormat: "openai" as const,
                    models: [],
                    enabled: true,
                    purpose: "open-source-practice" as const,
                    advancedConfig: { ...emptyAdvanced, protocol: "runninghub" as const, workflowConfigs },
                },
            ],
        };
    }

    it("routes each of the seven Demo workflows by exact workflowCode without any model binding", () => {
        const settings = demoSettings();
        const catalog = demoRunningHubWorkflowCatalog();
        expect(catalog.map((workflow) => workflow.workflowCode).sort()).toEqual(["character_main_view", "character_multi_view", "prop_main_view", "scene_main_view", "storyboard_dialogue_audio", "storyboard_shot", "storyboard_shot_video"]);
        for (const workflow of catalog) {
            const [candidate, ...rest] = resolvePracticeWorkflowCandidates(settings, workflow.capability, workflow.businessCode, workflow.workflowCode);
            expect(rest).toHaveLength(0);
            expect(candidate).toMatchObject({ logicalModelId: workflow.workflowKey, upstreamModel: workflow.workflowKey, channelId: DEMO_CHANNEL_ID });
            const context = { executionProfile: "open-source-practice", businessCode: workflow.businessCode, workflowCode: workflow.workflowCode };
            const attached = attachPracticeWorkflowToChannel({ channelId: DEMO_CHANNEL_ID } as { channelId?: string; advancedConfig?: import("@/lib/auth/store").SystemChannelAdvancedConfig }, settings, context);
            expect(attached.advancedConfig?.workflowConfigs?.[workflow.workflowKey]).toMatchObject({ workflowCode: workflow.workflowCode, workflowId: workflow.workflowId });
            expect(workflowTaskContextForChannel(attached, workflow.businessCode, { workflowCode: workflow.workflowCode })).toMatchObject({
                workflowKey: workflow.workflowKey,
                workflowCode: workflow.workflowCode,
                upstreamWorkflowId: workflow.workflowId,
                businessCode: workflow.businessCode,
                taskOrigin: "user",
            });
        }
    });

    it("declares reference capabilities from each Demo workflow's input schema so task routes accept uploads", () => {
        const settings = demoSettings();
        const expected: Record<string, { supportsReferenceImage: boolean; supportsReferenceVideo: boolean; supportsReferenceAudio: boolean }> = {
            prop_main_view: { supportsReferenceImage: true, supportsReferenceVideo: false, supportsReferenceAudio: false },
            storyboard_shot: { supportsReferenceImage: true, supportsReferenceVideo: false, supportsReferenceAudio: false },
            storyboard_shot_video: { supportsReferenceImage: true, supportsReferenceVideo: false, supportsReferenceAudio: true },
            storyboard_dialogue_audio: { supportsReferenceImage: false, supportsReferenceVideo: false, supportsReferenceAudio: true },
            scene_main_view: { supportsReferenceImage: false, supportsReferenceVideo: false, supportsReferenceAudio: false },
        };
        for (const workflow of demoRunningHubWorkflowCatalog()) {
            const support = expected[workflow.workflowCode || ""];
            if (!support) continue;
            const [candidate] = resolvePracticeWorkflowCandidates(settings, workflow.capability, workflow.businessCode, workflow.workflowCode);
            expect(candidate.capabilityProfile).toMatchObject(support);
            const attached = attachPracticeWorkflowToChannel({ channelId: DEMO_CHANNEL_ID } as { channelId?: string; advancedConfig?: import("@/lib/auth/store").SystemChannelAdvancedConfig }, settings, {
                executionProfile: "open-source-practice",
                businessCode: workflow.businessCode,
                workflowCode: workflow.workflowCode,
            });
            expect(attached.advancedConfig).toMatchObject(support);
        }
    });

    it("never substitutes another image workflow for a missing or disabled workflowCode", () => {
        const settings = demoSettings();
        expect(resolvePracticeWorkflowCandidates(settings, "image", "storyboard-image", "unknown_workflow")).toEqual([]);
        const disabledProp = demoSettings((workflow) => (workflow.workflowCode === "prop_main_view" ? { enabled: false } : {}));
        expect(resolvePracticeWorkflowCandidates(disabledProp, "image", "storyboard-image", "prop_main_view")).toEqual([]);
        expect(resolvePracticeGenerationCandidates(disabledProp, "image", "any-logical-model", { executionProfile: "open-source-practice", businessCode: "storyboard-image", workflowCode: "prop_main_view" })).toEqual([]);
        expect(() => attachPracticeWorkflowToChannel({ channelId: DEMO_CHANNEL_ID } as never, disabledProp, { executionProfile: "open-source-practice", businessCode: "storyboard-image", workflowCode: "prop_main_view" })).toThrow("版本不存在或已停用");
    });

    it("falls back to the Demo storyboard workflows when a project practice context omits workflowCode", () => {
        const settings = demoSettings();
        expect(resolvePracticeWorkflowCandidates(settings, "image", "canvas")[0]).toMatchObject({ logicalModelId: "runninghub-demo-storyboard_shot" });
        expect(resolvePracticeWorkflowCandidates(settings, "image", "storyboard-image")[0]).toMatchObject({ logicalModelId: "runninghub-demo-storyboard_shot" });
        expect(resolvePracticeWorkflowCandidates(settings, "video", "storyboard-video")[0]).toMatchObject({ logicalModelId: "runninghub-demo-storyboard_shot_video" });
        expect(resolvePracticeWorkflowCandidates(settings, "audio", "dubbing")[0]).toMatchObject({ logicalModelId: "runninghub-demo-storyboard_dialogue_audio" });
        expect(resolvePracticeWorkflowCandidates(settings, "text", "script")).toEqual([]);
    });

    it("keeps practice script text on the normal practice logical model route and production on logical routing", () => {
        const base = demoSettings();
        const settings = {
            ...base,
            systemChannels: [...base.systemChannels, { id: "text-practice", name: "文本", baseUrl: "https://text.example", apiKey: "k", apiFormat: "openai" as const, models: ["gpt"], enabled: true, purpose: "open-source-practice" as const }],
            logicalModels: [{ id: "practice-script", name: "剧本", capability: "text" as const, enabled: true, bindings: [{ id: "b", channelId: "text-practice", upstreamModel: "gpt", enabled: true, priority: 1 }] }],
        } as never as Parameters<typeof resolvePracticeGenerationCandidates>[0];
        expect(resolvePracticeGenerationCandidates(settings, "text", "practice-script", { executionProfile: "open-source-practice", businessCode: "script" })[0]).toMatchObject({ logicalModelId: "practice-script", channelId: "text-practice" });
        expect(resolvePracticeGenerationCandidates(settings, "image", "runninghub-demo-storyboard_shot", { executionProfile: "production" })).toEqual([]);
    });
});

describe("practice canvas model pool", () => {
    function poolChannel(overrides: Partial<{ id: string; enabled: boolean; purpose: "production" | "open-source-practice" | "shared"; baseUrl: string; hasApiKey: boolean; models: string[]; capability: "image" | "video" | "text" }>) {
        const models = overrides.models || ["agnes-image-2.1-flash"];
        const capability = overrides.capability || "image";
        return {
            id: overrides.id || "practice-image",
            name: overrides.id || "practice-image",
            baseUrl: overrides.baseUrl ?? "https://practice.example",
            apiKey: "",
            hasApiKey: overrides.hasApiKey ?? true,
            apiFormat: "openai" as const,
            models,
            enabled: overrides.enabled ?? true,
            purpose: overrides.purpose || "open-source-practice",
            advancedConfig: { modelCapabilities: Object.fromEntries(models.map((model) => [model.toLowerCase(), capability])) },
        } as never as import("@/lib/auth/store").SystemModelChannel;
    }

    it("picks a random order from the practice pool for a virtual model and ignores production channels", () => {
        const channels = [
            poolChannel({ id: "practice-a" }),
            poolChannel({ id: "practice-b", models: ["agnes-image-2.0"] }),
            poolChannel({ id: "production", purpose: "production" }),
            poolChannel({ id: "video", models: ["agnes-video-v2.0"], capability: "video" }),
            poolChannel({ id: "offline", enabled: false }),
            poolChannel({ id: "unready", hasApiKey: false, baseUrl: "" }),
        ];
        const settings = { logicalModels: practicePoolLogicalModels(channels), systemChannels: channels };
        const candidates = resolvePracticeGenerationCandidates(settings, "image", "gamaimage", { executionProfile: "open-source-practice" });
        expect(candidates.map((candidate) => candidate.channelId).sort()).toEqual(["practice-a", "practice-b"]);
        expect(resolvePracticeGenerationCandidates(settings, "video", "gamaimage", { executionProfile: "open-source-practice" })).toEqual([]);
        expect(resolvePracticeGenerationCandidates(settings, "image", "gamaimage", { executionProfile: "production" })).toEqual([]);
    });

    it("admits all four reference-guided models, requiring an explicit size template for outpainting", () => {
        const models = ["MiniMax-H3-Image", "MiniMax-H3-Image-Highspeed", "qwen-image-2.1-pro", "qwen-image-2.1-turbo"];
        const channels = models.map((model) => {
            const channel = poolChannel({ id: model.toLowerCase(), models: [model] });
            const minimax = model.startsWith("MiniMax");
            return {
                ...channel,
                advancedConfig: {
                    ...channel.advancedConfig,
                    protocol: "custom",
                    supportsReferenceImage: true,
                    resultField: minimax ? "data[0].url" : "output.choices[0].message.content[0].image",
                    createPath: minimax ? "/images/generations" : "/api/v1/services/aigc/multimodal-generation/generation",
                    editPath: minimax ? "/v1/images/edits" : "",
                    ...(minimax ? { editRequestTemplate: '{"images":"{{image_objects}}"}' } : { requestTemplate: '{"input":{"messages":[{"role":"user","content":"{{image_content}}"}]}}' }),
                },
            } as typeof channel;
        });
        const unrelated = { ...channels[0], id: "unrelated", advancedConfig: { ...channels[0].advancedConfig!, editRequestTemplate: '{"image":"{{image}}"}' } };
        const settings = { logicalModels: practicePoolLogicalModels([...channels, unrelated]), systemChannels: [...channels, unrelated] };
        const candidates = (practiceImageTool: "local-edit" | "ai-outpainting", scope = settings) => resolvePracticeGenerationCandidates(scope, "image", "gamaimage", { executionProfile: "open-source-practice", practiceImageTool });
        expect(
            candidates("local-edit")
                .map((item) => item.upstreamModel)
                .sort(),
        ).toEqual([...models].sort());
        expect(candidates("local-edit").map((item) => item.channelId)).not.toContain("unrelated");
        expect(candidates("ai-outpainting")).toEqual([]);
        const sized = channels.map((channel) => {
            const advanced = channel.advancedConfig!;
            return { ...channel, advancedConfig: { ...advanced, editRequestTemplate: JSON.stringify({ ...JSON.parse(advanced.editRequestTemplate || advanced.requestTemplate || "{}"), size: "{{size_star}}" }) } };
        });
        const outpaintingScope = { ...settings, systemChannels: [...sized, unrelated] };
        expect(
            candidates("ai-outpainting", outpaintingScope)
                .map((item) => item.upstreamModel)
                .sort(),
        ).toEqual([...models].sort());

        const disabled = candidates("local-edit")[0].logicalModelId;
        const configured = { ...outpaintingScope, practiceModelPool: { pools: { image: { [disabled]: false } } } };
        expect(candidates("local-edit", configured).map((item) => item.logicalModelId)).not.toContain(disabled);
        expect(candidates("ai-outpainting", configured).map((item) => item.logicalModelId)).not.toContain(disabled);
    });

    it("filters standalone practice pool candidates by operation and never borrows a workflow channel", () => {
        const channel = (id: string, protocol: string, supportsReferenceImage: boolean, createPath = "/images/generations", editPath = "") => {
            const value = poolChannel({ id, models: [id] });
            return { ...value, advancedConfig: { ...value.advancedConfig, protocol, supportsReferenceImage, createPath, editPath } } as typeof value;
        };
        const channels = [
            channel("text-to-image", "openai", false),
            channel("reference-edit", "openai", true),
            channel("mask-a", "openai", true, "/images/edits", "/images/edits"),
            channel("mask-b", "openai", true, "/images/edits", "/images/edits"),
            channel("storyboard", "runninghub", true),
        ];
        const settings = { logicalModels: practicePoolLogicalModels(channels), systemChannels: channels };
        const ids = (practiceImageTool: "reverse-prompt-trial" | "multi-angle" | "expression-reference" | "local-edit" | "ai-outpainting") =>
            resolvePracticeGenerationCandidates(settings, "image", "gamaimage", { executionProfile: "open-source-practice", practiceImageTool }).map((candidate) => candidate.channelId);
        expect(ids("reverse-prompt-trial").sort()).toEqual(["reference-edit", "text-to-image"]);
        expect(ids("multi-angle").sort()).toEqual(["mask-a", "mask-b", "reference-edit"]);
        expect(ids("expression-reference").sort()).toEqual(["mask-a", "mask-b", "reference-edit"]);
        expect(ids("local-edit").sort()).toEqual(["mask-a", "mask-b"]);
        expect(ids("ai-outpainting").sort()).toEqual(["mask-a", "mask-b"]);
        const random = vi.spyOn(Math, "random");
        try {
            random.mockReturnValue(0);
            const left = ids("ai-outpainting");
            random.mockReturnValue(0.999);
            expect(ids("ai-outpainting")).toEqual([...left].reverse());
        } finally {
            random.mockRestore();
        }
    });

    it("passes the bound logical ID, not the provider model name, for standalone tools", () => {
        const image = poolChannel({ id: "practice-image", models: ["gpt-image-1"] });
        image.advancedConfig = { ...image.advancedConfig!, supportsReferenceImage: true };
        const [model] = practicePoolLogicalModels([image]);
        const settings = { logicalModels: [{ ...model, id: "school-image-edit" }], systemChannels: [image] };
        expect(resolvePracticeGenerationCandidates(settings, "image", "gamaimage", { executionProfile: "open-source-practice", practiceImageTool: "expression-reference" })).toMatchObject([
            { logicalModelId: "school-image-edit", upstreamModel: "gpt-image-1", channelId: "practice-image" },
        ]);
    });
    it("only uses enabled image-capable bindings in the vision pool, without text fallback", () => {
        const channels = ["picture-reader", "plain-text", "disabled-vision"].map((id) => poolChannel({ id, models: [id], capability: "text" }));
        const logicalModels = practicePoolLogicalModels(channels).map((model) => ({
            ...model,
            capability: "text" as const,
            bindings: model.bindings.map((binding) => ({ ...binding, capabilityProfile: { supportsImageInput: model.id !== "plain-text" } })),
        }));
        const settings = { logicalModels, systemChannels: channels, practiceModelPool: { pools: { vision: { "disabled-vision": false } } } };
        const context = { executionProfile: "open-source-practice", practiceImageTool: "reverse-prompt" } as const;
        expect(resolvePracticeGenerationCandidates(settings, "text", "gamatext", context).map((candidate) => candidate.channelId)).toEqual(["picture-reader"]);
        expect(resolvePracticeCanvasPoolCandidates(settings, "text", "", true).map((candidate) => candidate.channelId)).toEqual(["picture-reader"]);
        expect(resolvePracticeGenerationCandidates({ ...settings, systemChannels: channels.slice(1) }, "text", "gamatext", context)).toEqual([]);
    });

    it("routes an authorized explicit model only to the matching practice channels and fails closed otherwise", () => {
        const channels = [poolChannel({ id: "practice-a" }), poolChannel({ id: "practice-b", models: ["agnes-image-2.0"] }), poolChannel({ id: "production", purpose: "production", models: ["agnes-image-2.0"] })];
        const settings = { logicalModels: practicePoolLogicalModels(channels), systemChannels: channels };
        const selected = resolvePracticeGenerationCandidates(settings, "image", "agnes-image-2.0", { executionProfile: "open-source-practice", practiceModelTest: true });
        expect(selected.map((candidate) => candidate.channelId)).toEqual(["practice-b"]);
        expect(resolvePracticeGenerationCandidates(settings, "image", "missing-model", { executionProfile: "open-source-practice", practiceModelTest: true })).toEqual([]);
        expect(resolvePracticeGenerationCandidates(settings, "image", "agnes-image-2.0", { executionProfile: "open-source-practice" })).toEqual([]);
    });

    it("lists practice pool models in channel order without duplicates", () => {
        const channels = [poolChannel({ id: "first", models: ["agnes-image-2.1-flash", "agnes-image-2.0"] }), poolChannel({ id: "second", models: ["Agnes-Image-2.0", "agnes-image-2.1-flash"] })];
        const settings = { logicalModels: practicePoolLogicalModels(channels), systemChannels: channels };
        expect(listPracticeCanvasPoolModels(settings, "image")).toEqual([
            { id: "agnes-image-2.1-flash", name: "agnes-image-2.1-flash" },
            { id: "agnes-image-2.0", name: "agnes-image-2.0" },
        ]);
        expect(resolvePracticeCanvasPoolCandidates(settings, "image")).toHaveLength(4);
    });

    it("returns model and random-pool video resolution capabilities for practice canvas", () => {
        const models = ["MiniMax-H3", "MiniMax-H3-Highspeed", "Unspecified-Video"];
        const channel = poolChannel({ id: "minimax-video", capability: "video", models });
        const settings = {
            systemChannels: [channel],
            logicalModels: models.map((model) => ({
                id: model,
                name: model,
                capability: "video" as const,
                enabled: true,
                bindings: [
                    {
                        id: `minimax-video:${model}`,
                        channelId: "minimax-video",
                        upstreamModel: model,
                        enabled: true,
                        priority: 1,
                        ...(model === "Unspecified-Video" ? {} : { capabilityProfile: { resolutions: model === "MiniMax-H3" ? ["768", "2K"] : ["480", "768"] } }),
                    },
                ],
            })),
        } as never as Parameters<typeof resolvePracticeCanvasPoolCandidates>[0];

        expect(listPracticeCanvasPoolModels(settings, "video")).toEqual([
            { id: "MiniMax-H3", name: "MiniMax-H3", capabilityProfile: expect.objectContaining({ resolutions: ["768", "2K"] }) },
            { id: "MiniMax-H3-Highspeed", name: "MiniMax-H3-Highspeed", capabilityProfile: expect.objectContaining({ resolutions: ["480", "768"] }) },
            { id: "Unspecified-Video", name: "Unspecified-Video" },
        ]);
        expect(practiceCanvasPoolCapabilityProfile(settings, "video")).toMatchObject({ resolutions: ["768"] });
    });
    it("keeps a canvas image request on the practice pool even when it carries the canvas business code", () => {
        const channels = [
            poolChannel({ id: "openai", purpose: "shared", models: ["gpt-image-1"] }),
            { id: "runninghub", name: "RunningHub", baseUrl: "https://rh.example", apiKey: "k", apiFormat: "openai" as const, models: [], enabled: true, purpose: "open-source-practice" as const, advancedConfig: { protocol: "runninghub" } },
        ];
        const settings = { logicalModels: practicePoolLogicalModels(channels), systemChannels: channels };
        const candidates = resolvePracticeGenerationCandidates(settings as never, "image", "gamaimage", { executionProfile: "open-source-practice", businessCode: "canvas" });
        expect(candidates.map((candidate) => candidate.channelId)).toEqual(["openai"]);
        expect(generationBusinessCode("canvas", "image", "gamaimage")).toBeUndefined();
        expect(generationBusinessCode("canvas", "image", "image-workflow")).toBe("canvas");
        expect(generationBusinessCode("drama", "image")).toBe("storyboard-image");
    });

    it("limits fixed random pools to auto when declared candidate resolutions do not overlap", () => {
        const models = ["MiniMax-H3", "MiniMax-H3-Pro"];
        const channel = poolChannel({ id: "minimax-video", capability: "video", models });
        const settings = {
            systemChannels: [channel],
            logicalModels: models.map((model) => ({
                id: model,
                name: model,
                capability: "video" as const,
                enabled: true,
                bindings: [
                    {
                        id: `minimax-video:${model}`,
                        channelId: "minimax-video",
                        upstreamModel: model,
                        enabled: true,
                        priority: 1,
                        capabilityProfile: { resolutions: model === "MiniMax-H3" ? ["768", "2K"] : ["480"] },
                    },
                ],
            })),
        } as never as Parameters<typeof resolvePracticeCanvasPoolCandidates>[0];

        expect(practiceCanvasPoolCapabilityProfile(settings, "video")).toEqual({ resolutions: ["auto"] });
    });

    it("keeps a disabled logical model and a closed binding out of the practice pool", () => {
        const channels = [poolChannel({ id: "openai", capability: "video", models: ["agnes-video-2.5", "agnes-video-2.5-flash", "agnes-video-v2.0"] })];
        const bound = (upstreamModel: string, enabled: boolean) => ({ id: upstreamModel, channelId: "openai", upstreamModel, enabled, priority: 1 });
        const settings = {
            logicalModels: [
                { id: "agnes-video-2.5", name: "agnes-video-2.5", capability: "video" as const, enabled: true, bindings: [bound("agnes-video-2.5", true)] },
                { id: "agnes-video-2.5-flash", name: "agnes-video-2.5-flash", capability: "video" as const, enabled: true, bindings: [bound("agnes-video-2.5-flash", false)] },
                { id: "agnes-video-v2.0", name: "agnes-video-v2.0", capability: "video" as const, enabled: false, bindings: [bound("agnes-video-v2.0", true)] },
            ],
            systemChannels: channels,
        };
        expect(resolvePracticeGenerationCandidates(settings, "video", "gamavideo", { executionProfile: "open-source-practice" }).map((candidate) => candidate.upstreamModel)).toEqual(["agnes-video-2.5"]);
        expect(listPracticeCanvasPoolModels(settings, "video")).toEqual([{ id: "agnes-video-2.5", name: "agnes-video-2.5" }]);
        expect(channelModelBoundForPractice(settings.logicalModels, "openai", "Models/Agnes-Video-2.5")).toBe(true);
        expect(channelModelBoundForPractice(settings.logicalModels, "openai", "agnes-video-v2.0")).toBe(false);
    });

    it("uses saved per-model reference-image capabilities for all MiniMax practice pool candidates", () => {
        const models = ["MiniMax-H3", "MiniMax-H3-Highspeed", "MiniMax-H3-Lite", "MiniMax-H3-Max"];
        const channel = poolChannel({ id: "minimax-video", capability: "video", models });
        const settings = {
            systemChannels: [channel],
            logicalModels: models.map((model) => ({
                id: model,
                name: model,
                capability: "video" as const,
                enabled: true,
                bindings: [
                    {
                        id: `minimax-video:${model}`,
                        channelId: "minimax-video",
                        upstreamModel: model,
                        enabled: true,
                        priority: 1,
                        capabilityProfile: { supportsReferenceImage: true },
                    },
                ],
            })),
        } as never as Parameters<typeof resolvePracticeCanvasPoolCandidates>[0];

        for (const model of models) {
            expect(resolvePracticeCanvasPoolCandidates(settings, "video", model)).toMatchObject([{ upstreamModel: model, capabilityProfile: { supportsReferenceImage: true } }]);
        }
    });
});

/** 练习池夹具：给每个渠道的每个模型配一个启用的逻辑模型和绑定，否则新规则会把候选全部排除。 */
function practicePoolLogicalModels(channels: Array<{ id: string; models: string[] }>) {
    return channels.flatMap((channel) =>
        channel.models.map((model) => ({
            id: model.toLowerCase(),
            name: model,
            capability: "image" as const,
            enabled: true,
            bindings: [{ id: `${channel.id}:${model}`, channelId: channel.id, upstreamModel: model, enabled: true, priority: 1 }],
        })),
    );
}

describe("standalone practice image tools", () => {
    const channel = (id: string, model: string, purpose: "production" | "open-source-practice", operation: { protocol: "newapi" | "custom"; editPath?: string; supportsReferenceImage?: boolean }) =>
        ({
            id,
            name: id,
            baseUrl: "https://fixture.example/v1",
            apiKey: "fixture",
            apiFormat: "openai",
            enabled: purpose === "production",
            practiceEnabled: purpose === "open-source-practice",
            purpose,
            models: [model],
            advancedConfig: operation,
        }) as AuthSettings["systemChannels"][number];
    const settings = {
        systemChannels: [
            channel("vision-practice", "vision-model", "open-source-practice", { protocol: "newapi" }),
            channel("vision-production", "vision-model", "production", { protocol: "newapi" }),
            channel("mask-practice", "gpt-image-2", "open-source-practice", { protocol: "newapi", editPath: "/images/edits", supportsReferenceImage: true }),
            channel("reference-only", "gpt-image-2", "open-source-practice", { protocol: "custom", editPath: "/images/edits", supportsReferenceImage: true }),
            channel("overflow-practice", "other-image", "open-source-practice", { protocol: "newapi", editPath: "/images/edits", supportsReferenceImage: true }),
        ],
        logicalModels: [
            {
                id: "practice-vision",
                name: "Vision",
                capability: "text",
                enabled: true,
                bindings: ["vision-practice", "vision-production"].map((channelId) => ({ id: channelId, channelId, upstreamModel: "vision-model", enabled: true, priority: 1, capabilityProfile: { supportsImageInput: true } })),
            },
            { id: "practice-edit", name: "Edit", capability: "image", enabled: true, bindings: ["mask-practice", "reference-only"].map((channelId) => ({ id: channelId, channelId, upstreamModel: "gpt-image-2", enabled: true, priority: 1 })) },
            { id: "other-edit", name: "Other", capability: "image", enabled: true, bindings: [{ id: "other", channelId: "overflow-practice", upstreamModel: "other-image", enabled: true, priority: 1 }] },
        ],
        practiceDefaultModels: { visionModel: "practice-vision", imageModel: "practice-edit", textModel: "", videoModel: "", audioModel: "" },
    } satisfies Pick<AuthSettings, "logicalModels" | "systemChannels" | "practiceDefaultModels">;

    it("prefers the enabled exercise vision binding over a plain text candidate", () => {
        const plain = { ...settings.logicalModels[0], id: "plain", bindings: [{ id: "plain", channelId: "plain", upstreamModel: "plain-text", enabled: true, priority: 1 }] };
        const configured = { ...settings, logicalModels: [...settings.logicalModels, plain], systemChannels: [...settings.systemChannels, channel("plain", "plain-text", "open-source-practice", { protocol: "newapi" })] };
        const candidates = resolvePracticeCanvasPoolCandidates(configured, "text", "", true);
        expect(candidates.map((item) => item.channelId)).toEqual(["vision-practice"]);
        expect(candidates[0]?.capabilityProfile?.supportsImageInput).toBe(true);
        const excluded = { ...configured, practiceModelPool: { pools: { vision: { "vision-model": false }, text: { "vision-model": false } } } };
        expect(resolvePracticeCanvasPoolCandidates(excluded, "text", "", true).map((item) => item.channelId)).toEqual(["plain"]);
    });

    it("uses the practice vision pool without touching production traffic", () => {
        const context = { executionProfile: "open-source-practice", practiceImageTool: "reverse-prompt" } as const;
        expect(resolvePracticeGenerationCandidates(settings, "text", "gamatext", context).map((item) => item.channelId)).toEqual(["vision-practice"]);
        expect(resolvePracticeGenerationCandidates(settings, "text", "vision-model", context)).toEqual([]);
        expect(resolvePracticeGenerationCandidates(settings, "text", "practice-vision", undefined).map((item) => item.channelId)).toEqual(["vision-production"]);
    });

    it("honors the practice pool selection and does not use a reference-only binding for masked edits", () => {
        const context = { executionProfile: "open-source-practice", practiceImageTool: "local-edit" } as const;
        const scoped = { ...settings, practiceModelPool: { pools: { image: { "other-image": false } } } };
        expect(resolvePracticeGenerationCandidates(scoped, "image", "gamaimage", context).map((item) => item.channelId)).toEqual(["mask-practice"]);
        expect(resolvePracticeGenerationCandidates(scoped, "image", "other-edit", context)).toEqual([]);
        const customOnly = { ...scoped, systemChannels: scoped.systemChannels.filter((item) => item.id !== "mask-practice") };
        expect(resolvePracticeGenerationCandidates(customOnly, "image", "gamaimage", context)).toEqual([]);
        expect(resolvePracticeGenerationCandidates(customOnly, "image", "gamaimage", { ...context, practiceImageTool: "expression-reference" }).map((item) => item.channelId)).toEqual(["reference-only"]);
    });
});
