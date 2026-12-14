"use client";

import type { ReactNode } from "react";
import { useEffect } from "react";
import { App } from "@/components/gamma-ui/gamma-ant-app";
import { usePathname } from "next/navigation";

import { SiteAnnouncementPopup } from "@/components/layout/site-announcement-popup";
import { applyPublicSystemSettings, useConfigStore } from "@/stores/use-config-store";
import { useUserStore } from "@/stores/use-user-store";
import { loadPublicSession, PUBLIC_SETTINGS_CHANGED_EVENT } from "@/stores/use-public-session-store";
import { connectCanvasVideoJobs } from "@/lib/canvas-video-job-runtime";

export function ClientRootInit({ children }: { children: ReactNode }) {
    const { message } = App.useApp();
    const pathname = usePathname();
    const installRoute = pathname === "/install";
    const setConfig = useConfigStore((state) => state.setConfig);
    const setUser = useUserStore((state) => state.setUser);
    const userId = useUserStore((state) => state.user?.id || "");

    useEffect(() => {
        connectCanvasVideoJobs(userId);
    }, [userId]);

    useEffect(() => {
        if (installRoute) return;
        let cancelled = false;
        const hydrate = (force = false) => {
            void loadPublicSession({ force })
                .then((payload) => {
                    if (cancelled) return;
                    setUser(payload.user || null);
                    setConfig(applyPublicSystemSettings(useConfigStore.getState().config, payload.settings));
                })
                .catch(() => undefined);
        };
        const handleSettingsChanged = () => hydrate(true);
        const handleVisibilityChange = () => {
            if (document.visibilityState === "visible") hydrate(true);
        };
        hydrate();
        window.addEventListener(PUBLIC_SETTINGS_CHANGED_EVENT, handleSettingsChanged);
        document.addEventListener("visibilitychange", handleVisibilityChange);
        return () => {
            cancelled = true;
            window.removeEventListener(PUBLIC_SETTINGS_CHANGED_EVENT, handleSettingsChanged);
            document.removeEventListener("visibilitychange", handleVisibilityChange);
        };
    }, [installRoute, setConfig, setUser]);

    useEffect(() => {
        const handleMissingConfig = () => {
            message.warning("请联系管理员在后台配置可用模型渠道");
        };
        window.addEventListener("vozeb-pro-system-config-missing", handleMissingConfig);
        return () => window.removeEventListener("vozeb-pro-system-config-missing", handleMissingConfig);
    }, [message]);

    // 捕获性能监控相关的非关键错误，避免污染控制台
    useEffect(() => {
        const handleError = (event: ErrorEvent) => {
            const message = event.message || "";
            const isPerformanceError = message.includes("startTime") || message.includes("reportAllChanges") || message.includes("Performance") || message.includes("getEntriesByType");
            if (isPerformanceError) {
                event.preventDefault();
                console.debug("Suppressed non-critical performance monitoring error:", message);
            }
        };
        window.addEventListener("error", handleError);
        return () => window.removeEventListener("error", handleError);
    }, []);

    return (
        <>
            {children}
            {installRoute ? null : <SiteAnnouncementPopup />}
        </>
    );
}
