/**
 * voz 登出后通知 oac 作废该用户的影策会话。
 *
 * 为什么需要服务端通知：浏览器不会替我们走到 oac——跨域导航带不上影策的会话
 * Cookie（`SameSite=Lax`），而 oac 又不该为此放开 CSRF 防护。所以由 voz 服务端
 * 带共享密钥直接调 oac 的 `/api/auth/sso/logout`。
 *
 * 地址从 `VOZEB_PRO_OAC_CANVAS_URL` 派生（与侧栏入口同一个配置），密钥来自
 * `VOZEB_PRO_OAC_LOGOUT_SECRET`。两者任一缺失就整体跳过：登出本身必须永远成功，
 * 不能因为 oac 没配好而让用户退不出 voz。
 */

const OAC_LOGOUT_PATH = "/api/auth/sso/logout";

/** oac 的登出通知地址；未配置或不是绝对 http(s) 地址时返回 null。 */
export function oacLogoutWebhookUrl(configured = process.env.VOZEB_PRO_OAC_CANVAS_URL): string | null {
    const raw = (configured || "").trim();
    if (!raw) return null;
    let url: URL;
    try {
        url = new URL(raw);
    } catch {
        return null;
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return `${url.origin}${OAC_LOGOUT_PATH}`;
}

/**
 * 通知 oac 该外部用户已登出。失败只记录、不抛出：
 * oac 不可达时 voz 的登出仍然要成功，残留的 oac 会话会在下次进入时被强制重新认证。
 */
export async function notifyOacLogout(externalUserId: string, options: { url?: string | null; secret?: string; timeoutMs?: number } = {}): Promise<boolean> {
    const subject = (externalUserId || "").trim();
    if (!subject) return false;
    const url = options.url === undefined ? oacLogoutWebhookUrl() : options.url;
    const secret = (options.secret === undefined ? process.env.VOZEB_PRO_OAC_LOGOUT_SECRET : options.secret) || "";
    if (!url || !secret) return false;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 5000);
    try {
        const response = await fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-SSO-Logout-Secret": secret },
            body: JSON.stringify({ sub: subject }),
            cache: "no-store",
            signal: controller.signal,
        });
        if (!response.ok) {
            console.warn("oac logout notify failed", { status: response.status });
            return false;
        }
        return true;
    } catch (error) {
        console.warn("oac logout notify error", { error: error instanceof Error ? error.message : String(error) });
        return false;
    } finally {
        clearTimeout(timer);
    }
}
