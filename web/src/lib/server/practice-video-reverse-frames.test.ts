import { describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import sharp from "sharp";
import { planVideoReverseFrames, prepareVideoReverseFrames, readVideoFrameTimes } from "./practice-video-reverse-frames";

describe("video reverse frame planning", () => {
    it("uses actual frame timestamps, including a very short cut", () => {
        const cuts = readVideoFrameTimes("frame:0 pts:400000 pts_time:0.4\nlavfi.scene_score=0.9\nframe:1 pts:440000 pts_time:0.44\n");
        const plan = planVideoReverseFrames(3, cuts);
        expect(plan.map(({ start, end }) => ({ start, end }))).toEqual([
            { start: 0, end: 0.4 },
            { start: 0.4, end: 0.44 },
            { start: 0.44, end: 3 },
        ]);
        expect(plan.map(({ samples }) => samples[0])).toEqual([0, 0.4, 0.44]);
    });

    it("keeps an uncut clip and ignores duplicate or invalid cut points", () => {
        expect(planVideoReverseFrames(2, [0, 2, 2.5, -1]).map(({ start, end }) => ({ start, end }))).toEqual([{ start: 0, end: 2 }]);
        expect(planVideoReverseFrames(2, [1, 1])).toHaveLength(2);
    });

    it.skipIf(!process.env.VOZEB_VIDEO_REVERSE_TEST_CLIP)("extracts and separates both shots with real FFmpeg", async () => {
        const analysis = await prepareVideoReverseFrames(await readFile(process.env.VOZEB_VIDEO_REVERSE_TEST_CLIP!));
        expect(analysis.timeline).toEqual([
            { start: 0, end: 1 },
            { start: 1, end: 2 },
        ]);
        expect(analysis.sheets).toHaveLength(1);
        const image = sharp(analysis.sheets[0]);
        const red = await image.clone().extract({ left: 600, top: 80, width: 1, height: 1 }).raw().toBuffer();
        const blue = await image.clone().extract({ left: 600, top: 300, width: 1, height: 1 }).raw().toBuffer();
        expect(red[0]).toBeGreaterThan(240);
        expect(blue[2]).toBeGreaterThan(240);
    });

    it.skipIf(!process.env.VOZEB_VIDEO_REVERSE_DENSE_CLIP)(
        "samples every dense cut within its own shot",
        async () => {
            const started = performance.now();
            const analysis = await prepareVideoReverseFrames(await readFile(process.env.VOZEB_VIDEO_REVERSE_DENSE_CLIP!));
            console.info("Dense clip extraction", Math.round(performance.now() - started), "ms");
            expect(analysis.timeline).toHaveLength(600);
            expect(analysis.timeline.at(-1)?.end).toBe(15);
            expect(analysis.sheets).toHaveLength(150);
            for (const index of [0, 100, 149]) {
                const { data, info } = await sharp(analysis.sheets[index]).raw().toBuffer({ resolveWithObject: true });
                for (let row = 0; row < 4; row += 1) {
                    for (let column = 0; column < 3; column += 1) {
                        const pixel = ((108 + row * 224) * info.width + 192 + column * 384) * info.channels;
                        expect(data[pixel] > data[pixel + 1], `sheet ${index}, row ${row}, column ${column}`).toBe(row % 2 === 0);
                    }
                }
            }
        },
        60_000,
    );

    it.skipIf(!process.env.VOZEB_VIDEO_REVERSE_WEBM_CLIP)("reads the video duration of a WebM without duration metadata", async () => {
        const analysis = await prepareVideoReverseFrames(await readFile(process.env.VOZEB_VIDEO_REVERSE_WEBM_CLIP!));
        expect(analysis.timeline).toEqual([{ start: 0, end: 2 }]);
    });
});
