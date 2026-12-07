import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    consumeUserPoints: vi.fn(),
    fetchInternalApi: vi.fn(),
    getCurrentUser: vi.fn(),
    mediaAccess: vi.fn(),
    refundUserPoints: vi.fn(),
    safeRecordAuditLog: vi.fn(),
    taskAccess: vi.fn(),
}));

vi.mock("@/lib/auth/session", () => ({ getCurrentUser: mocks.getCurrentUser }));
// This matrix verifies the existing provider contracts after binding admission.
// Admission rejection and proof integrity have their own settings/verification tests.
vi.mock("@/lib/server/binding-verification-store", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/server/binding-verification-store")>();
    return { ...actual, hasPassedBindingVerification: vi.fn(async () => true) };
});
vi.mock("@/lib/auth/store", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/auth/store")>();
    return { ...actual, consumeUserPoints: mocks.consumeUserPoints, refundUserPoints: mocks.refundUserPoints };
});
vi.mock("@/lib/server/generation-media-access", () => ({ authorizeGenerationMediaProxyRequest: mocks.mediaAccess }));
vi.mock("@/lib/server/generation-task-authorization", () => ({ userOwnsGenerationUpstreamTask: mocks.taskAccess }));
vi.mock("@/lib/server/audit-log-store", () => ({ auditActorFromRequest: vi.fn(() => ({ id: "proxy-admin" })), safeRecordAuditLog: mocks.safeRecordAuditLog }));
vi.mock("@/lib/server/internal-origin", () => ({
    fetchInternalApi: mocks.fetchInternalApi,
    isInternalApiBaseUrl: (value: string) => value.trim().startsWith("/"),
    resolveInternalOrigin: () => INTERNAL_ORIGIN,
}));
vi.mock("@/lib/server/media-concurrency", () => ({ acquireMediaConcurrency: () => ({ release: vi.fn() }), withMediaConcurrency: (response: Response) => response }));
vi.mock("@/lib/server/proxy-dispatcher", () => ({ configureServerProxyDispatcher: vi.fn() }));

import { ImageQueryContractError, sanitizeConfigs } from "@/app/api/image-tasks/image-task-support";
import { getAuthSettings } from "@/lib/auth/store";
import { runCustomImageTask, pollCustomImageTask } from "@/app/api/image-tasks/image-task-custom";
import { runOpenAiImageTask } from "@/app/api/image-tasks/image-task-openai";
import { GET as proxyGet, HEAD as proxyHead, POST as proxyPost } from "@/app/api/ai/system/[channelId]/[...path]/route";
import { PATCH as saveAdminSettings } from "@/app/api/admin/settings/route";
import { createUpstream } from "@/app/api/video-generation-tasks/video-generation-route";
import type { LogicalModelCapability, SystemChannelAdvancedConfig, SystemChannelModelConfig, SystemChannelProtocol, SystemDefaultModels, SystemModelChannel } from "@/lib/auth/store-types";
import { channelProtocolDefinition, channelProtocolDefinitions, emptyAdvancedConfig, protocolAuthHeaders, protocolModelConfig, registeredChannelProtocolDefinitions, type ChannelProtocolDefinition } from "@/lib/channel-protocol-registry";
import type { SystemGenerationChannelConfig } from "@/lib/server/generation-channel";
import type { ImageTask } from "@/lib/server/image-task-store";
import { requestStructuredText } from "@/lib/server/text-planning-runtime";
import type { VideoTask } from "@/lib/server/video-task-store";
import { queryVideoTaskUpstream } from "@/lib/server/video-task-runtime";
import { createProtocolFixtureServer } from "../../../scripts/protocol-fixture-server.mjs";

const INTERNAL_ORIGIN = "http://internal.vozeb.test";
const MULTIPLIERS = { imageQuality: { auto: 1, high: 1 }, videoQuality: { "720": 1, "1080": 1 }, videoSeconds: { "5": 1, "8": 1 } };
const TEXT_PROTOCOLS = protocolCases("text");
const IMAGE_PROTOCOLS = protocolCases("image");
const VIDEO_PROTOCOLS = protocolCases("video");
const AUDIO_PROTOCOLS = protocolCases("audio");
const PNG_DATA_URL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEUlEQVR4nGPQq/3/H4QZYAwAWewKpRUlAtEAAAAASUVORK5CYII=";
let fixture: ReturnType<typeof createProtocolFixtureServer>;
let fixtureOrigin = "";
let dataDir = "";

