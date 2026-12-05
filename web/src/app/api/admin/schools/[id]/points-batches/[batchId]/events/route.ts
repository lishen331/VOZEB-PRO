import { hasAllAdminPermissions } from "@/lib/admin-permissions";
import { getCurrentUser } from "@/lib/auth/session";
import type { SchoolPointsBatchSummary } from "@/lib/school-points-batch";
import { schoolApiError, schoolApiFailure } from "@/lib/server/school-api-response";
import { getConfirmedSchoolPointsBatch, subscribeSchoolPointsBatchCompletion } from "@/lib/server/school-points-batch-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ id: string; batchId: string }> };

export async function GET(request: Request, { params }: Context) {
    const user = await getCurrentUser();
    if (!user) return schoolApiError(401, "请先登录");
    if (!hasAllAdminPermissions(user, ["education.manage", "billing.manage"])) return schoolApiError(403, "学校积分批次需要产教运营和财务管理职责权限");
    const { id, batchId } = await params;
    const read = () => getConfirmedSchoolPointsBatch(user.id, id, batchId);
    let initial: SchoolPointsBatchSummary;
    try {
        initial = await read();
    } catch (error) {
        return schoolApiFailure(error, "读取积分批次失败");
    }

    const encoder = new TextEncoder();
    let dispose: () => void = () => undefined;
    const body = new ReadableStream<Uint8Array>({
        start(controller) {
            let closed = false;
            let unsubscribe: (() => void) | undefined;
            const close = () => {
                if (closed) return;
                closed = true;
                unsubscribe?.();
                request.signal.removeEventListener("abort", close);
                try {
                    controller.close();
                } catch {
                    // The browser may already have cancelled the stream.
                }
            };
            dispose = close;
            if (request.signal.aborted) return close();
            request.signal.addEventListener("abort", close, { once: true });
            const emit = (batch: SchoolPointsBatchSummary) => {
                if (closed || batch.status !== "completed") return;
                controller.enqueue(encoder.encode(`data: ${JSON.stringify({ code: 0, data: batch, msg: "" })}\n\n`));
                close();
            };
            emit(initial);
            if (closed) return;
            controller.enqueue(encoder.encode(": connected\n\n"));
            const refresh = () => void read().then(emit).catch(close);
            void subscribeSchoolPointsBatchCompletion(batchId, refresh)
                .then((release) => {
                    if (closed) return release();
                    unsubscribe = release;
                    refresh();
                })
                .catch(close);
        },
        cancel() {
            dispose();
        },
    });
    return new Response(body, {
        headers: {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "private, no-cache, no-transform",
            "X-Accel-Buffering": "no",
        },
    });
}
