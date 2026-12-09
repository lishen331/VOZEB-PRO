import { imageQualityBillingKey, imageResolutionFromRequestValue, type ImageResolution } from "./image-generation-params";

type QualityRates = Readonly<Record<"low" | "medium" | "high", number>>;
const IMAGE_POINTS = new Map<string, Readonly<Partial<Record<ImageResolution, QualityRates>>>>([
    ["gpt-image-2", { "1k": { low: 15, medium: 35, high: 69 }, "2k": { low: 25, medium: 50, high: 99 }, "4k": { low: 35, medium: 79, high: 149 } }],
    ["qwen-image-2.1-pro", { "1k": { low: 25, medium: 58, high: 115 }, "2k": { low: 42, medium: 83, high: 165 } }],
    ["qwen-image-2.1-turbo", { "1k": { low: 10, medium: 23, high: 46 }, "2k": { low: 17, medium: 33, high: 66 } }],
]);
const VIDEO_STANDARD = { "480": 39, "720": 85, "1080": 211 };
const VIDEO_POINTS = new Map<string, Readonly<Partial<Record<string, number>>>>([
    ["cdance2.0-0807", VIDEO_STANDARD],
    ["doubao-seedance-2-0-260128", VIDEO_STANDARD],
    ["cdance2.0-mini-0807", { "480": 20, "720": 42 }],
    ["cdance2.0-fast-0807", { "480": 32, "720": 68 }],
]);

function logicalId(model: string) {
    const separator = model.indexOf("::");
    return (separator >= 0 ? model.slice(separator + 2) : model).trim().toLowerCase();
}

export function closedImagePoints(model: string, resolution: unknown, quality: unknown, count: number) {
    const tier = imageResolutionFromRequestValue(resolution) || "1k";
    const rates = IMAGE_POINTS.get(logicalId(model))?.[tier];
    if (!rates) return undefined;
    const key = imageQualityBillingKey(quality);
    return rates[key === "low" || key === "high" ? key : "medium"] * count;
}

export function normalizeClosedVideoResolution(value: unknown) {
    const key = String(value || "720")
        .trim()
        .toLowerCase()
        .replace(/p$/, "");
    if (key === "low") return "480";
    if (key === "auto" || key === "medium" || key === "high") return "720";
    return key || "720";
}

/** undefined = no override; null = this model has no price for this resolution. */
export function closedVideoPoints(model: string, resolution: unknown, duration: unknown, smartSeconds = 15) {
    const table = VIDEO_POINTS.get(logicalId(model));
    if (!table) return undefined;
    const resolutionKey = normalizeClosedVideoResolution(resolution);
    const unit = table[resolutionKey];
    // Keep separately offered tiers (e.g. WCAPIS 4K) on the existing tariff. The screenshot marks Mini/Fast 1080P specifically as unavailable.
    if (typeof unit !== "number") return resolutionKey === "1080" ? null : undefined;
    const seconds = Number(duration);
    const wholeSeconds = Number.isFinite(seconds) && seconds > 0 ? Math.max(1, Math.floor(seconds)) : 5;
    return unit * (seconds === -1 ? smartSeconds : wholeSeconds);
}
