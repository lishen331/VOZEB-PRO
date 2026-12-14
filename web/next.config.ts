import type { NextConfig } from "next";
import { PHASE_DEVELOPMENT_SERVER } from "next/constants";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { ProxyAgent, setGlobalDispatcher } from "undici";
import { parseChangelog } from "@/lib/release";

const webDir = dirname(fileURLToPath(import.meta.url));
const localVersion = readFileSync(resolve(webDir, "../VERSION"), "utf8").trim() || "dev";
const localChangelog = readFileSync(resolve(webDir, "../CHANGELOG.md"), "utf8");
const configuredBuildCpus = Number.parseInt(process.env.NEXT_BUILD_CPUS || "", 10);
const distDir = process.env.NEXT_DIST_DIR?.trim() || ".next";
const skipBuildTypeCheck = process.env.NEXT_SKIP_BUILD_TYPECHECK === "1";
const nodeProxy = process.env.HTTPS_PROXY || process.env.HTTP_PROXY || process.env.https_proxy || process.env.http_proxy;
const privatePageSource = "/:section(api|admin|assets|billing|canvas|community|create|drama|forgot-password|help|image|install|login|my-prompts|profile|prompts|register|video|works)/:path*";
if (nodeProxy) setGlobalDispatcher(new ProxyAgent(nodeProxy));

export default function nextConfig(phase: string): NextConfig {
    const isDev = phase === PHASE_DEVELOPMENT_SERVER;
    const isProduction = process.env.NODE_ENV === "production";
    const releases = parseChangelog(localChangelog);
    return {
        distDir,
        output: "standalone",
        // A1: 显式开启响应压缩，覆盖 application/json。437KB 的 session/目录
        // 配置全是重复键名，gzip/br 压缩比通常 8:1 以上。若部署在会终止连接
        // 的反向代理之后，应改由代理压缩并关掉这里，二者不要同时开（双重压缩
        // 白耗 CPU）。见 docs/plans/2026-09-20-capacity-phase1-fix-implementation.zh-CN.md 步骤 1。
        compress: true,
        outputFileTracingRoot: webDir,
        turbopack: { root: webDir },
        typescript: { ignoreBuildErrors: skipBuildTypeCheck },
        allowedDevOrigins: isDev ? ["*.*.*.*"] : [],
        env: {
            NEXT_PUBLIC_APP_VERSION: localVersion,
            NEXT_PUBLIC_APP_RELEASES: JSON.stringify(releases),
        },
        experimental: {
            ...(Number.isSafeInteger(configuredBuildCpus) && configuredBuildCpus > 0 ? { cpus: configuredBuildCpus } : {}),
            // Course packages are streamed through the request proxy; the case archive is about 2GB.
            proxyClientMaxBodySize: "3gb",
        },
        async rewrites() {
            return {
                beforeFiles: [
                    { source: "/favicon.ico", destination: "/api/site-icon" },
                    // go-oidc 固定按 `${issuer}/.well-known/openid-configuration` 取发现文档，
                    // 而 app 目录下不适合放点号目录，这里重写到 /api/oidc/* 的 Route Handler。
                    { source: "/.well-known/openid-configuration", destination: "/api/oidc/configuration" },
                    { source: "/.well-known/jwks.json", destination: "/api/oidc/jwks" },
                ],
                afterFiles: [],
                fallback: [],
            };
        },
        async headers() {
            return [
                {
                    source: "/(.*)",
                    headers: [
                        { key: "X-Content-Type-Options", value: "nosniff" },
                        { key: "X-Frame-Options", value: "DENY" },
                        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
                        { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
                        ...(isProduction ? [{ key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" }] : []),
                    ],
                },
                {
                    source: privatePageSource,
                    headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow, noarchive, nosnippet, noimageindex" }],
                },
                // 课件 PDF 在备课页 / 试讲里用 iframe 预览：媒体地址允许被本站页面内嵌（同名 header 后面的规则覆盖前面的 DENY）
                {
                    source: "/api/reference-assets/:path*",
                    headers: [{ key: "X-Frame-Options", value: "SAMEORIGIN" }],
                },
            ];
        },
    };
}
