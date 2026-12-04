import type { SystemChannelAdvancedConfig } from "@/lib/auth/store";
import type { LogicalModelCapability } from "@/lib/auth/store";
import { channelProtocolDefinition, protocolModelConfig } from "@/lib/channel-protocol-registry";
import { hasProviderReadSignatureShape, isProviderMediaAssetUrl } from "@/lib/reference-asset-url";
import type { VideoGenerationReference, VideoReferenceRole } from "@/lib/video-reference-contract";

type TemplateValues = Record<string, unknown>;

export function videoPollingPolicy(globalAiOpc: boolean) {
    return globalAiOpc ? { attempts: 40, intervalMs: 30_000 } : { attempts: 180, intervalMs: 2_500 };
}

export function providerCreatePaths(config: SystemChannelAdvancedConfig | undefined, fallbacks: string[]) {
    return uniquePaths(config?.createPath ? [config.createPath] : fallbacks);
}

export function resolvedProviderCreatePaths(config: SystemChannelAdvancedConfig | undefined, capability: LogicalModelCapability, fallbacks: string[]) {
    const configured = config?.createPath?.trim();
    if (configured) return providerCreatePaths(config, fallbacks);
    const protocol = config?.protocol || "auto";
    const definition = channelProtocolDefinition(protocol);
    const presetPath = definition.strict ? protocolModelConfig(protocol, capability)?.createPath : undefined;
    return uniquePaths(presetPath ? [presetPath] : fallbacks);
}

export function providerQueryPaths(config: SystemChannelAdvancedConfig | undefined, taskId: string, fallbacks: string[], taskIdInBody = false) {
    const configured = config?.queryPath?.trim();
    return uniquePaths(configured ? [providerTaskPath(configured, taskId, !taskIdInBody)] : fallbacks);
}

export function buildProviderRequest(template: string | undefined, defaults: Record<string, unknown>, values: TemplateValues) {
    if (!template?.trim()) return defaults;
    return renderProviderRequest(template, values);
}

export function buildVideoProviderRequest(template: string | undefined, defaults: Record<string, unknown>, values: TemplateValues) {
    if (!template?.trim()) return defaults;
    return renderProviderRequest(template, values, alignVideoProviderFields);
}

/**
 * Upstreams that set `referenceModeExclusive` reject a request carrying both keyframes
 * (`image_url` / `end_image_url`) and multi-image references (`image_urls`). Pick one group
 * from what the task actually has: a first frame means keyframe mode, otherwise multi-image.
 * Channels without the flag are returned untouched, so their behaviour cannot change.
 *
 * The same split applies to the `content` array (`videoReferenceContent`): MiniMax H3 rejects
 * `first_frame` / `last_frame` mixed with `reference_image` / `reference_video` /
 * `reference_audio`, and the flat-key cleanup cannot reach inside that array.
 */
export function applyExclusiveVideoReferenceMode<T extends TemplateValues>(values: T, options: { exclusive: boolean; hasFirstFrame: boolean; hasLastFrame?: boolean }): T {
    if (!options.exclusive) return values;
    const next: TemplateValues = { ...values };
    if (options.hasFirstFrame) {
        for (const key of MULTI_IMAGE_REFERENCE_KEYS) delete next[key];
        if (!options.hasLastFrame) {
            for (const key of LAST_FRAME_REFERENCE_KEYS) delete next[key];
        }
        retainContentRoles(next, KEYFRAME_CONTENT_ROLES);
        return next as T;
    }
    for (const key of KEYFRAME_REFERENCE_KEYS) delete next[key];
    retainContentRoles(next, REFERENCE_CONTENT_ROLES);
    return next as T;
}

