"use client";

import { useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { Sun } from "lucide-react";
import { lightingDirection, type LightingSettings } from "@/lib/practice-image-lighting";
import styles from "./lighting.module.css";

type Angles = Pick<LightingSettings, "azimuth" | "elevation">;

export function LightDirection({ settings, onChange, disabled, children }: { settings: LightingSettings; onChange: (angles: Angles) => void; disabled: boolean; children: ReactNode }) {
    const start = useRef<{ x: number; y: number; angles: Angles } | null>(null);
    const [preview, setPreview] = useState<Angles | null>(null);
    const [view, setView] = useState<"perspective" | "front">("perspective");
    const { azimuth, elevation } = disabled ? settings : (preview ?? settings);
    const yaw = ((azimuth - (view === "perspective" ? 30 : 0)) * Math.PI) / 180;
    const pitch = (elevation * Math.PI) / 180;
    const x = Math.sin(yaw) * Math.cos(pitch);
    const y = Math.sin(pitch);

    function move(event: PointerEvent<HTMLButtonElement>) {
        const drag = start.current;
        if (!drag) return null;
        return {
            azimuth: ((Math.round(drag.angles.azimuth + (event.clientX - drag.x) * 2) % 360) + 360) % 360,
            elevation: Math.max(-90, Math.min(90, Math.round(drag.angles.elevation - (event.clientY - drag.y)))),
        };
    }

    function keyboard(event: KeyboardEvent<HTMLButtonElement>) {
        const offsets: Record<string, [number, number]> = { ArrowLeft: [-10, 0], ArrowRight: [10, 0], ArrowUp: [0, 10], ArrowDown: [0, -10] };
        const offset = offsets[event.key];
        if (!offset) return;
        event.preventDefault();
        onChange({ azimuth: (azimuth + offset[0] + 360) % 360, elevation: Math.max(-90, Math.min(90, elevation + offset[1])) });
    }

    return (
        <div className={styles.direction}>
            <div className={styles.directionBar}>
                <span className="text-xs font-medium text-[var(--gm-text-2)]">光位预览</span>
                <div className={styles.views} role="group" aria-label="光位视角">
                    <button type="button" aria-pressed={view === "perspective"} onClick={() => setView("perspective")}>
                        透视
                    </button>
                    <button type="button" aria-pressed={view === "front"} onClick={() => setView("front")}>
                        正面
                    </button>
                </div>
            </div>
            <div className={styles.stage}>
                <button
                    type="button"
                    className={styles.sphere}
                    data-view={view}
                    disabled={disabled}
                    aria-label={disabled ? "主光方向示意" : "主光方向示意，拖动或按方向键调整"}
                    aria-describedby="lighting-angle"
                    onKeyDown={keyboard}
                    onPointerDown={(event) => {
                        if (event.button !== 0 || !event.isPrimary) return;
                        start.current = { x: event.clientX, y: event.clientY, angles: { azimuth, elevation } };
                        event.currentTarget.setPointerCapture(event.pointerId);
                    }}
                    onPointerMove={(event) => {
                        const angles = move(event);
                        if (angles) setPreview(angles);
                    }}
                    onPointerUp={(event) => {
                        const angles = move(event);
                        start.current = null;
                        setPreview(null);
                        if (angles) onChange(angles);
                    }}
                    onLostPointerCapture={() => {
                        start.current = null;
                        setPreview(null);
                    }}
                >
                    <span aria-hidden className={styles.meridian} />
                    <span aria-hidden className={styles.equator} />
                    <span className={styles.photo}>{children}</span>
                    <span
                        aria-hidden
                        className={styles.light}
                        data-behind={Math.cos(yaw) < 0}
                        style={{ left: `${50 + x * 46}%`, top: `${50 - y * 46}%`, backgroundColor: settings.color, boxShadow: `0 0 0 5px color-mix(in srgb, ${settings.color} ${24 + settings.brightness / 4}%, transparent)` }}
                    >
                        <Sun className="size-4" />
                    </span>
                </button>
            </div>
            <div id="lighting-angle" className={styles.directionBar}>
                <span className="text-sm font-semibold">{lightingDirection({ ...settings, azimuth, elevation })}</span>
                <span className="text-xs text-[var(--gm-text-2)] tabular-nums">
                    {azimuth}° 方位 · {elevation}° 俯仰
                </span>
            </div>
            <p className="px-3 text-xs text-[var(--gm-text-2)] sm:px-4">{disabled ? "切换视角查看当前光位" : "拖动光点调整方向，生成后查看实际光影"}</p>
        </div>
    );
}
