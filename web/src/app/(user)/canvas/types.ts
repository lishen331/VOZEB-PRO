import type { CanvasImageLayerBox, CanvasImageLayerKind } from "@/lib/canvas-image-decomposition";
import type { CanvasVideoGenerationMode, CreativeVideoReferenceMode, VideoReferenceRole } from "@/lib/video-reference-contract";

export type Position = {
    x: number;
    y: number;
};

export type ViewportTransform = {
    x: number;
    y: number;
    k: number;
};

export enum CanvasNodeType {
    Image = "image",
    Panorama = "panorama",
    Text = "text",
    Config = "config",
    Video = "video",
    Audio = "audio",
    Brief = "brief",
    Task = "task",
    BrandKit = "brand-kit",
    Group = "group",
    /** 生成组: a ComfyUI-style frame that sits behind its members, which stay visible. Distinct from Group (storyboard), whose members are hidden and redrawn as a snapshot grid. */
    Container = "container",
}

export function isCanvasImageNodeType(type: CanvasNodeType | null | undefined) {
    return type === CanvasNodeType.Image || type === CanvasNodeType.Panorama;
}

export function isCanvasContainerNodeType(type: CanvasNodeType | null | undefined) {
    return type === CanvasNodeType.Container;
}

type CanvasNodeStatus = "idle" | "success" | "loading" | "error" | "needs_review" | "cancelled";
export type CanvasGenerationMode = "text" | "image" | "video" | "audio";
export type CanvasImageGenerationType = "generation" | "edit";

export type CameraControlOptions = {
    enabled: boolean;
    camera: string;
    lens: string;
    focalLength: number;
    aperture: number;
};

export type CanvasVideoFrameSelection = {
    nodeId?: string;
    title: string;
    source: string;
    previewUrl?: string;
    storageKey?: string;
    remoteUrl?: string;
    serverUrl?: string;
    mimeType?: string;
    width?: number;
    height?: number;
};

export type CanvasVideoReferenceSnapshot = {
    type: "image" | "video" | "audio";
    role: VideoReferenceRole;
    id: string;
    name: string;
    mimeType: string;
    source: string;
    previewUrl?: string;
    storageKey?: string;
    remoteUrl?: string;
    serverUrl?: string;
    bytes?: number;
    width?: number;
    height?: number;
    durationMs?: number;
};

export type CanvasGroupMemberSnapshot = {
    id: string;
    content: string;
    width: number;
    height: number;
};

