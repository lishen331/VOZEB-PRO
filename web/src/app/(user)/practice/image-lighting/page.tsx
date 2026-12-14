import { notFound, redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/session";
import { requirePracticeAccess } from "@/lib/server/practice-access-service";
import LightingWorkbench from "./workbench";

export default async function ImageLightingPage() {
    const user = await getCurrentUser();
    if (!user) redirect("/login");
    const access = await requirePracticeAccess(user).catch(() => notFound());
    const scope = `${user.id}:${access.schoolId}`;
    return <LightingWorkbench key={scope} scope={scope} />;
}