const MULTI_IMAGE_REFERENCE_KEYS = ["images", "image_urls", "reference_images"] as const;
const LAST_FRAME_REFERENCE_KEYS = ["end_image_url", "last_frame", "last_frame_url"] as const;
const KEYFRAME_REFERENCE_KEYS = ["image_url", "image", "first_frame", "first_frame_url", ...LAST_FRAME_REFERENCE_KEYS] as const;
const KEYFRAME_CONTENT_ROLES = new Set(["first_frame", "last_frame"]);
const REFERENCE_CONTENT_ROLES = new Set(["reference_image", "reference_video", "reference_audio"]);

/** Drops `content` items whose `role` belongs to the other reference family; unroled items (text) stay. */
function retainContentRoles(values: TemplateValues, roles: ReadonlySet<string>) {
    if (!Array.isArray(values.content)) return;
    values.content = values.content.filter((item) => {
        const role = item && typeof item === "object" ? (item as { role?: unknown }).role : undefined;
        return typeof role !== "string" || roles.has(role);
    });
}

export function assertReferenceUrls(config: SystemChannelAdvancedConfig | undefined, references: Array<{ url?: string }>, publicUrlRequired = false) {
    if (!references.length) return;
    const ruleRequiresPublicUrl = /公网|public|next_public_site_url|must.*\burl\b|\burl\b.*only|必须.*\burl\b|仅.*\burl\b|只.*\burl\b/i.test(config?.referenceRule || "");
    if (!publicUrlRequired && !ruleRequiresPublicUrl) return;
    if (references.some((reference) => !isExternallyReachableReferenceUrl(reference.url || "") || isUnsignedReferenceAssetUrl(reference.url || ""))) {
        throw new Error("当前渠道无法读取站内参考素材，请联系管理员检查站点部署地址");
    }
}

function isUnsignedReferenceAssetUrl(value: string) {
    return isProviderMediaAssetUrl(value) && !hasProviderReadSignatureShape(value);
}

function renderProviderRequest(template: string, values: TemplateValues, align?: (payload: Record<string, unknown>, values: TemplateValues) => Record<string, unknown>) {
    let parsed: unknown;
    try {
        parsed = JSON.parse(template);
    } catch {
        throw new Error("高级请求模板必须是有效 JSON");
    }
    const rendered = renderTemplateValue(parsed, values);
    if (!rendered || typeof rendered !== "object" || Array.isArray(rendered)) throw new Error("高级请求模板必须是 JSON 对象");
    const normalized = align ? align(rendered as Record<string, unknown>, values) : rendered;
    return pruneEmptyReferenceFields(normalized) as Record<string, unknown>;
}

export function readProviderString(value: unknown, configuredPath: string | undefined, fallbackKeys: string[]) {
    const configured = readProviderValue(value, configuredPath);
    if (typeof configured === "string" && configured.trim()) return configured.trim();
    if (typeof configured === "number") return String(configured);
    return findString(value, new Set(fallbackKeys));
}

export function readProviderValue(value: unknown, configuredPath: string | undefined) {
    for (const path of (configuredPath || "")
        .split(/\s+\/\s+/)
        .map((item) => item.trim())
        .filter(Boolean)) {
        const configured = readFieldPath(value, path);
        if (configured !== undefined && configured !== null) return configured;
    }
    return undefined;
}

export function readProviderError(value: unknown) {
    // Providers often wrap a terminal failure in a success envelope. Prefer
    // the explicit failure fields over a generic outer `message` such as
    // "success", otherwise the real reason is lost in the caller.
    const explicitFailure = findString(value, PROVIDER_FAILURE_KEYS);
    return explicitFailure || findString(value, PROVIDER_ERROR_KEYS);
}

/**
 * 任务查询请求的方法与请求体。
 *
 * 未声明 `queryMethod` 时返回 GET 且不带 body，与历史行为完全一致；
 * 只有渠道显式声明 POST 才改变请求形状（例如自建网关只接受 POST body 里的 taskId）。
 */
