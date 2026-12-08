import { normalizeImageResolution } from "@/lib/image-generation-params";
import { parseImageDimensions } from "@/lib/image-size";
import { GenerationSubmissionSafeFailure } from "@/lib/server/generation-submission-error";

const LONG_EDGE = { "1k": 1024, "2k": 2048, "4k": 3840 };
const RATIOS = new Set(["1:1", "2:3", "3:2", "4:3", "3:4", "16:9", "9:16", "21:9", "9:21"]);

export function wcapisImageOptions(config: { size?: string; resolution?: string; quality?: string }) {
    const quality = config.quality?.toLowerCase();
    const value = config.size?.trim().toLowerCase() || "auto";
    const resolution = normalizeImageResolution(config.resolution);
    const exact = parseImageDimensions(value);
    let dimensions = exact;
    const aspectRatio = RATIOS.has(value) ? value : undefined;
    if (!exact && value !== "auto" && !aspectRatio) throw new GenerationSubmissionSafeFailure("WCAPIS 图片画幅不受支持");
    if (aspectRatio && resolution) {
        if (resolution === "4k" && !["16:9", "9:16", "21:9", "9:21"].includes(aspectRatio)) {
            throw new GenerationSubmissionSafeFailure("WCAPIS 4K 图片仅支持 16:9、9:16、21:9、9:21");
        }
        const [x, y] = aspectRatio.split(":").map(Number);
        const max = Math.max(x, y);
        const edge = Math.max(LONG_EDGE[resolution], Math.ceil(Math.sqrt((655_360 * max) / Math.min(x, y)) / 16) * 16);
        const align = (side: number) => Math.round((edge * side) / max / 16) * 16;
        dimensions = { width: align(x), height: align(y) };
        if (dimensions.width * dimensions.height < 655_360) {
            if (x < y) dimensions.width += 16;
            else dimensions.height += 16;
        }
    }
    let size: string | undefined;
    if (dimensions) {
        const { width, height } = dimensions;
        if (width % 16 || height % 16 || Math.max(width, height) > 3840 || Math.max(width, height) > 3 * Math.min(width, height) || width * height < 655_360 || width * height > 8_294_400) {
            throw new GenerationSubmissionSafeFailure("WCAPIS 图片尺寸超出上游允许范围");
        }
        size = `${width}x${height}`;
    }
    return { size, aspectRatio, quality: quality && ["low", "medium", "high"].includes(quality) ? quality : undefined };
}