describe("active protocols through persisted admin settings and the system proxy", () => {
    beforeEach(async () => {
        vi.stubEnv("VOZEB_PRO_ALLOW_PRIVATE_UPSTREAMS", "1");
        vi.stubEnv("VOZEB_PRO_PRIVATE_UPSTREAM_HOSTS", "127.0.0.1");
        vi.stubEnv("VOZEB_PRO_DATABASE_PROVIDER", "file");
        vi.stubEnv("VOZEB_PRO_ENCRYPTION_KEY", "a".repeat(64));
        dataDir = await mkdtemp(join(tmpdir(), "vozeb-pro-protocol-roundtrip-"));
        vi.stubEnv("VOZEB_PRO_DATA_DIR", dataDir);
        fixture = createProtocolFixtureServer();
        await new Promise<void>((resolve) => fixture.server.listen(0, "127.0.0.1", resolve));
        const address = fixture.server.address();
        if (!address || typeof address === "string") throw new Error("Protocol fixture did not bind a TCP port");
        fixtureOrigin = `http://127.0.0.1:${address.port}`;
        mocks.getCurrentUser.mockReset().mockResolvedValue({ id: "proxy-user", role: "admin", status: "active", adminPermissions: ["upstream.manage"], pointsBalance: 100 });
        mocks.consumeUserPoints.mockReset().mockResolvedValue({ cost: 1, remaining: 99, permanentRemaining: 99, dailyRemaining: 0, dailyExpiresAt: "", recordId: "points-record" });
        mocks.refundUserPoints.mockReset();
        mocks.mediaAccess.mockReset().mockResolvedValue(true);
        mocks.taskAccess.mockReset().mockResolvedValue(true);
        mocks.fetchInternalApi.mockReset().mockImplementation(dispatchInternalRequest);
    });

    afterEach(async () => {
        await new Promise<void>((resolve, reject) => fixture.server.close((error?: Error) => (error ? reject(error) : resolve())));
        await rm(dataDir, { recursive: true, force: true });
        vi.unstubAllEnvs();
    });

    it.each(TEXT_PROTOCOLS)("persists and routes $id structured text requests", async (definition) => {
        const model = protocolModel(definition, "text");
        const operation = protocolOperation(definition, "text", model);
        const advancedConfig = protocolAdvancedConfig(definition.id, operation, model);
        const channel = await configureProxyChannel(definition, "text", model, advancedConfig);

        const result = await requestStructuredText({
            origin: INTERNAL_ORIGIN,
            cookie: "",
            candidate: { channelId: channel.channelId, upstreamModel: model, channel: channel.savedChannel },
            messages: [{ role: "user", content: "return a protocol test plan" }],
            tool: { name: "make_plan", description: "protocol round-trip", parameters: { type: "object", properties: {} } },
            headers: {
                "idempotency-key": `text-${definition.id}`,
                "x-client-request-id": `text-${definition.id}`,
                "x-vozeb-pro-logical-model": channel.logicalModelId,
                "x-vozeb-pro-upstream-model": model,
            },
        });

        expect(result.arguments).toBe("{}");
        expectProxyRequests(channel, operation.createPath, model, false);
    });

    it.each(IMAGE_PROTOCOLS)("routes $id supported image modes through its configured upstream contract", async (definition) => {
        const model = protocolModel(definition, "image");
        const operation = protocolOperation(definition, "image", model);
        const advancedConfig = protocolAdvancedConfig(definition.id, operation, model);
        const channel = await configureProxyChannel(definition, "image", model, advancedConfig);

        const generated = await runImage(imageTask(channel, false), definition.id);
        await expectImageResult(generated);
        expectProxyRequests(channel, operation.createPath, model, false);
        if (operation.supportsReferenceImage === false) return;

        fixture.requests.splice(0);
        const edited = await runImage(imageTask(channel, true), definition.id);
        await expectImageResult(edited);
        expectProxyRequests(channel, operation.editPath || operation.createPath, model, true);
    });

    it.each(["generation", "edit", "terminal-error", "missing-output", "query-error"])("routes blue-cloud %s through fixed POST detail with the original task ID", async (scenario) => {
        const model = "gpt-image-2";
        const createPath = "/aiservice/images/tasks/submit";
        const queryPath = "/aiservice/images/tasks/detail";
        const definition = channelProtocolDefinition("custom");
        const advancedConfig = {
            ...emptyAdvancedConfig(),
            protocol: "custom" as const,
            modelConfigs: {
                [model]: {
                    capability: "image" as const,
                    apiFormat: "openai" as const,
                    protocol: "custom" as const,
                    createPath,
                    editPath: createPath,
                    queryPath,
                    queryMethod: "POST" as const,
                    queryBodyTemplate: '{"taskId":"{{taskId}}"}',
                    successCodes: ["1"],
                    taskIdField: "result.taskId",
                    statusField: "result.status",
                    resultField: "result.result.images",
                    supportsReferenceImage: true,
                    requestTemplate: '{"model":"{{model}}","prompt":"{{prompt}}"}',
                    editRequestTemplate: '{"model":"{{model}}","prompt":"{{prompt}}","imageUrls":"{{images}}"}',
                },
            },
        };
        const channel = await configureProxyChannel(definition, "image", model, advancedConfig);
        const [config] = sanitizeConfigs({ ...channel.config, model: channel.logicalModelId, quality: "high" }, await getAuthSettings());
        const task = { ...imageTask(channel, scenario === "edit"), config, ...(["terminal-error", "missing-output", "query-error"].includes(scenario) ? { prompt: `fixture ${scenario}` } : {}) };
        const submitted = await runCustomImageTask(task, INTERNAL_ORIGIN, fixtureOrigin, "", true);
        expect(submitted.pending?.id).toBeTruthy();
        const pending = submitted.pending!;
        const query = () => pollCustomImageTask(task, pending.id, pending.mediaBaseUrl, pending.pollBaseUrl, "", true);
        if (scenario === "terminal-error") {
            await expect(query()).rejects.toThrow("fixture model rejected the request");
        } else if (scenario === "missing-output" || scenario === "query-error") {
            await expect(query()).rejects.toBeInstanceOf(ImageQueryContractError);
        } else {
            await expect(query()).resolves.toMatchObject({ pending: { id: pending.id } });
            mocks.taskAccess.mockResolvedValueOnce(false);
            await expect(query()).rejects.toThrow();
            const result = await query();
            expect(result.results?.map((item) => item.remoteUrl)).toEqual([`${fixtureOrigin}/media/fixture.png?output=1`]);
            await expectImageResult(result);
        }
        expect(mocks.taskAccess).toHaveBeenCalledWith(expect.objectContaining({ channelId: channel.channelId, upstreamTaskId: pending.id, capability: "image" }));
        const apiCalls = fixture.requests.filter((item) => item.path.startsWith("/aiservice/"));
        expect(apiCalls.map((item) => [item.method, item.path])).toEqual([["POST", createPath], ["POST", queryPath], ...(["generation", "edit"].includes(scenario) ? [["POST", queryPath]] : [])]);
        expect(JSON.parse(apiCalls[0].body.toString()).imageUrls).toEqual(scenario === "edit" ? ["https://cdn.example.com/reference.png"] : undefined);
        for (const call of apiCalls.slice(1)) expect(JSON.parse(call.body.toString())).toEqual({ taskId: pending.id });
    });

    it.each(VIDEO_PROTOCOLS)("routes $id text-to-video and image-to-video creation, polling, and media", async (definition) => {
        const model = protocolModel(definition, "video");
        const operation = protocolOperation(definition, "video", model);
        if (!operation.queryPath) throw new Error(`${definition.id} video operation is missing queryPath`);
        const advancedConfig = protocolAdvancedConfig(definition.id, operation, model);
        const channel = await configureProxyChannel(definition, "video", model, advancedConfig);

        const created = await createUpstream("proxy-user", INTERNAL_ORIGIN, "", channel.config, "animate a blue logo", videoParameters(), [], MULTIPLIERS, `text-video-${definition.id}`);
        await expectVideoResult(channel, created);
        expectProxyRequests(channel, operation.createPath, model, false, operation.queryPath, created.id);

        fixture.requests.splice(0);
        const createPath = operation.imageToVideoPath || operation.createPath;
        const referenced = await createUpstream(
            "proxy-user",
            INTERNAL_ORIGIN,
            "",
            channel.config,
            "animate the reference image",
            videoParameters(),
            [{ type: "image", url: `${fixtureOrigin}/media/fixture.png` }],
            MULTIPLIERS,
            `image-video-${definition.id}`,
        );
        await expectVideoResult(channel, referenced);
        expectProxyRequests(channel, createPath, model, true, operation.queryPath, referenced.id);
    });

    it.each(AUDIO_PROTOCOLS)("persists and routes $id audio requests and returned media", async (definition) => {
        const model = protocolModel(definition, "audio");
        const operation = protocolOperation(definition, "audio", model);
        const advancedConfig = protocolAdvancedConfig(definition.id, operation, model);
        const channel = await configureProxyChannel(definition, "audio", model, advancedConfig);
        const path = (operation.createPath || "/audio/speech").replace(":model", encodeURIComponent(model));
        const response = await dispatchInternalRequest(`${INTERNAL_ORIGIN}${channel.config.baseUrl}${path}`, {
            method: "POST",
            headers: {
                "content-type": "application/json",
                "idempotency-key": `audio-${definition.id}`,
                "x-client-request-id": `audio-${definition.id}`,
                "x-vozeb-pro-logical-model": channel.logicalModelId,
            },
            body: JSON.stringify({ model, input: "protocol audio test", voice: "alloy", format: "wav" }),
        });

        expect(response.ok).toBe(true);
        if (definition.id === "tuzi-suno") {
            const submitted = (await response.json()) as { data?: string };
            const taskId = submitted.data || "";
            expect(taskId).toBeTruthy();
            const queryPath = (operation.queryPath || "").replace(":task_id", encodeURIComponent(taskId));
            const queried = await dispatchInternalRequest(`${INTERNAL_ORIGIN}${channel.config.baseUrl}${queryPath}`, { headers: { "x-vozeb-pro-logical-model": channel.logicalModelId, "x-vozeb-pro-upstream-model": model } });
            expect(queried.ok).toBe(true);
            const payload = (await queried.json()) as { data?: { status?: string; data?: Array<{ audio_url?: string }> } };
            expect(payload.data?.status).toBe("SUCCESS");
            const mediaUrl = payload.data?.data?.[0]?.audio_url || "";
            expect(mediaUrl).toContain("/media/fixture.wav");
            const media = await dispatchInternalRequest(`${INTERNAL_ORIGIN}${channel.config.baseUrl}/_media?url=${encodeURIComponent(mediaUrl)}`, {});
            expect(media.headers.get("content-type")).toBe("audio/wav");
            expect((await media.arrayBuffer()).byteLength).toBeGreaterThan(44);
            expectProxyRequests(channel, operation.createPath, model, false, operation.queryPath, taskId);
            return;
        }
        if (response.headers.get("content-type")?.includes("application/json")) {
            const payload = (await response.json()) as { data?: { audio_url?: string }; output?: { audio?: { url?: string } } };
            const mediaUrl = payload.data?.audio_url || payload.output?.audio?.url || "";
            expect(mediaUrl).toContain("/media/fixture.wav");
            const media = await dispatchInternalRequest(`${INTERNAL_ORIGIN}${channel.config.baseUrl}/_media?url=${encodeURIComponent(mediaUrl)}`, {});
            expect(media.headers.get("content-type")).toBe("audio/wav");
            expect((await media.arrayBuffer()).byteLength).toBeGreaterThan(44);
        } else {
            expect(response.headers.get("content-type")).toBe("audio/wav");
            expect((await response.arrayBuffer()).byteLength).toBeGreaterThan(44);
        }
        expectProxyRequests(channel, operation.createPath, model, false);
    });
});

