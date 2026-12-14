"use client";

import { useEffect, useState, type RefObject } from "react";

export function usePracticeImageInput({ onFile, onPaste, scope, disabled = false }: { onFile: (file: File) => void; onPaste?: () => void; scope?: RefObject<HTMLElement | null>; disabled?: boolean }) {
    const [dragActive, setDragActive] = useState(false);

    useEffect(() => {
        const inScope = (target: EventTarget | null) => !scope || (target instanceof Node && scope.current?.contains(target));
        const dragOver = (event: DragEvent) => {
            if (!inScope(event.target) || !event.dataTransfer?.types.includes("Files")) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = disabled ? "none" : "copy";
            setDragActive(!disabled);
        };
        const dragLeave = (event: DragEvent) => {
            if (inScope(event.target) && (scope ? !inScope(event.relatedTarget) : event.relatedTarget === null)) setDragActive(false);
        };
        const drop = (event: DragEvent) => {
            if (!inScope(event.target)) return;
            setDragActive(false);
            const file = event.dataTransfer?.files[0];
            if (!file) return;
            event.preventDefault();
            if (!disabled) onFile(file);
        };
        const paste = (event: ClipboardEvent) => {
            const target = event.target;
            if (disabled || !inScope(target)) return;
            if (target instanceof HTMLElement && (target.isContentEditable || target.closest("textarea, select, input:not([type=file])"))) return;
            const image = Array.from(event.clipboardData?.items ?? []).find((item) => item.kind === "file" && item.type.startsWith("image/"));
            const file = image?.getAsFile();
            if (!file) return;
            event.preventDefault();
            onFile(file);
            onPaste?.();
        };
        window.addEventListener("dragover", dragOver);
        window.addEventListener("dragleave", dragLeave);
        window.addEventListener("drop", drop);
        window.addEventListener("paste", paste);
        return () => {
            window.removeEventListener("dragover", dragOver);
            window.removeEventListener("dragleave", dragLeave);
            window.removeEventListener("drop", drop);
            window.removeEventListener("paste", paste);
        };
    }, [disabled, onFile, onPaste, scope]);

    return dragActive && !disabled;
}
