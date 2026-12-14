"use client";

import { Modal } from "antd";
import { useEffect, useState } from "react";
import { canvasVideoOutputSize, type CanvasVideoOperation, type CanvasVideoPreset } from "@/lib/canvas-video-processing";

export function CanvasVideoProcessingDialog({ operation, source, onClose, onStart }: { operation: CanvasVideoOperation; source: string; onClose: () => void; onStart: (preset: CanvasVideoPreset) => Promise<void> }) {
    const [preset, setPreset] = useState<CanvasVideoPreset>(operation === "interpolate" ? "60fps" : "2k");
    const [size, setSize] = useState<{ width: number; height: number }>();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    useEffect(() => {
        const video = document.createElement("video");
        video.preload = "metadata";
        video.onloadedmetadata = () => {
            if (video.videoWidth && video.videoHeight) setSize({ width: video.videoWidth, height: video.videoHeight });
        };
        video.onerror = () => setError("无法读取源视频");
        video.src = source;
        return () => {
            video.onloadedmetadata = null;
            video.onerror = null;
            video.removeAttribute("src");
            video.load();
        };
    }, [source]);
    const output = size && canvasVideoOutputSize(size.width, size.height, preset);
    const tooSmall = operation === "upscale" && output && output.scale <= 1;
    return (
        <Modal
            open
            title={operation === "upscale" ? "视频超分" : "视频补帧"}
            width={420}
            onCancel={busy ? undefined : onClose}
            okText="开始处理"
            cancelText="取消"
            confirmLoading={busy}
            okButtonProps={{ disabled: !output || !!tooSmall }}
            onOk={async () => {
                setBusy(true);
                setError("");
                try {
                    await onStart(preset);
                } catch (reason) {
                    setError(reason instanceof Error ? reason.message : "无法开始视频处理");
                    setBusy(false);
                }
            }}
        >
            <div className="space-y-3 py-2">
                {operation === "upscale" ? (
                    <fieldset className="min-w-0 space-y-2">
                        <legend className="text-sm font-medium">输出分辨率</legend>
                        <div className="grid grid-cols-2 gap-2">
                            {(["2k", "4k"] as const).map((value) => (
                                <label key={value} className="flex cursor-pointer items-center gap-2 rounded-lg border border-current/20 px-3 py-2 has-checked:border-blue-500">
                                    <input type="radio" name="canvas-video-resolution" value={value} checked={value === preset} onChange={() => setPreset(value)} />
                                    {value.toUpperCase()}
                                </label>
                            ))}
                        </div>
                    </fieldset>
                ) : (
                    <p className="font-medium">输出帧率 60 fps</p>
                )}
                <p className="text-sm opacity-75">{size && output ? `原视频 ${size.width} × ${size.height} · 输出 ${output.width} × ${output.height}` : "正在读取视频信息…"}</p>
                <p className="text-sm opacity-75">{operation === "upscale" ? "按原始比例提高视频分辨率。" : "在原有画面之间补充帧，让播放更流畅。"}</p>
                <p className="text-sm opacity-75">成片会自动保存到画布。处理期间可以离开画布，请保持当前标签页打开。</p>
                {tooSmall || error ? (
                    <p role="alert" className="text-sm text-red-500">
                        {error || "源视频已达到所选尺寸"}
                    </p>
                ) : null}
            </div>
        </Modal>
    );
}