function protocolCases(capability: LogicalModelCapability) {
    const strict = registeredChannelProtocolDefinitions.filter((definition) => definition.strict && definition.operations[capability]);
    const advanced = channelProtocolDefinitions.filter((definition) => definition.id !== "runninghub" && !definition.strict && definition.capabilities.includes(capability));
    return [...strict, ...advanced];
}

function protocolModel(definition: ChannelProtocolDefinition, capability: LogicalModelCapability) {
    return definition.builtInModels?.find((item) => item.capability === capability)?.id || `mock-${capability}`;
}

function protocolOperation(definition: ChannelProtocolDefinition, capability: LogicalModelCapability, model: string) {
    const registered = protocolModelConfig(definition.id, capability, model);
    if (registered) return registered;
    if (definition.id === "custom") {
        if (capability === "text") {
            return {
                capability,
                protocol: "custom",
                createPath: "/planner/run",
                requestTemplate: '{"deployment":"{{model}}","conversation":"{{messages}}"}',
                resultField: "data.plan",
            } satisfies SystemChannelModelConfig;
        }
        if (capability === "audio") {
            return {
                capability,
                protocol: "custom",
                createPath: "/custom/audio",
                requestTemplate: '{"model":"{{model}}","input":"{{input}}","voice":"{{voice}}"}',
                resultField: "data.audio_url",
            } satisfies SystemChannelModelConfig;
        }
        return {
            capability,
            protocol: "custom" as const,
            createPath: `/custom/${capability === "image" ? "images" : "videos"}`,
            ...(capability === "image" ? { editPath: "/custom/images" } : { imageToVideoPath: "/custom/videos", queryPath: "/custom/results/:task_id" }),
            requestTemplate: capability === "image" ? '{"model":"{{model}}","prompt":"{{prompt}}","images":"{{images}}"}' : '{"model":"{{model}}","prompt":"{{prompt}}","images":"{{images}}"}',
            resultField: capability === "image" ? "data.image_url" : "data.video_url",
            statusField: capability === "video" ? "data.status" : "",
            supportsReferenceImage: true,
        } satisfies SystemChannelModelConfig;
    }
    if (capability === "text") {
        return {
            capability,
            protocol: definition.id,
            createPath: definition.id === "compatible" ? "/responses" : "/chat/completions",
        } satisfies SystemChannelModelConfig;
    }
    if (capability === "audio") {
        return { capability, protocol: definition.id, createPath: "/audio/speech" } satisfies SystemChannelModelConfig;
    }
    return {
        capability,
        protocol: definition.id,
        createPath: capability === "image" ? "/images/generations" : "/videos",
        ...(capability === "image" ? { editPath: "/images/edits" } : { imageToVideoPath: "/videos", queryPath: "/videos/:task_id" }),
        requestTemplate: capability === "video" ? '{"model":"{{model}}","prompt":"{{prompt}}","images":"{{images}}"}' : "",
        resultField: capability === "video" ? "video_url" : "",
        statusField: capability === "video" ? "status" : "",
        supportsReferenceImage: true,
    } satisfies SystemChannelModelConfig;
}

