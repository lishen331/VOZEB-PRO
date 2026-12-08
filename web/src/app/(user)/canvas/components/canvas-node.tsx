"use client";

import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { BriefcaseBusiness, ChevronRight, CircleCheck, Image as ImageIcon, ListChecks, Music2, Palette, RefreshCw, Star, Video } from "lucide-react";

import { canvasThemes } from "@/lib/canvas-theme";
import { formatBytes } from "@/lib/image-utils";
import { useCanvasColorTheme } from "@/stores/use-theme-store";
import { CanvasResourceMentionTextarea } from "./canvas-resource-mention-textarea";
import { CanvasNodeType, isCanvasImageNodeType, type CanvasNodeData, type Position } from "../types";
import type { CanvasResourceReference } from "../utils/canvas-resource-references";
import { isCanvasVideoControlPoint } from "../utils/canvas-surface-geometry";
import { resolveCanvasPanelPlacement, type CanvasPanelPlacement } from "../utils/canvas-panel-placement";
import { depthTilt } from "../utils/canvas-depth-tilt";
import { CANVAS_VIDEO_FRAME_BORDER } from "../utils/canvas-node-size";

type ResizeCorner = "top-left" | "top-right" | "bottom-left" | "bottom-right" | "top" | "bottom" | "left" | "right";
const selectionBlue = "#2f80ff";

/** Cursor for a resize gesture. Edge handles move one axis, corners two. */
function resizeCursorFor(corner: ResizeCorner) {
    if (corner === "top" || corner === "bottom") return "ns-resize";
    if (corner === "left" || corner === "right") return "ew-resize";
    return corner === "top-left" || corner === "bottom-right" ? "nwse-resize" : "nesw-resize";
}

/**
 * Both undefined, or within half a pixel. getBoundingClientRect yields
 * fractional CSS pixels, so `===` on a derived length never settles and every
 * measurement would queue another state update.
 */
function sameOptionalLength(a: number | undefined, b: number | undefined) {
    if (a === undefined || b === undefined) return a === b;
    return Math.abs(a - b) < 0.5;
}

// Keeps the node's edit panel a constant on-screen size. It lives inside the
// world layer (so canvas panning moves it for free, via that layer's imperative
// transform), and this cancels out the layer's scale(k). --canvas-zoom is
// published by canvas-surface's applyViewportStyles on every gesture frame.
const PANEL_INVERSE_ZOOM = "translateX(-50%) scale(calc(1 / var(--canvas-zoom, 1)))";

// Edge-glow pointer tracking (ported from the react-bits BorderGlow pattern,
// minus its mesh-gradient border swap which would fight the card's real
// border/boxShadow selection styling). Only ever invoked while `hovered` is
// true, and writes CSS vars directly via setProperty rather than React state
// so a moving pointer never triggers a re-render.
function edgeProximity(width: number, height: number, x: number, y: number) {
    const cx = width / 2;
    const cy = height / 2;
    const dx = x - cx;
    const dy = y - cy;
    let kx = Infinity;
    let ky = Infinity;
    if (dx !== 0) kx = cx / Math.abs(dx);
    if (dy !== 0) ky = cy / Math.abs(dy);
    return Math.min(Math.max(1 / Math.min(kx, ky), 0), 1);
}

function cursorAngle(width: number, height: number, x: number, y: number) {
    const dx = x - width / 2;
    const dy = y - height / 2;
    if (dx === 0 && dy === 0) return 0;
    const degrees = Math.atan2(dy, dx) * (180 / Math.PI) + 90;
    return degrees < 0 ? degrees + 360 : degrees;
}

function isInteractiveTarget(target: EventTarget | null, event?: Pick<MouseEvent, "clientY">) {
    if (!(target instanceof Element)) return false;
    const video = target.closest("video");
    if (video) {
        const rect = video.getBoundingClientRect();
        if (event && !isCanvasVideoControlPoint(rect, event.clientY)) return false;
        return true;
    }
    return Boolean(target.closest("button,input,textarea,select,audio,[data-canvas-no-drag]"));
}

