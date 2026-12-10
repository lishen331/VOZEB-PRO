import { getCurrentUser } from "@/lib/auth/session";
import { canOpenCanvas } from "@/lib/server/creative-agent-access";
import { getPublicWorkPublication } from "@/lib/server/work-publication-service";
import { workPublicationError, workPublicationOk } from "@/app/api/_shared/work-publication-response";

import { createCanvasProjectForUser, canvasProjectError } from "@/lib/server/canvas-project-service";
import { getNodeSpec } from "@/app/(user)/canvas/constants";
import { CanvasNodeType } from "@/app/(user)/canvas/types";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ slug: string }> };

export async function GET(request: Request, context: Context) {
    try {
        const work = await getPublicWorkPublication((await context.params).slug);
        if (new URL(request.url).searchParams.get("include") !== "remix") return workPublicationOk({ work });
        const user = await getCurrentUser(request);
        const canRemix = Boolean(work.publicPrompt?.trim()) && (await canOpenCanvas(user?.id));
        const response = workPublicationOk({ work, canRemix });
        response.headers.set("Cache-Control", "private, no-store");
        return response;
    } catch (error) {
        return workPublicationError(error, "获取公开作品失败", "Get public work failed");
    }
}

export async function POST(request: Request, context: Context) {
    const user = await getCurrentUser(request);
    if (!user) return NextResponse.json({ code: 401, data: null, msg: "请先登录" }, { status: 401 });
    try {
        if (!(await canOpenCanvas(user.id))) return NextResponse.json({ code: 403, data: null, msg: "画布暂未启用或当前账号无权使用" }, { status: 403 });
        const work = await getPublicWorkPublication((await context.params).slug);
        if (!work.publicPrompt?.trim()) return NextResponse.json({ code: 400, data: null, msg: "该作品没有公开提示词" }, { status: 400 });
        const nodeId = "remix-image";
        const spec = getNodeSpec(CanvasNodeType.Image);
        const project = await createCanvasProjectForUser(user.id, {
            title: work.title,
            project: { nodes: [{ ...spec, id: nodeId, type: CanvasNodeType.Image, position: { x: 0, y: 0 }, metadata: { ...spec.metadata, prompt: work.publicPrompt } }] },
        });
        return workPublicationOk({ href: `/canvas/${encodeURIComponent(project.id)}?node=${nodeId}` }, "画布已创建", 201);
    } catch (error) {
        const known = canvasProjectError(error);
        if (known) return NextResponse.json({ code: known.status, data: null, msg: known.message }, { status: known.status });
        return workPublicationError(error, "创建同款画布失败", "Create work remix failed");
    }
}
