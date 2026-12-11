import { IMAGE_LIGHTING_TOOL, type LightingRecord, type LightingSettings } from "@/lib/practice-image-lighting";

const endpoint = "/api/practice/image-tools";
const history = `${endpoint}?history=${IMAGE_LIGHTING_TOOL}`;

async function request<T>(url: string, options?: RequestInit): Promise<T> {
    const response = await fetch(url, { cache: "no-store", ...options });
    if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new LightingRequestError(data.error || "图片打光请求失败", response.status, data.submissionRejected === true);
    }
    const data = await response.json();
    return data;
}

export function listLightingRecords() {
    return request<{ records: LightingRecord[] }>(history);
}

export type LightingSubmission = { sourceUrl: string; lighting: LightingSettings; clientRequestId: string };

export class LightingRequestError extends Error {
    constructor(
        message: string,
        readonly status: number,
        readonly rejected = false,
    ) {
        super(message);
    }
}

const pendingSubmissions = new Map<string, Promise<string>>();

export function submitLightingTask(submission: LightingSubmission) {
    const { clientRequestId } = submission;
    const existing = pendingSubmissions.get(clientRequestId);
    if (existing) return existing;
    const body = JSON.stringify({ toolId: IMAGE_LIGHTING_TOOL, ...submission });
    const pending = request<{ task: { id: string } }>(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
        // Fetch limits in-flight keepalive bodies to 64 KiB. Larger bodies still use a regular request.
        keepalive: new Blob([body]).size <= 64 * 1024,
    })
        .then(({ task }) => task.id)
        .finally(() => pendingSubmissions.delete(clientRequestId));
    pendingSubmissions.set(clientRequestId, pending);
    return pending;
}
