import type {
    AdminSchoolMemberBatchPointsAdjustmentInput,
    AdminSchoolMemberPoints,
    AdminSchoolMemberPointsAdjustmentInput,
    AdminSchoolMemberPointsAdjustmentResult,
    AdminSchoolMemberQuery,
    CreateSchoolInput,
    PageResult,
    SchoolDetail,
    SchoolStatus,
    SchoolSummary,
    UpdateSchoolInput,
} from "@/lib/school-domain";
import type { SchoolPointsBatchInput, SchoolPointsBatchItem, SchoolPointsBatchSummary } from "@/lib/school-points-batch";
import { serializeApiParams } from "@/services/api/request";

export const adminEducationApi = {
    listSchools(input: { page?: number; pageSize?: number; keyword?: string; status?: SchoolStatus } = {}) {
        const query = serializeApiParams(input);
        return request<PageResult<SchoolSummary>>(`/api/admin/schools${query.size ? `?${query.toString()}` : ""}`);
    },
    createSchool(input: CreateSchoolInput) {
        return request<SchoolDetail>("/api/admin/schools", jsonRequest("POST", input));
    },
    getSchool(id: string) {
        return request<SchoolDetail>(`/api/admin/schools/${encodeURIComponent(id)}`);
    },
    updateSchool(id: string, input: UpdateSchoolInput) {
        return request<SchoolDetail>(`/api/admin/schools/${encodeURIComponent(id)}`, jsonRequest("PATCH", input));
    },
    listSchoolMembers(schoolId: string, input: AdminSchoolMemberQuery = {}) {
        const query = serializeApiParams(input);
        return request<PageResult<AdminSchoolMemberPoints>>(`/api/admin/schools/${encodeURIComponent(schoolId)}/members${query.size ? `?${query.toString()}` : ""}`);
    },
    previewSchoolPointsBatch(schoolId: string, input: SchoolPointsBatchInput) {
        return request<SchoolPointsBatchSummary>(schoolPointsBatchPath(schoolId), jsonRequest("POST", input));
    },
    listSchoolPointsBatches(schoolId: string, query: { page: number; batchId?: string; from?: string; to?: string }) {
        return request<PageResult<SchoolPointsBatchSummary>>(`${schoolPointsBatchPath(schoolId)}?${serializeApiParams(query)}`);
    },
    getSchoolPointsBatch(schoolId: string, batchId: string, query: { page: number; filter?: "issues" | "failed" }) {
        return request<{ batch: SchoolPointsBatchSummary; items: PageResult<SchoolPointsBatchItem> }>(`${schoolPointsBatchPath(schoolId, batchId)}?${serializeApiParams(query)}`);
    },
    watchSchoolPointsBatch(schoolId: string, batchId: string) {
        return new EventSource(`${schoolPointsBatchPath(schoolId, batchId)}/events`);
    },
    confirmSchoolPointsBatch(schoolId: string, batchId: string) {
        return request<SchoolPointsBatchSummary>(schoolPointsBatchPath(schoolId, batchId), { method: "POST" });
    },
    adjustSchoolMemberBatchPoints(schoolId: string, input: AdminSchoolMemberBatchPointsAdjustmentInput) {
        return request<{ items: AdminSchoolMemberPointsAdjustmentResult[] }>(`/api/admin/schools/${encodeURIComponent(schoolId)}/members`, jsonRequest("POST", input));
    },
    adjustSchoolMemberPoints(schoolId: string, membershipId: string, input: AdminSchoolMemberPointsAdjustmentInput) {
        return request<AdminSchoolMemberPointsAdjustmentResult>(`/api/admin/schools/${encodeURIComponent(schoolId)}/members/${encodeURIComponent(membershipId)}/points-adjustments`, jsonRequest("POST", input));
    },
};

function schoolPointsBatchPath(schoolId: string, batchId?: string) {
    const base = `/api/admin/schools/${encodeURIComponent(schoolId)}/points-batches`;
    return batchId ? `${base}/${encodeURIComponent(batchId)}` : base;
}

function jsonRequest(method: "POST" | "PATCH", body: unknown): RequestInit {
    return { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}

async function request<T>(url: string, init?: RequestInit) {
    const response = await fetch(url, { cache: "no-store", ...init });
    const payload = (await response.json().catch(() => null)) as { code?: number; data?: T; msg?: string } | null;
    if (!response.ok || !payload || payload.code !== 0 || payload.data === undefined) throw new Error(payload?.msg || "请求失败");
    return payload.data;
}
