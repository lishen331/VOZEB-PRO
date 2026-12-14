import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { GammaRailItem } from "./gamma-shell";
import { GammaSidebar } from "./gamma-sidebar";

const OAC_HREF = "https://www.test.gammablue-x.com/api/auth/entry?target=%2Fcanvas";
const noop = () => undefined;

const ITEMS: readonly GammaRailItem[] = [
    { key: "home", label: "首页", icon: "home", href: "/", group: "create" },
    { key: "canvas", label: "无限画布", icon: "canvas", href: "/canvas", group: "create" },
    { key: "canvas-3", label: "无限画布", icon: "canvas", href: OAC_HREF, group: "create", badge: "3.0", external: true, newTab: false },
];

const render = (items: readonly GammaRailItem[] = ITEMS, collapsed = false) => renderToStaticMarkup(<GammaSidebar items={items} activeKey="home" collapsed={collapsed} onToggle={noop} />);

describe("GammaSidebar 无限画布 3.0 入口", () => {
    it("站外入口用原生链接在当前标签页跳转，并带上 3.0 角标", () => {
        const html = render();
        expect(html).toContain(`href="${OAC_HREF}"`);
        expect(html).toContain(">3.0<");
        // 3.0 不再新开页：整条侧栏都不应出现 target="_blank"
        expect(html).not.toContain('target="_blank"');
        expect(html).not.toContain('rel="noopener noreferrer"');
    });

    it("站内入口仍走 Next 客户端路由，不带 target", () => {
        expect(render().match(/target="_blank"/g)).toBeNull();
    });

    it("显式声明 newTab 的站外入口仍然新开页", () => {
        const html = render([{ key: "docs", label: "帮助文档", icon: "home", href: "https://example.com/docs", group: "create", external: true, newTab: true }]);
        expect(html).toContain('target="_blank"');
        expect(html).toContain('rel="noopener noreferrer"');
    });

    it("收起时角标随文字一起隐藏", () => {
        expect(render(ITEMS, true)).not.toContain(">3.0<");
    });
});
