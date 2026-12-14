import { notFound, redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/session";
import { VIDEO_REVERSE_TITLE } from "@/lib/practice-video-reverse";
import { requirePracticeAccess } from "@/lib/server/practice-access-service";
import VideoReverseWorkbench from "./video-reverse-workbench";

export const metadata = { title: VIDEO_REVERSE_TITLE };

export default async function VideoReversePage() {
    const user = await getCurrentUser();
    if (!user) redirect("/login");
    try {
        await requirePracticeAccess(user);
    } catch {
        notFound();
    }
    return <VideoReverseWorkbench />;
}
