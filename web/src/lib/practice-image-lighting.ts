export const IMAGE_LIGHTING_TOOL = "image-lighting";
export const IMAGE_LIGHTING_TITLE = "图片打光";

export const LIGHT_DIRECTIONS = [
    { label: "左侧", azimuth: 270, elevation: 0 },
    { label: "正面", azimuth: 0, elevation: 0 },
    { label: "右侧", azimuth: 90, elevation: 0 },
    { label: "顶部", azimuth: 0, elevation: 80 },
    { label: "逆光", azimuth: 180, elevation: 0 },
    { label: "底部", azimuth: 0, elevation: -80 },
] as const;

export const LIGHT_STYLES = {
    natural: { label: "自由调光", instruction: "" },
    rembrandt: { label: "伦勃朗光", instruction: "保留典型的颊部三角亮区，明暗过渡自然。" },
    blue: { label: "冷蓝逆光", instruction: "用冷蓝色勾勒主体边缘，保留暗部细节。" },
    sunset: { label: "暖调落日", instruction: "用柔和的橙金色暖光和拉长的阴影营造落日氛围。" },
    noir: { label: "低调电影光", instruction: "压低环境亮度，让主体在深色阴影中有清楚的层次。" },
} as const;

export const DEFAULT_LIGHTING: LightingSettings = { azimuth: 0, elevation: 0, brightness: 50, color: "#ffffff", rim: false, style: "natural" };

export type LightingSettings = {
    azimuth: number;
    elevation: number;
    brightness: number;
    color: string;
    rim: boolean;
    description?: string;
    style: keyof typeof LIGHT_STYLES;
};

export type LightingSnapshot = { settings: LightingSettings; sourceUrl: string };
export type LightingRecord = LightingSnapshot & {
    id: string;
    clientRequestId?: string;
    createdAt: number;
    status: "pending" | "running" | "success" | "error" | "cancelled";
    needsReview?: boolean;
    error?: string;
    image?: { url: string; width: number; height: number; bytes: number; mimeType: string };
};

export function readLightingSettings(value: unknown): LightingSettings | null {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const { azimuth, elevation, brightness, color, rim, style, description } = value as Record<string, unknown>;
    const validAngle = (angle: unknown, lower: number, upper: number): angle is number => typeof angle === "number" && Number.isInteger(angle) && angle >= lower && angle <= upper;
    if (!validAngle(azimuth, 0, 359) || !validAngle(elevation, -90, 90) || !validAngle(brightness, 0, 100)) return null;
    if (typeof color !== "string" || !/^#[0-9a-f]{6}$/i.test(color) || typeof rim !== "boolean" || typeof style !== "string" || !Object.hasOwn(LIGHT_STYLES, style)) return null;
    if (description !== undefined && typeof description !== "string") return null;
    const trimmedDescription = description?.trim();
    return { azimuth, elevation, brightness, color: color.toLowerCase(), rim, style: style as LightingSettings["style"], ...(trimmedDescription ? { description: trimmedDescription } : {}) };
}

export function lightingDirection({ azimuth, elevation }: LightingSettings) {
    if (elevation >= 60) return "顶光";
    if (elevation <= -60) return "底光";
    return ["正面光", "右前侧光", "右侧光", "右后侧光", "逆光", "左后侧光", "左侧光", "左前侧光"][Math.round(azimuth / 45) % 8];
}

export function lightingPrompt(settings: LightingSettings) {
    const { azimuth, elevation, brightness, color, rim, style } = settings;
    return [
        "只为参考图重新打光。保留原图人物身份、表情、服装、姿势、物体、背景、文字、镜头和构图，只改变光影与色温。不要在画面里添加灯具或摄影器材。",
        `主光方向为${lightingDirection(settings)}，以画面观察者为准，方位角 ${azimuth}°，俯仰角 ${elevation}°。高光和阴影要与主光方向一致。`,
        `光源亮度设为 ${brightness}%，50% 为中等亮度。主光颜色为 ${color}。`,
        rim ? "沿主体轮廓加入可辨认的边缘光。" : "",
        LIGHT_STYLES[style].instruction,
        settings.description ? `用户补充的光影要求：${settings.description}` : "",
        "如果风格和明示方向、亮度或颜色冲突，以明示的打光参数为准。",
    ]
        .filter(Boolean)
        .join("\n");
}
