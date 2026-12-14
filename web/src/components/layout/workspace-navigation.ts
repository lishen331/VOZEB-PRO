import type { GammaNavIconName } from "@/components/gamma-ui/gamma-nav-icon";
import { navigationToolsForContext } from "@/constant/navigation-tools";
import type { FeatureModuleSettings, UserNavigationMenuPermission } from "@/lib/feature-modules";
import type { SchoolContext } from "@/lib/school-domain";

/*
 * 布鲁伽马侧栏的唯一数据源：首页与所有工作空间页面共用。
 * 能看到哪些入口仍由 navigationToolsForContext 决定（功能模块开关 + 角色菜单权限 + 学校身份），
 * 这里只负责排序、分组和新版文案 / 图标，所以后台关掉的模块、没有权限的角色都不会出现。
 */

/**
 * 侧栏分组，相邻分组之间自动出现分隔线。
 * 学校身份（老师 / 学生）先看到自己学校的入口（school），中间隔开，才是练习（practice）与创作（create）。
 */
export type WorkspaceNavGroup = "home" | "school" | "practice" | "create" | "assets" | "community";

export type WorkspaceNavItem = {
    key: string;
    label: string;
    icon: GammaNavIconName;
    href: string;
    group: WorkspaceNavGroup;
    /** 文字右侧的小角标，例如「无限画布 3.0」的 3.0 */
    badge?: string;
    /** 站外入口：用原生 <a> 整页跳转，不走 Next 客户端路由 */
    external?: boolean;
    /** 站外入口是否新标签页打开；默认否，在当前标签页跳转 */
    newTab?: boolean;
};

type Entry = { slug: string; label: string; icon: GammaNavIconName; group: WorkspaceNavGroup };

/**
 * 展示顺序即侧栏顺序；slug 与 navigation-tools 一致。
 * 学校身份（老师 / 学生 / 学校管理员）才会出现，紧跟在首页后面单独成组；
 * 无限练习属于练习区，与学校板块之间用分隔线隔开。
 * 作品广场（/community）不进侧栏，旧 /gallery 保留永久重定向，从首页作品区「全部作品」进入；两个页面本身仍可访问。
 */
const ENTRIES: readonly Entry[] = [
    { slug: "teaching", label: "教学中心", icon: "teaching", group: "school" },
    { slug: "learning", label: "学习中心", icon: "learning", group: "school" },
    { slug: "school", label: "学校管理", icon: "school", group: "school" },
    { slug: "practice", label: "无限练习", icon: "practice", group: "practice" },
    { slug: "create", label: "AI 创作", icon: "subjects", group: "create" },
    { slug: "drama", label: "短剧制作", icon: "courseware", group: "create" },
    { slug: "canvas", label: "无限画布", icon: "canvas", group: "create" },
    { slug: "drama-lab", label: "创作工坊", icon: "workshop", group: "create" },
    { slug: "one-click-film", label: "一键成片", icon: "film", group: "create" },
    { slug: "works", label: "我的作品", icon: "works", group: "assets" },
    { slug: "assets", label: "素材", icon: "assets", group: "assets" },
    { slug: "prompts", label: "提示词", icon: "prompts", group: "assets" },
    { slug: "ip-library", label: "IP 库", icon: "ip", group: "community" },
    { slug: "me", label: "我的主页", icon: "profile", group: "community" },
];

export type WorkspaceNavOptions = {
    schoolContext?: SchoolContext | null;
    featureModules?: FeatureModuleSettings;
    /** 未登录时不传：按全部菜单权限展示，点进去再登录 */
    menuPermissions?: readonly UserNavigationMenuPermission[];
    /** oac（无限画布 3.0）的登录入口；未配置时侧栏不出现这个入口 */
    oacCanvasHref?: string | null;
};

export function workspaceNavItems({ schoolContext = null, featureModules, menuPermissions, oacCanvasHref }: WorkspaceNavOptions = {}): WorkspaceNavItem[] {
    const allowed = new Set<string>(navigationToolsForContext(schoolContext, { featureModules, menuPermissions }).map((tool) => tool.slug));
    const visible = ENTRIES.filter((entry) => (entry.slug === "prompts" ? allowed.has("my-prompts") || allowed.has("prompts") : allowed.has(entry.slug))).map<WorkspaceNavItem>((entry) => ({
        key: entry.slug,
        label: entry.label,
        icon: entry.icon,
        href: `/${entry.slug}`,
        group: entry.group,
    }));
    // 无限画布 3.0 指向 oac，和「无限画布」共用同一套模块开关与角色菜单权限：
    // 没有 canvas 权限时连入口都不出现，用户不会先跳到 oac 再被拦。
    if (oacCanvasHref && allowed.has("canvas")) {
        const entry: WorkspaceNavItem = { key: "canvas-3", label: "无限画布", badge: "3.0", icon: "canvas", href: oacCanvasHref, group: "create", external: true, newTab: false };
        // 紧跟在无限画布后面；后台关掉无限画布时退到创作组末尾，不要孤零零落到资产组之后
        let insertAt = visible.findIndex((item) => item.key === "canvas") + 1;
        if (insertAt === 0) insertAt = visible.reduce((last, item, index) => (item.group === "create" ? index + 1 : last), 0);
        visible.splice(insertAt, 0, entry);
    }
    const hasSchool = visible.some((item) => item.group === "school");
    // 没有学校入口时，首页并入创作组，免得顶上孤零零一条分隔线
    const home: WorkspaceNavItem = { key: "home", label: "首页", icon: "home", href: "/", group: hasSchool ? "home" : "create" };
    return [home, ...visible];
}

/** 帮助中心不放在导航列表里，由侧栏底部操作区单独展示 */
export function isHelpCenterVisible(_featureModules?: FeatureModuleSettings, _menuPermissions?: readonly UserNavigationMenuPermission[]) {
    return false;
}

/** 当前路径对应的侧栏选中项（没有对应入口时返回空字符串，例如 /profile、/billing） */
export function workspaceNavActiveKey(pathname: string, items: readonly WorkspaceNavItem[]) {
    const root = pathname.split("/").filter(Boolean)[0];
    if (!root) return "home";
    if (root === "my-prompts") return items.some((item) => item.key === "prompts") ? "prompts" : "";
    return items.find((item) => item.key === root)?.key ?? "";
}
