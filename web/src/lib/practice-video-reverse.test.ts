import { describe, expect, it } from "vitest";
import { readVideoReverseResult, renderVideoReversePrompt } from "./practice-video-reverse";

const timeline = [
    { start: 0, end: 2.15 },
    { start: 2.15, end: 4.5 },
];
const shot = { picture: "城楼上的人物", action: "转身向下看", camera: "相机缓慢拉远" };

describe("video reverse prompt", () => {
    it("keeps measured time ranges and renders distinct camera and actor instructions", () => {
        const result = readVideoReverseResult({ overview: "俯瞰古城", shots: [{ ...shot, start: 99 }, shot] }, timeline);
        expect(result?.shots.map(({ start, end }) => ({ start, end }))).toEqual(timeline);
        expect(result && renderVideoReversePrompt(result)).toContain("00:02.150–00:04.500");
        expect(result && renderVideoReversePrompt(result)).toContain("动作：转身向下看。镜头：相机缓慢拉远");
    });

    it("rejects incomplete, empty and unordered model outputs", () => {
        expect(readVideoReverseResult({ overview: "画面", shots: [shot] }, timeline)).toBeNull();
        expect(readVideoReverseResult({ overview: "画面", shots: [shot, { ...shot, camera: " " }] }, timeline)).toBeNull();
        expect(readVideoReverseResult({ overview: "画面", shots: [{ ...shot, start: 2, end: 1 }] })).toBeNull();
    });
});
