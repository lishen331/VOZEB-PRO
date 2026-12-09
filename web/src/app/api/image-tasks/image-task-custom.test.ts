import sharp from "sharp";
import { centeredOutpainting, outpaintingGeometry } from "@/lib/practice-outpainting";
import { prepareOutpainting } from "@/lib/server/practice-outpainting-service";
import { createServer } from "node:http";
import { once } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ fetchInternalApi: vi.fn() }));

vi.mock("@/lib/server/internal-origin", () => ({
    fetchInternalApi: mocks.fetchInternalApi,
    isInternalApiBaseUrl: (baseUrl: string) => baseUrl.startsWith("/"),
}));

import { emptyAdvancedConfig, protocolModelConfig } from "@/lib/channel-protocol-registry";
import type { ImageTask } from "@/lib/server/image-task-store";
import { readVerifiedSystemAiBusinessRequest, readVerifiedSystemAiBusinessRequestId } from "@/lib/server/system-ai-billing";
import { runCustomImageTask, pollCustomImageTask, resolveDeclarativeImageSize } from "./image-task-custom";

import { GenerationSubmissionSafeFailure, GenerationSubmissionUncertainError } from "@/lib/server/generation-submission-error";
import { ImageQueryContractError, ImageUpstreamTerminalError, sanitizeAdvancedConfig } from "./image-task-support";

