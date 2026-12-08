import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import sharp, { type OverlayOptions } from "sharp";

import { VIDEO_REVERSE_MAX_SECONDS, videoReverseTime, type ShotTime } from "@/lib/practice-video-reverse";
import { resolveServerDataPath } from "@/lib/server/data-dir";
import { runFfmpeg, runFfprobe } from "@/lib/server/ffmpeg";

const FRAME_WIDTH = 384;
const FRAME_HEIGHT = 216;
const ROW_GAP = 8;
export const VIDEO_REVERSE_SHEET_ROWS = 4;
const FORMATS = "mov,webm,matroska";
const PROBE_VIDEO = ["-v", "error", "-protocol_whitelist", "file", "-format_whitelist", FORMATS, "-select_streams", "V:0"];

export function readVideoFrameTimes(metadata: string) {
    // The first pass uses FFmpeg's microsecond timebase. pts_time rounds longer timestamps.
    return Array.from(metadata.matchAll(/^frame:\s*\d+\s+pts:\s*(\d+)\s/gm), (match) => Number(match[1]) / 1_000_000);
}

export function planVideoReverseFrames(duration: number, cuts: number[]) {
    const starts = [0, ...[...new Set(cuts.filter((time) => time > 0 && time < duration))].sort((a, b) => a - b)];
    return starts.map((start, index) => {
        const end = starts[index + 1] ?? duration;
        return { start, end, samples: [start, start + (end - start) * 0.45, start + (end - start) * 0.8] };
    });
}

function selectFrameIndices(indices: number[]) {
    const ranges: Array<[number, number]> = [];
    for (const index of indices) {
        const last = ranges.at(-1);
        if (last && index === last[1] + 1) last[1] = index;
        else ranges.push([index, index]);
    }

    // A balanced decision tree bounds the parser depth and skips unrelated ranges during decoding.
    function select(start: number, end: number): string {
        const [first, last] = ranges[start];
        if (start === end) return first === last ? `eq(n,${first})` : `between(n,${first},${last})`;
        const middle = Math.floor((start + end + 1) / 2);
        return `if(lt(n,${ranges[middle][0]}),${select(start, middle - 1)},${select(middle, end)})`;
    }
    return select(0, ranges.length - 1);
}

async function probeVideoDuration(cwd: string) {
    const { stdout } = await runFfprobe([...PROBE_VIDEO, "-show_entries", "stream=duration:format=duration", "-of", "json", "source-video"], { cwd });
    const probe = JSON.parse(stdout) as { streams?: Array<{ duration?: string }>; format?: { duration?: string } };
    if (!probe.streams?.length) throw new Error("无法读取视频轨道");
    for (const value of [probe.streams[0].duration, probe.format?.duration]) {
        const duration = Number(value);
        if (Number.isFinite(duration) && duration > 0) return duration;
    }

    // Browser recordings may omit container duration. Read packet timestamps without decoding.
    await runFfprobe([...PROBE_VIDEO, "-show_entries", "packet=pts_time,duration_time", "-of", "csv=p=0", "-o", "packets.csv", "source-video"], { cwd });
    let start = Infinity;
    let previous = -Infinity;
    let last = -Infinity;
    let end = -Infinity;
    for (const entry of (await readFile(join(cwd, "packets.csv"), "utf8")).trim().split(/\r?\n/)) {
        if (!entry) continue;
        const [time, length] = entry.split(",", 2).map((value) => Math.round(Number(value) * 1_000_000));
        if (!Number.isFinite(time)) continue;
        start = Math.min(start, time);
        if (time > last) {
            previous = last;
            last = time;
        } else if (time < last) previous = Math.max(previous, time);
        if (Number.isFinite(length) && length > 0) end = Math.max(end, time + length);
    }
    if (end <= last && Number.isFinite(previous)) end = last + (last - previous);
    const duration = (end - start) / 1_000_000;
    if (!Number.isFinite(duration) || duration <= 0) throw new Error("无法读取视频时长");
    return duration;
}

