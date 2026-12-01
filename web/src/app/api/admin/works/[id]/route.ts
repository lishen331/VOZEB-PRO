import { hasAdminPermission } from "@/lib/admin-permissions";
import { getCurrentUser } from "@/lib/auth/session";
import { readJsonBodyResult } from "@/lib/auth/request";
import { auditActorFromRequest, safeRecordAuditLog } from "@/lib/server/audit-log-store";
import { deleteWorkPublicationForAdmin, getOfficialWorkForAdmin, updateOfficialWorkDraft, type OfficialWorkDraftInput } from "@/lib/server/work-publication-service";
import { forbidden, unauthorized, workPublicationError, workPublicationOk } from "@/app/api/_shared/work-publication-response";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string }> };

export async function GET(_request: Request, context: Context) {
    const user = await getCurrentUser();
    if (!user) return unauthorized();
    if (!hasAdminPermission(user, "content.manage")) return forbidden();
    const { id } = await context.params;
    try {
        return workPublicationOk({ work: await getOfficialWorkForAdmin(id) });
    } catch (error) {
        return workPublicationError(error, "读取官方作品失败", "Get official work failed");
    }
}

export async function DELETE(request: Request, context: Context) {
    const user = await getCurrentUser();
    if (!user) return unauthorized();
    if (!hasAdminPermission(user, "content.manage")) return forbidden();
    const { id } = await context.params;
    const params = new URL(request.url).searchParams;
    const intent = params.get("intent");
    if (intent !== null && intent !== "official-draft") return workPublicationOk(null, "无效的作品删除操作", 400);
    const draft = intent === "official-draft";
    const versionId = params.get("versionId")?.trim();
    const versionUpdatedAt = params.get("versionUpdatedAt");
    if (draft && (!versionId || !versionUpdatedAt || !Number.isFinite(Date.parse(versionUpdatedAt)))) return workPublicationOk(null, "缺少有效的草稿版本信息", 400);
    const draftAction = "admin.official-work.draft.delete";
    try {
        const expected = draft && versionId && versionUpdatedAt ? { versionId, versionUpdatedAt } : (params.get("expectedUpdatedAt") ?? undefined);
        const deleted = await deleteWorkPublicationForAdmin(user.id, id, expected);
        await safeRecordAuditLog({
            action: draft ? draftAction : deleted.publicationOrigin === "official" ? "admin.official-work.delete" : "admin.work.delete",
            actor: auditActorFromRequest(request, user),
            target: { type: "published_work", id: deleted.id, label: deleted.title },
        });
        return workPublicationOk({ deletedId: deleted.id }, draft ? "草稿已删除" : "作品已删除");
    } catch (error) {
        await safeRecordAuditLog({
            action: draft ? draftAction : "admin.work.delete",
            status: "failure",
            actor: auditActorFromRequest(request, user),
            target: { type: "published_work", id },
            metadata: { error: error instanceof Error ? error.message : "unknown" },
        });
        return workPublicationError(error, "删除作品失败", "Delete work publication failed");
    }
}

export async function PATCH(request: Request, context: Context) {
    const user = await getCurrentUser();
    if (!user) return unauthorized();
    if (!hasAdminPermission(user, "content.manage")) return forbidden();
    const { id } = await context.params;
    const parsed = await readJsonBodyResult<OfficialWorkDraftInput>(request);
    if (!parsed.ok) return workPublicationOk(null, parsed.message, parsed.status);
    try {
        const work = await updateOfficialWorkDraft(user.id, id, parsed.data);
        await safeRecordAuditLog({
            action: "admin.official-work.update",
            actor: auditActorFromRequest(request, user),
            target: { type: "published_work", id, label: work.currentVersion?.title },
            metadata: { presentationIdentity: work.currentVersion?.presentationIdentity ?? "official", versionId: work.currentVersion?.id },
        });
        return workPublicationOk({ work }, "官方作品草稿已更新");
    } catch (error) {
        await safeRecordAuditLog({ action: "admin.official-work.update", status: "failure", actor: auditActorFromRequest(request, user), target: { type: "published_work", id }, metadata: { error: error instanceof Error ? error.message : "unknown" } });
        return workPublicationError(error, "更新官方作品失败", "Update official work failed");
    }
}