describe("declarative image request size", () => {
    beforeEach(() => vi.clearAllMocks());
    it("submits Agnes image edits as JSON image arrays on the generation endpoint without quality", async () => {
        mocks.fetchInternalApi.mockResolvedValueOnce(Response.json({ data: [{ url: "https://fixture.invalid/result.png" }] }));
        const task = {
            id: "agnes-edit",
            userId: "fixture-user",
            kind: "edit",
            source: "canvas",
            prompt: "图一的脸，图二的肤质",
            upstreamPrompt: "图一的脸，图二的肤质",
            references: [{ dataUrl: "data:image/png;base64,aGVsbG8=" }, { dataUrl: "data:image/png;base64,d29ybGQ=" }],
            config: {
                baseUrl: "/api/ai/system/agnes",
                apiKey: "system",
                model: "agnes-image-2.5-flash",
                apiFormat: "openai",
                quality: "high",
                resolution: "2k",
                size: "16:9",
                advancedConfig: { ...emptyAdvancedConfig(), ...protocolModelConfig("agnes", "image") },
            },
        } as unknown as ImageTask;
        await expect(runCustomImageTask(task, "http://fixture", "https://app.fixture", "", true)).resolves.toMatchObject({ remoteUrl: "https://fixture.invalid/result.png" });
        const [url, init] = mocks.fetchInternalApi.mock.calls[0] as [string, RequestInit];
        expect(url).toBe("http://fixture/api/ai/system/agnes/images/generations");
        expect(new Headers(init.headers).get("content-type")).toContain("application/json");
        expect(JSON.parse(String(init.body))).toEqual({ model: task.config.model, prompt: task.prompt, size: "2K", ratio: "16:9", image: task.references.map((reference) => reference.dataUrl) });
    });
    it("forwards explicit GPT Image 2 quality to the production unified gateway when its template lacks quality", async () => {
        mocks.fetchInternalApi.mockResolvedValueOnce(Response.json({ data: { taskId: "blue-task", status: "RUNNING" } }));
        const task = {
            id: "blue-image",
            userId: "fixture-user",
            kind: "generation",
            source: "canvas",
            prompt: "fixture",
            references: [],
            config: {
                baseUrl: "/api/ai/system/blue-cloud",
                apiKey: "system",
                apiFormat: "openai",
                model: "gpt-image-2",
                quality: "high",
                size: "1024x1536",
                advancedConfig: {
                    ...emptyAdvancedConfig(),
                    protocol: "custom",
                    createPath: "/aiservice/images/tasks/submit",
                    queryPath: "/aiservice/images/tasks/detail",
                    resultField: "data.urls",
                    taskIdField: "data.taskId",
                    statusField: "data.status",
                    requestTemplate: '{"model":"{{model}}","prompt":"{{prompt}}","size":"{{size}}"}',
                },
            },
        } as unknown as ImageTask;
        await expect(runCustomImageTask(task, "http://fixture", "https://app.fixture", "", true)).resolves.toMatchObject({ pending: { id: "blue-task" } });
        const init = mocks.fetchInternalApi.mock.calls[0]?.[1] as RequestInit;
        expect(JSON.parse(String(init.body))).toMatchObject({ model: "gpt-image-2", size: "1024x1536", quality: "high" });
    });
    it("preserves the RunningHub task ID field through sanitization before submission", async () => {
        const advancedConfig = sanitizeAdvancedConfig({ ...emptyAdvancedConfig(), protocol: "runninghub", createPath: "/create", queryPath: "/query", taskIdField: "data.taskId", resultField: "data.results", statusField: "data.status" });
        expect(advancedConfig).toMatchObject({ taskIdField: "data.taskId" });
        mocks.fetchInternalApi.mockResolvedValueOnce(Response.json({ code: 0, data: { taskId: "same-upstream-task", status: "RUNNING" } }));
        const task = { id: "rh-submit", userId: "user", kind: "generation", prompt: "test", references: [], config: { baseUrl: "/api/ai/system/rh", apiKey: "system", apiFormat: "openai", model: "rh-image", advancedConfig } } as unknown as ImageTask;
        await expect(runCustomImageTask(task, "http://localhost", "http://localhost", "", true)).resolves.toMatchObject({ pending: { id: "same-upstream-task" } });
    });
    it("forwards practice workflow input such as the chosen size into the RunningHub nodeInfoList", async () => {
        const workflow = {
            workflowKey: "runninghub-demo-prop_main_view",
            workflowCode: "prop_main_view",
            workflowName: "道具主视图",
            businessCode: "storyboard-image",
            capability: "image",
            providerType: "runninghub",
            channelId: "rh",
            workflowId: "2090436220538150914",
            version: 1,
            enabled: true,
            createPath: "/task/openapi/create",
            queryPath: "/openapi/v2/query",
            taskIdField: "data.taskId",
            statusField: "data.status",
            resultField: "data.result",
            requestTemplate: "{}",
            inputSchema: [
                { key: "prompt", label: "描述词", type: "text", required: true },
                { key: "width", label: "宽", type: "number", required: true, defaultValue: 1024 },
                { key: "height", label: "高", type: "number", required: true, defaultValue: 1024 },
            ],
            nodeMappings: [
                { paramKey: "prompt", nodeId: "1", fieldName: "text", valueType: "STRING", source: "INPUT", inputKey: "prompt" },
                { paramKey: "width", nodeId: "2", fieldName: "width", valueType: "NUMBER", source: "INPUT", inputKey: "width" },
                { paramKey: "height", nodeId: "2", fieldName: "height", valueType: "NUMBER", source: "INPUT", inputKey: "height" },
            ],
            outputMappings: [{ key: "image", label: "图片", nodeId: "9", assetType: "IMAGE", required: true, primary: true }],
        } as const;
        const advancedConfig = {
            ...emptyAdvancedConfig(),
            protocol: "runninghub" as const,
            createPath: workflow.createPath,
            queryPath: workflow.queryPath,
            taskIdField: workflow.taskIdField,
            resultField: workflow.resultField,
            statusField: workflow.statusField,
            workflowConfigs: { [workflow.workflowKey]: workflow },
        };
        mocks.fetchInternalApi.mockResolvedValueOnce(Response.json({ code: 0, data: { taskId: "sized-task", status: "RUNNING" } }));
        const task = {
            id: "rh-sized",
            userId: "user",
            kind: "generation",
            prompt: "青铜短剑",
            references: [],
            executionProfile: "open-source-practice",
            taskOrigin: "user",
            workflowKey: workflow.workflowKey,
            workflowVersion: 1,
            businessCode: "storyboard-image",
            workflowInput: { width: 768, height: 1024, workflowCode: "prop_main_view" },
            config: { baseUrl: "/api/ai/system/rh", apiKey: "system", apiFormat: "openai", model: workflow.workflowKey, executionProfile: "open-source-practice", advancedConfig },
        } as unknown as ImageTask;

        await expect(runCustomImageTask(task, "http://localhost", "http://localhost", "", true)).resolves.toMatchObject({ pending: { id: "sized-task" } });

        const body = JSON.parse(String((mocks.fetchInternalApi.mock.calls[0]?.[1] as RequestInit).body)) as { workflowId?: string; nodeInfoList?: Array<{ nodeId: string; fieldName: string; fieldValue: unknown }> };
        expect(body.workflowId).toBe(workflow.workflowId);
        expect(body.nodeInfoList).toEqual(
            expect.arrayContaining([
                { nodeId: "2", fieldName: "width", fieldValue: 768 },
                { nodeId: "2", fieldName: "height", fieldValue: 1024 },
            ]),
        );
    });

    it("does not turn Stable Diffusion intelligent requests into a square size", () => {
        expect(resolveDeclarativeImageSize({ quality: "auto", size: "auto", advancedConfig: { ...emptyAdvancedConfig(), protocol: "stable-diffusion" } })).toBe("");
    });

    it("preserves explicit dimensions and does not invent custom protocol defaults", () => {
        expect(resolveDeclarativeImageSize({ quality: "high", size: "1536x1024", advancedConfig: { ...emptyAdvancedConfig(), protocol: "stable-diffusion" } })).toBe("1536x1024");
        expect(resolveDeclarativeImageSize({ quality: "auto", size: "auto", advancedConfig: { ...emptyAdvancedConfig(), protocol: "custom" } })).toBe("");
    });

    it("recovers an existing image using a local TCP query fixture without submitting again", async () => {
        const received: Array<{ method?: string; url?: string; body: string }> = [];
        const server = createServer(async (request, response) => {
            let body = "";
            for await (const chunk of request) body += chunk;
            received.push({ method: request.method, url: request.url, body });
            response.setHeader("content-type", "application/json");
            response.end(JSON.stringify({ status: "SUCCESS", results: [{ fileUrl: "https://cdn.example/existing.png", fileType: "png", nodeId: "67" }] }));
        });
        server.listen(0, "127.0.0.1");
        await once(server, "listening");
        const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
        mocks.fetchInternalApi.mockImplementationOnce((url, init) => fetch(url, init));
        try {
            const task = {
                id: "existing-local",
                userId: "user",
                config: { baseUrl: "/api/ai/system/rh", apiKey: "fixture", model: "rh-image", advancedConfig: { ...emptyAdvancedConfig(), protocol: "runninghub", queryPath: "/openapi/v2/query", statusField: "data.status", resultField: "data.result" } },
            } as unknown as ImageTask;
            await expect(pollCustomImageTask(task, "2097110134168977409", origin, `${origin}/api/ai/system/rh/task/openapi/create`, "", true)).resolves.toMatchObject({ results: [{ remoteUrl: expect.stringContaining("existing.png") }] });
            expect(received).toHaveLength(1);
            expect(received[0]).toMatchObject({ method: "POST", url: "/api/ai/system/rh/openapi/v2/query" });
            expect(JSON.parse(received[0].body)).toEqual({ apiKey: "fixture", taskId: "2097110134168977409" });
        } finally {
            server.close();
            await once(server, "close");
        }
    });

    it("queries an existing RunningHub task with POST and parses root results", async () => {
        const task = {
            id: "image-one",
            userId: "user",
            executionProfile: "open-source-practice",
            config: { baseUrl: "/api/ai/system/rh", apiKey: "system", model: "rh-image", advancedConfig: { ...emptyAdvancedConfig(), protocol: "runninghub", queryPath: "/openapi/v2/query", statusField: "data.status", resultField: "data.result" } },
        } as unknown as ImageTask;
        mocks.fetchInternalApi.mockResolvedValueOnce(Response.json({ status: "SUCCESS", results: [{ url: "https://cdn.example/image.png", nodeId: "67", fileType: "png" }] }));
        const result = await pollCustomImageTask(task, "2097110706775347202", "https://runninghub.example", "http://localhost/api/ai/system/rh/task/openapi/create", "", true);
        expect(result.results).toHaveLength(1);
        const [url, init] = mocks.fetchInternalApi.mock.calls[0];
        expect(url).toBe("http://localhost/api/ai/system/rh/openapi/v2/query");
        expect(init.method).toBe("POST");
        expect(JSON.parse(init.body).taskId).toBe("2097110706775347202");
    });

    it("signs trusted practice polling with a stable server-owned request identity", async () => {
        const task = {
            id: "image-one",
            userId: "user-one",
            status: "running",
            createdAt: 1,
            updatedAt: 1,
            executionProfile: "open-source-practice",
            attemptNo: 4,
            kind: "generation",
            username: "user",
            displayName: "User",
            source: "image-workbench",
            prompt: "test",
            references: [],
            config: {
                baseUrl: "/api/ai/system/channel-one",
                apiKey: "system",
                apiFormat: "openai",
                model: "image-one",
                logicalModel: "practice-image",
                executionProfile: "open-source-practice",
                advancedConfig: { ...emptyAdvancedConfig(), protocol: "runninghub", createPath: "/images", queryPath: "/query/:task_id", taskIdField: "id", resultField: "url", statusField: "status" },
            },
        } satisfies ImageTask;
        mocks.fetchInternalApi.mockResolvedValueOnce(Response.json({ status: "processing" }));

        await expect(pollCustomImageTask(task, "upstream-one", "http://localhost/api/ai/system/channel-one/images", "http://localhost/api/ai/system/channel-one/images", "", true)).resolves.toMatchObject({ pending: { id: "upstream-one" } });

        const headers = new Headers((mocks.fetchInternalApi.mock.calls[0]?.[1] as RequestInit).headers);
        expect(readVerifiedSystemAiBusinessRequestId(headers, "practice-image", task.config.model, "open-source-practice")).toBe("image-task:image-one:attempt:4:poll");
    });

    it("renders the edit template and object-array references for custom image edits", async () => {
        mocks.fetchInternalApi.mockResolvedValueOnce(Response.json({ data: [{ url: "https://fixture.invalid/edited.png" }] }));
        const task = {
            id: "minimax-edit",
            userId: "fixture-user",
            kind: "edit",
            source: "image-workbench",
            prompt: "把背景换成纯白色",
            references: [{ dataUrl: "data:image/png;base64,aGVsbG8=" }],
            config: {
                baseUrl: "/api/ai/system/minimax",
                apiKey: "system",
                model: "MiniMax-H3-Image",
                apiFormat: "openai",
                quality: "auto",
                size: "1024x1024",
                advancedConfig: {
                    ...emptyAdvancedConfig(),
                    protocol: "custom",
                    createPath: "/images/generations",
                    editPath: "/images/edits",
                    resultField: "data[0].url",
                    referenceRule: "参考图以 base64 内联发送",
                    requestTemplate: '{"model":"{{model}}","prompt":"{{prompt}}","size":"{{size}}"}',
                    editRequestTemplate: '{"model":"{{model}}","prompt":"{{prompt}}","size":"{{size_star}}","images":"{{image_objects}}"}',
                },
            },
        } as unknown as ImageTask;

        await expect(runCustomImageTask(task, "http://fixture", "https://app.fixture", "", true)).resolves.toMatchObject({ remoteUrl: "https://fixture.invalid/edited.png" });
        const [url, init] = mocks.fetchInternalApi.mock.calls[0] as [string, RequestInit];
        expect(url).toBe("http://fixture/api/ai/system/minimax/images/edits");
        expect(JSON.parse(String(init.body))).toEqual({
            model: "MiniMax-H3-Image",
            prompt: "把背景换成纯白色",
            size: "1024*1024",
            images: [{ image_url: "data:image/png;base64,aGVsbG8=" }],
        });
    });

    it.each([
        { label: "omits automatic size for DashScope Qwen 2.1 Pro", model: "qwen-image-2.1-pro", size: "auto" },
        { label: "omits automatic size for DashScope Qwen 2.1 Turbo", model: "qwen-image-2.1-turbo", size: "auto", apiPrefix: "/api/v1" },
        { label: "keeps the explicit horizontal size", model: "qwen-image-2.1-pro", size: "1280x720", expectedSize: "1280*720" },
        { label: "keeps the explicit vertical size", model: "qwen-image-2.1-turbo", size: "720x1280", expectedSize: "720*1280" },
        { label: "keeps an administrator's literal size", model: "qwen-image-2.1-pro", size: "auto", templateSize: "1024*1536", expectedSize: "1024*1536" },
        { label: "does not rewrite an explicitly empty template literal", model: "qwen-image-2.1-pro", size: "auto", templateSize: "", expectedSize: "" },
        { label: "does not alter another model's template", model: "other-image", size: "auto", expectedSize: "" },
        { label: "does not alter another API path", model: "qwen-image-2.1-pro", size: "auto", createPath: "/images/generations", expectedSize: "" },
    ])("$label", async ({ model, size, apiPrefix = "", templateSize = "{{size_star}}", createPath = "/services/aigc/multimodal-generation/generation", expectedSize }) => {
        const resultUrl = "https://fixture.invalid/generated.png";
        mocks.fetchInternalApi.mockResolvedValueOnce(Response.json({ output: { choices: [{ message: { content: [{ image: resultUrl }] } }] } }));
        const task = {
            id: "qwen-practice-trial",
            userId: "fixture-user",
            kind: "generation",
            source: "practice",
            prompt: "a red apple",
            references: [],
            config: {
                baseUrl: "/api/ai/system/opaque-channel-id",
                apiKey: "system",
                model,
                apiFormat: "openai",
                quality: "auto",
                size,
                advancedConfig: {
                    ...emptyAdvancedConfig(),
                    protocol: "custom",
                    createPath: `${apiPrefix}${createPath}`,
                    resultField: "output.choices[0].message.content[0].image",
                    requestTemplate: JSON.stringify({ model: "{{model}}", input: { messages: [{ role: "user", content: "{{image_content}}" }] }, parameters: { n: 1, size: templateSize } }),
                },
            },
        } as unknown as ImageTask;

        await expect(runCustomImageTask(task, "http://fixture", "https://app.fixture", "", true)).resolves.toMatchObject({ remoteUrl: resultUrl });
        const [, init] = mocks.fetchInternalApi.mock.calls[0] as [string, RequestInit];
        expect(JSON.parse(String(init.body))).toEqual({
            model,
            input: { messages: [{ role: "user", content: [{ text: "a red apple" }] }] },
            parameters: expectedSize === undefined ? { n: 1 } : { n: 1, size: expectedSize },
        });
    });

    it.each(["MiniMax-H3-Image", "MiniMax-H3-Image-Highspeed", "qwen-image-2.1-pro", "qwen-image-2.1-turbo"])("submits local edit and 4:3 2K outpainting through the %s custom channel", async (model) => {
        const requests: { path: string; body: string }[] = [];
        const minimax = model.startsWith("MiniMax");
        const resultUrl = "https://fixture.invalid/edited.png";
        const server = createServer(async (request, response) => {
            const chunks = [];
            for await (const chunk of request) chunks.push(chunk);
            requests.push({ path: request.url || "", body: Buffer.concat(chunks).toString("utf8") });
            response.setHeader("Content-Type", "application/json");
            response.end(JSON.stringify(minimax ? { data: [{ url: resultUrl }] } : { output: { choices: [{ message: { content: [{ image: resultUrl }] } }] } }));
        });
        server.listen(0, "127.0.0.1");
        await once(server, "listening");
        const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
        mocks.fetchInternalApi.mockImplementation((input: string | URL, init: RequestInit) => fetch(input, init));
        try {
            const bytes = (values: number[]) =>
                sharp(Buffer.from(values), { raw: { width: 2, height: 1, channels: 4 } })
                    .png()
                    .toBuffer();
            const source = `data:image/png;base64,${(await bytes([255, 0, 0, 255, 255, 0, 0, 255])).toString("base64")}`;
            const mask = `data:image/png;base64,${(await bytes([255, 255, 255, 255, 0, 0, 0, 0])).toString("base64")}`;
            const path = minimax ? "/v1/images/edits" : "/api/v1/services/aigc/multimodal-generation/generation";
            const task = {
                id: "local-edit-fixture",
                userId: "fixture-user",
                executionProfile: "open-source-practice",
                practiceImageTool: "local-edit",
                kind: "edit",
                source: "practice",
                prompt: "Make the select area green",
                references: [{ dataUrl: source }],
                mask: { dataUrl: mask },
                config: {
                    baseUrl: "/api/ai/system/fixture-channel",
                    apiKey: "system",
                    model,
                    apiFormat: "openai",
                    size: "auto",
                    advancedConfig: {
                        ...emptyAdvancedConfig(),
                        protocol: "custom",
                        createPath: minimax ? "/images/generations" : path,
                        editPath: minimax ? path : "",
                        supportsReferenceImage: true,
                        resultField: minimax ? "data[0].url" : "output.choices[0].message.content[0].image",
                        referenceRule: "base64",
                        requestTemplate: '{"model":"{{model}}","input":{"messages":[{"role":"user","content":"{{image_content}}"}]},"parameters":{"size":"{{size_star}}"}}',
                        editRequestTemplate: minimax ? '{"model":"{{model}}","prompt":"{{prompt}}","images":"{{image_objects}}","size":"{{size}}"}' : "",
                    },
                },
            } as unknown as ImageTask;
            await expect(runCustomImageTask(task, origin, "https://app.fixture", "", true)).resolves.toMatchObject({ remoteUrl: resultUrl });
            expect(requests).toHaveLength(1);
            expect(requests[0].path).toBe(`/api/ai/system/fixture-channel${path}`);
            const body = JSON.parse(requests[0].body);
            expect(body.model).toBe(model);
            const content = minimax ? body.images : body.input.messages[0].content;
            expect(content).toHaveLength(minimax ? 2 : 3);
            const imageKey = minimax ? "image_url" : "image";
            expect(content[0][imageKey]).toBe(source);
            const guide = await sharp(Buffer.from(content[1][imageKey].split(",")[1], "base64"))
                .ensureAlpha()
                .raw()
                .toBuffer();
            expect([...guide]).toEqual([0, 0, 0, 255, 255, 255, 255, 255]);
            expect(minimax ? body.prompt : content[2].text).toContain("白色区域");
            if (minimax) expect(body.size).toBe("auto");
            else expect(body.parameters).not.toHaveProperty("size");

            const selection = { padding: centeredOutpainting(2, 1, "4:3"), ratio: "4:3", resolution: "2k" } as const;
            const geometry = outpaintingGeometry(2, 1, selection)!;
            const canvas = await prepareOutpainting(source, geometry);
            const expanded = {
                ...task,
                practiceImageTool: "ai-outpainting",
                config: { ...task.config, size: "2048x1536", resolution: "2k" },
                practiceOutpainting: { width: 2, height: 1, selection, sourceUrl: "/api/reference-assets/permanent/source.png" },
                references: [{ dataUrl: canvas.image }],
                mask: { dataUrl: canvas.mask },
            } as ImageTask;
            await expect(runCustomImageTask(expanded, origin, "https://app.fixture", "", true)).resolves.toMatchObject({ remoteUrl: resultUrl });
            expect(requests).toHaveLength(2);
            expect(requests[1].path).toBe(requests[0].path);
            const expandBody = JSON.parse(requests[1].body);
            expect(expandBody.model).toBe(model);
            const expandContent = minimax ? expandBody.images : expandBody.input.messages[0].content;
            expect(expandContent).toHaveLength(minimax ? 2 : 3);
            expect(minimax ? expandBody.size : expandBody.parameters.size).toBe(minimax ? "2048x1536" : "2048*1536");
            expect(minimax ? expandBody.prompt : expandContent[2].text).toContain("洋红占位");
            const dimensions = async (value: string) => sharp(Buffer.from(value.split(",")[1], "base64")).metadata();
            expect(await dimensions(expandContent[0][imageKey])).toMatchObject({ width: 2048, height: 1536 });
            expect(await dimensions(expandContent[1][imageKey])).toMatchObject({ width: 2048, height: 1536 });
        } finally {
            server.close();
            await once(server, "close");
        }
    });

    it("keeps the generation template for generation tasks that configure an edit template", async () => {
        mocks.fetchInternalApi.mockResolvedValueOnce(Response.json({ data: [{ url: "https://fixture.invalid/generated.png" }] }));
        const task = {
            id: "qwen-generation",
            userId: "fixture-user",
            kind: "generation",
            source: "image-workbench",
            prompt: "a red apple",
            references: [],
            config: {
                baseUrl: "/api/ai/system/dashscope",
                apiKey: "system",
                model: "qwen-image-2.1-pro",
                apiFormat: "openai",
                quality: "auto",
                size: "1024x1024",
                advancedConfig: {
                    ...emptyAdvancedConfig(),
                    protocol: "custom",
                    createPath: "/services/aigc/multimodal-generation/generation",
                    resultField: "output.choices[0].message.content[0].image",
                    requestTemplate: '{"model":"{{model}}","input":{"messages":[{"role":"user","content":"{{image_content}}"}]},"parameters":{"n":1,"size":"{{size_star}}"}}',
                },
            },
        } as unknown as ImageTask;

        await expect(runCustomImageTask(task, "http://fixture", "https://app.fixture", "", true)).resolves.toMatchObject({ remoteUrl: "https://fixture.invalid/generated.png" });
        const [, init] = mocks.fetchInternalApi.mock.calls[0] as [string, RequestInit];
        expect(JSON.parse(String(init.body))).toEqual({
            model: "qwen-image-2.1-pro",
            input: { messages: [{ role: "user", content: [{ text: "a red apple" }] }] },
            parameters: { n: 1, size: "1024*1024" },
        });
    });
});

