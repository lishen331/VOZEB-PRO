export const VIDEO_REVERSE_TITLE = "视频反推提示词";
export const VIDEO_REVERSE_PATH = "/practice/video-reverse-prompt";
export const VIDEO_REVERSE_TOOL = "video-reverse-prompt";
// Match the platform's short reference-video duration and the existing video-analysis download budget.
export const VIDEO_REVERSE_MAX_SECONDS = 15;
export const VIDEO_REVERSE_MAX_BYTES = 24_000_000;

export type ShotTime = { start: number; end: number };
export type VideoReverseShot = ShotTime & { picture: string; action: string; camera: string };
export type VideoReverseResult = { overview: string; shots: VideoReverseShot[] };
export type VideoReverseSource = { sourceKey: string; fileName: string; note: string };
export type VideoReverseRecord = VideoReverseSource & {
    id: string;
    status: "pending" | "running" | "success" | "error" | "cancelled";
    needsReview?: boolean;
    createdAt: number;
    result?: VideoReverseResult;
    error?: string;
};

export function videoReverseTime(seconds: number) {
    const milliseconds = Math.round(seconds * 1000);
    const minutes = String(Math.floor(milliseconds / 60_000)).padStart(2, "0");
    const remainder = ((milliseconds % 60_000) / 1000).toFixed(3).padStart(6, "0");
    return `${minutes}:${remainder}`;
}

export function readVideoReverseResult(value: unknown, timeline?: ShotTime[]): VideoReverseResult | null {
    if (!value || typeof value !== "object") return null;
    const { overview, shots } = value as { overview?: unknown; shots?: unknown };
    if (!text(overview) || !Array.isArray(shots) || !shots.length || (timeline && shots.length !== timeline.length)) return null;
    const result: VideoReverseShot[] = [];
    for (const [index, item] of shots.entries()) {
        if (!item || typeof item !== "object") return null;
        const { picture, action, camera } = item as Record<string, unknown>;
        const { start, end } = (timeline?.[index] ?? item) as ShotTime;
        if (!text(picture) || !text(action) || !text(camera) || !Number.isFinite(start) || !Number.isFinite(end) || start !== (result.at(-1)?.end ?? 0) || end <= start) return null;
        result.push({ start, end, picture: text(picture), action: text(action), camera: text(camera) });
    }
    return { overview: text(overview), shots: result };
}

function text(value: unknown) {
    return typeof value === "string" ? value.trim() : "";
}

export function renderVideoReversePrompt(result: VideoReverseResult) {
    return [result.overview, ...result.shots.map((shot) => `${videoReverseTime(shot.start)}–${videoReverseTime(shot.end)} 画面：${shot.picture}。动作：${shot.action}。镜头：${shot.camera}`)].join("\n\n");
}