export type CanvasNodeProps = {
    data: CanvasNodeData;
    scale: number;
    isSelected: boolean;
    isRelated: boolean;
    isFocusRelated: boolean;
    isConnectionTarget: boolean;
    /**
     * Pointer position in world coords while this card is the connection-drag
     * target. Drives the Depth Card tilt; undefined leaves the card flat.
     */
    connectionPointer?: Position;
    isConnecting: boolean;
    editRequestNonce?: number;
    showPanel: boolean;
    showImageInfo: boolean;
    resourceLabel?: CanvasResourceReference;
    mentionReferences?: CanvasResourceReference[];
    renderPanel?: (node: CanvasNodeData) => ReactNode;
    renderNodeContent?: (node: CanvasNodeData, visible?: boolean) => ReactNode;
    batchCount?: number;
    batchExpanded?: boolean;
    batchClosing?: boolean;
    batchOpening?: boolean;
    batchRecovering?: boolean;
    batchMotion?: { x: number; y: number; index: number };
    onMouseDown: (event: React.MouseEvent | React.PointerEvent, nodeId: string) => void;
    onHoverStart: (nodeId: string) => void;
    onHoverEnd: (nodeId: string) => void;
    onConnectStart: (event: React.MouseEvent | React.PointerEvent, nodeId: string, handleType: "source" | "target") => void;
    onResize: (nodeId: string, width: number, height: number, position?: Position) => void;
    onResizeEnd?: (nodeId: string, width: number, height: number, position?: Position) => void;
    onContentChange: (nodeId: string, content: string) => void;
    /** 生成组 rename, written to metadata.containerLabel. */
    onContainerLabelChange?: (nodeId: string, label: string) => void;
    onToggleBatch?: (nodeId: string) => void;
    onSetBatchPrimary?: (node: CanvasNodeData) => void;
    onRetry?: (node: CanvasNodeData) => void;
    onGenerateImage?: (node: CanvasNodeData) => void;
    onOpenPanel?: (node: CanvasNodeData) => void;
    onMediaDimensions?: (nodeId: string, naturalWidth: number, naturalHeight: number) => void;
    onViewImage?: (node: CanvasNodeData) => void;
    onContextMenu: (event: React.MouseEvent, nodeId: string) => void;
    /**
     * Publishes which side the edit panel settled on. The hover toolbar is a
     * sibling of this component pinned to the same band above the node, so it
     * needs to know when the panel has claimed that band.
     */
    onPanelPlacementChange?: (nodeId: string, placement: CanvasPanelPlacement) => void;
    /** 仅练习画布为 true：已生成内容的节点显示"免费"角标。 */
    practiceFree?: boolean;
};

import {
    NodeContent,
    nodeContentRenderers,
    BriefNodeContent,
    TaskNodeContent,
    BrandKitNodeContent,
    LoadingContent,
    ErrorContent,
    UnknownNodeContent,
    TextContent,
    ResourceLabelBadge,
    ImageNodeContent,
    EmptyImageContent,
    VideoNodeContent,
    AudioNodeContent,
    ImageContent,
    ImageInfoBar,
    BatchFrame,
    ResizeHandle,
    ConnectionHandleDot,
    ContainerOutputRail,
} from "./canvas-node-content";

