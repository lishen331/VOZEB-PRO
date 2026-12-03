"use client";

import { useEffect, useEffectEvent, useState, type DragEvent } from "react";
import { ImagePlus, LoaderCircle } from "lucide-react";
import { App } from "@/components/gamma-ui/gamma-ant-app";
import { GammaButton } from "@/components/gamma-ui/gamma-button";

export const PRACTICE_SOURCE_SAMPLE = "/style-thumbs/realistic.jpg";

export function usePracticeSourceDrop(enabled: boolean, blocked: boolean, onFile: (file: File) => void) {
    const { message } = App.useApp();
    const [dragging, setDragging] = useState(false);
    const paste = useEffectEvent((event: ClipboardEvent) => {
        if (blocked || event.defaultPrevented) return;
        if (event.target instanceof HTMLElement && (event.target.isContentEditable || event.target.closest("input, textarea, select, [role='dialog']"))) return;
        const image = Array.from(event.clipboardData?.files ?? []).find((file) => file.type.startsWith("image/"));
        if (!image) return;
        event.preventDefault();
        onFile(image);
    });
    useEffect(() => {
        if (!enabled) return;
        const onPaste = (event: ClipboardEvent) => paste(event);
        window.addEventListener("paste", onPaste);
        return () => window.removeEventListener("paste", onPaste);
    }, [enabled]);

    return {
        dragging: enabled && !blocked && dragging,
        handlers: enabled
            ? {
                  "data-practice-source-drop": true,
                  onDragOver: (event: DragEvent<HTMLDivElement>) => {
                      if (!event.dataTransfer.types.includes("Files")) return;
                      event.preventDefault();
                      event.dataTransfer.dropEffect = blocked ? "none" : "copy";
                      if (!blocked) setDragging(true);
                  },
                  onDragLeave: (event: DragEvent<HTMLDivElement>) => {
                      if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDragging(false);
                  },
                  onDrop: (event: DragEvent<HTMLDivElement>) => {
                      setDragging(false);
                      const { files } = event.dataTransfer;
                      if (!files.length) return;
                      event.preventDefault();
                      if (blocked) return;
                      if (files.length !== 1) return void message.error("请一次拖入一张图片");
                      onFile(files[0]);
                  },
              }
            : {},
    };
}

export function PracticeSourceUploadEmpty({ blocked, uploading, onChoose, onSample }: { blocked: boolean; uploading: boolean; onChoose: () => void; onSample: () => void }) {
    return (
        <div className="grid min-h-56 place-content-center justify-items-center gap-2 rounded-xl border border-dashed border-[var(--gm-border-strong)] bg-[var(--gm-wash)]/40 px-3 py-5 text-center text-sm text-[var(--gm-text-2)]">
            <button type="button" aria-label="选择图片" disabled={blocked} onClick={onChoose} className="flex flex-col items-center gap-2 rounded-lg focus-visible:outline-2 focus-visible:outline-[var(--gm-accent)] enabled:hover:text-[var(--gm-accent)]">
                {uploading ? <LoaderCircle aria-hidden className="size-6 animate-spin" /> : <ImagePlus aria-hidden className="size-6" />}
                <strong role="status">{uploading ? "图片上传中…" : "拖入或点击上传一张图片"}</strong>
                <span className="text-xs">支持 JPG / PNG / WebP · 也可以直接粘贴截图（Ctrl/V 或 ⌘/V）</span>
                <span className="rounded-lg border border-[var(--gm-border)] px-3 py-1">选择图片</span>
            </button>
            <GammaButton size="sm" variant="ghost" disabled={blocked} onClick={onSample}>
                用示例图试试
            </GammaButton>
        </div>
    );
}
