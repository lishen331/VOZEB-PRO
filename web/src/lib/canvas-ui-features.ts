import { formatAccountId, parseAccountId } from "./account-id";

const video1080pAccountPrefix = "canvas-ui-video-1080p-account:";

export function publicCanvasFeatureModules<T extends Record<string, boolean>>(features: T): T {
    const next = { ...features };
    for (const key of Object.keys(next)) if (key.startsWith(video1080pAccountPrefix)) delete next[key];
    return next;
}

export function canvasVideo1080pAccount(features: Record<string, boolean>) {
    const grants = Object.keys(features).filter((key) => key.startsWith(video1080pAccountPrefix) && features[key] === true);
    const account = grants.length === 1 ? grants[0].slice(video1080pAccountPrefix.length) : "";
    return parseAccountId(account) && account === formatAccountId(account) ? account : "";
}

export function setCanvasVideo1080pAccount<T extends Record<string, boolean>>(features: T, account: number | undefined): T {
    const next = publicCanvasFeatureModules(features);
    if (parseAccountId(account)) Object.assign(next, { [`${video1080pAccountPrefix}${formatAccountId(account)}`]: true });
    return next;
}

export const CANVAS_UI_FEATURES = {
    imageCustomResolution: "canvas-ui-image-custom-resolution",
    videoCustomResolution: "canvas-ui-video-custom-resolution",
} as const;
export type CanvasUiFeatureId = (typeof CANVAS_UI_FEATURES)[keyof typeof CANVAS_UI_FEATURES];
export const DEFAULT_CANVAS_UI_FEATURES = Object.fromEntries(Object.values(CANVAS_UI_FEATURES).map((id) => [id, false])) as Record<CanvasUiFeatureId, boolean>;
export function isCanvasUiFeatureEnabled(featureModules: Record<string, boolean> | undefined, id: CanvasUiFeatureId) {
    return featureModules?.[id] === true;
}
