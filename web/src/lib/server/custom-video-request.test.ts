import { describe, expect, it } from "vitest";

import { buildCustomVideoRequestPayload } from "./custom-video-request";

const h3Channel = {
    apiSource: "system" as const,
    baseUrl: "/api/ai/system/channel",
    apiKey: "system" as const,
    apiFormat: "openai" as const,
    model: "MiniMax-H3-Lite",
    capabilityProfile: { keyframeReferenceExclusive: true } as never,
    advancedConfig: {
        protocol: "custom" as const,
        createPath: "/v2/video_generation",
        queryPath: "/v2/query/video_generation/:task_id",
        resultField: "task.content.url",
        statusField: "task.status",
        taskIdField: "task_id",
        requestTemplate: '{"model":"{{model}}","content":"{{content}}","resolution":"{{resolution}}","duration":"{{duration}}","ratio":"{{ratio}}"}',
        modelConfigs: {
            "minimax-h3-lite": {
                protocol: "custom" as const,
                requestTemplate: '{"model":"{{model}}","content":"{{content}}","resolution":"{{resolution}}","duration":"{{duration}}","ratio":"{{ratio}}"}',
                referenceModeExclusive: true,
            },
        },
    } as never,
};

describe("custom video request payload", () => {
    it("renders the channel template with a content array for text-to-video", () => {
        const payload = buildCustomVideoRequestPayload({
            channel: h3Channel as never,
            prompt: "a red ball bouncing",
            raw: { videoSeconds: "4", vquality: "480", size: "16:9" },
            references: [],
        });
        expect(payload).toEqual({
            model: "MiniMax-H3-Lite",
            content: [{ type: "text", text: "a red ball bouncing" }],
            resolution: "480p",
            duration: 4,
            ratio: "16:9",
        });
    });

    it("drops reference materials from content when the task carries a first frame", () => {
        const payload = buildCustomVideoRequestPayload({
            channel: h3Channel as never,
            prompt: "animate",
            raw: { videoSeconds: "4", vquality: "480", size: "16:9" },
            references: [
                { type: "image", role: "first_frame", url: "https://cdn.example/first.png" },
                { type: "image", role: "reference", url: "https://cdn.example/ref.png" },
                { type: "audio", role: "reference", url: "https://cdn.example/a.mp3" },
            ],
        });
        expect(payload.content).toEqual([
            { type: "text", text: "animate" },
            { type: "image_url", role: "first_frame", image_url: { url: "https://cdn.example/first.png" } },
        ]);
    });

    it("sends adaptive ratio for keyframe requests on adaptive_in_keyframe models", () => {
        const channel = { ...h3Channel, capabilityProfile: { keyframeReferenceExclusive: true, videoRatioMode: "adaptive_in_keyframe" } };
        const payload = buildCustomVideoRequestPayload({
            channel: channel as never,
            prompt: "animate",
            raw: { videoSeconds: "4", vquality: "480", size: "16:9" },
            references: [{ type: "image", role: "first_frame", url: "https://cdn.example/first.png" }],
        });
        expect(payload.ratio).toBe("adaptive");
    });

    it("keeps the picked ratio for text-to-video on adaptive_in_keyframe models", () => {
        const channel = { ...h3Channel, capabilityProfile: { keyframeReferenceExclusive: true, videoRatioMode: "adaptive_in_keyframe" } };
        const payload = buildCustomVideoRequestPayload({
            channel: channel as never,
            prompt: "a red ball",
            raw: { videoSeconds: "4", vquality: "480", size: "9:16" },
            references: [],
        });
        expect(payload.ratio).toBe("9:16");
    });

    it("falls back to a full default body when the channel has no template", () => {
        const channel = { ...h3Channel, advancedConfig: { protocol: "custom" as const, createPath: "/v2/video_generation" } };
        const payload = buildCustomVideoRequestPayload({
            channel: channel as never,
            prompt: "a red ball",
            raw: { videoSeconds: "4", vquality: "480", size: "16:9" },
            references: [],
        });
        expect(payload.content).toEqual([{ type: "text", text: "a red ball" }]);
        expect(payload.model).toBe("MiniMax-H3-Lite");
    });
});

describe("WCAPIS Seedance request", () => {
    const channel = { ...h3Channel, model: "doubao-seedance-2-0-260128", advancedConfig: { protocol: "wcapis-seedance" } } as unknown as Parameters<typeof buildCustomVideoRequestPayload>[0]["channel"];
    const raw = { videoSeconds: "6", vquality: "720p", size: "16:9", videoGenerateAudio: false, videoWatermark: true };
    it("sends the prompt once and an empty media array for text-to-video", () => {
        expect(buildCustomVideoRequestPayload({ channel, prompt: "fixture", raw, references: [] })).toEqual({
            model: channel.model,
            prompt: "fixture",
            seconds: 6,
            metadata: { resolution: "720p", ratio: "16:9", generate_audio: false, watermark: true, content: [] },
        });
    });
    it("preserves the first/last frame and reference image/video roles", () => {
        const urls = ["first.png", "last.png", "ref.png", "ref.mp4"].map((file) => `https://cdn.example/${file}`);
        const result = buildCustomVideoRequestPayload({
            channel,
            prompt: "fixture",
            raw,
            references: [
                { type: "image", role: "first_frame", url: urls[0] },
                { type: "image", role: "last_frame", url: urls[1] },
                { type: "image", url: urls[2] },
                { type: "video", url: urls[3] },
            ],
        });
        expect(result).toMatchObject({
            metadata: {
                content: [
                    { type: "image_url", role: "first_frame", image_url: { url: urls[0] } },
                    { type: "image_url", role: "last_frame", image_url: { url: urls[1] } },
                    { type: "image_url", role: "reference_image", image_url: { url: urls[2] } },
                    { type: "video_url", role: "reference_video", video_url: { url: urls[3] } },
                ],
            },
        });
    });
});
