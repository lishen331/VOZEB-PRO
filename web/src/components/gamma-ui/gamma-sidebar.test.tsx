import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { GammaRailItem } from "./gamma-shell";
import { GammaSidebar } from "./gamma-sidebar";

const OAC_HREF = "https://www.test.gammablue-x.com/api/auth/entry?target=%2Fcanvas";
const noop = () => undefined;

const ITEMS: readonly GammaRailItem[] = [
    { key: "home", label: "首页", icon: "home", href: "/", group: "create" },
    { key: "canvas", label: "无限画布", icon: "canvas", href: "/canvas", group: "create" },
    { key: "canvas-3", label: "无限画布", icon: "canvas", href: OAC_HREF, group: "create", badge: "3.0", external: true },
];

const render = (collapsed = false) => renderToStaticMarkup(<GammaSidebar items={ITEMS} activeKey="home" collapsed={collapsed} onToggle={noop} />);

describe("GammaSidebar 无限画布 3.0 入口", () => {
    it("把站外入口渲染成新标签页链接，并带上 3.0 角标", () => {
        const html = render();
        expect(html).toContain(`href="${OAC_HREF}"`);
        expect(html).toContain('target="_blank"');
        expect(html).toContain('rel="noopener noreferrer"');
        expect(html).toContain(">3.0<");
    });

    it("站内入口不带 target，只有 3.0 那一条新开页", () => {
        expect(render().match(/target="_blank"/g)).toHaveLength(1);
    });

    it("收起时角标随文字一起隐藏", () => {
        expect(render(true)).not.toContain(">3.0<");
    });
});
