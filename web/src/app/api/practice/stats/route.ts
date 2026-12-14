import { NextResponse } from "next/server";

import { getCurrentUser } from "@/lib/auth/session";
import { getPracticeStats } from "@/lib/server/practice-stats-service";

const headers = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
    const user = await getCurrentUser(request);
    if (!user) return NextResponse.json({ code: 401, data: null, msg: "请先登录" }, { status: 401, headers });

    try {
        return NextResponse.json({ code: 0, data: await getPracticeStats(user), msg: "OK" }, { headers });
    } catch (error) {
        const status = typeof error === "object" && error && "status" in error && typeof error.status === "number" ? error.status : 500;
        if (status >= 500) console.error("Practice stats read failed", error);
        const msg = status < 500 && error instanceof Error ? error.message : "累计练习暂时无法读取";
        return NextResponse.json({ code: status, data: null, msg }, { status, headers });
    }
}
