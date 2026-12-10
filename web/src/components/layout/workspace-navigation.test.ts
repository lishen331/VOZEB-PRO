import { describe, expect, it } from "vitest";

import { DEFAULT_USER_NAVIGATION_MENU_PERMISSIONS, normalizeFeatureModuleSettings, type UserNavigationMenuPermission } from "@/lib/feature-modules";
import type { SchoolContext } from "@/lib/school-domain";
import { isHelpCenterVisible, workspaceNavActiveKey, workspaceNavItems } from "./workspace-navigation";

const ALL_MODULES = normalizeFeatureModuleSettings({});

function context(role: "teacher" | "student", canManageSchool: boolean): SchoolContext {
    return {
        school: { id: "school-a", name: "甲学校", status: "active" },
        membership: { id: "membership-a", role, permissions: canManageSchool ? ["school.manage"] : [], status: "active" },
        canManageSchool,
    };
}

const keys = (options: Parameters<typeof workspaceNavItems>[0]) => workspaceNavItems(options).map((item) => item.key);

describe("workspaceNavItems", () => {
    it("shows every creator entry for a normal user, grouped like the home sidebar", () => {
        const items = workspaceNavItems({ featureModules: ALL_MODULES, menuPermissions: DEFAULT_USER_NAVIGATION_MENU_PERMISSIONS });
        expect(items.map((item) => item.key)).toEqual(["home", "create", "drama", "canvas", "drama-lab", "one-click-film", "works", "assets", "prompts", "ip-library", "me"]);
        expect(items[0]).toMatchObject({ key: "home", href: "/", group: "create" });
        // 作品广场（/community）不进侧栏
        expect(items.some((item) => item.key === "gallery" || item.key === "community")).toBe(false);
        expect(items.find((item) => item.key === "assets")).toMatchObject({ label: "素材", href: "/assets" });
        expect(items.find((item) => item.key === "prompts")).toMatchObject({ label: "提示词", href: "/prompts" });
        // 普通用户看不到学校入口
        expect(items.some((item) => item.group === "school")).toBe(false);
    });

    it("hides modules switched off in the admin feature settings", () => {
        const modules = normalizeFeatureModuleSettings({ canvas: false, "drama-lab": false, "one-click-film": false, "ip-library": false });
        const result = keys({ featureModules: modules, menuPermissions: DEFAULT_USER_NAVIGATION_MENU_PERMISSIONS });
        expect(result).not.toContain("canvas");
        expect(result).not.toContain("drama-lab");
        expect(result).not.toContain("one-click-film");
        expect(result).not.toContain("ip-library");
        expect(result).toContain("create");
    });

    it("does not expose a duplicate personal prompt entry", () => {
        const items = workspaceNavItems({ featureModules: ALL_MODULES, menuPermissions: DEFAULT_USER_NAVIGATION_MENU_PERMISSIONS });
        expect(items.filter((item) => item.href === "/my-prompts")).toHaveLength(0);
        expect(items.filter((item) => item.group === "assets")).toHaveLength(3);
    });

    it("shows the merged prompt entry if either legacy prompt permission is granted", () => {
        expect(keys({ featureModules: ALL_MODULES, menuPermissions: ["my-prompts"] })).toContain("prompts");
        expect(keys({ featureModules: ALL_MODULES, menuPermissions: ["prompt-library"] })).toContain("prompts");
        expect(keys({ featureModules: ALL_MODULES, menuPermissions: ["assets"] })).not.toContain("prompts");
    });

    it("respects the role menu permissions", () => {
        const menuPermissions: UserNavigationMenuPermission[] = ["creative-agent", "assets", "community"];
        expect(keys({ featureModules: ALL_MODULES, menuPermissions })).toEqual(["home", "create", "assets"]);
    });

    it("keeps only home when every module is off", () => {
        const modules = normalizeFeatureModuleSettings(Object.fromEntries(Object.keys(ALL_MODULES).map((id) => [id, false])));
        expect(keys({ featureModules: modules, menuPermissions: DEFAULT_USER_NAVIGATION_MENU_PERMISSIONS })).toEqual(["home"]);
    });

    it("separates the student's school entry from 无限练习 with its own group", () => {
        const items = workspaceNavItems({ schoolContext: context("student", false), featureModules: ALL_MODULES, menuPermissions: DEFAULT_USER_NAVIGATION_MENU_PERMISSIONS });
        expect(items.slice(0, 3).map((item) => [item.key, item.group])).toEqual([
            ["home", "home"],
            ["learning", "school"],
            ["practice", "practice"],
        ]);
        expect(items.map((item) => item.key)).not.toContain("teaching");
    });

    it("puts the teacher's 教学中心 first and keeps the school block apart from practice", () => {
        expect(
            workspaceNavItems({ schoolContext: context("teacher", false), featureModules: ALL_MODULES, menuPermissions: DEFAULT_USER_NAVIGATION_MENU_PERMISSIONS })
                .slice(0, 3)
                .map((item) => [item.key, item.group]),
        ).toEqual([
            ["home", "home"],
            ["teaching", "school"],
            ["practice", "practice"],
        ]);
        expect(keys({ schoolContext: context("teacher", true), featureModules: ALL_MODULES, menuPermissions: DEFAULT_USER_NAVIGATION_MENU_PERMISSIONS }).slice(0, 4)).toEqual(["home", "teaching", "school", "practice"]);
    });

    it("shows everything to guests on the home page (protected pages ask for login)", () => {
        expect(keys({ featureModules: ALL_MODULES })).toContain("works");
    });
});

