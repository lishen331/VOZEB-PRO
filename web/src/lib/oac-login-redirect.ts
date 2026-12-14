/**
 * voz 登录后先经 oac 的 SSO 建立影策会话，再由 oac 跳回 voz。
 *
 * 为什么需要这一跳：voz 侧栏要显示影策的剩余积分，就必须让浏览器持有影策会话；
 * 而影策会话只能由影策自己的 OIDC 回调下发，voz 无法代劳。
 *
 * oac 的入口地址从公开会话里的 `oacCanvasHref` 推导，未配置时返回 null，
 * 调用方回退到原来的本地跳转——未接入 oac 的部署行为完全不变。
 */

/** 从会话里的 oac 入口地址推导站点 origin；未配置或非法时返回 null。 */
export function oacOrigin(canvasHref?: string | null): string | null {
    const raw = (canvasHref || "").trim();
    if (!raw) return null;
    try {
        const url = new URL(raw);
        if (url.protocol !== "https:" && url.protocol !== "http:") return null;
        if (!url.hostname) return null;
        return url.origin;
    } catch {
        return null;
    }
}

/**
 * 登录后应跳转的地址：影策入口 + 回跳目标（voz 首页的绝对地址）。
 * 未配置 oac 或回跳目标不是绝对 http(s) 地址时返回 null。
 */
export function oacLoginRedirectUrl(homeUrl: string, canvasHref?: string | null): string | null {
    const origin = oacOrigin(canvasHref);
    if (!origin) return null;
    const home = (homeUrl || "").trim();
    if (!/^https?:\/\//i.test(home)) return null;
    return `${origin}/api/auth/entry?target=${encodeURIComponent(home)}`;
}
