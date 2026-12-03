"use client";
import { useState } from "react";
import { Button, Switch } from "@/components/gamma-ui/gamma-ant";
import { Input } from "@/components/gamma-ui/gamma-ant-input";
import { parseAccountId } from "@/lib/account-id";
import { CANVAS_UI_FEATURES, canvasVideo1080pAccount, isCanvasUiFeatureEnabled, type CanvasUiFeatureId } from "@/lib/canvas-ui-features";
const fields = [
    [CANVAS_UI_FEATURES.imageCustomResolution, "图片4K及自定义像素入口"],
    [CANVAS_UI_FEATURES.videoCustomResolution, "视频1080P及自定义清晰度入口"],
] as const;
export function AdminCanvasFeatureControls({
    featureModules,
    loading,
    onChange,
    onSaveVideo1080pAccount,
}: {
    featureModules: Record<string, boolean>;
    loading: boolean;
    onChange: (id: CanvasUiFeatureId, enabled: boolean) => void;
    onSaveVideo1080pAccount?: (accountId: number | undefined) => Promise<boolean>;
}) {
    const savedAccount = canvasVideo1080pAccount(featureModules);
    const [draft, setDraft] = useState<string | null>(null);
    const value = draft ?? savedAccount;
    const account = parseAccountId(value);
    const invalid = value.trim() !== "" && account === undefined;
    return (
        <div className="mt-3 grid gap-3 border-t border-[var(--gm-border)] pt-3" aria-label="画布节点子功能" onClick={(event) => event.stopPropagation()}>
            <p className="text-xs text-[var(--gm-text-3)]">控制4K/1080P高阶预设及自定义尺寸入口；2K、其它标准预设和已保存参数不受影响。</p>
            {fields.map(([id, label]) => (
                <div key={id} className="flex min-w-0 items-center justify-between gap-2">
                    <span className="min-w-0 text-xs text-[var(--gm-text-2)]">{label}</span>
                    <Switch checked={isCanvasUiFeatureEnabled(featureModules, id)} loading={loading} disabled={featureModules.canvas === false} aria-label={`${label}显示状态`} onChange={(enabled) => onChange(id, enabled)} />
                </div>
            ))}
            {onSaveVideo1080pAccount ? (
                <div className="grid gap-1.5 border-t border-[var(--gm-border)] pt-2">
                    <label htmlFor="canvas-video-1080p-account" className="text-xs font-medium">
                        视频 1080P 单账号例外
                    </label>
                    <div className="flex items-center gap-2">
                        <Input
                            id="canvas-video-1080p-account"
                            size="small"
                            inputMode="numeric"
                            placeholder="账号编号，不是登录名"
                            value={value}
                            status={invalid ? "error" : undefined}
                            disabled={loading}
                            onChange={(event) => setDraft(event.target.value)}
                        />
                        <Button
                            size="small"
                            aria-label="保存单账号 1080P"
                            loading={loading}
                            disabled={invalid || draft === null}
                            onClick={async () => {
                                if (await onSaveVideo1080pAccount(account)) setDraft(null);
                            }}
                        >
                            保存
                        </Button>
                    </div>
                    <p className="text-xs text-[var(--gm-text-3)]">只对该账号显示模型支持的 1080P，不开放自定义尺寸。留空后保存可撤销。</p>
                </div>
            ) : null}
        </div>
    );
}
