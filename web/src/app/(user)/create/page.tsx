import { redirect } from "next/navigation";

import { getCurrentUser } from "@/lib/auth/session";
import { canOpenCreativeAgent } from "@/lib/server/creative-agent-access";
import { loginHref } from "@/lib/login-navigation";
import CreateWorkbench from "./create-workbench";

export default async function CreatePage() {
    const user = await getCurrentUser();
    if (!user) redirect(loginHref("/create"));
    if (!(await canOpenCreativeAgent(user.id))) redirect("/");
    return <CreateWorkbench />;
}