function protocolAdvancedConfig(protocol: SystemChannelProtocol, operation: SystemChannelModelConfig, model: string): SystemChannelAdvancedConfig {
    const base = emptyAdvancedConfig();
    return {
        ...base,
        ...operation,
        protocol,
        modelConfigs: { [normalizeModel(model)]: operation },
    };
}

async function configureProxyChannel(definition: ChannelProtocolDefinition, capability: LogicalModelCapability, model: string, advancedConfig: SystemChannelAdvancedConfig): Promise<ProxyChannel> {
    const channelId = `proxy-${definition.id}-${capability}`;
    const logicalModelId = `${definition.id}-${capability}`;
    const upstreamBaseUrl = fixtureBaseUrl(definition.id, advancedConfig.protocol === "gemini" ? "gemini" : definition.apiFormat);
    const savedChannel = { id: channelId, name: channelId, enabled: true, purpose: "shared", baseUrl: upstreamBaseUrl, apiKey: "fixture-key", apiFormat: definition.apiFormat, models: [model], advancedConfig } satisfies SystemModelChannel;
    const logicalModels = [{ id: logicalModelId, name: logicalModelId, capability, enabled: true, bindings: [{ id: `${logicalModelId}-binding`, channelId, upstreamModel: model, enabled: true, priority: 1 }] }];
    const defaultModels: SystemDefaultModels = { textModel: "", imageModel: "", videoModel: "", audioModel: "", [`${capability}Model`]: logicalModelId };
    const response = await saveAdminSettings(
        new Request(`${INTERNAL_ORIGIN}/api/admin/settings`, {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ systemChannels: [savedChannel], logicalModels, defaultModels }),
        }),
    );
    const responseText = await response.text();
    if (!response.ok) throw new Error(`Admin channel save failed for ${definition.id}/${capability}: ${responseText}`);
    const payload = JSON.parse(responseText) as { settings: { systemChannels: Array<{ apiKey: string; hasApiKey: boolean }> } };
    expect(payload.settings.systemChannels[0]).toMatchObject({ apiKey: "", hasApiKey: true });
    const persisted = await readFile(join(dataDir, "auth.json"), "utf8");
    expect(persisted).not.toContain("fixture-key");
    expect(persisted).toContain("vozeb-pro-secret:v1:");
    return {
        channelId,
        logicalModelId,
        savedChannel,
        upstreamBaseUrl,
        expectedAuthHeaders: protocolAuthHeaders("fixture-key", advancedConfig, definition.apiFormat),
        config: {
            apiSource: "system" as const,
            baseUrl: `/api/ai/system/${encodeURIComponent(channelId)}`,
            apiKey: "system" as const,
            apiFormat: definition.apiFormat,
            model,
            logicalModel: logicalModelId,
            channelId,
            advancedConfig,
        } satisfies SystemGenerationChannelConfig,
    };
}

