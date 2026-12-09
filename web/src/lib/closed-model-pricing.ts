import { imageQualityBillingKey, imageResolutionBillingKey, imageResolutionFromQuality, imageResolutionFromRequestValue, normalizeImageResolution, type ImageResolution } from "./image-generation-params";

type QualityRates = readonly [low: number, medium: number, high: number];
const APPROVED_IMAGE_TIERS = {
    midjourney: { "1k": [35, 82, 161], "2k": [58, 117, 231], "4k": [82, 184, 348] },
    banana2: { "1k": [45, 105, 207], "2k": [68, 135, 268], "4k": [101, 229, 431] },
    bananaPro: { "1k": [90, 210, 414], "2k": [90, 180, 356], "4k": [161, 363, 685] },
    banana: { "1k": [26, 61, 121] },
    banana2Lite: { "1k": [23, 53, 104] },
} as const satisfies Record<string, Partial<Record<ImageResolution, QualityRates>>>;

function qualityIndex(quality: unknown) {
    const key = imageQualityBillingKey(quality);
    return key === "low" ? 0 : key === "high" ? 2 : 1;
}

export function approvedImageTierPoints(family: keyof typeof APPROVED_IMAGE_TIERS, resolution: ImageResolution, quality: unknown) {
    const tiers: Partial<Record<ImageResolution, QualityRates>> = APPROVED_IMAGE_TIERS[family];
    return tiers[resolution]?.[qualityIndex(quality)];
}

const IMAGE_POINTS = new Map<string, Readonly<Partial<Record<ImageResolution, QualityRates>>>>([
    ["gpt-image-2", { "1k": [15, 35, 69], "2k": [25, 50, 99], "4k": [35, 79, 149] }],
    ["qwen-image-2.1-pro", { "1k": [25, 58, 115], "2k": [42, 83, 165] }],
    ["qwen-image-2.1-turbo", { "1k": [10, 23, 46], "2k": [17, 33, 66] }],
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

export function isMidjourneyImagine(model: string) {
    return logicalId(model) === "mj_imagine";
}

export type MidjourneyPriceTier = `${ImageResolution}:${"low" | "medium" | "high"}`;

export function isMidjourneyPriceTier(tier: string): tier is MidjourneyPriceTier {
    return /^(1k|2k|4k):(low|medium|high)$/.test(tier);
}

export function midjourneyPriceTier(input: { resolution?: string; quality?: string }): MidjourneyPriceTier {
    const resolution = normalizeImageResolution(input.resolution) || imageResolutionFromQuality(input.quality);
    return `${resolution}:${(["low", "medium", "high"] as const)[qualityIndex(input.quality)]}`;
}

export function midjourneyTierPoints(tier: MidjourneyPriceTier, count: number) {
    const [resolution, quality] = tier.split(":");
    return APPROVED_IMAGE_TIERS.midjourney[resolution as ImageResolution][qualityIndex(quality)] * count;
}

export function closedImagePoints(model: string, resolution: unknown, quality: unknown, count: number) {
    const tier = imageResolutionFromRequestValue(resolution) || "1k";
    const id = logicalId(model);
    if (id === "mj_imagine") return APPROVED_IMAGE_TIERS.midjourney[tier][qualityIndex(quality)] * count;
    const rates = id === "nano-banana2" ? APPROVED_IMAGE_TIERS.banana2[tier] : IMAGE_POINTS.get(id)?.[tier];
    return rates ? rates[qualityIndex(quality)] * count : undefined;
}

/** Match the production image request when quoting before the provider payload exists. */
export function quoteClosedImagePoints(input: { model: string; size?: string; resolution?: string; quality?: string }, count: number) {
    if (isMidjourneyImagine(input.model)) return midjourneyTierPoints(midjourneyPriceTier(input), count);
    const size = input.size?.trim().toLowerCase();
    if (logicalId(input.model) === "nano-banana2") {
        // WCAPIS only sends pixels for an explicit size or a resolution paired with a ratio.
        const tier = imageResolutionFromRequestValue(size) || (size && size !== "auto" ? normalizeImageResolution(input.resolution) : undefined);
        const quality = input.quality?.toLowerCase();
        return closedImagePoints(input.model, tier, quality === "low" || quality === "high" ? quality : undefined, count);
    }
    return closedImagePoints(input.model, size === "auto" ? "auto" : imageResolutionBillingKey(input), input.quality, count);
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
