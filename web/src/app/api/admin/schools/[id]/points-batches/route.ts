import { hasAllAdminPermissions } from "@/lib/admin-permissions";
import { readJsonBodyResult } from "@/lib/auth/request";
import { getCurrentUser } from "@/lib/auth/session";
import type { SchoolPointsBatchInput } from "@/lib/school-points-batch";
import { isSchoolApiObject, schoolApiError, schoolApiFailure, schoolApiOk } from "@/lib/server/school-api-response";
import { createSchoolPointsPreview, listSchoolPointsBatches } from "@/lib/server/school-points-batch-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Context) {
    const user = await getCurrentUser();
    if (!user) return schoolApiError(401, "请先登录");
    if (!hasAllAdminPermissions(user, ["education.manage", "billing.manage"])) return schoolApiError(403, "学校积分批次需要产教运营和财务管理职责权限");
    const { id } = await params;
    const query = new URL(request.url).searchParams;
    const from = query.get("from") || undefined;
    const to = query.get("to") || undefined;
    if ([from, to].some((date) => date && !Number.isFinite(Date.parse(date))) || (from && to && Date.parse(from) >= Date.parse(to))) return schoolApiError(400, "时间范围无效");
    const page = Number(query.get("page"));
    try {
        return schoolApiOk(await listSchoolPointsBatches(user.id, id, { id: query.get("batchId")?.trim(), page: Number.isSafeInteger(page) && page > 0 ? page : 1, from, to }));
    } catch (error) {
        return schoolApiFailure(error, "读取学校积分批次失败");
    }
}

export async function POST(request: Request, { params }: Context) {
    const user = await getCurrentUser();
    if (!user) return schoolApiError(401, "请先登录");
    if (!hasAllAdminPermissions(user, ["education.manage", "billing.manage"])) return schoolApiError(403, "学校积分批次需要产教运营和财务管理职责权限");
    const { id } = await params;
    const body = await readJsonBodyResult<SchoolPointsBatchInput>(request);
    if (!body.ok) return schoolApiError(body.status, body.message);
    if (!isSchoolApiObject(body.data)) return schoolApiError(400, "请求参数无效");
    try {
        return schoolApiOk(await createSchoolPointsPreview(user.id, id, body.data));
    } catch (error) {
        return schoolApiFailure(error, "生成积分批次预览失败");
    }
}