type ProxyChannel = {
    channelId: string;
    logicalModelId: string;
    savedChannel: SystemModelChannel;
    upstreamBaseUrl: string;
    expectedAuthHeaders: Record<string, string>;
    config: SystemGenerationChannelConfig;
};

function fixtureBaseUrl(protocol: SystemChannelProtocol, apiFormat: "openai" | "gemini") {
    if (["custom", "stable-diffusion", "yumeng", "seedance-special"].includes(protocol)) return fixtureOrigin;
    return `${fixtureOrigin}/${apiFormat === "gemini" ? "v1beta" : "v1"}`;
}

function imageTask(channel: ProxyChannel, edit: boolean): ImageTask {
    const protocol = channel.config.advancedConfig?.protocol || "auto";
    return {
        id: `${edit ? "edit" : "image"}-${protocol}`,
        userId: "proxy-user",
        username: "proxy-user",
        displayName: "Proxy User",
        kind: edit ? "edit" : "generation",
        source: "image-workbench",
        status: "running",
        createdAt: 1,
        updatedAt: 1,
        config: { ...channel.config, quality: "high" },
        candidateConfigs: [],
        prompt: "create a blue protocol test image",
        references: edit
            ? [
                  {
                      id: "reference",
                      name: "reference.png",
                      type: "image/png",
                      dataUrl: protocol === "yumeng" ? `${fixtureOrigin}/media/fixture.png` : ["sub2api", "custom", "modelbay-image-task", "tuzi-midjourney"].includes(protocol) ? "https://cdn.example.com/reference.png" : PNG_DATA_URL,
                  },
              ]
            : [],
    };
}

