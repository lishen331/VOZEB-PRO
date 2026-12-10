import { getFreshAuthSettings } from "@/lib/auth/store";
import { isFeatureModuleEnabled, isUserNavigationPathAllowed } from "@/lib/feature-modules";
import { getSchoolContextForUser } from "./school-access-service";
import { getUserNavigationMenuPermissions } from "./user-navigation-permissions";

export function canOpenCreativeAgent(userId?: string) {
    return canOpenWorkspaceModule("/create", "creative-agent", userId);
}

export function canOpenCanvas(userId?: string) {
    return canOpenWorkspaceModule("/canvas", "canvas", userId);
}

async function canOpenWorkspaceModule(path: string, moduleId: "creative-agent" | "canvas", userId?: string) {
    const settings = await getFreshAuthSettings();
    if (!isFeatureModuleEnabled(settings, moduleId)) return false;
    if (!userId) return true;
    const school = await getSchoolContextForUser(userId);
    const activeSchoolId = school?.school.status === "active" && school.membership.status === "active" ? school.school.id : undefined;
    const permissions = await getUserNavigationMenuPermissions(userId, activeSchoolId);
    return isUserNavigationPathAllowed(path, permissions, settings.featureModules, school);
}