it.each([
    ["auto", "auto", "auto", {}],
    ["high", "4k", "16:9", { quality: "high", size: "3840x2160", aspect_ratio: "16:9" }],
] as const)("submits WCAPIS Nano options %s/%s/%s and polls the original task ID", async (quality, resolution, size, expectedOptions) => {
    mocks.fetchInternalApi.mockClear();
    mocks.fetchInternalApi.mockResolvedValueOnce(Response.json({ code: 0, data: { task_id: "wc/nano", status: "queued" } }));
    mocks.fetchInternalApi.mockResolvedValueOnce(Response.json({ code: 0, data: { status: "completed", metadata: { url: "https://fixture.invalid/result.png" } } }));
    const task = {
        id: "wc-nano",
        userId: "fixture",
        kind: "generation",
        prompt: "fixture",
        references: [],
        config: {
            model: "nano-banana2",
            apiFormat: "openai",
            apiKey: "system",
            baseUrl: "/api/ai/system/wc",
            quality,
            resolution,
            size,
            advancedConfig: {
                ...emptyAdvancedConfig(),
                protocol: "wcapis-nano-image",
                createPath: "/v1/images/generations",
                queryPath: "/v1/videos/:task_id",
                resultField: "metadata.url / data.metadata.url / data",
                statusField: "status / data.status",
                taskIdField: "task_id / id / data.task_id / data.id",
            },
        },
    } as unknown as ImageTask;
    const result = await runCustomImageTask(task, "http://fixture", "https://app.fixture", "", true);
    expect(result).toMatchObject({ pending: { id: "wc/nano" } });
    const [url, init] = mocks.fetchInternalApi.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://fixture/api/ai/system/wc/v1/images/generations");
    expect(JSON.parse(String(init.body))).toEqual({ model: "nano-banana2", prompt: "fixture", async: true, n: 1, response_format: "url", ...expectedOptions });
    if (!result.pending) throw new Error("Missing pending task");
    await expect(pollCustomImageTask(task, result.pending.id, result.pending.mediaBaseUrl, result.pending.pollBaseUrl, "", true)).resolves.toMatchObject({ remoteUrl: "https://fixture.invalid/result.png" });
    expect(mocks.fetchInternalApi.mock.calls[1][0]).toContain("/v1/videos/wc%2Fnano");
});