export function buildProviderQueryRequest(config: SystemChannelAdvancedConfig | undefined, taskId: string): { method: "GET" | "POST"; body?: string; headers: Record<string, string> } {
    if (config?.queryMethod !== "POST") return { method: "GET", headers: {} };
    const template = config.queryBodyTemplate?.trim() || '{"taskId":"{{taskId}}"}';
    const rendered = template.replace(/\{\{\s*(?:taskId|task_id|id)\s*\}\}|\{(?:taskId|task_id|id)\}|:(?:taskId|task_id|id)\b/gi, () => JSON.stringify(taskId).slice(1, -1));
    return { method: "POST", body: rendered, headers: { "content-type": "application/json" } };
}

/**
 * 带渠道成功码的成功/失败判定。
 *
 * 渠道声明了 `successCodes` 且响应 `code` 命中时直接判定成功并短路——必须在关键词匹配
 * 之前短路，因为这类网关的成功响应本身带 `msg:"ok"`，会被下面的关键词规则误判为失败。
 * 未声明 `successCodes` 时完全回落到 `isProviderBusinessError`，存量渠道行为不变。
 */
export function isProviderResponseFailure(value: unknown, successCodes?: readonly string[], strictCode = false) {
    if (successCodes?.length && value && typeof value === "object" && !Array.isArray(value)) {
        const record = value as Record<string, unknown>;
        const code = record.code;
        if (code !== undefined && code !== null && code !== "") {
            const normalized = String(code).trim().toLowerCase();
            if (successCodes.some((item) => item.trim().toLowerCase() === normalized)) return strictCode && (record.ok === false || record.success === false || Boolean(findString(value, PROVIDER_FAILURE_KEYS)));
            if (strictCode) return true;
        }
    }
    return isProviderBusinessError(value);
}

export function isProviderBusinessError(value: unknown) {
    if (!value || typeof value !== "object") return false;
    const record = value as Record<string, unknown>;
    if (record.ok === false || record.success === false) return true;

    // A non-empty fail_reason/failure_reason is already a provider decision;
    // do not require English/Chinese keywords in an arbitrary provider code.
    if (findString(value, PROVIDER_FAILURE_KEYS)) return true;

    const message = readProviderError(value);
    if (message && /失败|错误|无效|未授权|验证|禁止|过期|不足|不存在|拒绝|异常|error|fail|invalid|unauthorized|forbidden|expired|insufficient|not found|denied|unsupported/i.test(message)) return true;

    const code = record.code;
    if (code === undefined || code === null || code === "" || !message) return false;
    const normalized = String(code).trim().toLowerCase();
    return !["0", "200", "201", "202", "ok", "success"].includes(normalized);
}

export function assertReferenceCapabilities(config: SystemChannelAdvancedConfig | undefined, references: Array<{ type?: string }>) {
    if (!config || !references.length) return;
    const unsupported = references.find((reference) => (reference.type === "image" ? !config.supportsReferenceImage : reference.type === "video" ? !config.supportsReferenceVideo : reference.type === "audio" ? !config.supportsReferenceAudio : false));
    if (unsupported) throw new Error(`当前渠道未启用${unsupported.type === "image" ? "参考图" : unsupported.type === "video" ? "参考视频" : "参考音频"}能力`);
}

export function assertVideoReferenceRoles(config: SystemChannelAdvancedConfig | undefined, references: readonly VideoGenerationReference[], declaredRoles?: readonly VideoReferenceRole[]) {
    const requestedRoles = Array.from(new Set(references.map((reference) => reference.role).filter((role): role is "first_frame" | "last_frame" => role === "first_frame" || role === "last_frame")));
    if (!requestedRoles.length) return;
    const protocol = config?.protocol || "auto";
    const supported = new Set<VideoReferenceRole>(
        declaredRoles ||
            (protocol === "wcapis-seedance" ||
            protocol === "agnes" ||
            protocol === "seedance" ||
            protocol === "volcengine-video" ||
            protocol === "seedance-special" ||
            protocol === "modelbay-seedance" ||
            protocol === "tuzi-seedance" ||
            protocol === "mohui-seedance"
                ? ["reference", "first_frame", "last_frame"]
                : protocol === "yumeng"
                  ? templateVideoReferenceRoles(config?.requestTemplate)
                  : protocol === "openai" || protocol === "newapi" || protocol === "sub2api"
                    ? ["reference", "first_frame"]
                    : protocol === "custom" || protocol === "compatible" || protocol === "auto"
                      ? templateVideoReferenceRoles(config?.requestTemplate)
                      : ["reference"]),
    );
    const unsupported = requestedRoles.find((role) => !supported.has(role));
    if (unsupported) throw new Error(unsupported === "last_frame" ? "当前视频模型不支持尾帧输入" : "当前视频模型不支持显式首帧输入");
}

