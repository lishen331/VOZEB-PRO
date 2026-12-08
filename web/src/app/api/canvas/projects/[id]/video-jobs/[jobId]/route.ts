import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth/session";
import { canvasVideoJobRequest, CanvasVideoJobError } from "@/lib/server/canvas-video-job-service";
import { canvasProjectError } from "@/lib/server/canvas-project-service";

export const runtime = "nodejs";

async function handle(request: Request, context: { params: Promise<{ id: string; jobId: string }> }) {
    const user = await getCurrentUser(request);
    if (!user) return NextResponse.json({ code: 401, data: null, msg: "请先登录" }, { status: 401 });
    try {
        const { id, jobId } = await context.params;
        const result = await canvasVideoJobRequest(request, user.id, id, jobId);
        return result instanceof Response ? result : NextResponse.json({ code: 0, data: result, msg: "" });
    } catch (error) {
        const projectError = canvasProjectError(error);
        if (projectError) return NextResponse.json({ code: projectError.status, data: null, msg: projectError.message }, { status: projectError.status });
        const status = error instanceof CanvasVideoJobError ? error.status : 502;
        if (status === 502) console.error("Canvas video job storage failed", error instanceof Error ? error.name : "UnknownError");
        return NextResponse.json({ code: status, data: null, msg: error instanceof CanvasVideoJobError ? error.message : "视频存储操作失败，可重试" }, { status });
    }
}

export const GET = handle;
export const POST = handle;
export const PUT = handle;
export const DELETE = handle;