it.each([1, 22])("submits Tuzi Midjourney code %s and only delivers the terminal image", async (code) => {
    const imageUrl = "https://fixture.invalid/final";
    const previewUrl = "https://fixture.invalid/preview.png";
    const responses = [
        { code, result: "0741798445574458", description: "accepted" },
        { status: "NOT_START" },
        { status: "SUBMITTED" },
        { status: "IN_PROGRESS", imageUrl: previewUrl },
        { status: "SUCCESS", imageUrl },
        { status: "FAILURE", imageUrl: previewUrl, failReason: "Rejected by Midjourney" },
        { status: "SUCCESS", previewUrl },
        { imageUrl: previewUrl },
        { code: 23, description: "Queue is full", result: "not-an-accepted-task" },
        { code: 1, imageUrl: previewUrl },
        { result: "unknown-submission" },
    ];
    const received: Array<{ method?: string; path?: string; body: string }> = [];
    const server = createServer(async (request, response) => {
        let body = "";
        for await (const chunk of request) body += chunk;
        received.push({ method: request.method, path: request.url, body });
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify(responses.shift()));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    mocks.fetchInternalApi.mockImplementation((url, init) => fetch(url, init));
    try {
        const task = {
            id: "local-mj",
            userId: "fixture-user",
            kind: "generation",
            source: "canvas",
            prompt: "雨夜街景 --ar 16:9",
            references: [],
            config: {
                baseUrl: "/api/ai/system/fixture-channel",
                apiKey: "fixture",
                apiFormat: "openai",
                model: "mj_imagine",
                size: "16:9",
                quality: "high",
                advancedConfig: sanitizeAdvancedConfig({ ...emptyAdvancedConfig(), ...protocolModelConfig("tuzi-midjourney", "image") }),
            },
        } as unknown as ImageTask;
        const result = await runCustomImageTask(task, origin, origin, "", true);
        expect(result.pending?.id).toBe("0741798445574458");
        const pending = result.pending!;
        const poll = () => pollCustomImageTask(task, pending.id, pending.mediaBaseUrl, pending.pollBaseUrl, "", true);
        for (let index = 0; index < 3; index += 1) await expect(poll()).resolves.toEqual({ dataUrl: "", pending });
        await expect(poll()).resolves.toMatchObject({ remoteUrl: imageUrl, results: [{ remoteUrl: imageUrl }] });
        await expect(poll()).rejects.toMatchObject({ constructor: ImageUpstreamTerminalError, message: "Rejected by Midjourney" });
        await expect(poll()).rejects.toBeInstanceOf(ImageQueryContractError);
        await expect(poll()).rejects.toBeInstanceOf(ImageQueryContractError);
        expect(received[0]).toEqual({ method: "POST", path: "/api/ai/system/fixture-channel/mj/submit/imagine", body: JSON.stringify({ prompt: task.prompt }) });
        expect(received.slice(1)).toEqual(Array(7).fill({ method: "GET", path: `/api/ai/system/fixture-channel/mj/task/${pending.id}/fetch`, body: "" }));
        await expect(runCustomImageTask({ ...task, kind: "edit", mask: { dataUrl: "data:image/png;base64,aGVsbG8=" } }, origin, origin, "", true)).rejects.toBeInstanceOf(GenerationSubmissionSafeFailure);
        expect(received).toHaveLength(8);
        await expect(runCustomImageTask(task, origin, origin, "", true)).rejects.toThrow("Queue is full");
        await expect(runCustomImageTask(task, origin, origin, "", true)).rejects.toBeInstanceOf(GenerationSubmissionUncertainError);
        await expect(runCustomImageTask(task, origin, origin, "", true)).rejects.toBeInstanceOf(GenerationSubmissionUncertainError);
        expect(received).toHaveLength(11);
    } finally {
        mocks.fetchInternalApi.mockReset();
        server.close();
        await once(server, "close");
    }
});

it("submits ordered Midjourney Image Prompt URLs without adding undocumented JSON fields", async () => {
    mocks.fetchInternalApi.mockReset().mockResolvedValueOnce(Response.json({ code: 1, result: "mj-reference-task" }));
    const task = {
        id: "local-mj-reference",
        userId: "fixture-user",
        kind: "edit",
        source: "canvas",
        prompt: "Add an umbrella --ar 16:9",
        references: [{ url: "https://cdn.example.com/first image.png" }, { url: "https://cdn.example.com/second.png?fixture=signed" }],
        config: {
            baseUrl: "/api/ai/system/fixture-channel",
            apiKey: "fixture",
            apiFormat: "openai",
            model: "mj_imagine",
            resolution: "4k",
            quality: "high",
            advancedConfig: sanitizeAdvancedConfig({ ...emptyAdvancedConfig(), ...protocolModelConfig("tuzi-midjourney", "image") }),
        },
    } as unknown as ImageTask;
    const submit = (input: ImageTask) => runCustomImageTask(input, "http://localhost", "https://app.fixture.invalid", "", true);
    await expect(submit(task)).resolves.toMatchObject({ pending: { id: "mj-reference-task" } });
    const [url, init] = mocks.fetchInternalApi.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost/api/ai/system/fixture-channel/mj/submit/imagine");
    expect(readVerifiedSystemAiBusinessRequest(new Headers(init.headers), "mj_imagine", "mj_imagine")).toMatchObject({ midjourneyTier: "4k:high" });
    expect(JSON.parse(String(init.body))).toEqual({ prompt: "https://cdn.example.com/first%20image.png https://cdn.example.com/second.png?fixture=signed Add an umbrella --ar 16:9" });
    await expect(submit({ ...task, references: [{ dataUrl: "", url: "http://127.0.0.1/private.png" }] })).rejects.toBeInstanceOf(GenerationSubmissionSafeFailure);
    await expect(submit({ ...task, references: [{ dataUrl: "", url: "https://user:pass@cdn.example.com/private.png" }] })).rejects.toBeInstanceOf(GenerationSubmissionSafeFailure);
    expect(mocks.fetchInternalApi).toHaveBeenCalledTimes(1);
});