export function templateVideoReferenceRoles(template: string | undefined): VideoReferenceRole[] {
    const value = template || "";
    const structured = /\{\{\s*references\s*\}\}/i.test(value);
    return [
        "reference" as const,
        ...(structured || /\{\{\s*(?:first_frame|first_frame_url)\s*\}\}/i.test(value) ? (["first_frame"] as const) : []),
        ...(structured || /\{\{\s*(?:last_frame|last_frame_url)\s*\}\}/i.test(value) ? (["last_frame"] as const) : []),
    ];
}

export function providerTaskPath(path: string, taskId: string, appendId = true) {
    const encoded = encodeURIComponent(taskId);
    const rendered = path.replace(/\{\{\s*(?:taskId|task_id|id)\s*\}\}|\{(?:taskId|task_id|id)\}|:(?:taskId|task_id|id)\b/gi, encoded);
    if (rendered !== path || !appendId) return rendered;
    const separator = path.includes("?") ? "&" : path.endsWith("/") ? "" : "/";
    return `${path}${separator}${encoded}`;
}

function renderTemplateValue(value: unknown, values: TemplateValues): unknown {
    if (Array.isArray(value)) return value.map((item) => renderTemplateValue(item, values));
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, renderTemplateValue(item, values)]));
    if (typeof value !== "string") return value;
    const exact = value.match(/^\{\{\s*([\w.]+)\s*\}\}$/);
    if (exact) return Object.prototype.hasOwnProperty.call(values, exact[1]) ? values[exact[1]] : value;
    return value.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (match, key: string) => String(values[key] ?? match));
}

function alignVideoProviderFields(payload: Record<string, unknown>, values: TemplateValues): Record<string, unknown> {
    return Object.fromEntries(
        Object.entries(payload).map(([key, current]) => {
            const normalizedKey = normalizeFieldKey(key);
            const dynamicValueKey = VIDEO_DYNAMIC_VALUE_KEYS[normalizedKey];
            if (dynamicValueKey && values[dynamicValueKey] !== undefined) {
                const value = values[dynamicValueKey];
                return [key, normalizedKey === "seconds" && typeof current === "string" ? String(value) : value];
            }
            const referenceValueKey = VIDEO_REFERENCE_VALUE_KEYS[normalizedKey];
            if (referenceValueKey && shouldAlignReferenceTemplateValue(current)) return [key, values[referenceValueKey]];
            return [key, current && typeof current === "object" && !Array.isArray(current) ? alignVideoProviderFields(current as Record<string, unknown>, values) : current];
        }),
    );
}

function shouldAlignReferenceTemplateValue(value: unknown): boolean {
    if (typeof value === "string") return !value.trim() || value.includes("{{") || /^https?:\/\/(?:\.{3}|(?:your-cdn|example)\.com)(?:\/|$)/i.test(value.trim());
    if (Array.isArray(value)) return !value.length || value.some(shouldAlignReferenceTemplateValue);
    if (!value || typeof value !== "object") return false;
    return Object.values(value).some(shouldAlignReferenceTemplateValue);
}