describe("workspaceNavItems 无限画布 3.0 入口", () => {
    const OAC_HREF = "https://www.test.gammablue-x.com/api/auth/entry?target=%2Fcanvas";

    it("sits right below 无限画布 and opens the other system in the same tab", () => {
        const items = workspaceNavItems({ featureModules: ALL_MODULES, menuPermissions: DEFAULT_USER_NAVIGATION_MENU_PERMISSIONS, oacCanvasHref: OAC_HREF });
        const order = items.map((item) => item.key);
        expect(order.indexOf("canvas-3")).toBe(order.indexOf("canvas") + 1);
        // external 只表示「站外地址、用原生 <a> 整页跳转」；newTab 才是新标签页，3.0 不走新标签页
        expect(items.find((item) => item.key === "canvas-3")).toMatchObject({ label: "无限画布", badge: "3.0", href: OAC_HREF, group: "create", external: true, newTab: false });
    });

    it("is absent when the deployment has no oac url configured", () => {
        expect(keys({ featureModules: ALL_MODULES, menuPermissions: DEFAULT_USER_NAVIGATION_MENU_PERMISSIONS })).not.toContain("canvas-3");
        expect(keys({ featureModules: ALL_MODULES, menuPermissions: DEFAULT_USER_NAVIGATION_MENU_PERMISSIONS, oacCanvasHref: null })).not.toContain("canvas-3");
    });

    it("stays visible to guests so the home page can link to the other system", () => {
        expect(keys({ featureModules: ALL_MODULES, oacCanvasHref: OAC_HREF })).toContain("canvas-3");
    });

    it("hides the entry when the role has no canvas menu permission", () => {
        // 权限闸口留在 voz 入口：没有 canvas 权限的用户不该看到 3.0，更不该先跳到 oac 再被拦
        const withoutCanvas = DEFAULT_USER_NAVIGATION_MENU_PERMISSIONS.filter((permission) => permission !== "canvas");
        const items = workspaceNavItems({ featureModules: ALL_MODULES, menuPermissions: withoutCanvas, oacCanvasHref: OAC_HREF });
        expect(items.map((item) => item.key)).not.toContain("canvas-3");
        // 其余入口不受影响，避免把整组创作菜单一起关掉
        expect(items.map((item) => item.key)).toContain("drama");
    });

    it("hides the entry when the admin turns the canvas module off", () => {
        const items = workspaceNavItems({ featureModules: { ...ALL_MODULES, canvas: false }, menuPermissions: DEFAULT_USER_NAVIGATION_MENU_PERMISSIONS, oacCanvasHref: OAC_HREF });
        expect(items.map((item) => item.key)).not.toContain("canvas-3");
    });

    it("keeps the existing canvas entry as the active one on canvas pages", () => {
        const items = workspaceNavItems({ featureModules: ALL_MODULES, menuPermissions: DEFAULT_USER_NAVIGATION_MENU_PERMISSIONS, oacCanvasHref: OAC_HREF });
        expect(workspaceNavActiveKey("/canvas/abc", items)).toBe("canvas");
    });
});

describe("isHelpCenterVisible", () => {
    it("needs both the module switch and the role permission", () => {
        expect(isHelpCenterVisible(ALL_MODULES, ["help-center"])).toBe(false);
        expect(isHelpCenterVisible(ALL_MODULES, ["creative-agent"])).toBe(false);
        expect(isHelpCenterVisible(normalizeFeatureModuleSettings({ "help-center": false }), ["help-center"])).toBe(false);
        expect(isHelpCenterVisible(ALL_MODULES, undefined)).toBe(false);
    });
});

describe("workspaceNavActiveKey", () => {
    const items = workspaceNavItems({ featureModules: ALL_MODULES, menuPermissions: DEFAULT_USER_NAVIGATION_MENU_PERMISSIONS });
    it("matches the first path segment", () => {
        expect(workspaceNavActiveKey("/", items)).toBe("home");
        expect(workspaceNavActiveKey("/assets", items)).toBe("assets");
        expect(workspaceNavActiveKey("/my-prompts/abc", items)).toBe("prompts");
        expect(workspaceNavActiveKey("/profile", items)).toBe("");
        expect(workspaceNavActiveKey("/gallery", items)).toBe("");
        expect(workspaceNavActiveKey("/community", items)).toBe("");
    });
});