async function runImage(task: ImageTask, protocol: SystemChannelProtocol) {
    const declarative = protocol === "agnes" || protocol === "custom" || protocol === "stable-diffusion" || protocol === "yumeng" || protocol === "modelbay-image-task" || protocol === "tuzi-image-task" || protocol === "tuzi-midjourney";
    const submitted = declarative ? await runCustomImageTask(task, INTERNAL_ORIGIN, fixtureOrigin, "", true) : await runOpenAiImageTask(task, INTERNAL_ORIGIN, fixtureOrigin, "", true);
    return submitted.pending ? pollCustomImageTask(task, submitted.pending.id, submitted.pending.mediaBaseUrl, submitted.pending.pollBaseUrl, "", true) : submitted;
}

function videoParameters() {
    return { videoSeconds: 5, size: "16:9", vquality: "720", videoGenerateAudio: false };
}

async function expectImageResult(result: { dataUrl?: string; remoteUrl?: string }) {
    const source = result.dataUrl || result.remoteUrl || "";
    expect(source).toBeTruthy();
    if (source.startsWith("data:")) {
        expect(Buffer.from(source.slice(source.indexOf(",") + 1), "base64").byteLength).toBeGreaterThan(0);
        return;
    }
    const response = await dispatchInternalRequest(source.startsWith("/") ? `${INTERNAL_ORIGIN}${source}` : source, {});
    expect(response.ok).toBe(true);
    expect(response.headers.get("content-type")).toContain("image/");
    expect((await response.arrayBuffer()).byteLength).toBeGreaterThan(0);
}

async function expectVideoResult(channel: ProxyChannel, upstream: VideoTask["upstream"]) {
    expect(upstream?.id).toBeTruthy();
    const result = await queryVideoTaskUpstream({ config: channel.config, upstream, userId: "proxy-user" } as unknown as VideoTask, INTERNAL_ORIGIN, "");
    expect(result).toMatchObject({ state: "result_ready" });
    if (result.state !== "result_ready") throw new Error(`video fixture did not return a result: ${result.state}`);
    const proxyUrl = `${INTERNAL_ORIGIN}${channel.config.baseUrl}/_media?url=${encodeURIComponent(result.resultUrl)}`;
    const response = await dispatchInternalRequest(proxyUrl, {});
    expect(response.ok).toBe(true);
    expect(response.headers.get("content-type")).toBe("video/mp4");
    expect((await response.arrayBuffer()).byteLength).toBeGreaterThan(0);
}

