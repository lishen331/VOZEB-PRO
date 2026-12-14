import { notFound, redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/session";
import { STORYBOARD_TITLE } from "@/lib/practice-storyboard";
import { requirePracticeAccess } from "@/lib/server/practice-access-service";
import StoryboardWorkbench from "./storyboard-workbench";

export const metadata = { title: STORYBOARD_TITLE };

export default async function StoryboardPage() {
    const user = await getCurrentUser();
    if (!user) redirect("/login");
    try {
        await requirePracticeAccess(user);
    } catch {
        notFound();
    }
    return <StoryboardWorkbench />;
}
