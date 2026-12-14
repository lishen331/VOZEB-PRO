const OAC_DEFAULT_TARGET = "/canvas";

/**
 * oac（无限画布 3.0）入口地址，来自 `VOZEB_PRO_OAC_CANVAS_URL`。
 *
 * 配置的是 oac 的画布页（例如 https://www.test.gammablue-x.com/canvas），这里改写成
 * oac 的单点登录入口：直接把用户丢到 /canvas 会停在未登录状态，先走 /api/auth/entry
 * 换票再回到画布，才能做到「点一下就进去」。
 *
 * 未配置、或配置的不是绝对 http(s) 地址时返回 null，侧栏不显示这个入口。
 */
export function oacCanvasEntryHref(configured = process.env.VOZEB_PRO_OAC_CANVAS_URL): string | null {
    const raw = (configured || "").trim();
    if (!raw) return null;
    let url: URL;
    try {
        url = new URL(raw);
    } catch {
        return null;
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    const target = url.pathname.replace(/\/+$/, "") || OAC_DEFAULT_TARGET;
    return `${url.origin}/api/auth/entry?target=${encodeURIComponent(target)}`;
}
