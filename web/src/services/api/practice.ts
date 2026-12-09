import type { PracticeModuleCapability, PracticeModuleKind, PracticeProjectKind, PracticeSessionMode, PracticeSource } from "@/lib/practice-domain";
import type { IpReference } from "@/lib/ip-library-domain";

export type PracticeProjectSummary = { id: string; title: string; createdAt: string; updatedAt: string; executionProfile: "open-source-practice"; practiceSource: PracticeSource; [key: string]: unknown };
export type PracticeProject = PracticeProjectSummary & { [key: string]: unknown };
export type PracticeSessionResult = { status: "pending" | "running" | "success" | "error" | "cancelled"; text?: string; media?: { kind: "image" | "video" | "audio"; url: string; width?: number; height?: number; durationMs?: number }; error?: string };
export type PracticeSession = {
    id: string;
    title: string;
    module: PracticeModuleKind;
    mode: PracticeSessionMode;
    projectId?: string;
    projectKind?: PracticeProjectKind;
    input: Record<string, unknown>;
    status: "draft" | "queued" | "running" | "success" | "failed" | "cancelled";
    selectedLogicalModelId?: string;
    workflowCode?: string;
    workflowVersion?: number;
    workflowConfigFingerprint?: string;
    workflowAdapterVersion?: number;
    errorCode?: string;
    errorMessage?: string;
    result?: PracticeSessionResult;
    createdAt: string;
    updatedAt: string;
};
export type PracticeProjectInput = { kind: PracticeProjectKind; title: string; source?: PracticeSource; references?: IpReference[] };
export type PracticeSessionInput = {
    module: PracticeModuleKind;
    mode?: PracticeSessionMode;
    title: string;
    input: Record<string, unknown>;
    references?: Array<{ type: "asset"; id: string; inputKey?: string } | IpReference>;
    logicalModelId?: string;
    workflowCode?: string;
    clientRequestId: string;
    projectId?: string;
    projectKind?: PracticeProjectKind;
};

export const practiceApi = {
    getStats() {
        return request<{ total: number }>("/api/practice/stats");
    },
    listModules() {
        return request<{ modules: PracticeModuleCapability[]; projects: Record<PracticeProjectKind, boolean> }>("/api/practice/modules");
    },
    listProjects(input: { kind: PracticeProjectKind; page?: number; pageSize?: number }) {
        const query = new URLSearchParams({ kind: input.kind, page: String(input.page || 1), pageSize: String(input.pageSize || 12) });
        return request<{ kind: PracticeProjectKind; projects: PracticeProjectSummary[]; total: number; page: number; pageSize: number }>(`/api/practice/projects?${query}`);
    },
    createProject(input: PracticeProjectInput) {
        return request<{ kind: PracticeProjectKind; project: PracticeProject }>("/api/practice/projects", { method: "POST", body: JSON.stringify(input) });
    },
    listSessions(input: { page?: number; pageSize?: number; module?: PracticeModuleKind; history?: "multi-angle" } = {}) {
        const query = new URLSearchParams({ page: String(input.page || 1), pageSize: String(input.pageSize || 12), ...(input.module ? { module: input.module } : {}), ...(input.history ? { history: input.history } : {}) });
        return request<{ sessions: PracticeSession[]; total: number; page: number; pageSize: number }>(`/api/practice/sessions?${query}`);
    },
    createSession(input: PracticeSessionInput) {
        return request<{ session: PracticeSession }>("/api/practice/sessions", { method: "POST", body: JSON.stringify(input) });
    },
    getSession(id: string) {
        return request<{ session: PracticeSession }>(`/api/practice/sessions/${encodeURIComponent(id)}`);
    },
    retrySession(id: string) {
        return request<{ session: PracticeSession }>(`/api/practice/sessions/${encodeURIComponent(id)}`, { method: "POST", body: JSON.stringify({ action: "retry" }) });
    },
    deleteSession(id: string) {
        return request<{ success: boolean }>(`/api/practice/sessions/${encodeURIComponent(id)}`, { method: "DELETE" });
    },
    getProject(id: string, kind: PracticeProjectKind) {
        return request<{ kind: PracticeProjectKind; project: PracticeProject }>(`/api/practice/projects/${encodeURIComponent(id)}?kind=${kind}`);
    },
};

async function request<T>(url: string, init: RequestInit = {}) {
    const response = await fetch(url, { cache: "no-store", headers: { "Content-Type": "application/json", ...(init.headers || {}) }, ...init });
    const payload = (await response.json().catch(() => ({}))) as { data?: T; msg?: string };
    if (!response.ok || payload.data === undefined) throw new Error(payload.msg || "练习请求失败");
    return payload.data;
}
