import { getCurrentUser } from "@/lib/auth/session";
import { canOpenCreativeAgent } from "@/lib/server/creative-agent-access";
import { getPublicWorkPublication } from "@/lib/server/work-publication-service";
import { workPublicationError, workPublicationOk } from "@/app/api/_shared/work-publication-response";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ slug: string }> };

export async function GET(request: Request, context: Context) {
    try {
        const work = await getPublicWorkPublication((await context.params).slug);
        if (new URL(request.url).searchParams.get("include") !== "remix") return workPublicationOk({ work });
        const user = await getCurrentUser(request);
        const canRemix = Boolean(work.publicPrompt?.trim()) && (await canOpenCreativeAgent(user?.id));
        const response = workPublicationOk({ work, canRemix });
        response.headers.set("Cache-Control", "private, no-store");
        return response;
    } catch (error) {
        return workPublicationError(error, "获取公开作品失败", "Get public work failed");
    }
}
