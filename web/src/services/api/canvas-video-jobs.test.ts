import { afterEach, expect, it, vi } from "vitest";

import { CANVAS_VIDEO_PART_BYTES } from "@/lib/canvas-video-processing";
import { uploadCanvasVideo } from "./canvas-video-jobs";

const url = "/api/canvas/projects/project/video-jobs/job";
const output = { width: 864, height: 496, durationMs: 6042, bytes: CANVAS_VIDEO_PART_BYTES + 4 };
const saved = { ...output, storageKey: "permanent/videos/job.mp4", url: "/api/generation-log-assets/permanent/videos/job.mp4" };
const respond = (data: object) => Response.json({ code: 0, data });

afterEach(() => vi.unstubAllGlobals());

it("resumes an interrupted upload without sending the completed part again", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    fetch
        .mockResolvedValueOnce(respond({ parts: [{ part: 1, bytes: CANVAS_VIDEO_PART_BYTES }] }))
        .mockResolvedValueOnce(respond({ part: 2 }))
        .mockResolvedValueOnce(respond({ output: saved }));
    vi.stubGlobal("fetch", fetch);
    const part = new File([new Uint8Array(output.bytes)], "result.mp4");
    const setUploadId = vi.fn();
    const progress = vi.fn();

    await expect(uploadCanvasVideo(url, part, output, new AbortController().signal, () => "previous", setUploadId, progress)).resolves.toEqual(saved);
    expect(fetch.mock.calls.map(([address, options]) => [address, options?.method])).toEqual([
        [`${url}?uploadId=previous`, "GET"],
        [`${url}?uploadId=previous&part=2`, "PUT"],
        [`${url}?uploadId=previous`, "POST"],
    ]);
    expect(setUploadId).not.toHaveBeenCalled();
    expect(progress).toHaveBeenLastCalledWith(100);
});

it("replaces an expired upload ID and persists the replacement before transferring bytes", async () => {
    const file = new File([new Uint8Array(32)], "result.mp4");
    const details = { ...output, bytes: file.size };
    const setUploadId = vi.fn();
    const fetch = vi.fn<typeof globalThis.fetch>();
    fetch
        .mockResolvedValueOnce(respond({ expired: true }))
        .mockResolvedValueOnce(respond({ uploadId: "replacement" }))
        .mockImplementationOnce(async (address) => {
            expect(setUploadId).toHaveBeenCalledWith("replacement");
            expect(address).toBe(`${url}?uploadId=replacement&part=1`);
            return respond({ part: 1 });
        })
        .mockResolvedValueOnce(respond({ output: { ...saved, bytes: file.size } }));
    vi.stubGlobal("fetch", fetch);

    await expect(uploadCanvasVideo(url, file, details, new AbortController().signal, () => "expired", setUploadId, vi.fn())).resolves.toEqual({ ...saved, bytes: file.size });
    expect(fetch.mock.calls[1]).toEqual([url, expect.objectContaining({ method: "POST", body: JSON.stringify(details) })]);
});