function expectProxyRequests(channel: ProxyChannel, createPath: string | undefined, model: string, referenceRequired: boolean, queryPath?: string, taskId?: string) {
    if (!createPath) throw new Error("Protocol operation is missing createPath");
    const createRequests = fixture.requests.filter((request) => request.method === "POST");
    expect(createRequests).toHaveLength(1);
    const request = createRequests[0]!;
    const body = request.body.toString(request.contentType.includes("multipart/form-data") ? "latin1" : "utf8");
    expect(request.path).toBe(upstreamPath(channel.upstreamBaseUrl, createPath.replace(":model", model)));
    expect(request.body.byteLength).toBeGreaterThan(0);
    if (createPath === "/mj/submit/imagine") expect(JSON.parse(body)).toEqual({ prompt: referenceRequired ? expect.stringMatching(/^https:\/\/cdn\.example\.com\/reference\.png\s/) : expect.any(String) });
    else expect(decodeURIComponent(request.path).includes(model) || body.includes(model)).toBe(true);
    expect(request.headers["idempotency-key"]).toBeTruthy();
    expect(request.headers["x-client-request-id"]).toBeTruthy();
    Object.entries(channel.expectedAuthHeaders).forEach(([key, value]) => expect(request.headers[key.toLowerCase()]).toBe(value));
    expect(requestContainsReference(request)).toBe(referenceRequired);
    if (queryPath && taskId) {
        const matched = fixture.requests.some(
            (request) =>
                request.method === "GET" &&
                (queryPath.startsWith("/agnesapi") ? request.path === "/v1/agnesapi" || request.path === "/agnesapi" : request.path === upstreamPath(channel.upstreamBaseUrl, queryPath.replace(":model", model).replace(":task_id", taskId))),
        );
        if (!matched && channel.config.advancedConfig?.protocol === "agnes")
            console.log(
                "AGNES FIXTURE REQUESTS",
                fixture.requests.map((item) => ({ method: item.method, path: item.path, query: item.query })),
            );
        expect(matched).toBe(true);
    }
    expect(mocks.consumeUserPoints).toHaveBeenCalled();
}

function upstreamPath(baseUrl: string, path: string) {
    const base = new URL(baseUrl).pathname.replace(/\/+$/, "");
    const suffix = path.startsWith("/") ? path : `/${path}`;
    const baseVersion = base.match(/\/(v1|v1beta)$/i)?.[1];
    const normalizedSuffix = baseVersion ? suffix.replace(new RegExp(`^/${baseVersion}(?=/)`, "i"), "") : suffix;
    return `${base}${normalizedSuffix}` || "/";
}

function requestContainsReference(request: (typeof fixture.requests)[number] | undefined) {
    const body = request?.body.toString(request.contentType.includes("multipart/form-data") ? "latin1" : "utf8") || "";
    return /reference\.png|fixture\.png|iVBOR|input_reference|reference_images|image_urls|inlineData|image_url|"images"\s*:\s*\[\s*"http|"image"\s*:\s*\{/.test(body);
}

async function dispatchInternalRequest(input: string | URL | Request, init?: RequestInit) {
    const request = input instanceof Request ? input : new Request(input, init);
    const url = new URL(request.url);
    const segments = url.pathname.split("/").filter(Boolean);
    if (segments.slice(0, 3).join("/") !== "api/ai/system") return fetch(request);
    const channelId = decodeURIComponent(segments[3] || "");
    const path = segments.slice(4).map(decodeURIComponent);
    const context = { params: Promise.resolve({ channelId, path }) };
    if (request.method === "GET") return proxyGet(request, context);
    if (request.method === "HEAD") return proxyHead(request, context);
    if (request.method === "POST") return proxyPost(request, context);
    throw new Error(`Unsupported internal fixture method: ${request.method}`);
}

function normalizeModel(model: string) {
    return model
        .trim()
        .replace(/^models\//i, "")
        .toLowerCase();
}
