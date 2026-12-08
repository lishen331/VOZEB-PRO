import { after, NextResponse } from "next/server";
import { readJsonBodyResult } from "@/lib/auth/request";
import { getCurrentUser } from "@/lib/auth/session";
import { runGenerationTaskRecoveryBatch } from "@/lib/server/generation-task-recovery-service";
import { resolveInternalOrigin } from "@/lib/server/internal-origin";
import { requirePracticeAccess } from "@/lib/server/practice-access-service";
import { getVideoReversal, listVideoReversals, submitVideoReversal, VideoReverseError } from "@/lib/server/practice-video-reverse-service";

export const runtime = "nodejs";
export const maxDuration = 2400;

function reply(data: unknown) {
    return NextResponse.json({ code: 0, data, msg: "" }, { headers: { "Cache-Control": "private, no-store" } });
}

function failure(msg: string, status: number) {
    return NextResponse.json({ code: status, data: null, msg }, { status });
}

async function authorized(request: Request, run: (scope: { userId: string; schoolId: string }, user: NonNullable<Awaited<ReturnType<typeof getCurrentUser>>>) => Promise<Response>) {
    const user = await getCurrentUser(request);
    if (!user) return failure("请先登录", 401);
    let schoolId: string;
    try {
        ({ schoolId } = await requirePracticeAccess(user));
    } catch {
        return failure("当前账号没有无限练习权限", 403);
    }
    try {
        return await run({ userId: user.id, schoolId }, user);
    } catch (error) {
        if (error instanceof VideoReverseError) return failure(error.message, error.status);
        console.warn("Video reverse practice request failed", error);
        return failure("视频反推工作台暂时无法连接，请重试", 503);
    }
}

export async function GET(request: Request) {
    return authorized(request, async (scope) => {
        const id = new URL(request.url).searchParams.get("id");
        if (id === null) return reply(await listVideoReversals(scope));
        if (!/^[a-f0-9]{64}$/.test(id)) return failure("练习记录标识无效", 400);
        return reply(await getVideoReversal(scope, id));
    });
}

export async function POST(request: Request) {
    return authorized(request, async (scope, user) => {
        const body = await readJsonBodyResult<{ sourceKey?: unknown; note?: unknown; requestId?: unknown }>(request, 128 * 1024);
        if (!body.ok) return failure(body.message, body.status);
        if (!body.data || typeof body.data !== "object" || Array.isArray(body.data)) return failure("练习参数无效，请重试", 400);
        const origin = resolveInternalOrigin(new URL(request.url).origin);
        const cookie = request.headers.get("cookie") || "";
        const record = await submitVideoReversal(request, scope, user, body.data);
        if (record.status === "pending") after(() => runGenerationTaskRecoveryBatch({ origin, cookie, limit: 1, taskIds: [record.id] }));
        return reply(record);
    });
}
