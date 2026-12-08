import { apiError, apiSuccess } from "@/app/api/_shared/api-response";
import { ensurePostgresSchema, getDatabaseProvider } from "@/lib/server/database";
import { getInstallStatus } from "@/lib/server/install-status";
import { isAuthorizedWorkerRequest, isWorkerTokenConfigured } from "@/lib/server/maintenance-auth";
import { runSchoolPointsBatch, runSchoolPointsBatchWhenReady } from "@/lib/server/school-points-batch-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
    if (!isWorkerTokenConfigured()) return apiError(503, "Worker 令牌未配置或未与维护令牌分离");
    if (!isAuthorizedWorkerRequest(request)) return apiError(401, "Worker 认证失败");
    try {
        if (getDatabaseProvider() !== "postgres" || !(await getInstallStatus()).database.schemaReady) return apiSuccess({ claimed: 0 });
        await ensurePostgresSchema();
        // Use the same work limit as billing's existing maintenance lane.
        const wait = new URL(request.url).searchParams.get("wait") === "1";
        return apiSuccess(wait ? await runSchoolPointsBatchWhenReady(10, request.signal) : await runSchoolPointsBatch(10));
    } catch (error) {
        console.error("School points batch processing failed", error);
        return apiError(500, "积分批次处理失败");
    }
}
