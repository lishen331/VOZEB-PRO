import { hasAllAdminPermissions } from "@/lib/admin-permissions";
import { getCurrentUser } from "@/lib/auth/session";
import { schoolApiError, schoolApiFailure, schoolApiOk } from "@/lib/server/school-api-response";
import { confirmSchoolPointsBatch, getSchoolPointsBatch } from "@/lib/server/school-points-batch-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string; batchId: string }> };

export async function GET(request: Request, { params }: Context) {
    const user = await getCurrentUser();
    if (!user) return schoolApiError(401, "请先登录");
    if (!hasAllAdminPermissions(user, ["education.manage", "billing.manage"])) return schoolApiError(403, "学校积分批次需要产教运营和财务管理职责权限");
    const { id, batchId } = await params;
    const query = new URL(request.url).searchParams;
    const page = Number(query.get("page"));
    const filter = query.get("filter");
    if (filter !== null && filter !== "issues" && filter !== "failed") return schoolApiError(400, "筛选条件无效");
    try {
        return schoolApiOk(await getSchoolPointsBatch(user.id, id, batchId, { page: Number.isSafeInteger(page) && page > 0 ? page : 1, filter: filter ?? undefined }));
    } catch (error) {
        return schoolApiFailure(error, "读取积分批次明细失败");
    }
}

export async function POST(_request: Request, { params }: Context) {
    const user = await getCurrentUser();
    if (!user) return schoolApiError(401, "请先登录");
    if (!hasAllAdminPermissions(user, ["education.manage", "billing.manage"])) return schoolApiError(403, "学校积分批次需要产教运营和财务管理职责权限");
    const { id, batchId } = await params;
    try {
        return schoolApiOk(await confirmSchoolPointsBatch(user.id, id, batchId));
    } catch (error) {
        return schoolApiFailure(error, "确认积分批次失败");
    }
}