function isExternallyReachableReferenceUrl(value: string) {
    if (/^assetId:\/\/[a-zA-Z0-9._:-]+$/i.test(value)) return true;
    try {
        const url = new URL(value);
        if (url.protocol !== "http:" && url.protocol !== "https:") return false;
        const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
        if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return false;
        if (host.includes(":")) return host !== "::1" && host !== "::" && !/^(?:fc|fd|fe8|fe9|fea|feb)/i.test(host);
        const match = host.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
        if (!match) return true;
        const [a, b] = match.slice(1).map(Number);
        return a !== 0 && a !== 10 && a !== 127 && a < 224 && !(a === 100 && b >= 64 && b <= 127) && !(a === 169 && b === 254) && !(a === 172 && b >= 16 && b <= 31) && !(a === 192 && b === 168) && !(a === 198 && (b === 18 || b === 19));
    } catch {
        return false;
    }
}

function pruneEmptyReferenceFields(value: unknown): unknown {
    if (Array.isArray(value)) {
        // An entry such as `{"image":"{{image}}"}` with no reference collapses to `{}`.
        // Some upstreams (Qwen content arrays) reject an empty object, so drop the
        // husk the same way an empty reference field is dropped.
        return value.map(pruneEmptyReferenceFields).filter((item) => !isEmptyReferenceHusk(item));
    }
    if (!value || typeof value !== "object") return value;
    const entries = Object.entries(value).flatMap(([key, item]) => {
        if (item === undefined) return [];
        const next = REFERENCE_FIELD_KEYS.has(normalizeFieldKey(key)) ? normalizeReferenceValue(item) : pruneEmptyReferenceFields(item);
        return next === EMPTY_REFERENCE ? [] : [[key, next] as const];
    });
    return Object.fromEntries(entries);
}

function isEmptyReferenceHusk(value: unknown) {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value) && Object.keys(value as Record<string, unknown>).length === 0;
}

function normalizeReferenceValue(value: unknown): unknown {
    if (value === null || value === undefined) return EMPTY_REFERENCE;
    if (typeof value === "string") {
        const text = value.trim();
        return !text || /^\{\{[^{}]+\}\}$/.test(text) || /^https?:\/\/\.{3}(?:\/|$)/i.test(text) ? EMPTY_REFERENCE : value;
    }
    if (Array.isArray(value)) {
        const items = value.map(normalizeReferenceValue).filter((item) => item !== EMPTY_REFERENCE);
        return items.length ? items : EMPTY_REFERENCE;
    }
    if (typeof value !== "object") return value;
    const source = Object.entries(value);
    const entries = source.flatMap(([key, item]) => {
        const normalizedKey = normalizeFieldKey(key);
        const next = REFERENCE_FIELD_KEYS.has(normalizedKey) || REFERENCE_VALUE_KEYS.has(normalizedKey) ? normalizeReferenceValue(item) : pruneEmptyReferenceFields(item);
        return next === EMPTY_REFERENCE ? [] : [[key, next] as const];
    });
    if (!entries.length || entries.every(([key]) => REFERENCE_METADATA_KEYS.has(normalizeFieldKey(key)))) return EMPTY_REFERENCE;
    const hadReferenceValue = source.some(([key]) => REFERENCE_FIELD_KEYS.has(normalizeFieldKey(key)) || REFERENCE_VALUE_KEYS.has(normalizeFieldKey(key)));
    const hasReferenceValue = entries.some(([key]) => REFERENCE_FIELD_KEYS.has(normalizeFieldKey(key)) || REFERENCE_VALUE_KEYS.has(normalizeFieldKey(key)));
    return hadReferenceValue && !hasReferenceValue ? EMPTY_REFERENCE : Object.fromEntries(entries);
}

function normalizeFieldKey(key: string) {
    return key.replace(/[^a-z0-9]/gi, "").toLowerCase();
}

