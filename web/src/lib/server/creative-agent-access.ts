import { getFreshAuthSettings } from "@/lib/auth/store";
import { isFeatureModuleEnabled, isUserNavigationPathAllowed } from "@/lib/feature-modules";
import { getSchoolContextForUser } from "./school-access-service";
import { getUserNavigationMenuPermissions } from "./user-navigation-permissions";

export async function canOpenCreativeAgent(userId?: string) {
    const settings = await getFreshAuthSettings();
    if (!isFeatureModuleEnabled(settings, "creative-agent")) return false;
    if (!userId) return true;
    const school = await getSchoolContextForUser(userId);
    const activeSchoolId = school?.school.status === "active" && school.membership.status === "active" ? school.school.id : undefined;
    const permissions = await getUserNavigationMenuPermissions(userId, activeSchoolId);
    return isUserNavigationPathAllowed("/create", permissions, settings.featureModules, school);
}
