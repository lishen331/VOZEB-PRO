export function isFullscreenWorkspacePath(pathname: string) {
    return /^\/(?:canvas|drama|drama-lab|practice\/canvas)\/[^/]+(?:\/|$)/.test(pathname);
}