export async function prepareVideoReverseFrames(bytes: Buffer) {
    const scratch = resolveServerDataPath("video-reverse-scratch");
    await mkdir(scratch, { recursive: true });
    const cwd = await mkdtemp(join(scratch, "clip-"));
    try {
        await writeFile(join(cwd, "source-video"), bytes);
        const duration = await probeVideoDuration(cwd);
        if (duration > VIDEO_REVERSE_MAX_SECONDS) throw new Error(`请选择 ${VIDEO_REVERSE_MAX_SECONDS} 秒以内的视频`);

        const input = ["-nostdin", "-hide_banner", "-loglevel", "error", "-protocol_whitelist", "file", "-format_whitelist", FORMATS, "-i", "source-video"];
        await runFfmpeg(
            [
                ...input,
                "-map",
                "0:V:0",
                "-an",
                "-sn",
                "-dn",
                "-vf",
                "settb=AVTB,setpts=PTS-STARTPTS,metadata=add:key=sample:value=1,metadata=print:key=sample:file=timeline.txt,scale=320:180:force_original_aspect_ratio=decrease:force_divisible_by=2,select=gt(scene\\,0.35),metadata=print:key=lavfi.scene_score:file=cuts.txt",
                "-f",
                "null",
                "-",
            ],
            { cwd },
        );
        const timeline = planVideoReverseFrames(duration, readVideoFrameTimes(await readFile(join(cwd, "cuts.txt"), "utf8")));
        const frameTimes = readVideoFrameTimes(await readFile(join(cwd, "timeline.txt"), "utf8"));
        if (!frameTimes.length) throw new Error("视频没有可用于分析的画面");
        let cursor = 0;
        const shotIndices = timeline.map((shot) =>
            shot.samples.map((start) => {
                while (frameTimes[cursor] < start && frameTimes[cursor + 1] < shot.end) cursor += 1;
                return cursor;
            }),
        );
        const indices = [...new Set(shotIndices.flat())];
        const outputIndex = new Map(indices.map((index, position) => [index, position + 1]));
        await writeFile(
            join(cwd, "frames.graph"),
            `[0:V:0]setpts=PTS-STARTPTS,select='${selectFrameIndices(indices)}',scale=${FRAME_WIDTH}:${FRAME_HEIGHT}:force_original_aspect_ratio=decrease,pad=${FRAME_WIDTH}:${FRAME_HEIGHT}:(ow-iw)/2:(oh-ih)/2,setsar=1[out]`,
        );
        const output = ["-map", "[out]", "-an", "-sn", "-dn", "-fps_mode", "passthrough", "-q:v", "4", "frame-%06d.jpg"];
        await runFfmpeg([...input, "-/filter_complex", "frames.graph", ...output], { cwd }).catch((error: Error) => {
            if (!error.message.includes("Unrecognized option '/filter_complex'")) throw error;
            return runFfmpeg([...input, "-filter_complex_script", "frames.graph", ...output], { cwd });
        });
        const sheets: Buffer[] = [];
        for (let offset = 0; offset < timeline.length; offset += VIDEO_REVERSE_SHEET_ROWS) {
            const shots = shotIndices.slice(offset, offset + VIDEO_REVERSE_SHEET_ROWS);
            const images: OverlayOptions[] = [];
            for (const [row, samples] of shots.entries()) {
                for (const [column, index] of samples.entries()) {
                    const filename = `frame-${String(outputIndex.get(index)).padStart(6, "0")}.jpg`;
                    images.push({ input: join(cwd, filename), left: column * FRAME_WIDTH, top: row * (FRAME_HEIGHT + ROW_GAP) });
                }
            }
            sheets.push(
                await sharp({
                    create: { width: FRAME_WIDTH * 3, height: shots.length * (FRAME_HEIGHT + ROW_GAP) - ROW_GAP, channels: 3, background: "#101318" },
                })
                    .composite(images)
                    .jpeg({ quality: 78 })
                    .toBuffer(),
            );
        }
        return { timeline: timeline.map(({ start, end }) => ({ start, end })), sheets };
    } finally {
        await rm(cwd, { recursive: true, force: true });
    }
}

export function videoReverseFrameLegend(timeline: ShotTime[], offset: number) {
    return timeline
        .slice(offset, offset + VIDEO_REVERSE_SHEET_ROWS)
        .map((shot, row) => `第 ${row + 1} 行是镜头 ${offset + row + 1}（${videoReverseTime(shot.start)}–${videoReverseTime(shot.end)}）`)
        .join("\n");
}