function readFieldPath(value: unknown, path: string) {
    const parts = path
        .replace(/^\$\.?/, "")
        .replace(/\[(\d+)\]/g, ".$1")
        .split(".")
        .map((item) => item.trim())
        .filter(Boolean);
    let current = value;
    for (const part of parts) {
        if (!current || typeof current !== "object") return undefined;
        current = (current as Record<string, unknown>)[part];
    }
    return current;
}

function findString(value: unknown, keys: Set<string>, depth = 0): string {
    if (!value || depth > 6) return "";
    if (Array.isArray(value)) {
        for (const item of value) {
            const found = findString(item, keys, depth + 1);
            if (found) return found;
        }
        return "";
    }
    if (typeof value !== "object") return "";
    const record = value as Record<string, unknown>;
    for (const [key, item] of Object.entries(record)) {
        if (keys.has(key) && (typeof item === "string" || typeof item === "number") && String(item).trim()) return String(item).trim();
    }
    for (const item of Object.values(record)) {
        const found = findString(item, keys, depth + 1);
        if (found) return found;
    }
    return "";
}

function uniquePaths(paths: string[]) {
    return Array.from(
        new Set(
            paths
                .map((path) => path.trim())
                .filter(Boolean)
                .map((path) => (path.startsWith("/") ? path : `/${path}`)),
        ),
    );
}

const EMPTY_REFERENCE = Symbol("empty-reference");
const PROVIDER_FAILURE_KEYS = new Set(["fail_reason", "failReason", "failure_reason", "failureReason", "failedReason"]);
const PROVIDER_ERROR_KEYS = new Set(["error_message", "errorMessage", "error", "msg", "message", "detail"]);
const REFERENCE_FIELD_KEYS = new Set([
    "image",
    "images",
    "imageurl",
    "imageurls",
    "inputimage",
    "inputimages",
    "inputreference",
    "inputreferences",
    "refassets",
    "reference",
    "references",
    "referenceimage",
    "referenceimages",
    "referenceimageurls",
    "referencevideourls",
    "firstframeurl",
    "startimage",
    "endimage",
    "firstframeimage",
    "firstimage",
    "lastframeurl",
    "lastframeimage",
    "lastimage",
    "video",
    "videos",
    "inputvideo",
    "inputvideos",
    "referencevideo",
    "referencevideos",
    "audio",
    "audios",
    "inputaudio",
    "inputaudios",
    "referenceaudio",
    "referenceaudios",
]);
const REFERENCE_VALUE_KEYS = new Set(["url", "uri", "src", "data", "base64", "b64json", "id", "assetid", "imageurl", "videourl", "audiourl"]);
const REFERENCE_METADATA_KEYS = new Set(["type", "kind", "role", "mimetype", "name"]);
const VIDEO_DYNAMIC_VALUE_KEYS: Record<string, string> = {
    model: "model",
    prompt: "prompt",
    duration: "duration",
    seconds: "seconds",
    ratio: "ratio",
    aspectratio: "aspect_ratio",
    resolution: "resolution",
    quality: "quality",
    size: "size",
    width: "width",
    height: "height",
};
const VIDEO_REFERENCE_VALUE_KEYS: Record<string, string> = {
    image: "image",
    imageurl: "image",
    inputimage: "image",
    referenceimage: "image",
    firstframeurl: "first_frame",
    firstframeimage: "first_frame",
    firstimage: "first_frame",
    startimage: "first_frame",
    lastframeurl: "last_frame",
    lastframeimage: "last_frame",
    lastimage: "last_frame",
    endimage: "last_frame",
    images: "images",
    imageurls: "images",
    inputimages: "images",
    inputreference: "images",
    inputreferences: "images",
    referenceimages: "images",
    referenceimageurls: "images",
    video: "video",
    referencevideo: "video",
    videos: "videos",
    referencevideos: "videos",
    referencevideourls: "videos",
    audio: "audio",
    referenceaudio: "audio",
    audios: "audios",
    referenceaudios: "audios",
    referenceaudiourls: "audios",
    refassets: "references",
    reference: "references",
    references: "references",
};