export type CanvasNodeMetadata = {
    videoProcessing?: import("@/lib/canvas-video-processing").CanvasVideoJob;
    agentRunId?: string;
    agentTaskId?: string;
    agentGenerationTaskIds?: string[];
    agentTaskStatus?: "ready" | "pending" | "running" | "paused" | "waiting_user" | "completed" | "failed" | "cancelled";
    agentTaskType?: CanvasGenerationMode;
    agentTaskDependencies?: string[];
    agentTaskOutputNodeIds?: string[];
    agentTaskAttempts?: number;
    agentTaskError?: string;
    agentBrief?: {
        objective: string;
        audience?: string;
        usage?: string;
        coreMessage?: string;
        referenceStrategy?: string;
        tone?: string[];
        deliverables?: Array<{ type: string; title: string; count?: number; ratio?: string; requirements?: string[] }>;
        constraints?: string[];
    };
    brandKit?: {
        summary?: string;
        style?: string;
        composition?: string;
        colors?: string[];
        lighting?: string;
        keywords?: string[];
        visualKeywords?: string[];
        avoid?: string[];
        typography?: string[];
        approvedNodeIds?: string[];
        rejectedNodeIds?: string[];
    };
    content?: string;
    composerContent?: string;
    prompt?: string;
    sourcePrompt?: string;
    status?: CanvasNodeStatus;
    errorDetails?: string;
    /** When the frontend first saw this task in flight (task submitted); drives the client-side hard timeout. */
    generationPendingSince?: number;
    /** Task the pending timestamp belongs to, so a regenerated task restarts the clock. */
    generationPendingTaskId?: string;
    /** Backend parked the task in needs_review; the next poll must actively recover it. */
    generationPendingReview?: boolean;
    fontSize?: number;
    configDetailsOpen?: boolean;
    generationMode?: CanvasGenerationMode;
    generationType?: CanvasImageGenerationType;
    model?: string;
    size?: string;
    sizeLocked?: boolean;
    quality?: string;
    resolution?: string;
    background?: string;
    count?: number;
    seconds?: string;
    vquality?: string;
    generateAudio?: string;
    watermark?: string;
    videoReferenceMode?: CreativeVideoReferenceMode;
    videoGenerationMode?: CanvasVideoGenerationMode;
    videoFirstFrame?: CanvasVideoFrameSelection;
    videoLastFrame?: CanvasVideoFrameSelection;
    videoReferences?: CanvasVideoReferenceSnapshot[];
    audioVoice?: string;
    audioFormat?: string;
    audioSpeed?: string;
    audioInstructions?: string;
    audioParams?: Record<string, string | number | boolean>;
    /** 音频生成模式：合成 / 设计 / 克隆 / 多人对话。旧节点没有该字段，按合成处理。 */
    audioMode?: "tts" | "design" | "clone" | "dialog";
    /** 用户手动选过模式后，不再根据连线或文本自动切换。 */
    audioModeManual?: boolean;
    /** 设计模式的声音描述。 */
    audioVoiceDescription?: string;
    /** 克隆模式：用户已勾选本人授权。 */
    audioCloneConsent?: boolean;
    /** 多人对话：每个角色的音色、指令（千问）或情绪（MiniMax）。 */
    audioDialogRoles?: Record<string, { voice: string; instruction?: string; emotion?: string }>;
    /** 文本里出现多个角色时，用户点过「不用」后不再提示。 */
    audioDialogSuggestDismissed?: boolean;
    /** 设计模式刚生成的音色记录 id（saved=false），结果下方可「存为我的音色」。 */
    audioDesignVoiceId?: string;
    layerName?: string;
    layerVisible?: boolean;
    sourceLayerNodeId?: string;
    imageLayerTaskId?: string;
    imageLayerResultIndex?: number;
    imageLayer?: {
        kind: CanvasImageLayerKind;
        bbox: CanvasImageLayerBox;
        zIndex: number;
        groupId?: string;
        sourceWidth: number;
        sourceHeight: number;
    };
    imageEditMask?: {
        storageKey: string;
        serverUrl?: string;
        mimeType?: string;
        width?: number;
        height?: number;
    };
    imageEditValidationMask?: {
        storageKey: string;
        serverUrl?: string;
        mimeType?: string;
        width?: number;
        height?: number;
    };
    preserveUnmaskedPixels?: boolean;
    imageOutputBackground?: "opaque" | "transparent";
    imageOutputMode?: "layers";
    imageLayerBatch?: { grant: string; slotId: string };
    internalOnly?: boolean;
    cameraControl?: CameraControlOptions;
    panoramaProjection?: "equirectangular";
    panoramaSourcePrompt?: string;
    upstreamPrompt?: string;
    imageReferenceRoles?: import("@/lib/image-reference-roles").ImageReferenceRoles;
    references?: string[];
    naturalWidth?: number;
    naturalHeight?: number;
    freeResize?: boolean;
    isBatchRoot?: boolean;
    batchRootId?: string;
    batchChildIds?: string[];
    batchUsesReferenceImages?: boolean;
    primaryImageId?: string;
    /** On a batch child: true when this child is the batch root's current primary image. Mirrors root.primaryImageId. */
    isBatchPrimary?: boolean;
    imageBatchExpanded?: boolean;
    /** On a batch root: thumbnail cache of the batch children so the collapsed card stack can preview them without the hidden child nodes. */
    batchMemberSnapshots?: CanvasGroupMemberSnapshot[];
    /** On a Group node: ordered member node ids driving the storyboard grid. */
    groupMemberIds?: string[];
    /** On a member node: id of the Group node that currently owns it. */
    groupId?: string;
    groupLabel?: string;
    /** On a Group node: thumbnail cache so the grid renders without the hidden members. */
    groupMemberSnapshots?: CanvasGroupMemberSnapshot[];
    /**
     * 生成组 (Container) membership. Deliberately NOT reusing groupId/groupMemberIds:
     * isHiddenCanvasGroupMember hides anything whose groupId points at a live Group,
     * which would make container members invisible — the opposite of the intent.
     */
    containerChildIds?: string[];
    /** On a member node: id of the Container that currently owns it. Members stay visible. */
    containerId?: string;
    containerLabel?: string;
    /** On a Container: frame tint picked in its toolbar. Unset uses the theme border. */
    containerColor?: string;
    storageKey?: string;
    remoteUrl?: string;
    serverUrl?: string;
    mimeType?: string;
    bytes?: number;
    durationMs?: number;
    videoTask?: {
        id: string;
        provider: "openai" | "seedance" | "generation";
        model: string;
        pollPath?: string;
    };
    imageTask?: {
        id: string;
        kind: CanvasImageGenerationType;
        model: string;
    };
    textTask?: {
        id: string;
        model: string;
    };
    audioTask?: {
        id: string;
        model: string;
    };
};

export type CanvasNodeData = {
    id: string;
    type: CanvasNodeType;
    title: string;
    position: Position;
    width: number;
    height: number;
    metadata?: CanvasNodeMetadata;
};

export type CanvasConnection = {
    id: string;
    fromNodeId: string;
    toNodeId: string;
};

export type CanvasAssistantReference = {
    id: string;
    type: CanvasNodeType;
    title: string;
    dataUrl?: string;
    storageKey?: string;
    text?: string;
};

export type CanvasAssistantImage = {
    id: string;
    dataUrl: string;
    storageKey?: string;
    remoteUrl?: string;
    serverUrl?: string;
    prompt: string;
};

export type CanvasAssistantMessage = {
    id: string;
    runId?: string;
    role: "user" | "assistant" | "system" | "tool" | "error";
    title?: string;
    text: string;
    meta?: string;
    detail?: unknown;
    references?: CanvasAssistantReference[];
};

export type CanvasAssistantSession = {
    id: string;
    conversationId?: string;
    title: string;
    messages: CanvasAssistantMessage[];
    createdAt: string;
    updatedAt: string;
};

export type ConnectionHandle = {
    nodeId: string;
    handleType: "source" | "target";
};

export type SelectionBox = {
    startWorldX: number;
    startWorldY: number;
    currentWorldX: number;
    currentWorldY: number;
    additive: boolean;
    initialSelectedNodeIds: string[];
};

export type ContextMenuState =
    | {
          type: "node";
          x: number;
          y: number;
          nodeId: string;
      }
    | {
          type: "connection";
          x: number;
          y: number;
          connectionId: string;
      };