export const CanvasNode = React.memo(function CanvasNode({
    data,
    scale,
    isSelected,
    isRelated,
    isFocusRelated,
    isConnectionTarget,
    connectionPointer,
    isConnecting,
    editRequestNonce = 0,
    showPanel,
    showImageInfo,
    resourceLabel,
    mentionReferences = [],
    renderPanel,
    renderNodeContent,
    batchCount = 0,
    batchExpanded = false,
    batchClosing = false,
    batchOpening = false,
    batchRecovering = false,
    batchMotion,
    onMouseDown,
    onHoverStart,
    onHoverEnd,
    onConnectStart,
    onResize,
    onResizeEnd,
    onContentChange,
    onContainerLabelChange,
    onToggleBatch,
    onSetBatchPrimary,
    onRetry,
    onGenerateImage,
    onOpenPanel,
    onMediaDimensions,
    onViewImage,
    onContextMenu,
    onPanelPlacementChange,
    practiceFree,
}: CanvasNodeProps) {
    const theme = canvasThemes[useCanvasColorTheme().theme];
    const [hovered, setHovered] = useState(false);
    const [isEditingContent, setIsEditingContent] = useState(false);
    const [panelPlacement, setPanelPlacement] = useState<CanvasPanelPlacement>("bottom");
    const [panelMaxHeight, setPanelMaxHeight] = useState<number>();
    const [panelMaxWidth, setPanelMaxWidth] = useState<number>();
    const [panelOffsetX, setPanelOffsetX] = useState(0);
    const nodeRef = useRef<HTMLDivElement>(null);
    const panelRef = useRef<HTMLDivElement>(null);
    const panelOffsetXRef = useRef(0);
    // Mirrors panelPlacement so the measurement callback reads the latest value
    // without taking it as a dependency, which would rebuild the observer.
    const panelPlacementRef = useRef<CanvasPanelPlacement>("bottom");
    const hasImageContent = isCanvasImageNodeType(data.type) && Boolean(data.metadata?.content);
    const hasVideoContent = data.type === CanvasNodeType.Video && Boolean(data.metadata?.content);
    const hasAudioContent = data.type === CanvasNodeType.Audio && Boolean(data.metadata?.content);
    const isConfig = data.type === CanvasNodeType.Config;
    const isContainer = data.type === CanvasNodeType.Container;
    const isGenerating = data.metadata?.status === "loading";
    // While generating, force an opaque fill even for image/video nodes whose
    // metadata.content still points at the previous render — otherwise a
    // transparent card lets the canvas's connection lines (drawn beneath the
    // node layer) show straight through as diagonal streaks across the card.
    // 生成组 is deliberately hollow: its members are real nodes painted on top,
    // so an opaque body would hide exactly the content the frame exists to
    // group. Nothing else about the frame (header strip, border) uses this.
    const nodeBackground = isContainer ? "transparent" : isConfig ? theme.node.panel : (hasImageContent || hasVideoContent) && !isGenerating ? "transparent" : theme.node.fill;
    const isBatchRoot = data.type === CanvasNodeType.Image && Boolean(data.metadata?.isBatchRoot) && batchCount > 1;
    const isBatchChild = data.type === CanvasNodeType.Image && Boolean(data.metadata?.batchRootId);
    const isActive = isConnectionTarget || isSelected || isFocusRelated;
    // Depth Card tilt, only while this card is the live connection-drag target.
    const tilt = connectionPointer ? depthTilt(connectionPointer, { x: data.position.x, y: data.position.y, width: data.width, height: data.height }) : null;
    const imageBorderColor = isActive ? selectionBlue : isRelated && !isBatchChild ? theme.node.muted : theme.node.stroke;
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const clickStartRef = useRef<{ x: number; y: number } | null>(null);
    const resizeRef = useRef({
        isResizing: false,
        corner: "bottom-right" as ResizeCorner,
        startX: 0,
        startY: 0,
        startLeft: 0,
        startTop: 0,
        startWidth: 0,
        startHeight: 0,
        keepRatio: false,
        ratio: 1,
        ratioInset: 0,
        currentWidth: 0,
        currentHeight: 0,
        currentPosition: { x: 0, y: 0 },
    });

    useEffect(() => {
        const textarea = textareaRef.current;
        if (!textarea) return;

        const handleWheel = (event: WheelEvent) => event.stopPropagation();
        textarea.addEventListener("wheel", handleWheel, { passive: false });
        return () => textarea.removeEventListener("wheel", handleWheel);
    }, [data.type, isEditingContent]);

    useEffect(() => {
        if (!isEditingContent) return;
        const textarea = textareaRef.current;
        textarea?.focus();
        textarea?.setSelectionRange(textarea.value.length, textarea.value.length);
    }, [isEditingContent]);

    useEffect(() => {
        if (!editRequestNonce || data.type !== CanvasNodeType.Text) return;
        setIsEditingContent(true);
    }, [data.type, editRequestNonce]);

    useEffect(() => {
        if (!isEditingContent) return;

        const handleOutsidePointerDown = (event: PointerEvent) => {
            const target = event.target;
            if (!(target instanceof Node)) return;
            if (isEditingContent && textareaRef.current?.contains(target)) return;

            setIsEditingContent(false);
        };

        window.addEventListener("pointerdown", handleOutsidePointerDown, true);
        return () => window.removeEventListener("pointerdown", handleOutsidePointerDown, true);
    }, [isEditingContent]);

    // The window listeners for an in-flight resize must outlive React renders.
    // handleResizeUp transitively depends on canvas-client-page's inline
    // onNodesCommit arrow, so ANY parent re-render gives it a new identity. A
    // cleanup effect keyed on that identity used to rip the listeners off
    // mid-drag: a fast drag throws the pointer outside the node box, which fires
    // onMouseLeave -> onHoverEnd -> setHoveredNodeId -> parent re-render -> new
    // handleResizeUp -> cleanup -> resize dies and the cursor falls back to the
    // surface's grab cursor. Registering these stable wrappers instead (identity
    // fixed for the component's lifetime) decouples the listener lifecycle from
    // rendering entirely; only mouseup or unmount detaches them.
    const resizeMoveRef = useRef<(event: MouseEvent) => void>(() => {});
    const resizeUpRef = useRef<() => void>(() => {});
    const stableResizeMoveRef = useRef((event: MouseEvent) => resizeMoveRef.current(event));
    const stableResizeUpRef = useRef(() => resizeUpRef.current());

    const handleResizeMove = useCallback(
        (event: MouseEvent) => {
            if (!resizeRef.current.isResizing) return;

            const dx = (event.clientX - resizeRef.current.startX) / scale;
            const dy = (event.clientY - resizeRef.current.startY) / scale;
            const minWidth = 220;
            const minHeight = 160;
            const startRight = resizeRef.current.startLeft + resizeRef.current.startWidth;
            const startBottom = resizeRef.current.startTop + resizeRef.current.startHeight;
            const fromLeft = resizeRef.current.corner.includes("left");
            const fromTop = resizeRef.current.corner.includes("top");
            const rawWidth = Math.max(minWidth, resizeRef.current.startWidth + (fromLeft ? -dx : dx));
            const rawHeight = Math.max(minHeight, resizeRef.current.startHeight + (fromTop ? -dy : dy));
            let width = rawWidth;
            let height = rawHeight;
            if (resizeRef.current.keepRatio) {
                const { ratio, ratioInset } = resizeRef.current;
                if (Math.abs(dx) >= Math.abs(dy)) {
                    height = (width - ratioInset) / ratio + ratioInset;
                } else {
                    width = (height - ratioInset) * ratio + ratioInset;
                }
                if (height < minHeight) {
                    height = minHeight;
                    width = (height - ratioInset) * ratio + ratioInset;
                }
                if (width < minWidth) {
                    width = minWidth;
                    height = (width - ratioInset) / ratio + ratioInset;
                }
            }

            const position = {
                x: fromLeft ? startRight - width : resizeRef.current.startLeft,
                y: fromTop ? startBottom - height : resizeRef.current.startTop,
            };
            resizeRef.current.currentWidth = width;
            resizeRef.current.currentHeight = height;
            resizeRef.current.currentPosition = position;
            // Preview via a compositor-only transform instead of committing real
            // width/height to React state every frame. The DOM box keeps its
            // start size; scaling from origin (0,0) makes the visual size equal
            // width×height while skipping layout reflow entirely — the resized
            // node (and image) never relayouts mid-drag. Real dimensions are
            // committed once on mouseup. Thumbnails distort slightly while
            // dragging, which is acceptable (the underlying asset is unchanged).
            const element = nodeRef.current;
            if (element) {
                const sx = width / (resizeRef.current.startWidth || 1);
                const sy = height / (resizeRef.current.startHeight || 1);
                element.style.transformOrigin = "0 0";
                element.style.transform = `translate(${position.x}px, ${position.y}px) scale(${sx}, ${sy})`;
            }
        },
        [scale],
    );

    const handleResizeUp = useCallback(() => {
        if (!resizeRef.current.isResizing) return;
        resizeRef.current.isResizing = false;
        window.removeEventListener("mousemove", stableResizeMoveRef.current);
        window.removeEventListener("mouseup", stableResizeUpRef.current);
        document.body.style.cursor = "";
        // Restore the plain (unscaled) transform and set the committed size
        // imperatively first, so the frame before React re-renders already
        // matches the final layout — no flash between clearing scale and the
        // state commit landing.
        const element = nodeRef.current;
        if (element) {
            element.style.transformOrigin = "";
            element.style.transform = `translate(${resizeRef.current.currentPosition.x}px, ${resizeRef.current.currentPosition.y}px)`;
            element.style.width = `${resizeRef.current.currentWidth}px`;
            element.style.height = `${resizeRef.current.currentHeight}px`;
        }
        onResizeEnd?.(data.id, resizeRef.current.currentWidth, resizeRef.current.currentHeight, resizeRef.current.currentPosition);
    }, [data.id, handleResizeMove, onResizeEnd]);

    const handleResizeMouseDown = (event: React.MouseEvent, corner: ResizeCorner) => {
        event.stopPropagation();
        event.preventDefault();
        resizeRef.current = {
            isResizing: true,
            corner,
            startX: event.clientX,
            startY: event.clientY,
            startLeft: data.position.x,
            startTop: data.position.y,
            startWidth: data.width,
            startHeight: data.height,
            keepRatio: (isCanvasImageNodeType(data.type) && !data.metadata?.freeResize) || data.type === CanvasNodeType.Video,
            ratio: (data.metadata?.naturalWidth || data.width) / (data.metadata?.naturalHeight || data.height || 1),
            ratioInset: data.type === CanvasNodeType.Video && data.metadata?.videoProcessing && data.metadata.naturalWidth && data.metadata.naturalHeight ? CANVAS_VIDEO_FRAME_BORDER : 0,
            currentWidth: data.width,
            currentHeight: data.height,
            currentPosition: data.position,
        };
        resizeMoveRef.current = handleResizeMove;
        resizeUpRef.current = handleResizeUp;
        // Pin the resize cursor for the whole gesture. Without this the cursor
        // reverts to whatever sits under the pointer once a fast drag throws it
        // off the small handle (the surface's grab cursor), which reads as the
        // resize turning into the pan tool.
        document.body.style.cursor = resizeCursorFor(corner);
        window.addEventListener("mousemove", stableResizeMoveRef.current);
        window.addEventListener("mouseup", stableResizeUpRef.current);
    };

    const handleNodeDoubleClick = (event: React.MouseEvent) => {
        const target = event.target instanceof Element ? event.target : null;
        if (target?.closest("button,input,textarea,select,video,audio,[data-canvas-no-drag]")) return;
        if (isBatchRoot) {
            event.stopPropagation();
            onToggleBatch?.(data.id);
            return;
        }
        if (data.type === CanvasNodeType.Image && hasImageContent) {
            event.stopPropagation();
            onViewImage?.(data);
            return;
        }
        if (data.type === CanvasNodeType.Text) {
            event.stopPropagation();
            setIsEditingContent(true);
            return;
        }
        if (data.type === CanvasNodeType.Image || data.type === CanvasNodeType.Panorama || data.type === CanvasNodeType.Video || data.type === CanvasNodeType.Audio || data.type === CanvasNodeType.Config) {
            event.stopPropagation();
            onOpenPanel?.(data);
        }
    };

    const rememberNodePointer = (event: React.MouseEvent | React.PointerEvent) => {
        const target = event.target instanceof Element ? event.target : null;
        if (target?.closest("button,input,textarea,select,video,audio,[data-canvas-no-drag]")) return;
        clickStartRef.current = { x: event.clientX, y: event.clientY };
    };

    const handleNodeClick = (event: React.MouseEvent) => {
        const start = clickStartRef.current;
        clickStartRef.current = null;
        if (!start || Math.hypot(event.clientX - start.x, event.clientY - start.y) > 6) return;
        if (event.shiftKey || event.ctrlKey || event.metaKey) return;
        const target = event.target instanceof Element ? event.target : null;
        if (target?.closest("button,input,textarea,select,video,audio,[data-canvas-no-drag]")) return;
        if (data.type === CanvasNodeType.Text) {
            setIsEditingContent(true);
            return;
        }
        if (data.type === CanvasNodeType.Image || data.type === CanvasNodeType.Panorama || data.type === CanvasNodeType.Video || data.type === CanvasNodeType.Audio || data.type === CanvasNodeType.Config) {
            onOpenPanel?.(data);
        }
    };

    const activateTextEditorAfterClick = (event: React.MouseEvent | React.PointerEvent) => {
        if (data.type !== CanvasNodeType.Text || isInteractiveTarget(event.target, event)) return;
        const start = clickStartRef.current;
        if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) <= 6 && !event.shiftKey && !event.ctrlKey && !event.metaKey) setIsEditingContent(true);
    };

    const updatePanelPlacement = useCallback(() => {
        const nodeElement = nodeRef.current;
        const panelElement = panelRef.current;
        const surfaceElement = nodeElement?.closest<HTMLElement>("[data-canvas-surface]");
        if (!showPanel || !nodeElement || !panelElement || !surfaceElement) return;
        const nodeRect = nodeElement.getBoundingClientRect();
        const panelRect = panelElement.getBoundingClientRect();
        const surfaceRect = surfaceElement.getBoundingClientRect();
        const visualViewport = window.visualViewport;
        const viewportLeft = visualViewport?.offsetLeft ?? 0;
        const viewportTop = visualViewport?.offsetTop ?? 0;
        const viewportRight = viewportLeft + (visualViewport?.width ?? window.innerWidth);
        const viewportBottom = viewportTop + (visualViewport?.height ?? window.innerHeight);
        const toolbarRect = surfaceElement.querySelector<HTMLElement>("[data-canvas-toolbar]")?.getBoundingClientRect();
        const usableLeft = Math.max(surfaceRect.left, viewportLeft) + 16;
        const usableRight = Math.min(surfaceRect.right, viewportRight) - 16;
        const usableTop = Math.max(surfaceRect.top, viewportTop);
        const usableBottom = Math.min(surfaceRect.bottom, viewportBottom, toolbarRect ? toolbarRect.top - 16 : surfaceRect.bottom);
        const availableWidth = Math.max(0, usableRight - usableLeft);
        const renderedScale = Math.max(nodeRect.width / (nodeElement.offsetWidth || 1), 0.01);
        // The panel renders 1:1 on screen thanks to PANEL_INVERSE_ZOOM, so the
        // usable width applies directly instead of being divided by the zoom.
        const nextMaxWidth = availableWidth > 0 ? availableWidth : undefined;
        const currentOffset = panelOffsetXRef.current * renderedScale;
        const centeredPanelLeft = panelRect.left - currentOffset;
        const centeredPanelRight = panelRect.right - currentOffset;
        const centeredPanelCenter = (centeredPanelLeft + centeredPanelRight) / 2;
        const renderedPanelWidth = Math.min(panelRect.width, availableWidth);
        const minimumCenter = usableLeft + renderedPanelWidth / 2;
        const maximumCenter = usableRight - renderedPanelWidth / 2;
        const desiredCenter = minimumCenter <= maximumCenter ? Math.min(maximumCenter, Math.max(minimumCenter, centeredPanelCenter)) : (usableLeft + usableRight) / 2;
        const nextOffsetX = (desiredCenter - centeredPanelCenter) / renderedScale;
        // scrollHeight is the panel's intrinsic content height. Unlike
        // panelRect.bottom it does not depend on which side the panel is pinned
        // to, so the placement decision can no longer feed itself.
        const { placement: nextPlacement, maxHeight: nextMaxHeight } = resolveCanvasPanelPlacement({
            nodeTop: nodeRect.top,
            nodeBottom: nodeRect.bottom,
            usableTop,
            usableBottom,
            panelHeight: panelElement.scrollHeight,
            currentPlacement: panelPlacementRef.current,
        });
        panelPlacementRef.current = nextPlacement;
        setPanelPlacement((current) => (current === nextPlacement ? current : nextPlacement));
        setPanelMaxHeight((current) => (sameOptionalLength(current, nextMaxHeight) ? current : nextMaxHeight));
        if (nextMaxWidth) setPanelMaxWidth((current) => (current !== undefined && Math.abs(current - nextMaxWidth) < 0.1 ? current : nextMaxWidth));
        panelOffsetXRef.current = nextOffsetX;
        setPanelOffsetX((current) => (Math.abs(current - nextOffsetX) < 0.1 ? current : nextOffsetX));
    }, [showPanel]);

    useLayoutEffect(() => {
        if (!showPanel || !panelRef.current) return;
        // The observer watches the panel, and measuring can resize the panel, so
        // coalesce to one measurement per frame. Without this a burst of resize
        // records each queues its own synchronous re-measure.
        let frame: number | null = null;
        const scheduleMeasure = () => {
            if (frame !== null) return;
            frame = requestAnimationFrame(() => {
                frame = null;
                updatePanelPlacement();
            });
        };
        updatePanelPlacement();
        const observer = new ResizeObserver(scheduleMeasure);
        observer.observe(panelRef.current);
        const surfaceElement = nodeRef.current?.closest<HTMLElement>("[data-canvas-surface]");
        if (surfaceElement) observer.observe(surfaceElement);
        const visualViewport = window.visualViewport;
        window.addEventListener("resize", scheduleMeasure);
        visualViewport?.addEventListener("resize", scheduleMeasure);
        visualViewport?.addEventListener("scroll", scheduleMeasure);
        return () => {
            if (frame !== null) cancelAnimationFrame(frame);
            observer.disconnect();
            window.removeEventListener("resize", scheduleMeasure);
            visualViewport?.removeEventListener("resize", scheduleMeasure);
            visualViewport?.removeEventListener("scroll", scheduleMeasure);
        };
    }, [showPanel, data.id, data.position.x, data.position.y, updatePanelPlacement]);

    // Report to the page which band the panel occupies. Reports "bottom" while
    // the panel is closed so the toolbar returns to its default spot above the
    // node rather than keeping the last open panel's placement.
    useEffect(() => {
        onPanelPlacementChange?.(data.id, showPanel ? panelPlacement : "bottom");
    }, [data.id, onPanelPlacementChange, panelPlacement, showPanel]);

    // Keep the refs pointing at the latest handlers so the stable wrappers always
    // call current logic, without the listener registration depending on their
    // identity.
    resizeMoveRef.current = handleResizeMove;
    resizeUpRef.current = handleResizeUp;

    // Unmount-only cleanup. Deliberately empty deps: keying this on the handler
    // identities is exactly what used to kill an in-flight resize on any parent
    // re-render (see the stable-wrapper comment above).
    useEffect(() => {
        const move = stableResizeMoveRef.current;
        const up = stableResizeUpRef.current;
        return () => {
            window.removeEventListener("mousemove", move);
            window.removeEventListener("mouseup", up);
            document.body.style.cursor = "";
        };
    }, []);

    return (
        <div
            ref={nodeRef}
            data-node-id={data.id}
            className={`node-element absolute flex select-none flex-col transition-shadow duration-200 ${isSelected && !isContainer ? "z-50" : "z-10"}`}
            style={{
                transform: `translate(${data.position.x}px, ${data.position.y}px)`,
                width: data.width,
                height: data.height,
                transition: "box-shadow 200ms ease",
                contain: "layout style",
            }}
            onMouseEnter={() => {
                setHovered(true);
                onHoverStart(data.id);
            }}
            onMouseLeave={() => {
                setHovered(false);
                onHoverEnd(data.id);
            }}
            onClick={handleNodeClick}
            onMouseUp={activateTextEditorAfterClick}
            onPointerUp={(event) => {
                if (event.pointerType !== "mouse") activateTextEditorAfterClick(event);
            }}
            onDoubleClick={handleNodeDoubleClick}
            onContextMenu={(event) => onContextMenu(event, data.id)}
        >
            <div
                className={[
                    "relative h-full w-full overflow-visible",
                    isConfig ? "rounded-2xl border" : "rounded-3xl border-2",
                    hovered ? "canvas-node-glow-active" : "",
                    isConnectionTarget ? "canvas-node-target-pulse" : "",
                    isGenerating ? "canvas-node-generating-ring" : "",
                    tilt ? "canvas-node-depth-tilt" : "",
                ]
                    .filter(Boolean)
                    .join(" ")}
                style={{
                    background: nodeBackground,
                    borderColor: hasImageContent ? imageBorderColor : isActive ? selectionBlue : isContainer && data.metadata?.containerColor ? data.metadata.containerColor : isRelated ? theme.node.muted : theme.node.stroke,
                    // A 生成组 frame needs a heavier selected state than a plain
                    // node: a 3px blue line on a 40px-tall image card reads as
                    // selected, but the same line on a 900px-wide frame reads as a
                    // stray hairline. Thicker ring plus an inner glow makes the
                    // frame unambiguously the thing that is selected.
                    boxShadow:
                        isActive && isContainer && isSelected
                            ? `0 0 0 2px ${selectionBlue}66, inset 0 0 0 1px ${selectionBlue}33, 0 18px 48px rgba(47,128,255,.18)`
                            : isActive
                              ? `0 0 0 1px ${selectionBlue}55`
                              : isRelated && !isBatchChild
                                ? `0 0 0 1px ${theme.node.muted}55, 0 18px 48px rgba(0,0,0,.14)`
                                : undefined,
                    ...(tilt
                        ? {
                              transform: `perspective(900px) rotateX(${tilt.rotateX.toFixed(2)}deg) rotateY(${tilt.rotateY.toFixed(2)}deg)`,
                              "--canvas-spotlight-x": `${tilt.spotlightX.toFixed(1)}%`,
                              "--canvas-spotlight-y": `${tilt.spotlightY.toFixed(1)}%`,
                          }
                        : null),
                }}
                onMouseDown={(event) => {
                    rememberNodePointer(event);
                    onMouseDown(event, data.id);
                }}
                onPointerDown={(event) => {
                    rememberNodePointer(event);
                    if (event.pointerType !== "mouse") onMouseDown(event, data.id);
                }}
                onPointerMove={(event) => {
                    if (!hovered) return;
                    const rect = event.currentTarget.getBoundingClientRect();
                    const x = event.clientX - rect.left;
                    const y = event.clientY - rect.top;
                    event.currentTarget.style.setProperty("--edge-proximity", `${(edgeProximity(rect.width, rect.height, x, y) * 100).toFixed(2)}`);
                    event.currentTarget.style.setProperty("--cursor-angle", `${cursorAngle(rect.width, rect.height, x, y).toFixed(2)}deg`);
                }}
            >
                <div
                    className={`relative flex h-full w-full items-center justify-center rounded-[inherit] ${isBatchRoot ? "overflow-visible" : "overflow-hidden"}`}
                    style={
                        {
                            background: nodeBackground,
                            "--batch-from-x": `${batchMotion?.x || 0}px`,
                            "--batch-from-y": `${batchMotion?.y || 0}px`,
                            "--batch-from-rotate": `${6 + (batchMotion?.index || 0) * 4}deg`,
                            animation: data.metadata?.batchRootId ? (batchClosing ? "canvas-batch-child-out 260ms cubic-bezier(.4,0,.2,1) both" : "canvas-batch-child-in 340ms cubic-bezier(.2,.85,.18,1) both") : undefined,
                            animationDelay: data.metadata?.batchRootId ? `${batchClosing ? 0 : 45 + (batchMotion?.index || 0) * 24}ms` : undefined,
                        } as React.CSSProperties
                    }
                >
                    <NodeContent
                        node={data}
                        theme={theme}
                        scale={scale}
                        isEditingContent={isEditingContent}
                        textareaRef={textareaRef}
                        isBatchRoot={isBatchRoot}
                        batchCount={batchCount}
                        batchExpanded={batchExpanded}
                        batchOpening={batchOpening}
                        batchRecovering={batchRecovering}
                        renderNodeContent={renderNodeContent}
                        mentionReferences={mentionReferences}
                        onContentChange={onContentChange}
                        onContainerLabelChange={onContainerLabelChange}
                        onStopEditing={() => setIsEditingContent(false)}
                        onRetry={onRetry}
                        onGenerateImage={onGenerateImage}
                        onMediaDimensions={onMediaDimensions}
                        onToggleBatch={() => onToggleBatch?.(data.id)}
                        onSetBatchPrimary={() => onSetBatchPrimary?.(data)}
                        practiceFree={practiceFree}
                    />
                </div>

                <span className="canvas-node-glow-edge" aria-hidden="true" />

                {showImageInfo && hasImageContent ? <ImageInfoBar node={data} /> : null}
                {resourceLabel ? <ResourceLabelBadge reference={resourceLabel} /> : null}

                {!hasImageContent && !hasVideoContent && !hasAudioContent && data.type !== CanvasNodeType.Config ? (
                    <div className="pointer-events-none absolute inset-x-0 bottom-0 h-12" style={{ background: `linear-gradient(to top, ${theme.canvas.background}66, transparent)` }} />
                ) : null}

                <ResizeHandle corner="top-left" onMouseDown={handleResizeMouseDown} />
                <ResizeHandle corner="top-right" onMouseDown={handleResizeMouseDown} />
                <ResizeHandle corner="bottom-left" onMouseDown={handleResizeMouseDown} />
                <ResizeHandle corner="bottom-right" onMouseDown={handleResizeMouseDown} />
                {/* 生成组 frames get the full 8-handle ring; members are framed,
                    not resized through the frame, so edges here move one side. */}
                {isContainer ? (
                    <>
                        <ResizeHandle corner="top" onMouseDown={handleResizeMouseDown} />
                        <ResizeHandle corner="bottom" onMouseDown={handleResizeMouseDown} />
                        <ResizeHandle corner="left" onMouseDown={handleResizeMouseDown} />
                        <ResizeHandle corner="right" onMouseDown={handleResizeMouseDown} />
                    </>
                ) : null}
            </div>

            <ConnectionHandleDot side="left" visible={hovered || isSelected || isConnecting} onConnectStart={(event) => onConnectStart(event, data.id, "target")} />
            {isContainer ? (
                <ContainerOutputRail visible={hovered || isSelected || isConnecting} onConnectStart={(event) => onConnectStart(event, data.id, "source")} />
            ) : (
                <ConnectionHandleDot side="right" visible={data.type !== CanvasNodeType.Config && (hovered || isSelected || isConnecting)} onConnectStart={(event) => onConnectStart(event, data.id, "source")} />
            )}

            {showPanel && renderPanel ? (
                <div
                    ref={panelRef}
                    data-canvas-no-drag
                    data-canvas-node-panel
                    data-canvas-node-panel-placement={panelPlacement}
                    className={`absolute left-1/2 z-[70] flex w-[560px] max-w-[calc(100vw-2rem)] flex-col ${panelPlacement === "top" ? "bottom-full pb-4" : "top-full pt-4"}`}
                    style={{
                        marginLeft: panelOffsetX,
                        maxHeight: panelMaxHeight ? `${panelMaxHeight}px` : "calc(100dvh - 1rem)",
                        maxWidth: panelMaxWidth,
                        transform: PANEL_INVERSE_ZOOM,
                        transformOrigin: panelPlacement === "top" ? "bottom center" : "top center",
                    }}
                >
                    {renderPanel(data)}
                </div>
            ) : null}
        </div>
    );
});
