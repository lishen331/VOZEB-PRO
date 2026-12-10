"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Sparkles } from "lucide-react";
import { App } from "@/components/gamma-ui/gamma-ant-app";
import { loginHref } from "@/lib/login-navigation";
import { createPublicWorkRemix } from "@/services/api/work-publications";

export function WorkRemixButton({ slug, className }: { slug: string; className: string }) {
    const router = useRouter();
    const { message } = App.useApp();
    const pending = useRef(false);
    const [busy, setBusy] = useState(false);

    const open = async () => {
        if (pending.current) return;
        pending.current = true;
        setBusy(true);
        try {
            const result = await createPublicWorkRemix(slug);
            router.push(result?.href ?? loginHref(`/share/${encodeURIComponent(slug)}`));
        } catch (error) {
            message.error(error instanceof Error ? error.message : "创建同款画布失败");
            pending.current = false;
            setBusy(false);
        }
    };
    return (
        <button type="button" className={className} disabled={busy} onClick={() => void open()}>
            <Sparkles className="size-4" /> 做同款
        </button>
    );
}
