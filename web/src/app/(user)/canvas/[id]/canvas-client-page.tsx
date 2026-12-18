"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent as ReactChangeEvent, DragEvent as ReactDragEvent, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from "react";
import dynamic from "next/dynamic";
import { useParams, useRouter } from "next/navigation";
import { Bot, Clapperboard, Home, ImageIcon, Images, List, Menu, Music2, PanelLeft, Plus, Redo2, Settings2, Trash2, Undo2, Upload, Video } from "lucide-react";
import { saveAs } from "file-saver";

import { requestEdit, requestGeneration, requestImageQuestion } from "@/services/api/image";
import { requestAudioGeneration, storeGeneratedAudio } from "@/services/api/audio";
import { requestVideoGeneration, resumeVideoGenerationTask, storeGeneratedVideo, type VideoGenerationTask } from "@/services/api/video";
import { bootstrapNewApiSession } from "@/services/new-api-service";
import { defaultConfig, modelOptionName, modelRequestConfigError, resolveModelForCapability, type AiConfig, useConfigStore, useEffectiveConfig } from "@/stores/use-config-store";
import { deleteStoredImages, resolveImageUrl, uploadImage, type UploadedImage } from "@/services/image-storage";
import { deleteStoredMedia, resolveMediaUrl, uploadMediaFile, type UploadedFile } from "@/services/file-storage";
import { nanoid } from "nanoid";
import { getDataUrlByteSize, readImageMeta } from "@/lib/image-utils";
import { isComposingKeyboardEvent } from "@/lib/keyboard-event";
import { normalizeVideoDuration } from "@/lib/video-model-capabilities";
import { estimateListedVideoCost } from "@/lib/video-model-pricing";
import { canvasThemes, type CanvasBackgroundMode } from "@/lib/canvas-theme";
import { UserStatusActions } from "@/components/layout/user-status-actions";
import { useAssetStore } from "@/stores/use-asset-store";
import { useThemeStore } from "@/stores/use-theme-store";
import { cropDataUrl, splitDataUrl, upscaleDataUrl } from "../utils/canvas-image-data";
import { defaultDirectorScene, type DirectorScene } from "../utils/canvas-director-scene";
import { fitNodeSize, nodeSizeFromRatio } from "../utils/canvas-node-size";
import { connectionsForCopy, findRetrySourceNode, remapCopiedConnections } from "../utils/canvas-connections";
import { assignCanvasVisualGroup, cloneCanvasNodes, collectCanvasVisualGroups, getCanvasNodeBounds, groupableCanvasSelection, withCanvasBatchChildren } from "../utils/canvas-groups";
import { fitCanvasBounds, fitCanvasNodeBounds } from "../utils/canvas-viewport";
import { captureVideoFrame, type VideoFramePosition } from "../utils/canvas-video-frame";
import { App, Button, Dropdown, Modal } from "antd";
import { NODE_DEFAULT_SIZE, getNodeSpec } from "../constants";
import { ActiveConnectionPath, ConnectionPath } from "../components/canvas-connections";
import { CanvasConfigComposer } from "../components/canvas-config-composer";
import { CanvasConfigNodePanel } from "../components/canvas-config-node-panel";
import { CanvasGroupFrame } from "../components/canvas-group-frame";
import { CanvasMediaPreview } from "../components/canvas-media-preview";
import { CANVAS_AGENT_PANEL_MOTION_MS, CanvasAssistantPanel } from "../components/canvas-assistant-panel";
import { CanvasNodeContextMenu } from "../components/canvas-context-menu";
import { CanvasNodeAngleDialog, type CanvasImageAngleParams } from "../components/canvas-node-angle-dialog";
import { CanvasNodeCropDialog, type CanvasImageCropRect } from "../components/canvas-node-crop-dialog";
import { CanvasNodeMaskEditDialog, type CanvasImageMaskEditPayload } from "../components/canvas-node-mask-edit-dialog";
import { CanvasNodeSplitDialog, type CanvasImageSplitParams } from "../components/canvas-node-split-dialog";
import { CanvasNodeUpscaleDialog, type CanvasImageUpscaleParams } from "../components/canvas-node-upscale-dialog";
import { buildNodeGenerationContext, buildNodeGenerationInputs, buildNodeResponseMessages, hydrateNodeGenerationContext, type NodeGenerationContext, type NodeGenerationInput } from "../components/canvas-node-generation";
import { CanvasNodeHoverToolbar, CanvasNodeInfoModal } from "../components/canvas-node-hover-toolbar";
import { InfiniteCanvas, type CanvasTool } from "../components/infinite-canvas";
import { Minimap } from "../components/canvas-mini-map";
import { CanvasNode } from "../components/canvas-node";
import { CanvasNodeListPanel } from "../components/canvas-node-list-panel";
import { CanvasNodePromptPanel, type CanvasNodeGenerationMode } from "../components/canvas-node-prompt-panel";
import { CanvasProductionPanel } from "../components/canvas-production-panel";
import { CanvasToolbar } from "../components/canvas-toolbar";
import { exportCanvasNodes } from "../utils/canvas-export";
import { AssetPickerModal, type InsertAssetPayload } from "../components/asset-picker-modal";
import { CanvasZoomControls } from "../components/canvas-zoom-controls";
import { useCanvasStore } from "../stores/use-canvas-store";
import { applyCanvasAgentOps, type CanvasAgentOp, type CanvasAgentSnapshot } from "../utils/canvas-agent-ops";
import { buildCanvasResourceReferences, buildNodeMentionReferences, type CanvasResourceReference } from "../utils/canvas-resource-references";
import { appendGenerationRecord, createGenerationRecord, finishGenerationRecord, updateCanvasVideoTask, type GenerationRecordOutcome } from "../utils/canvas-generation-records";
import { inferNodeGenerationMode, preflightCanvasGeneration, resolveVideoReferenceImageLimit as resolveProductionVideoReferenceImageLimit } from "../utils/canvas-production";
import type { CanvasAgentMode } from "../components/canvas-agent-chat-ui";
import {
    CanvasNodeType,
    type CanvasAssistantImage,
    type CanvasAssistantSession,
    type CanvasConnection,
    type CanvasImageGenerationType,
    type CanvasNodeData,
    type CanvasNodeMetadata,
    type ConnectionHandle,
    type ContextMenuState,
    type Position,
    type SelectionBox,
    type ViewportTransform,
} from "../types";
import type { ReferenceImage } from "@/types/image";
import type { ReferenceAudio, ReferenceVideo } from "@/types/media";

const CanvasDirectorDesk = dynamic(() => import("../components/canvas-director-desk"), {
    ssr: false,
    loading: () => <p role="status" className="py-8 text-center">正在打开 3D 导演台…</p>,
});

type CanvasClipboard = {
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
};

type PendingConnectionCreate = {
    connection: ConnectionHandle;
    position: Position;
};

type ConnectionDropTarget = {
    nodeId: string | null;
    isNearNode: boolean;
};

type CanvasHistoryEntry = Pick<CanvasClipboard, "nodes" | "connections"> & {
    backgroundMode: CanvasBackgroundMode;
    showImageInfo: boolean;
};

type CanvasGenerationRequest = {
    targetNodeId: string;
    originNodeId: string;
    runningNodeId: string;
    controller: AbortController;
};

type VideoReferenceStats = {
    imageCount: number;
    maxImages: number;
    exceeded: boolean;
};

const VIDEO_NODE_MAX_WIDTH = 420;
const VIDEO_NODE_MAX_HEIGHT = 420;
const CONNECTION_HANDLE_HIT_RADIUS = 40;
const CONNECTION_NODE_HIT_PADDING = 32;
const NODE_STATUS_IDLE = "idle" as const;
const NODE_STATUS_LOADING = "loading" as const;
const NODE_STATUS_SUCCESS = "success" as const;
const NODE_STATUS_ERROR = "error" as const;
const IMAGE_PROMPT_REVERSE_PRESET = `请根据参考图片反推一段适合用于 AI 生图的提示词。

要求：
1. 只输出提示词正文，不要解释。
2. 覆盖主体、构图、风格、光线、色彩、材质、镜头和氛围。
3. 尽量写成可直接用于生图模型的完整提示词。`;

function createCanvasNode(type: CanvasNodeType, position: Position, metadata?: CanvasNodeMetadata): CanvasNodeData {
    const spec = getNodeSpec(type);
    const id = `${type}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    return {
        id,
        type,
        title: spec.title,
        position: {
            x: position.x - spec.width / 2,
            y: position.y - spec.height / 2,
        },
        width: spec.width,
        height: spec.height,
        metadata: { ...spec.metadata, ...metadata },
    };
}

export default function CanvasPage() {
    const { message } = App.useApp();
    const router = useRouter();
    const openConfigDialog = useConfigStore((state) => state.openConfigDialog);
    const [mounted, setMounted] = useState(false);
    const [accountReady, setAccountReady] = useState(false);
    const [accountChecked, setAccountChecked] = useState(false);
    const accountCheckedRef = useRef(false);

    const hasLocalApiKey = () => {
        const state = useConfigStore.getState();
        return Boolean(state.config.apiKey.trim() || state.config.channels.some((channel) => channel.apiKey.trim()));
    };

    useEffect(() => {
        setMounted(true);
    }, []);

    useEffect(() => {
        if (!mounted || accountCheckedRef.current) return;
        accountCheckedRef.current = true;
        let cancelled = false;
        void (async () => {
            try {
                if (hasLocalApiKey()) {
                    if (cancelled) return;
                    setAccountReady(true);
                    return;
                }
                const session = await bootstrapNewApiSession();
                if (cancelled) return;
                if (session?.userId) {
                    setAccountReady(true);
                    return;
                }
                setAccountReady(false);
                message.warning("请先在账号中心登录同步 Key，或在渠道页手动填写 API Key");
                openConfigDialog(true);
                router.replace("/canvas");
            } catch {
                if (cancelled) return;
                setAccountReady(false);
                message.warning("请先在账号中心登录同步 Key，或在渠道页手动填写 API Key");
                openConfigDialog(true);
                router.replace("/canvas");
            } finally {
                if (!cancelled) setAccountChecked(true);
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [message, mounted, openConfigDialog, router]);

    if (!mounted || !accountChecked || !accountReady) return <CanvasRefreshShell />;

    return <InfiniteCanvasPage />;
}

function CanvasRefreshShell() {
    return (
        <main className="relative h-full min-h-0 overflow-hidden bg-background text-foreground">
            <div
                className="absolute inset-0 opacity-60"
                style={{
                    backgroundImage: "radial-gradient(circle, var(--border) 1px, transparent 1px)",
                    backgroundSize: "28px 28px",
                }}
            />

            <div className="absolute bottom-5 left-1/2 z-50 flex h-14 -translate-x-1/2 items-center gap-1 rounded-xl border px-2 shadow-lg backdrop-blur" style={{ background: "var(--background)", borderColor: "var(--border)" }} aria-hidden="true">
                {Array.from({ length: 7 }).map((_, index) => (
                    <div key={index} className="size-8 rounded-md bg-current opacity-10" />
                ))}
            </div>

            <div className="absolute bottom-24 left-6 z-50 h-40 w-[240px] rounded-lg border shadow-2xl backdrop-blur-sm" style={{ background: "var(--background)", borderColor: "var(--border)" }} aria-hidden="true">
                <div className="absolute left-7 top-7 h-5 w-12 rounded-sm bg-current opacity-10" />
                <div className="absolute left-28 top-16 h-6 w-16 rounded-sm bg-current opacity-10" />
                <div className="absolute bottom-7 left-16 h-8 w-20 rounded-sm bg-current opacity-10" />
                <div className="absolute inset-5 rounded border border-current opacity-15" />
            </div>

            <div className="absolute bottom-5 left-5 z-50 flex h-14 w-[260px] items-center gap-2 rounded-xl border px-2 shadow-lg backdrop-blur" style={{ background: "var(--background)", borderColor: "var(--border)" }} aria-hidden="true">
                <div className="size-8 rounded-md bg-current opacity-10" />
                <div className="size-8 rounded-md bg-current opacity-10" />
                <div className="h-1 flex-1 rounded-full bg-current opacity-10" />
                <div className="h-4 w-10 rounded bg-current opacity-10" />
                <div className="size-8 rounded-md bg-current opacity-10" />
            </div>
        </main>
    );
}

function ConnectionCreateMenu({ pending, scale, title = "引用该节点生成", onCreate, onClose }: { pending: { position: Position }; scale: number; title?: string; onCreate: (type: CanvasNodeType.Image | CanvasNodeType.Text | CanvasNodeType.Config | CanvasNodeType.Video | CanvasNodeType.Audio) => void; onClose: () => void }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    return (
        <div
            className="absolute z-[120] w-[300px] rounded-[18px] border p-3 shadow-2xl backdrop-blur"
            data-connection-create-menu
            style={{ left: pending.position.x, top: pending.position.y, transform: `scale(${1 / Math.max(scale, 0.01)})`, transformOrigin: "top left", background: theme.node.panel, borderColor: theme.node.stroke, color: theme.node.text }}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
        >
            <div className="mb-2 flex items-center justify-between px-1">
                <span className="text-sm font-medium" style={{ color: theme.node.muted }}>
                    {title}
                </span>
                <button type="button" className="grid size-7 place-items-center rounded-lg text-base opacity-55 transition hover:bg-white/10 hover:opacity-100" onClick={onClose} aria-label="关闭">
                    ×
                </button>
            </div>
            <div className="grid gap-1">
                <ConnectionCreateOption theme={theme} icon={<List className="size-5" />} title="文本生成" description="脚本、广告词、品牌文案" onClick={() => onCreate(CanvasNodeType.Text)} />
                <ConnectionCreateOption theme={theme} icon={<ImageIcon className="size-5" />} title="图片生成" onClick={() => onCreate(CanvasNodeType.Image)} />
                <ConnectionCreateOption theme={theme} icon={<Video className="size-5" />} title="视频生成" onClick={() => onCreate(CanvasNodeType.Video)} />
                <ConnectionCreateOption theme={theme} icon={<Music2 className="size-5" />} title="音频参考" onClick={() => onCreate(CanvasNodeType.Audio)} />
                <ConnectionCreateOption theme={theme} icon={<Settings2 className="size-5" />} title="配置节点" description="模型、尺寸、数量和输入顺序" onClick={() => onCreate(CanvasNodeType.Config)} />
            </div>
        </div>
    );
}

function ConnectionCreateOption({ theme, icon, title, description, onClick }: { theme: (typeof canvasThemes)[keyof typeof canvasThemes]; icon: React.ReactNode; title: string; description?: string; onClick?: () => void }) {
    return (
        <button type="button" className="flex h-16 w-full cursor-pointer items-center gap-3 rounded-2xl px-3 text-left transition" style={{ color: theme.node.text }} onClick={onClick} onMouseEnter={(event) => (event.currentTarget.style.background = theme.node.fill)} onMouseLeave={(event) => (event.currentTarget.style.background = "transparent")}>
            <span className="grid size-11 shrink-0 place-items-center rounded-xl" style={{ background: theme.node.fill, color: theme.node.muted }}>
                {icon}
            </span>
            <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2 text-base font-semibold leading-5">{title}</span>
                {description ? <span className="mt-1 block truncate text-sm" style={{ color: theme.node.muted }}>{description}</span> : null}
            </span>
        </button>
    );
}

function InfiniteCanvasPage() {
    const { message, modal } = App.useApp();
    const params = useParams<{ id: string }>();
    const router = useRouter();
    const projectId = params.id;
    const containerRef = useRef<HTMLDivElement>(null);
    const imageInputRef = useRef<HTMLInputElement>(null);
    const uploadTargetRef = useRef<{ nodeId?: string; position?: Position } | null>(null);
    const clipboardRef = useRef<CanvasClipboard | null>(null);
    const historyRef = useRef<{ past: CanvasHistoryEntry[]; future: CanvasHistoryEntry[] }>({ past: [], future: [] });
    const lastHistoryRef = useRef<CanvasHistoryEntry | null>(null);
    const historyCommitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const viewportSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const applyingHistoryRef = useRef(false);
    const historyPausedRef = useRef(false);
    const didInitialCenterRef = useRef(false);
    const rafRef = useRef<number | null>(null);
    const toolbarHideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const nodeDraggingRef = useRef(false);
    const dragRef = useRef<{
        isDraggingNode: boolean;
        hasMoved: boolean;
        startX: number;
        startY: number;
        clickedNodeId: string | null;
        initialPositions: Map<string, Position>;
    }>({
        isDraggingNode: false,
        hasMoved: false,
        startX: 0,
        startY: 0,
        clickedNodeId: null,
        initialPositions: new Map(),
    });

    const config = useConfigStore((state) => state.config);
    const effectiveConfig = useEffectiveConfig();
    const openConfigDialog = useConfigStore((state) => state.openConfigDialog);
    const addAsset = useAssetStore((state) => state.addAsset);
    const cleanupAssetImages = useAssetStore((state) => state.cleanupImages);
    const hydrated = useCanvasStore((state) => state.hydrated);
    const createProject = useCanvasStore((state) => state.createProject);
    const openProject = useCanvasStore((state) => state.openProject);
    const updateProject = useCanvasStore((state) => state.updateProject);
    const renameProject = useCanvasStore((state) => state.renameProject);
    const deleteProjects = useCanvasStore((state) => state.deleteProjects);
    const currentProject = useCanvasStore((state) => state.projects.find((project) => project.id === projectId));
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [nodes, setNodes] = useState<CanvasNodeData[]>([]);
    const [connections, setConnections] = useState<CanvasConnection[]>([]);
    const [chatSessions, setChatSessions] = useState<CanvasAssistantSession[]>([]);
    const [activeChatId, setActiveChatId] = useState<string | null>(null);
    const [viewport, setViewport] = useState<ViewportTransform>({ x: 0, y: 0, k: 1 });
    const [canvasTool, setCanvasTool] = useState<CanvasTool>("pan");
    const [size, setSize] = useState({ width: 1200, height: 720 });
    const [selectedNodeIds, setSelectedNodeIds] = useState<Set<string>>(new Set());
    const [selectedConnectionId, setSelectedConnectionId] = useState<string | null>(null);
    const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
    const [connectingParams, setConnectingParams] = useState<ConnectionHandle | null>(null);
    const [connectionTargetNodeId, setConnectionTargetNodeId] = useState<string | null>(null);
    const [pendingConnectionCreate, setPendingConnectionCreate] = useState<PendingConnectionCreate | null>(null);
    const [mouseWorld, setMouseWorld] = useState<Position>({ x: 0, y: 0 });
    const [selectionBox, setSelectionBox] = useState<SelectionBox | null>(null);
    const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
    const [runningNodeId, setRunningNodeId] = useState<string | null>(null);
    const [isMiniMapOpen, setIsMiniMapOpen] = useState(false);
    const [backgroundMode, setBackgroundMode] = useState<CanvasBackgroundMode>("lines");
    const [showImageInfo, setShowImageInfo] = useState(false);
    const [clearConfirmOpen, setClearConfirmOpen] = useState(false);
    const [assetPickerOpen, setAssetPickerOpen] = useState(false);
    const [projectLoaded, setProjectLoaded] = useState(false);
    const [toolbarNodeId, setToolbarNodeId] = useState<string | null>(null);
    const [nodeImageSettingsOpen, setNodeImageSettingsOpen] = useState(false);
    const [dialogNodeId, setDialogNodeId] = useState<string | null>(null);
    const [editingNodeId, setEditingNodeId] = useState<string | null>(null);
    const [editRequestNonce, setEditRequestNonce] = useState(0);
    const [infoNodeId, setInfoNodeId] = useState<string | null>(null);
    const [cropNodeId, setCropNodeId] = useState<string | null>(null);
    const [maskEditNodeId, setMaskEditNodeId] = useState<string | null>(null);
    const [splitNodeId, setSplitNodeId] = useState<string | null>(null);
    const [upscaleNodeId, setUpscaleNodeId] = useState<string | null>(null);
    const [superResolveNodeId, setSuperResolveNodeId] = useState<string | null>(null);
    const [angleNodeId, setAngleNodeId] = useState<string | null>(null);
    const [previewNodeId, setPreviewNodeId] = useState<string | null>(null);
    const [directorDeskNodeId, setDirectorDeskNodeId] = useState<string | null>(null);
    const [assistantCollapsed, setAssistantCollapsed] = useState(true);
    const [assistantMounted, setAssistantMounted] = useState(false);
    const [assistantClosing, setAssistantClosing] = useState(false);
    const [productionOpen, setProductionOpen] = useState(false);
    const [agentMode, setAgentMode] = useState<CanvasAgentMode>("online");
    const [agentUndoSnapshot, setAgentUndoSnapshot] = useState<CanvasAgentSnapshot | null>(null);
    const [titleEditing, setTitleEditing] = useState(false);
    const [titleDraft, setTitleDraft] = useState("");
    const [historyState, setHistoryState] = useState({ canUndo: false, canRedo: false });
    const [collapsingBatchIds, setCollapsingBatchIds] = useState<Set<string>>(new Set());
    const [openingBatchIds, setOpeningBatchIds] = useState<Set<string>>(new Set());
    const [isNodeDragging, setIsNodeDragging] = useState(false);
    const [resizingNodeId, setResizingNodeId] = useState<string | null>(null);
    const [nodeListOpen, setNodeListOpen] = useState(() => {
        try {
            return window.localStorage.getItem("canvas-node-list-open") === "1";
        } catch (error) {
            console.warn("[canvas] 读取元素列表开关失败", error);
            return false;
        }
    });
    const [newNodeMenu, setNewNodeMenu] = useState<{ position: Position } | null>(null);

    const nodesRef = useRef(nodes);
    const connectionsRef = useRef(connections);
    const selectedNodeIdsRef = useRef(selectedNodeIds);
    const viewportRef = useRef(viewport);
    const generateNodeRef = useRef<((nodeId: string, mode: CanvasNodeGenerationMode, prompt: string) => Promise<void>) | null>(null);
    const focusNodeRef = useRef<(nodeId: string) => void>(() => {});
    const connectingParamsRef = useRef(connectingParams);
    const connectionTargetNodeIdRef = useRef(connectionTargetNodeId);
    const selectionBoxRef = useRef(selectionBox);
    const agentCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const pendingConnectionCreateRef = useRef(pendingConnectionCreate);
    const generationRequestsRef = useRef(new Map<string, CanvasGenerationRequest>());
    const resumingVideoTasksRef = useRef(new Map<string, { taskKey: string; controller: AbortController }>());
    const activeVideoTaskKeysRef = useRef(new Set<string>());

    const createHistoryEntry = useCallback(
        (): CanvasHistoryEntry => ({
            nodes: nodesRef.current,
            connections: connectionsRef.current,
            backgroundMode,
            showImageInfo,
        }),
        [backgroundMode, showImageInfo],
    );

    const commitCanvasHistory = useCallback((next: CanvasHistoryEntry) => {
        const previous = lastHistoryRef.current;
        if (!previous || (previous.nodes === next.nodes && previous.connections === next.connections && previous.backgroundMode === next.backgroundMode && previous.showImageInfo === next.showImageInfo)) return;
        historyRef.current.past = [...historyRef.current.past.slice(-49), previous];
        historyRef.current.future = [];
        lastHistoryRef.current = next;
        setHistoryState({ canUndo: true, canRedo: false });
    }, []);

    const cleanupCanvasFiles = useCallback(
        (extra?: unknown) => {
            cleanupAssetImages({ extra, history: historyRef.current, lastHistory: lastHistoryRef.current });
        },
        [cleanupAssetImages],
    );

    const startGenerationRequest = useCallback((targetNodeId: string, originNodeId: string, runningId = originNodeId, controller = new AbortController()) => {
        const previous = generationRequestsRef.current.get(targetNodeId);
        if (previous?.controller !== controller) previous?.controller.abort();
        generationRequestsRef.current.set(targetNodeId, { targetNodeId, originNodeId, runningNodeId: runningId, controller });
        return controller;
    }, []);

    const finishGenerationRequest = useCallback((targetNodeId: string, controller: AbortController) => {
        const request = generationRequestsRef.current.get(targetNodeId);
        if (request?.controller === controller) generationRequestsRef.current.delete(targetNodeId);
    }, []);

    const stopGenerationByRunningId = useCallback((runningId: string) => {
        const affectedNodeIds = new Set<string>();
        generationRequestsRef.current.forEach((request) => {
            if (request.runningNodeId !== runningId && request.targetNodeId !== runningId) return;
            request.controller.abort();
            generationRequestsRef.current.delete(request.targetNodeId);
            affectedNodeIds.add(request.targetNodeId);
            affectedNodeIds.add(request.originNodeId);
        });
        setRunningNodeId((current) => (current === runningId ? null : current));
        if (!affectedNodeIds.size) return;
        setNodes((prev) =>
            prev.map((node) =>
                affectedNodeIds.has(node.id) && node.metadata?.status === NODE_STATUS_LOADING
                    ? node.type === CanvasNodeType.Video && node.metadata.videoTaskId && node.metadata.videoTaskProvider && node.metadata.videoTaskModel
                        ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_ERROR, errorDetails: "已停止任务轮询；远端任务仍在运行，可点击重试继续查询。" } }
                        : { ...node, metadata: { ...node.metadata, status: NODE_STATUS_IDLE, errorDetails: undefined } }
                    : node,
            ),
        );
    }, []);

    const confirmStopGeneration = useCallback(
        (nodeId: string) => {
            const hasRemoteVideoTask = nodesRef.current.some((node) => node.id === nodeId && node.type === CanvasNodeType.Video && node.metadata?.videoTaskId);
            modal.confirm({
                title: "停止生成？",
                content: hasRemoteVideoTask ? "将停止本地轮询，远端视频任务会继续运行；之后可点击重试恢复查询。" : "当前生成请求会被中断，已经生成完成的内容会保留。",
                okText: "停止",
                cancelText: "继续生成",
                okButtonProps: { danger: true },
                onOk: () => stopGenerationByRunningId(nodeId),
            });
        },
        [modal, stopGenerationByRunningId],
    );

    useEffect(() => {
        if (!hydrated) return;
        setProjectLoaded(false);
        const project = openProject(projectId);
        if (!project) {
            router.replace("/canvas");
            return;
        }
        let cancelled = false;

        const restore = async () => {
            const [restoredNodes, restoredSessions] = await Promise.all([
                hydrateCanvasImages(resetInterruptedGeneration(project.nodes)),
                hydrateAssistantImages(project.chatSessions || []),
            ]);
            if (cancelled) return;
            setNodes(restoredNodes);
            setConnections(project.connections);
            setChatSessions(restoredSessions);
            setActiveChatId(project.activeChatId || null);
            setBackgroundMode(project.backgroundMode);
            setShowImageInfo(project.showImageInfo || false);
            setViewport(project.viewport);
            historyRef.current = { past: [], future: [] };
            if (historyCommitTimerRef.current) {
                clearTimeout(historyCommitTimerRef.current);
                historyCommitTimerRef.current = null;
            }
            lastHistoryRef.current = {
                nodes: restoredNodes,
                connections: project.connections,
                backgroundMode: project.backgroundMode,
                showImageInfo: project.showImageInfo || false,
            };
            setHistoryState({ canUndo: false, canRedo: false });
            setProjectLoaded(true);
        };
        void restore();
        return () => {
            cancelled = true;
        };
    }, [hydrated, openProject, projectId, router]);

    useEffect(() => {
        const tasks = projectLoaded
            ? nodes.filter((node) => node.type === CanvasNodeType.Video && node.metadata?.status === NODE_STATUS_LOADING && node.metadata.videoTaskId && node.metadata.videoTaskProvider && node.metadata.videoTaskModel)
            : [];
        const activeTaskKeys = new Set(tasks.map((node) => `${projectId}:${node.metadata!.videoTaskProvider}:${node.metadata!.videoTaskId}`));
        resumingVideoTasksRef.current.forEach(({ taskKey, controller }, nodeId) => {
            if (!activeTaskKeys.has(taskKey)) {
                controller.abort();
                resumingVideoTasksRef.current.delete(nodeId);
            }
        });
        if (!projectLoaded) return;
        tasks.forEach((node) => {
            const task: VideoGenerationTask = { id: node.metadata!.videoTaskId!, provider: node.metadata!.videoTaskProvider!, model: node.metadata!.videoTaskModel! };
            const taskKey = `${projectId}:${task.provider}:${task.id}`;
            if (activeVideoTaskKeysRef.current.has(taskKey)) return;
            if (resumingVideoTasksRef.current.get(node.id)?.taskKey === taskKey) return;
            const controller = new AbortController();
            resumingVideoTasksRef.current.set(node.id, { taskKey, controller });
            startGenerationRequest(node.id, node.id, node.id, controller);
            const updateMatchingTask = (update: (item: CanvasNodeData) => CanvasNodeData, outcome?: GenerationRecordOutcome) => {
                if (resumingVideoTasksRef.current.get(node.id)?.controller !== controller || controller.signal.aborted) return;
                setNodes((current) => updateCanvasVideoTask(current, node.id, task.id, update, outcome));
            };
            let taskFailed = false;
            void resumeVideoGenerationTask(effectiveConfig, task, { signal: controller.signal, onTaskFailed: () => (taskFailed = true) })
                .then((result) => storeGeneratedVideo(result))
                .then((video) => {
                    const videoSize = fitNodeSize(video.width || node.width, video.height || node.height, VIDEO_NODE_MAX_WIDTH, VIDEO_NODE_MAX_HEIGHT);
                    updateMatchingTask((item) => ({ ...item, width: videoSize.width, height: videoSize.height, position: { x: item.position.x + item.width / 2 - videoSize.width / 2, y: item.position.y + item.height / 2 - videoSize.height / 2 }, metadata: { ...item.metadata, ...videoMetadata(video), ...CLEARED_VIDEO_TASK } }), { status: "success" });
                })
                .catch((error) => {
                    if (controller.signal.aborted) return;
                    const errorDetails = error instanceof Error ? error.message : "视频任务恢复失败";
                    updateMatchingTask((item) => ({ ...item, metadata: { ...item.metadata, status: NODE_STATUS_ERROR, errorDetails, ...(taskFailed ? CLEARED_VIDEO_TASK : {}) } }), taskFailed ? { status: "error", error: errorDetails } : undefined);
                })
                .finally(() => {
                    finishGenerationRequest(node.id, controller);
                    if (resumingVideoTasksRef.current.get(node.id)?.controller === controller) resumingVideoTasksRef.current.delete(node.id);
                });
        });
    }, [effectiveConfig, finishGenerationRequest, nodes, projectId, projectLoaded, startGenerationRequest]);

    useEffect(() => {
        return () => {
            resumingVideoTasksRef.current.forEach(({ controller }) => controller.abort());
            resumingVideoTasksRef.current.clear();
        };
    }, []);

    useEffect(() => {
        if (!projectLoaded || applyingHistoryRef.current || historyPausedRef.current) return;
        if (historyCommitTimerRef.current) clearTimeout(historyCommitTimerRef.current);
        historyCommitTimerRef.current = setTimeout(() => {
            historyCommitTimerRef.current = null;
            if (!historyPausedRef.current && !applyingHistoryRef.current) commitCanvasHistory(createHistoryEntry());
        }, 180);

        return () => {
            if (historyCommitTimerRef.current) {
                clearTimeout(historyCommitTimerRef.current);
                historyCommitTimerRef.current = null;
            }
        };
    }, [commitCanvasHistory, connections, createHistoryEntry, nodes, projectLoaded]);

    useEffect(
        () => () => {
            if (agentCloseTimerRef.current) clearTimeout(agentCloseTimerRef.current);
        },
        [],
    );

    useEffect(() => {
        if (!projectLoaded || historyPausedRef.current) return;
        updateProject(projectId, { nodes, connections, chatSessions, activeChatId, backgroundMode, showImageInfo });
    }, [activeChatId, backgroundMode, chatSessions, connections, nodes, projectId, projectLoaded, showImageInfo, updateProject]);

    useEffect(() => {
        if (!dialogNodeId) setNodeImageSettingsOpen(false);
    }, [dialogNodeId]);

    useEffect(() => {
        if (!projectLoaded) return;
        if (viewportSaveTimerRef.current) clearTimeout(viewportSaveTimerRef.current);
        viewportSaveTimerRef.current = setTimeout(() => {
            updateProject(projectId, { viewport: viewportRef.current });
            viewportSaveTimerRef.current = null;
        }, 500);
        return () => {
            if (viewportSaveTimerRef.current) clearTimeout(viewportSaveTimerRef.current);
        };
    }, [projectId, projectLoaded, updateProject, viewport]);

    useLayoutEffect(() => {
        nodesRef.current = nodes;
        connectionsRef.current = connections;
        selectedNodeIdsRef.current = selectedNodeIds;
        viewportRef.current = viewport;
        connectingParamsRef.current = connectingParams;
        connectionTargetNodeIdRef.current = connectionTargetNodeId;
        pendingConnectionCreateRef.current = pendingConnectionCreate;
    }, [nodes, connections, selectedNodeIds, viewport, connectingParams, connectionTargetNodeId, pendingConnectionCreate]);

    useLayoutEffect(() => {
        selectionBoxRef.current = selectionBox;
    }, [selectionBox]);

    useEffect(() => {
        const el = containerRef.current;
        if (!el) return;

        const updateSize = () => {
            const rect = el.getBoundingClientRect();
            setSize({ width: rect.width, height: rect.height });
            if (!didInitialCenterRef.current) {
                didInitialCenterRef.current = true;
                setViewport({ x: rect.width / 2, y: rect.height / 2, k: 1 });
            }
        };

        updateSize();
        const resizeObserver = new ResizeObserver(updateSize);
        resizeObserver.observe(el);
        return () => resizeObserver.disconnect();
    }, []);

    useEffect(() => {
        try {
            window.localStorage.setItem("canvas-node-list-open", nodeListOpen ? "1" : "0");
        } catch (error) {
            console.warn("[canvas] 保存元素列表开关失败", error);
        }
    }, [nodeListOpen]);

    useEffect(() => {
        if (!newNodeMenu) return;
        const closeOnOutsidePointer = (event: PointerEvent) => {
            const target = event.target;
            if (target instanceof Element && target.closest("[data-connection-create-menu]")) return;
            setNewNodeMenu(null);
        };
        window.addEventListener("pointerdown", closeOnOutsidePointer);
        return () => window.removeEventListener("pointerdown", closeOnOutsidePointer);
    }, [newNodeMenu]);

    const screenToCanvas = useCallback((clientX: number, clientY: number) => {
        const rect = containerRef.current?.getBoundingClientRect();
        const currentViewport = viewportRef.current;
        const localX = clientX - (rect?.left || 0);
        const localY = clientY - (rect?.top || 0);

        return {
            x: (localX - currentViewport.x) / currentViewport.k,
            y: (localY - currentViewport.y) / currentViewport.k,
        };
    }, []);

    const getCanvasCenter = useCallback(() => {
        const rect = containerRef.current?.getBoundingClientRect();
        return screenToCanvas((rect?.left || 0) + (rect?.width || size.width) / 2, (rect?.top || 0) + (rect?.height || size.height) / 2);
    }, [screenToCanvas, size.height, size.width]);

    const setConnecting = useCallback((next: ConnectionHandle | null) => {
        connectingParamsRef.current = next;
        setConnectingParams(next);
        if (!next) {
            connectionTargetNodeIdRef.current = null;
            setConnectionTargetNodeId(null);
        }
    }, []);

    const keepNodeToolbar = useCallback(
        (nodeId: string) => {
            if (nodeDraggingRef.current || nodeImageSettingsOpen) return;
            if (toolbarHideTimerRef.current) {
                clearTimeout(toolbarHideTimerRef.current);
                toolbarHideTimerRef.current = null;
            }
            setToolbarNodeId(nodeId);
        },
        [nodeImageSettingsOpen],
    );

    const hideNodeToolbar = useCallback(() => {
        if (toolbarHideTimerRef.current) clearTimeout(toolbarHideTimerRef.current);
        toolbarHideTimerRef.current = setTimeout(() => {
            setToolbarNodeId(null);
            toolbarHideTimerRef.current = null;
        }, 120);
    }, []);

    const connectNodes = useCallback(
        (current: ConnectionHandle, targetNodeId: string) => {
            if (current.nodeId === targetNodeId) return;

            const connection = normalizeConnection(current.nodeId, targetNodeId, nodesRef.current, current.handleType);
            if (!connection) {
                message.warning("配置节点之间不能连接");
                return;
            }
            const limitError = getVideoReferenceLimitError(connection, nodesRef.current, connectionsRef.current, effectiveConfig);
            if (limitError) {
                message.warning(limitError);
                return;
            }
            const { fromNodeId, toNodeId } = connection;
            const exists = connectionsRef.current.some((conn) => conn.fromNodeId === fromNodeId && conn.toNodeId === toNodeId);
            if (!exists) {
                setConnections((prev) => [...prev, { id: `conn-${nanoid()}`, fromNodeId, toNodeId }]);
            }
            setContextMenu(null);
        },
        [effectiveConfig, message],
    );

    const removeNodeReference = useCallback((targetNodeId: string, sourceNodeId: string) => {
        setConnections((prev) => prev.filter((connection) => !(connection.fromNodeId === sourceNodeId && connection.toNodeId === targetNodeId)));
    }, []);

    const addNodeReference = useCallback(
        (targetNodeId: string, sourceNodeId: string) => {
            connectNodes({ nodeId: sourceNodeId, handleType: "source" }, targetNodeId);
        },
        [connectNodes],
    );

    const createConnectedNode = useCallback(
        (type: CanvasNodeType.Image | CanvasNodeType.Text | CanvasNodeType.Config | CanvasNodeType.Video | CanvasNodeType.Audio, pending: PendingConnectionCreate) => {
            const metadata =
                type === CanvasNodeType.Config
                    ? {
                          model: effectiveConfig.imageModel || effectiveConfig.model,
                          imageModel: effectiveConfig.imageModel || effectiveConfig.model,
                          size: effectiveConfig.size,
                          count: getGenerationCount(effectiveConfig.canvasImageCount || effectiveConfig.count),
                      }
                    : undefined;
            const newNode = createCanvasNode(type, pending.position, metadata);
            const connection = normalizeConnection(pending.connection.nodeId, newNode.id, [...nodesRef.current, newNode], pending.connection.handleType);
            if (!connection) {
                message.warning("配置节点之间不能连接");
                return;
            }
            const limitError = getVideoReferenceLimitError(connection, [...nodesRef.current, newNode], connectionsRef.current, effectiveConfig);
            if (limitError) {
                message.warning(limitError);
                return;
            }
            setNodes((prev) => [...prev, newNode]);
            setConnections((prev) => [...prev, { id: nanoid(), ...connection }]);
            setSelectedNodeIds(new Set([newNode.id]));
            setSelectedConnectionId(null);
            if (type !== CanvasNodeType.Text && type !== CanvasNodeType.Audio) setDialogNodeId(newNode.id);
            setPendingConnectionCreate(null);
            setConnecting(null);
        },
        [effectiveConfig, message, setConnecting],
    );

    const cancelPendingConnectionCreate = useCallback(() => {
        setPendingConnectionCreate(null);
        setConnecting(null);
    }, [setConnecting]);

    const getConnectionDropTarget = useCallback(
        (clientX: number, clientY: number, current: ConnectionHandle): ConnectionDropTarget => {
            const world = screenToCanvas(clientX, clientY);
            const scale = Math.max(viewportRef.current.k, 0.01);
            const padding = CONNECTION_NODE_HIT_PADDING / scale;
            const handleRadius = CONNECTION_HANDLE_HIT_RADIUS / scale;
            let isNearNode = false;
            let bestNodeId: string | null = null;
            let bestPriority = Number.POSITIVE_INFINITY;

            [...nodesRef.current]
                .filter((node) => !isHiddenBatchChild(node, nodesRef.current))
                .reverse()
                .forEach((node) => {
                    const anchor = getConnectionTargetAnchor(node, current);
                    const dx = world.x - anchor.x;
                    const dy = world.y - anchor.y;
                    const hitsHandle = dx * dx + dy * dy <= handleRadius * handleRadius;
                    const hitsInside = world.x >= node.position.x && world.x <= node.position.x + node.width && world.y >= node.position.y && world.y <= node.position.y + node.height;
                    const hitsExpanded = world.x >= node.position.x - padding && world.x <= node.position.x + node.width + padding && world.y >= node.position.y - padding && world.y <= node.position.y + node.height + padding;

                    if (!hitsHandle && !hitsInside && !hitsExpanded) return;
                    isNearNode = true;
                    if (node.id === current.nodeId || !normalizeConnection(current.nodeId, node.id, nodesRef.current, current.handleType)) return;

                    const priority = hitsInside ? 0 : hitsHandle ? 1 : 2;
                    if (priority < bestPriority) {
                        bestNodeId = node.id;
                        bestPriority = priority;
                    }
                });

            return { nodeId: bestNodeId, isNearNode };
        },
        [screenToCanvas],
    );

    const visibleNodes = useMemo(() => {
        const padding = 280;
        const rect = containerRef.current?.getBoundingClientRect();
        const width = rect?.width || size.width;
        const height = rect?.height || size.height;
        const viewLeft = -viewport.x / viewport.k - padding;
        const viewTop = -viewport.y / viewport.k - padding;
        const viewRight = viewLeft + width / viewport.k + padding * 2;
        const viewBottom = viewTop + height / viewport.k + padding * 2;

        return nodes.filter((node) => !isHiddenBatchChild(node, nodes, collapsingBatchIds) && node.position.x + node.width > viewLeft && node.position.x < viewRight && node.position.y + node.height > viewTop && node.position.y < viewBottom);
    }, [collapsingBatchIds, nodes, size.height, size.width, viewport.k, viewport.x, viewport.y]);

    const nodeById = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);
    const visualGroups = useMemo(() => collectCanvasVisualGroups(nodeById), [nodeById]);
    const groupableSelection = groupableCanvasSelection(selectedNodeIds, nodeById);
    const selectedGroup = visualGroups.find(({ memberIds }) => memberIds.size === selectedNodeIds.size && Array.from(memberIds).every((id) => selectedNodeIds.has(id)));
    const multiSelectionBounds = useMemo(() => {
        if (selectedNodeIds.size < 2 || selectedGroup) return null;
        const selected = nodes.filter((node) => selectedNodeIds.has(node.id) && !isHiddenBatchChild(node, nodes));
        return selected.length > 1 ? getCanvasNodeBounds(selected) : null;
    }, [nodes, selectedGroup, selectedNodeIds]);
    const contextMenuNode = contextMenu?.type === "node" ? nodeById.get(contextMenu.nodeId) || null : null;
    const toolbarNode = toolbarNodeId ? nodeById.get(toolbarNodeId) || null : null;
    const infoNode = infoNodeId ? nodeById.get(infoNodeId) || null : null;
    const cropNode = cropNodeId ? nodeById.get(cropNodeId) || null : null;
    const maskEditNode = maskEditNodeId ? nodeById.get(maskEditNodeId) || null : null;
    const splitNode = splitNodeId ? nodeById.get(splitNodeId) || null : null;
    const upscaleNode = upscaleNodeId ? nodeById.get(upscaleNodeId) || null : null;
    const superResolveNode = superResolveNodeId ? nodeById.get(superResolveNodeId) || null : null;
    const angleNode = angleNodeId ? nodeById.get(angleNodeId) || null : null;
    const previewNode = previewNodeId ? nodeById.get(previewNodeId) || null : null;
    const directorDeskNode = directorDeskNodeId ? nodeById.get(directorDeskNodeId) : undefined;
    const directorDeskOpen = directorDeskNode?.type === CanvasNodeType.DirectorDesk;
    const directorBackgroundImages = directorDeskOpen ? connections.flatMap((connection) => {
        if (connection.toNodeId !== directorDeskNode.id) return [];
        const image = nodeById.get(connection.fromNodeId);
        return image?.type === CanvasNodeType.Image ? [image] : [];
    }) : [];
    const hasMultipleSelectedNodes = selectedNodeIds.size > 1;
    const activeNodeId = hasMultipleSelectedNodes ? null : hoveredNodeId || (selectedNodeIds.size === 1 ? Array.from(selectedNodeIds)[0] : null);
    const batchChildCountById = useMemo(() => {
        const map = new Map<string, number>();
        nodes.forEach((node) => {
            if (node.metadata?.isBatchRoot) map.set(node.id, node.metadata.batchChildIds?.length || 0);
        });
        return map;
    }, [nodes]);
    const batchMotionById = useMemo(() => {
        const map = new Map<string, { x: number; y: number; index: number }>();
        nodes.forEach((node) => {
            const rootId = node.metadata?.batchRootId;
            if (!rootId) return;
            const root = nodeById.get(rootId);
            const index = root?.metadata?.batchChildIds?.indexOf(node.id) ?? 0;
            const stackX = root ? root.position.x + 34 + index * 14 : node.position.x;
            const stackY = root ? root.position.y + 14 + index * 8 : node.position.y;
            map.set(node.id, { x: stackX - node.position.x, y: stackY - node.position.y, index: Math.max(index, 0) });
        });
        return map;
    }, [nodeById, nodes]);
    const relatedHighlight = useMemo(() => {
        const nodeIds = new Set<string>();
        const connectionIds = new Set<string>();

        if (!activeNodeId) return { nodeIds, connectionIds };

        nodeIds.add(activeNodeId);
        connections.forEach((connection) => {
            if (connection.fromNodeId !== activeNodeId && connection.toNodeId !== activeNodeId) return;
            connectionIds.add(connection.id);
            nodeIds.add(connection.fromNodeId);
            nodeIds.add(connection.toNodeId);
        });

        return { nodeIds, connectionIds };
    }, [activeNodeId, connections]);

    const configInputsById = useMemo(() => {
        const map = new Map<string, NodeGenerationInput[]>();
        nodes.forEach((node) => {
            if (node.type !== CanvasNodeType.Config) return;
            map.set(node.id, buildNodeGenerationInputs(node.id, nodes, connections));
        });
        return map;
    }, [connections, nodes]);
    const videoReferenceStatsByNodeId = useMemo(() => {
        const map = new Map<string, VideoReferenceStats>();
        nodes.forEach((node) => {
            if (node.type !== CanvasNodeType.Video) return;
            const imageCount = getInputSummary(buildNodeGenerationInputs(node.id, nodes, connections)).imageCount;
            const nodeConfig = buildGenerationConfig(effectiveConfig, node, "video");
            const maxImages = resolveVideoReferenceImageLimit(nodeConfig.model, nodeConfig.baseUrl);
            map.set(node.id, { imageCount, maxImages, exceeded: imageCount > maxImages });
        });
        return map;
    }, [connections, effectiveConfig, nodes]);
    const resourceContextNodeId = dialogNodeId || activeNodeId;
    const canvasResourceReferences = useMemo(() => buildCanvasResourceReferences(nodes, connections, resourceContextNodeId), [connections, nodes, resourceContextNodeId]);
    const resourceReferenceByNodeId = useMemo(() => new Map(canvasResourceReferences.map((reference) => [reference.nodeId, reference])), [canvasResourceReferences]);
    const mentionReferencesByNodeId = useMemo(() => {
        const map = new Map<string, ReturnType<typeof buildNodeMentionReferences>>();
        nodes.forEach((node) => map.set(node.id, buildNodeMentionReferences(node, nodes, connections)));
        return map;
    }, [connections, nodes]);
    const nodeReferencesByNodeId = useMemo(() => {
        const map = new Map<string, CanvasResourceReference[]>();
        connections.forEach((connection) => {
            const reference = resourceReferenceByNodeId.get(connection.fromNodeId);
            if (!reference) return;
            const list = map.get(connection.toNodeId) || [];
            if (!list.some((item) => item.nodeId === reference.nodeId)) list.push({ ...reference, active: true });
            map.set(connection.toNodeId, list);
        });
        return map;
    }, [connections, resourceReferenceByNodeId]);
    const availableReferencesByNodeId = useMemo(() => {
        const connectedByTarget = new Map<string, Set<string>>();
        connections.forEach((connection) => {
            const set = connectedByTarget.get(connection.toNodeId) || new Set<string>();
            set.add(connection.fromNodeId);
            connectedByTarget.set(connection.toNodeId, set);
        });
        const map = new Map<string, CanvasResourceReference[]>();
        nodes.forEach((node) => {
            const connected = connectedByTarget.get(node.id);
            map.set(
                node.id,
                canvasResourceReferences.filter((reference) => reference.nodeId !== node.id && !connected?.has(reference.nodeId)),
            );
        });
        return map;
    }, [canvasResourceReferences, connections, nodes]);
    const agentSnapshot = useMemo<CanvasAgentSnapshot>(
        () => ({ projectId, title: currentProject?.title || "未命名画布", nodes, connections, selectedNodeIds: Array.from(selectedNodeIds), viewport }),
        [connections, currentProject?.title, nodes, projectId, selectedNodeIds, viewport],
    );
    const applyAgentOps = useCallback(
        (ops?: CanvasAgentOp[]) => {
            const safeOps = Array.isArray(ops) ? ops.filter((op) => op?.type) : [];
            const before = { projectId, title: currentProject?.title || "未命名画布", nodes: nodesRef.current, connections: connectionsRef.current, selectedNodeIds: Array.from(selectedNodeIdsRef.current), viewport: viewportRef.current };
            const generationOps = safeOps.filter((op): op is Extract<CanvasAgentOp, { type: "run_generation" }> => op.type === "run_generation" && Boolean(op.nodeId));
            const next = applyCanvasAgentOps(before, safeOps.filter((op) => op.type !== "run_generation"));
            if (safeOps.some((op) => op.type === "director_add_orbit")) commitCanvasHistory(createHistoryEntry());
            nodesRef.current = next.nodes;
            connectionsRef.current = next.connections;
            selectedNodeIdsRef.current = new Set(next.selectedNodeIds);
            viewportRef.current = next.viewport;
            setAgentUndoSnapshot(before);
            setNodes(next.nodes);
            setConnections(next.connections);
            setSelectedNodeIds(new Set(next.selectedNodeIds));
            setSelectedConnectionId(null);
            setViewport(next.viewport);
            setContextMenu(null);
            if (generationOps.length) {
                queueMicrotask(() =>
                    generationOps.forEach((op) => {
                        const target = nodesRef.current.find((node) => node.id === op.nodeId);
                        const prompt = op.prompt?.trim() ? op.prompt : target?.metadata?.composerContent ?? target?.metadata?.prompt ?? "";
                        void generateNodeRef.current?.(op.nodeId, op.mode || target?.metadata?.generationMode || "image", prompt);
                    }),
                );
            }
            return { ...next, projectId, title: currentProject?.title || "未命名画布" };
        },
        [commitCanvasHistory, createHistoryEntry, currentProject?.title, projectId],
    );
    const undoAgentOps = useCallback(() => {
        if (!agentUndoSnapshot) return null;
        nodesRef.current = agentUndoSnapshot.nodes;
        connectionsRef.current = agentUndoSnapshot.connections;
        selectedNodeIdsRef.current = new Set(agentUndoSnapshot.selectedNodeIds);
        viewportRef.current = agentUndoSnapshot.viewport;
        setNodes(agentUndoSnapshot.nodes);
        setConnections(agentUndoSnapshot.connections);
        setSelectedNodeIds(new Set(agentUndoSnapshot.selectedNodeIds));
        setSelectedConnectionId(null);
        setViewport(agentUndoSnapshot.viewport);
        setContextMenu(null);
        setAgentUndoSnapshot(null);
        return { ...agentUndoSnapshot, projectId, title: currentProject?.title || "未命名画布" };
    }, [agentUndoSnapshot, currentProject?.title, projectId]);
    const createNode = useCallback(
        (type: CanvasNodeType, position?: Position) => {
            const targetPosition = position || getCanvasCenter();
            const configMetadata =
                type === CanvasNodeType.Config
                    ? {
                          model: effectiveConfig.imageModel || effectiveConfig.model,
                          imageModel: effectiveConfig.imageModel || effectiveConfig.model,
                          size: effectiveConfig.size,
                          count: getGenerationCount(effectiveConfig.canvasImageCount || effectiveConfig.count),
                      }
                    : undefined;
            const newNode = createCanvasNode(type, targetPosition, configMetadata);

            setNodes((prev) => [...prev, newNode]);
            setSelectedNodeIds(new Set([newNode.id]));
            setSelectedConnectionId(null);
            if (type !== CanvasNodeType.Text && type !== CanvasNodeType.Audio && type !== CanvasNodeType.DirectorDesk) setDialogNodeId(newNode.id);
        },
        [effectiveConfig.canvasImageCount, effectiveConfig.count, effectiveConfig.imageModel, effectiveConfig.model, effectiveConfig.size, getCanvasCenter],
    );

    const deleteNodes = useCallback(
        (ids: Set<string>) => {
            if (!ids.size) return;
            const allIds = new Set(ids);
            nodesRef.current.forEach((node) => {
                if (ids.has(node.id)) node.metadata?.batchChildIds?.forEach((childId) => allIds.add(childId));
            });
            setNodes((prev) => {
                const next = prev.filter((node) => !allIds.has(node.id));
                return next.map((node) => {
                    const childIds = node.metadata?.batchChildIds?.filter((childId) => !allIds.has(childId));
                    if (!node.metadata?.isBatchRoot || childIds?.length === node.metadata.batchChildIds?.length) return node;
                    const primaryImageId = childIds?.includes(node.metadata.primaryImageId || "") ? node.metadata.primaryImageId : childIds?.[0];
                    const primaryNode = next.find((item) => item.id === primaryImageId);
                    return {
                        ...node,
                        metadata: {
                            ...node.metadata,
                            batchChildIds: childIds,
                            primaryImageId,
                            content: primaryNode?.metadata?.content || node.metadata.content,
                            naturalWidth: primaryNode?.metadata?.naturalWidth || node.metadata.naturalWidth,
                            naturalHeight: primaryNode?.metadata?.naturalHeight || node.metadata.naturalHeight,
                        },
                    };
                });
            });
            setConnections((prev) => prev.filter((conn) => !allIds.has(conn.fromNodeId) && !allIds.has(conn.toNodeId)));
            setSelectedNodeIds(new Set());
            setSelectedConnectionId(null);
            setHoveredNodeId((current) => (current && allIds.has(current) ? null : current));
            setToolbarNodeId((current) => (current && allIds.has(current) ? null : current));
            setDialogNodeId((current) => (current && allIds.has(current) ? null : current));
            setDirectorDeskNodeId((current) => (current && allIds.has(current) ? null : current));
            setEditingNodeId((current) => (current && allIds.has(current) ? null : current));
            setInfoNodeId((current) => (current && allIds.has(current) ? null : current));
            setCropNodeId((current) => (current && allIds.has(current) ? null : current));
            setMaskEditNodeId((current) => (current && allIds.has(current) ? null : current));
            setAngleNodeId((current) => (current && allIds.has(current) ? null : current));
            setPreviewNodeId((current) => (current && allIds.has(current) ? null : current));
            setRunningNodeId((current) => (current && allIds.has(current) ? null : current));
            setContextMenu((current) => (current?.type === "node" && allIds.has(current.nodeId) ? null : current));
            cleanupCanvasFiles({ projectId, nodes: nodesRef.current.filter((node) => !allIds.has(node.id)), chatSessions });
        },
        [chatSessions, cleanupCanvasFiles, projectId],
    );

    const deleteConnection = useCallback((connectionId: string) => {
        setConnections((prev) => prev.filter((conn) => conn.id !== connectionId));
        setSelectedConnectionId((current) => (current === connectionId ? null : current));
        setContextMenu((current) => (current?.type === "connection" && current.connectionId === connectionId ? null : current));
    }, []);

    const deselectCanvas = useCallback(() => {
        cancelPendingConnectionCreate();
        setSelectedNodeIds(new Set());
        setSelectedConnectionId(null);
        setContextMenu(null);
        setSelectionBox(null);
        setHoveredNodeId(null);
        setToolbarNodeId(null);
        setDialogNodeId(null);
        setEditingNodeId(null);
    }, [cancelPendingConnectionCreate]);

    const selectVisualGroup = (memberIds: Set<string>) => {
        deselectCanvas();
        setNewNodeMenu(null);
        setSelectedNodeIds(memberIds);
    };

    const changeVisualGroup = (memberIds: Set<string>, groupId?: string) => {
        commitCanvasHistory(createHistoryEntry());
        setNodes((prev) => assignCanvasVisualGroup(prev, memberIds, groupId));
        selectVisualGroup(memberIds);
    };

    const clearCanvas = useCallback(() => {
        setNodes([]);
        setConnections([]);
        setInfoNodeId(null);
        setCropNodeId(null);
        setMaskEditNodeId(null);
        setAngleNodeId(null);
        setPreviewNodeId(null);
        setDirectorDeskNodeId(null);
        setRunningNodeId(null);
        deselectCanvas();
        setClearConfirmOpen(false);
        cleanupCanvasFiles({ projectId, nodes: [], chatSessions: [] });
    }, [cleanupCanvasFiles, deselectCanvas, projectId]);

    const duplicateNode = useCallback((nodeId: string) => {
        const currentNodes = nodesRef.current;
        const copiedIds = withCanvasBatchChildren(currentNodes, new Set([nodeId]));
        const copiedNodes = currentNodes.filter((node) => copiedIds.has(node.id));
        const { copies, idMap } = cloneCanvasNodes(copiedNodes, { x: 36, y: 36 }, nanoid);
        const id = idMap.get(nodeId);
        if (!id) return;
        const referenceConnections = remapCopiedConnections(connectionsForCopy(connectionsRef.current, copiedIds), idMap);

        setNodes((prev) => [...prev, ...copies.map((node) => ({ ...node, title: `${node.title} 副本` }))]);
        setConnections((prev) => [...prev, ...referenceConnections]);
        setSelectedNodeIds(new Set([id]));
        setSelectedConnectionId(null);
        setDialogNodeId(id);
    }, []);

    const copySelectedNodes = useCallback(() => {
        const selectedIds = selectedNodeIdsRef.current;
        if (!selectedIds.size) return;

        const copiedIds = withCanvasBatchChildren(nodesRef.current, selectedIds);
        const copiedNodes = nodesRef.current.filter((node) => copiedIds.has(node.id));

        if (!copiedNodes.length) return;

        clipboardRef.current = {
            nodes: copiedNodes,
            connections: connectionsForCopy(connectionsRef.current, copiedIds),
        };
    }, []);

    const pasteCopiedNodes = useCallback(() => {
        const clipboard = clipboardRef.current;
        if (!clipboard?.nodes.length) return false;

        const center = getCanvasCenter();
        const bounds = getCanvasNodeBounds(clipboard.nodes.filter((node) => !isHiddenBatchChild(node, clipboard.nodes)));
        const { copies, idMap } = cloneCanvasNodes(clipboard.nodes, { x: center.x - (bounds.left + bounds.right) / 2, y: center.y - (bounds.top + bounds.bottom) / 2 }, nanoid);
        const nextNodes = copies.map((node) => node.title.endsWith(" 副本") ? node : { ...node, title: `${node.title} 副本` });

        const nextConnections = remapCopiedConnections(clipboard.connections, idMap);

        setNodes((prev) => [...prev, ...nextNodes]);
        setConnections((prev) => [...prev, ...nextConnections]);
        const selected = nextNodes.filter((node) => !node.metadata?.batchRootId);
        setSelectedNodeIds(new Set(selected.map((node) => node.id)));
        setSelectedConnectionId(null);
        setContextMenu(null);
        setDialogNodeId(selected.length === 1 ? selected[0].id : null);
        return true;
    }, [getCanvasCenter]);

    const resetViewport = useCallback(() => {
        setViewport({ x: size.width / 2, y: size.height / 2, k: 1 });
        setContextMenu(null);
    }, [size.height, size.width]);

    const focusNodes = useCallback(
        (targetNodes: CanvasNodeData[], options?: { maxScale?: number; panelNodeId?: string | null }) => {
            const container = containerRef.current;
            if (!targetNodes.length) {
                message.info("请先选择要聚焦的节点");
                return;
            }
            if (!container) return;

            let { left, top, right, bottom } = getCanvasNodeBounds(targetNodes);
            const canvasRect = container.getBoundingClientRect();
            const section = container.parentElement;
            const selectedIds = new Set(targetNodes.map((node) => node.id));
            const focusPanelNodeId = options?.panelNodeId ?? dialogNodeId;
            const maxScale = options?.maxScale ?? 5;
            const selectedOverlays = Array.from(section?.querySelectorAll<HTMLElement>("[data-canvas-node-panel], [data-canvas-node-hover-toolbar]") || []).filter((element) =>
                selectedIds.has(element.dataset.canvasNodePanel || element.dataset.canvasNodeHoverToolbar || ""),
            );
            const hoverToolbar = selectedOverlays.find((element) => Boolean(element.dataset.canvasNodeHoverToolbar));

            selectedOverlays.forEach((element) => {
                if (!element.dataset.canvasNodePanel) return;
                const rect = element.getBoundingClientRect();
                const currentViewport = viewportRef.current;
                const scale = Math.max(currentViewport.k, 0.01);
                left = Math.min(left, (rect.left - canvasRect.left - currentViewport.x) / scale);
                top = Math.min(top, (rect.top - canvasRect.top - currentViewport.y) / scale);
                right = Math.max(right, (rect.right - canvasRect.left - currentViewport.x) / scale);
                bottom = Math.max(bottom, (rect.bottom - canvasRect.top - currentViewport.y) / scale);
            });

            const available = { left: 16, top: 16, right: canvasRect.width - 16, bottom: canvasRect.height - 16 };
            section?.querySelectorAll<HTMLElement>("[data-canvas-occlusion]").forEach((element) => {
                const rect = element.getBoundingClientRect();
                const sides = (element.dataset.canvasOcclusion || "").split(" ");
                if (sides.includes("top") && rect.bottom > canvasRect.top && rect.top < canvasRect.top + 120) available.top = Math.max(available.top, rect.bottom - canvasRect.top + 16);
                if (sides.includes("bottom") && rect.bottom > canvasRect.bottom - 120) available.bottom = Math.min(available.bottom, rect.top - canvasRect.top - 16);
                if (sides.includes("left") && rect.left < canvasRect.left + 160) available.left = Math.max(available.left, rect.right - canvasRect.left + 16);
                if (sides.includes("right") && rect.right > canvasRect.right - 160) available.right = Math.min(available.right, rect.left - canvasRect.left - 16);
            });
            if (hoverToolbar) {
                const rect = hoverToolbar.getBoundingClientRect();
                available.left += rect.width / 2 + 8;
                available.right -= rect.width / 2 + 8;
                available.top += rect.height + 22;
            }

            setViewport(fitCanvasBounds({ left, top, right, bottom }, available, maxScale));
            setContextMenu(null);

            const visibleSelectedPanels = Array.from(section?.querySelectorAll<HTMLElement>("[data-canvas-node-panel]") || []);
            if (focusPanelNodeId && selectedIds.has(focusPanelNodeId) && !visibleSelectedPanels.some((element) => element.dataset.canvasNodePanel === focusPanelNodeId)) {
                requestAnimationFrame(() => {
                    const panel = Array.from(section?.querySelectorAll<HTMLElement>("[data-canvas-node-panel]") || []).find((element) => element.dataset.canvasNodePanel === focusPanelNodeId);
                    if (!panel) return;
                    const rect = panel.getBoundingClientRect();
                    const currentViewport = viewportRef.current;
                    const scale = Math.max(currentViewport.k, 0.01);
                    setViewport(fitCanvasBounds({
                        left: Math.min(left, (rect.left - canvasRect.left - currentViewport.x) / scale),
                        top: Math.min(top, (rect.top - canvasRect.top - currentViewport.y) / scale),
                        right: Math.max(right, (rect.right - canvasRect.left - currentViewport.x) / scale),
                        bottom: Math.max(bottom, (rect.bottom - canvasRect.top - currentViewport.y) / scale),
                    }, available, maxScale));
                });
            }
        },
        [dialogNodeId, message],
    );

    const focusSelectedNodes = useCallback(() => {
        focusNodes(nodesRef.current.filter((node) => selectedNodeIdsRef.current.has(node.id)));
    }, [focusNodes]);

    useEffect(() => {
        focusNodeRef.current = (nodeId: string) => {
            const node = nodesRef.current.find((item) => item.id === nodeId);
            if (node) focusNodes([node], { maxScale: 1, panelNodeId: nodeId });
        };
    }, [focusNodes]);

    const setZoomScale = useCallback(
        (scale: number) => {
            const nextScale = Math.min(Math.max(scale, 0.01), 5);
            setViewport((prev) => ({
                x: size.width / 2 - ((size.width / 2 - prev.x) / prev.k) * nextScale,
                y: size.height / 2 - ((size.height / 2 - prev.y) / prev.k) * nextScale,
                k: nextScale,
            }));
            setContextMenu(null);
        },
        [size.height, size.width],
    );

    const applyHistory = useCallback((entry: CanvasHistoryEntry) => {
        if (historyCommitTimerRef.current) {
            clearTimeout(historyCommitTimerRef.current);
            historyCommitTimerRef.current = null;
        }
        applyingHistoryRef.current = true;
        setNodes(entry.nodes);
        setConnections(entry.connections);
        setBackgroundMode(entry.backgroundMode);
        setShowImageInfo(entry.showImageInfo);
        setSelectedNodeIds(new Set());
        setSelectedConnectionId(null);
        setContextMenu(null);
        setTimeout(() => {
            lastHistoryRef.current = entry;
            applyingHistoryRef.current = false;
            setHistoryState({ canUndo: historyRef.current.past.length > 0, canRedo: historyRef.current.future.length > 0 });
        });
    }, []);

    const undoCanvas = useCallback(() => {
        if (applyingHistoryRef.current || historyPausedRef.current) return;
        commitCanvasHistory(createHistoryEntry());
        const previous = historyRef.current.past.pop();
        const current = lastHistoryRef.current;
        if (!previous || !current) return;
        historyRef.current.future.push(current);
        applyHistory(previous);
    }, [applyHistory, commitCanvasHistory, createHistoryEntry]);

    const redoCanvas = useCallback(() => {
        if (applyingHistoryRef.current || historyPausedRef.current) return;
        commitCanvasHistory(createHistoryEntry());
        const next = historyRef.current.future.pop();
        const current = lastHistoryRef.current;
        if (!next || !current) return;
        historyRef.current.past.push(current);
        applyHistory(next);
    }, [applyHistory, commitCanvasHistory, createHistoryEntry]);

    const createAndOpenProject = useCallback(() => {
        const id = createProject(`BigBanana Canvas ${useCanvasStore.getState().projects.length + 1}`);
        router.push(`/canvas/${id}`);
    }, [createProject, router]);

    const deleteCurrentProject = useCallback(() => {
        deleteProjects([projectId]);
        cleanupAssetImages();
        router.push("/canvas");
    }, [cleanupAssetImages, deleteProjects, projectId, router]);

    const handleCanvasDoubleClick = useCallback(
        (event: ReactMouseEvent<HTMLDivElement>) => {
            const target = event.target instanceof Element ? event.target : null;
            if (target?.closest("[data-node-id],[data-canvas-no-zoom],[data-connection-create-menu]")) return;
            setNewNodeMenu({ position: screenToCanvas(event.clientX, event.clientY) });
            setContextMenu(null);
        },
        [screenToCanvas],
    );

    const handleCanvasMouseDown = useCallback(
        (event: ReactPointerEvent<HTMLDivElement>) => {
            setContextMenu(null);
            setNewNodeMenu(null);
            if (pendingConnectionCreateRef.current) cancelPendingConnectionCreate();
            if (event.button !== 0) return;
            setHoveredNodeId(null);
            setToolbarNodeId(null);
            setDialogNodeId(null);
            setEditingNodeId(null);

            const world = screenToCanvas(event.clientX, event.clientY);
            const nextSelectionBox = {
                startWorldX: world.x,
                startWorldY: world.y,
                currentWorldX: world.x,
                currentWorldY: world.y,
                additive: event.shiftKey,
                initialSelectedNodeIds: event.shiftKey ? Array.from(selectedNodeIdsRef.current) : [],
            };
            selectionBoxRef.current = nextSelectionBox;
            setSelectionBox(nextSelectionBox);
            if (!event.shiftKey) {
                setSelectedNodeIds(new Set());
            }

            setSelectedConnectionId(null);
        },
        [cancelPendingConnectionCreate, screenToCanvas],
    );

    const startNodeDrag = useCallback((event: ReactMouseEvent, selected: Set<string>, clickedNodeId: string | null = null) => {
        commitCanvasHistory(createHistoryEntry());
        const currentNodes = nodesRef.current;
        const dragIds = withCanvasBatchChildren(currentNodes, selected);
        const initialPositions = new Map(currentNodes.filter((node) => dragIds.has(node.id)).map((node) => [node.id, node.position]));
        dragRef.current = {
            isDraggingNode: true,
            hasMoved: false,
            startX: event.clientX,
            startY: event.clientY,
            clickedNodeId: initialPositions.size === 1 ? clickedNodeId : null,
            initialPositions,
        };
        historyPausedRef.current = true;
        nodeDraggingRef.current = true;
        setIsNodeDragging(true);
    }, [commitCanvasHistory, createHistoryEntry]);

    const handleNodeMouseDown = useCallback((event: ReactMouseEvent, nodeId: string) => {
        event.stopPropagation();
        setContextMenu(null);
        setNewNodeMenu(null);
        setHoveredNodeId(null);
        setToolbarNodeId(null);
        setSelectedConnectionId(null);

        const currentSelected = selectedNodeIdsRef.current;
        const nextSelected = new Set(currentSelected);

        if (event.shiftKey || event.metaKey || event.ctrlKey) {
            if (nextSelected.has(nodeId)) {
                nextSelected.delete(nodeId);
            } else {
                nextSelected.add(nodeId);
            }
        } else if (!nextSelected.has(nodeId)) {
            nextSelected.clear();
            nextSelected.add(nodeId);
        }

        setSelectedNodeIds(nextSelected);
        if (nextSelected.size) startNodeDrag(event, nextSelected, nextSelected.has(nodeId) ? nodeId : null);
    }, [startNodeDrag]);

    const moveDraggedNodes = useCallback((clientX: number, clientY: number) => {
        const { initialPositions, startX, startY } = dragRef.current;
        const dx = (clientX - startX) / viewportRef.current.k;
        const dy = (clientY - startY) / viewportRef.current.k;
        setNodes((prev) => prev.map((node) => {
            const initial = initialPositions.get(node.id);
            return initial ? { ...node, position: { x: initial.x + dx, y: initial.y + dy } } : node;
        }));
    }, []);

    const finishNodeDrag = useCallback((clientX?: number, clientY?: number) => {
        if (rafRef.current) {
            cancelAnimationFrame(rafRef.current);
            rafRef.current = null;
        }
        if (!dragRef.current.isDraggingNode) return;

        const { clickedNodeId, hasMoved, startX, startY } = dragRef.current;

        historyPausedRef.current = false;
        nodeDraggingRef.current = false;
        setIsNodeDragging(false);
        if (hasMoved) moveDraggedNodes(clientX ?? startX, clientY ?? startY);

        dragRef.current.isDraggingNode = false;
        dragRef.current.hasMoved = false;
        dragRef.current.clickedNodeId = null;
        dragRef.current.initialPositions = new Map();
        if (!hasMoved && clickedNodeId && clientX != null) {
            setDialogNodeId(clickedNodeId);
            if (useConfigStore.getState().config.autoFocusOnSelect) {
                requestAnimationFrame(() => focusNodeRef.current(clickedNodeId));
            }
        }
    }, [moveDraggedNodes]);

    const handleGlobalMouseMove = useCallback(
        (event: MouseEvent) => {
            if (dragRef.current.isDraggingNode) {
                if (!dragRef.current.hasMoved && Math.abs(event.clientX - dragRef.current.startX) <= 3 && Math.abs(event.clientY - dragRef.current.startY) <= 3) return;
                dragRef.current.hasMoved = true;

                if (rafRef.current) cancelAnimationFrame(rafRef.current);
                rafRef.current = requestAnimationFrame(() => {
                    moveDraggedNodes(event.clientX, event.clientY);
                    rafRef.current = null;
                });
                return;
            }

            if (connectingParamsRef.current && !pendingConnectionCreateRef.current) {
                const dropTarget = getConnectionDropTarget(event.clientX, event.clientY, connectingParamsRef.current);
                connectionTargetNodeIdRef.current = dropTarget.nodeId;
                setConnectionTargetNodeId(dropTarget.nodeId);
                setMouseWorld(screenToCanvas(event.clientX, event.clientY));
            }
        },
        [getConnectionDropTarget, moveDraggedNodes, screenToCanvas],
    );

    const handleGlobalPointerMove = useCallback(
        (event: PointerEvent) => {
            const currentSelection = selectionBoxRef.current;
            if (!currentSelection) return;

            if (event.buttons === 0) {
                selectionBoxRef.current = null;
                setSelectionBox(null);
                return;
            }

            const world = screenToCanvas(event.clientX, event.clientY);
            const rectX = Math.min(currentSelection.startWorldX, world.x);
            const rectY = Math.min(currentSelection.startWorldY, world.y);
            const rectW = Math.abs(world.x - currentSelection.startWorldX);
            const rectH = Math.abs(world.y - currentSelection.startWorldY);
            const nextSelected = new Set<string>(currentSelection.additive ? currentSelection.initialSelectedNodeIds : []);

            nodesRef.current
                .filter((node) => !isHiddenBatchChild(node, nodesRef.current))
                .forEach((node) => {
                    const intersects = rectX < node.position.x + node.width && rectX + rectW > node.position.x && rectY < node.position.y + node.height && rectY + rectH > node.position.y;

                    if (intersects) nextSelected.add(node.id);
                });

            const nextSelectionBox = { ...currentSelection, currentWorldX: world.x, currentWorldY: world.y };
            selectionBoxRef.current = nextSelectionBox;
            setSelectionBox(nextSelectionBox);
            setSelectedNodeIds(nextSelected);
        },
        [screenToCanvas],
    );

    const handleGlobalMouseUp = useCallback(
        (event: MouseEvent) => {
            finishNodeDrag(event.clientX, event.clientY);

            selectionBoxRef.current = null;
            setSelectionBox(null);

            if (pendingConnectionCreateRef.current) return;

            const currentConnection = connectingParamsRef.current;
            if (currentConnection) {
                const dropTarget = getConnectionDropTarget(event.clientX, event.clientY, currentConnection);
                if (dropTarget.nodeId) {
                    connectNodes(currentConnection, dropTarget.nodeId);
                    setConnecting(null);
                } else if (nodesRef.current.find((node) => node.id === currentConnection.nodeId)?.type === CanvasNodeType.DirectorDesk) {
                    setConnecting(null);
                    message.info("请将导演台左侧输入连到已有的全景图片节点。");
                } else if (dropTarget.isNearNode) {
                    setConnecting(null);
                } else {
                    setMouseWorld(screenToCanvas(event.clientX, event.clientY));
                    setPendingConnectionCreate({ connection: currentConnection, position: screenToCanvas(event.clientX, event.clientY) });
                }
            }
        },
        [connectNodes, finishNodeDrag, getConnectionDropTarget, message, screenToCanvas, setConnecting],
    );

    useEffect(() => {
        const handlePointerUp = (event: PointerEvent) => finishNodeDrag(event.clientX, event.clientY);
        const cancelNodeDrag = () => finishNodeDrag();
        window.addEventListener("mousemove", handleGlobalMouseMove);
        window.addEventListener("mouseup", handleGlobalMouseUp);
        window.addEventListener("pointerup", handlePointerUp);
        window.addEventListener("pointercancel", cancelNodeDrag);
        window.addEventListener("blur", cancelNodeDrag);
        window.addEventListener("pointermove", handleGlobalPointerMove);
        return () => {
            window.removeEventListener("mousemove", handleGlobalMouseMove);
            window.removeEventListener("mouseup", handleGlobalMouseUp);
            window.removeEventListener("pointerup", handlePointerUp);
            window.removeEventListener("pointercancel", cancelNodeDrag);
            window.removeEventListener("blur", cancelNodeDrag);
            window.removeEventListener("pointermove", handleGlobalPointerMove);
        };
    }, [finishNodeDrag, handleGlobalMouseMove, handleGlobalMouseUp, handleGlobalPointerMove]);

    const createImageFileNode = useCallback(async (file: File, position: Position) => {
        const image = await uploadImage(file);
        const size = fitNodeSize(image.width, image.height);
        const id = `image-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        const newNode: CanvasNodeData = {
            id,
            type: CanvasNodeType.Image,
            title: file.name,
            position: { x: position.x - size.width / 2, y: position.y - size.height / 2 },
            width: size.width,
            height: size.height,
            metadata: imageMetadata(image),
        };

        setNodes((prev) => [...prev, newNode]);
        setSelectedNodeIds(new Set([id]));
        setSelectedConnectionId(null);
        setDialogNodeId(id);
    }, []);

    const createVideoFileNode = useCallback(async (file: File, position: Position) => {
        const video = await uploadMediaFile(file, "video");
        const size = fitNodeSize(video.width || 1280, video.height || 720, VIDEO_NODE_MAX_WIDTH, VIDEO_NODE_MAX_HEIGHT);
        const id = `video-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        setNodes((prev) => [
            ...prev,
            {
                id,
                type: CanvasNodeType.Video,
                title: file.name,
                position: { x: position.x - size.width / 2, y: position.y - size.height / 2 },
                width: size.width,
                height: size.height,
                metadata: videoMetadata(video),
            },
        ]);
        setSelectedNodeIds(new Set([id]));
        setSelectedConnectionId(null);
        setDialogNodeId(id);
    }, []);

    const createAudioFileNode = useCallback(async (file: File, position: Position) => {
        const audio = await uploadMediaFile(file, "audio");
        const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Audio];
        const id = `audio-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        setNodes((prev) => [
            ...prev,
            {
                id,
                type: CanvasNodeType.Audio,
                title: file.name,
                position: { x: position.x - spec.width / 2, y: position.y - spec.height / 2 },
                width: spec.width,
                height: spec.height,
                metadata: audioMetadata(audio),
            },
        ]);
        setSelectedNodeIds(new Set([id]));
        setSelectedConnectionId(null);
    }, []);

    const createTextNodeFromClipboard = useCallback(
        (text: string) => {
            const trimmed = text.trim();
            if (!trimmed) return false;

            const node = {
                ...createCanvasNode(CanvasNodeType.Text, getCanvasCenter(), { content: trimmed, status: NODE_STATUS_SUCCESS }),
                title: trimmed.slice(0, 32) || "剪切板文本",
            };

            setNodes((prev) => [...prev, node]);
            setSelectedNodeIds(new Set([node.id]));
            setSelectedConnectionId(null);
            setContextMenu(null);
            setDialogNodeId(node.id);
            return true;
        },
        [getCanvasCenter],
    );

    const pasteSystemClipboard = useCallback(async () => {
        if (!navigator.clipboard) return;

        const items = await navigator.clipboard.read();
        const imageItem = items.find((item) => item.types.some((type) => type.startsWith("image/")));
        if (imageItem) {
            const imageType = imageItem.types.find((type) => type.startsWith("image/"));
            if (!imageType) return;
            const blob = await imageItem.getType(imageType);
            const file = new File([blob], "clipboard-image.png", { type: imageType });
            void createImageFileNode(file, getCanvasCenter());
            message.success("已从剪切板添加图片");
            return;
        }

        const text = await navigator.clipboard.readText();
        if (createTextNodeFromClipboard(text)) message.success("已从剪切板添加文本");
    }, [createImageFileNode, createTextNodeFromClipboard, getCanvasCenter, message]);

    useEffect(() => {
        const handleKeyDown = (event: KeyboardEvent) => {
            if (directorDeskOpen) return;
            const target = event.target instanceof Element ? event.target : null;
            if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLSelectElement || target?.closest("[contenteditable='true'],[data-canvas-no-zoom]")) return;

            const key = event.key.toLowerCase();
            const isModifierShortcut = event.metaKey || event.ctrlKey;

            if (isModifierShortcut && !event.altKey && key === "z") {
                event.preventDefault();
                if (event.shiftKey) redoCanvas();
                else undoCanvas();
                return;
            }

            if (isModifierShortcut && !event.altKey && key === "y") {
                event.preventDefault();
                redoCanvas();
                return;
            }

            if (isModifierShortcut && !event.altKey && key === "a") {
                event.preventDefault();
                setSelectedNodeIds(new Set(nodesRef.current.map((node) => node.id)));
                setSelectedConnectionId(null);
                setContextMenu(null);
                setSelectionBox(null);
                return;
            }

            if (isModifierShortcut && !event.altKey && key === "c") {
                event.preventDefault();
                copySelectedNodes();
                return;
            }

            if (isModifierShortcut && !event.altKey && key === "v") {
                event.preventDefault();
                if (!pasteCopiedNodes()) void pasteSystemClipboard();
                return;
            }

            if (event.key === "Delete" || event.key === "Backspace") {
                if (selectedNodeIdsRef.current.size) {
                    deleteNodes(new Set(selectedNodeIdsRef.current));
                } else if (selectedConnectionId) {
                    deleteConnection(selectedConnectionId);
                }
            }

            if (event.key === "Escape") {
                setSelectedNodeIds(new Set());
                setSelectedConnectionId(null);
                setContextMenu(null);
                setSelectionBox(null);
                setConnecting(null);
                setHoveredNodeId(null);
                setToolbarNodeId(null);
                setDialogNodeId(null);
                setEditingNodeId(null);
                setInfoNodeId(null);
                setCropNodeId(null);
                setMaskEditNodeId(null);
                setPendingConnectionCreate(null);
                setNewNodeMenu(null);
            }
        };

        window.addEventListener("keydown", handleKeyDown);
        return () => window.removeEventListener("keydown", handleKeyDown);
    }, [copySelectedNodes, deleteConnection, deleteNodes, directorDeskOpen, pasteCopiedNodes, pasteSystemClipboard, redoCanvas, selectedConnectionId, setConnecting, undoCanvas]);

    const handleConnectStart = useCallback(
        (event: ReactMouseEvent, nodeId: string, handleType: "source" | "target") => {
            event.stopPropagation();
            setMouseWorld(screenToCanvas(event.clientX, event.clientY));
            setConnecting({ nodeId, handleType });
            connectionTargetNodeIdRef.current = null;
            setConnectionTargetNodeId(null);
            setSelectedConnectionId(null);
        },
        [screenToCanvas, setConnecting],
    );

    const handleNodeResize = useCallback((nodeId: string, width: number, height: number, position?: Position) => {
        setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, width, height, position: position || node.position } : node)));
    }, []);

    const handleNodeResizeStateChange = useCallback((nodeId: string, resizing: boolean) => {
        setResizingNodeId(resizing ? nodeId : null);
    }, []);

    const toggleNodeFreeResize = useCallback((nodeId: string) => {
        setNodes((prev) =>
            prev.map((node) => {
                if (node.id !== nodeId) return node;
                const freeResize = !node.metadata?.freeResize;
                if (freeResize || node.type !== CanvasNodeType.Image) return { ...node, metadata: { ...node.metadata, freeResize } };
                const ratio = (node.metadata?.naturalWidth || node.width) / (node.metadata?.naturalHeight || node.height || 1);
                const height = node.width / ratio;
                return { ...node, height, position: { x: node.position.x, y: node.position.y + node.height / 2 - height / 2 }, metadata: { ...node.metadata, freeResize } };
            }),
        );
    }, []);

    const handleNodeTitleChange = useCallback((nodeId: string, title: string) => {
        setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, title } : node)));
    }, []);

    const handleNodeContentChange = useCallback((nodeId: string, content: string) => {
        setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, content } } : node)));
    }, []);

    const toggleNodeMarkdownPreview = useCallback((nodeId: string) => {
        setNodes((prev) => prev.map((node) => (node.id === nodeId && node.type === CanvasNodeType.Text ? { ...node, metadata: { ...node.metadata, markdownPreview: node.metadata?.markdownPreview !== true } } : node)));
    }, []);

    const toggleBatchExpanded = useCallback((nodeId: string) => {
        const isExpanded = Boolean(nodesRef.current.find((node) => node.id === nodeId)?.metadata?.imageBatchExpanded);
        if (isExpanded) {
            setCollapsingBatchIds((prev) => new Set(prev).add(nodeId));
            window.setTimeout(() => {
                setCollapsingBatchIds((prev) => {
                    const next = new Set(prev);
                    next.delete(nodeId);
                    return next;
                });
            }, 320);
        } else {
            setOpeningBatchIds((prev) => new Set(prev).add(nodeId));
            window.setTimeout(() => {
                setOpeningBatchIds((prev) => {
                    const next = new Set(prev);
                    next.delete(nodeId);
                    return next;
                });
            }, 260);
        }
        setNodes((prev) =>
            prev.map((node) => {
                if (node.id !== nodeId) return node;
                return { ...node, metadata: { ...node.metadata, imageBatchExpanded: !node.metadata?.imageBatchExpanded } };
            }),
        );
    }, []);

    const setBatchPrimary = useCallback((child: CanvasNodeData) => {
        const rootId = child.metadata?.batchRootId;
        if (!rootId || !child.metadata?.content) return;
        setNodes((prev) =>
            prev.map((node) =>
                node.id === rootId
                    ? {
                          ...node,
                          width: child.width,
                          height: child.height,
                          metadata: {
                              ...node.metadata,
                              content: child.metadata?.content,
                              primaryImageId: child.id,
                              naturalWidth: child.metadata?.naturalWidth,
                              naturalHeight: child.metadata?.naturalHeight,
                              freeResize: child.metadata?.freeResize,
                          },
                      }
                    : node,
            ),
        );
    }, []);

    const openTextEditor = useCallback((node: CanvasNodeData) => {
        if (node.type !== CanvasNodeType.Text) return;
        setSelectedNodeIds(new Set([node.id]));
        setSelectedConnectionId(null);
        setDialogNodeId(node.id);
        setEditingNodeId(node.id);
        setEditRequestNonce((value) => value + 1);
    }, []);

    const handleNodePromptChange = useCallback((nodeId: string, prompt: string) => {
        setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, prompt, composerContent: prompt } } : node)));
    }, []);

    const handleConfigNodeChange = useCallback((nodeId: string, patch: Partial<CanvasNodeData["metadata"]>) => {
        setNodes((prev) => prev.map((node) => (node.id === nodeId ? applyNodeConfigPatch(node, patch) : node)));
    }, []);

    const handleDirectorSceneChange = useCallback((nodeId: string, edit: (scene: DirectorScene) => DirectorScene, commitPrevious = false) => {
        if (commitPrevious) commitCanvasHistory(createHistoryEntry());
        setNodes((nodes) => {
            const index = nodes.findIndex((node) => node.id === nodeId && node.type === CanvasNodeType.DirectorDesk);
            if (index === -1) return nodes;
            const node = nodes[index];
            const previous = node.metadata?.directorScene ?? defaultDirectorScene;
            const directorScene = edit(previous);
            if (directorScene === previous) return nodes;
            const next = nodes.slice();
            next[index] = { ...node, metadata: { ...node.metadata, directorScene } };
            return next;
        });
    }, [commitCanvasHistory, createHistoryEntry]);

    const handleDirectorBackgroundChange = useCallback((nodeId: string, imageId?: string) => {
        const director = nodesRef.current.find((node) => node.id === nodeId && node.type === CanvasNodeType.DirectorDesk);
        if (!director) {
            message.error("导演台节点已删除，无法调整背景。");
            return;
        }
        if (imageId && (!nodesRef.current.some((node) => node.id === imageId && node.type === CanvasNodeType.Image) || !connectionsRef.current.some((edge) => edge.fromNodeId === imageId && edge.toNodeId === nodeId))) {
            message.error("所选背景图已断开，请重新连线。");
            return;
        }
        if (director.metadata?.directorBackgroundId === imageId) return;
        commitCanvasHistory(createHistoryEntry());
        setNodes((nodes) => nodes.map((node) => node.id === nodeId ? { ...node, metadata: { ...node.metadata, directorBackgroundId: imageId } } : node));
    }, [commitCanvasHistory, createHistoryEntry, message]);

    const updateProductionMetadata = useCallback((ids: Set<string>, patch: Partial<CanvasNodeMetadata>) => {
        if (!ids.size) return;
        setNodes((prev) => prev.map((node) => (ids.has(node.id) ? { ...node, metadata: { ...node.metadata, ...patch } } : node)));
    }, []);

    const markPanoramaScene = useCallback((nodeId: string, enabled: boolean) => {
        commitCanvasHistory(createHistoryEntry());
        updateProductionMetadata(new Set([nodeId]), { panoramaScene: enabled || undefined });
    }, [commitCanvasHistory, createHistoryEntry, updateProductionMetadata]);

    const assignNodesToShot = useCallback((ids: Set<string>, title: string) => {
        if (!ids.size) return;
        const selected = nodesRef.current.filter((node) => ids.has(node.id));
        const existingIds = new Set(selected.map((node) => node.metadata?.shotId).filter((id): id is string => Boolean(id)));
        const shotId = existingIds.size === 1 ? [...existingIds][0] : `shot-${nanoid(8)}`;
        const existingTitle = selected.find((node) => node.metadata?.shotTitle)?.metadata?.shotTitle;
        const shotTitle = title.trim() || existingTitle || `镜头 ${new Set(nodesRef.current.map((node) => node.metadata?.shotId).filter(Boolean)).size + 1}`;
        updateProductionMetadata(ids, { shotId, shotTitle, shotStage: "draft" });
    }, [updateProductionMetadata]);

    const removeNodesFromShot = useCallback((ids: Set<string>) => updateProductionMetadata(ids, { shotId: undefined, shotTitle: undefined, shotStage: undefined }), [updateProductionMetadata]);

    const runProductionPreflight = useCallback(
        (nodeId: string) => {
            const node = nodesRef.current.find((item) => item.id === nodeId);
            if (!node) return null;
            if (node.type === CanvasNodeType.DirectorDesk) {
                message.info("3D 导演台不执行生成，可将取景截图用作参考图。");
                return null;
            }
            const mode = inferNodeGenerationMode(node);
            const generationConfig = buildGenerationConfig(effectiveConfig, node, mode);
            const context = applyLockedShotReferences(buildNodeGenerationContext(nodeId, nodesRef.current, connectionsRef.current, node.metadata?.composerContent ?? node.metadata?.prompt ?? node.metadata?.content ?? ""), node, nodesRef.current);
            return preflightCanvasGeneration({ node, nodes: nodesRef.current, mode, prompt: context.prompt, model: generationConfig.model, videoMode: generationConfig.videoMode, inputCount: { text: context.textCount, image: context.imageCount, video: context.videoCount, audio: context.audioCount } });
        },
        [effectiveConfig, message],
    );

    const downloadNodeImage = useCallback((node: CanvasNodeData) => {
        if ((node.type !== CanvasNodeType.Image && node.type !== CanvasNodeType.Video && node.type !== CanvasNodeType.Audio) || !node.metadata?.content) return;
        const extension = node.type === CanvasNodeType.Video ? (node.metadata.mimeType?.includes("webm") ? "webm" : "mp4") : node.type === CanvasNodeType.Audio ? audioExtension(node.metadata.mimeType) : imageExtension(node.metadata.content);
        saveAs(node.metadata.content, `canvas-${node.type}-${node.id}.${extension}`);
    }, []);

    const appendCapturedNodes = useCallback((node: CanvasNodeData, captured: Pick<CanvasNodeData, "type" | "title" | "width" | "height" | "metadata">[]) => {
        const width = Math.max(...captured.map((item) => item.width));
        const height = Math.max(...captured.map((item) => item.height));
        const columns = Math.min(captured.length, 4);
        const gridWidth = columns * (width + 24) - 24;
        const gridHeight = Math.ceil(captured.length / columns) * (height + 24) - 24;
        const x = node.position.x + node.width + 96;
        let y = node.position.y + node.height / 2 - height / 2;
        while (nodesRef.current.some((item) => item.id !== node.id && item.position.x < x + gridWidth && item.position.x + item.width > x && item.position.y < y + gridHeight && item.position.y + item.height > y)) {
            y += height + 24;
        }
        const children = captured.map((item, index) => ({ ...item, id: nanoid(), position: { x: x + (index % columns) * (width + 24), y: y + Math.floor(index / columns) * (height + 24) } }));
        const edges = children.map(({ id }) => ({ id: nanoid(), fromNodeId: node.id, toNodeId: id }));
        setNodes((prev) => [...prev, ...children]);
        setConnections((prev) => [...prev, ...edges]);
        setSelectedNodeIds(new Set(children.map(({ id }) => id)));
        setSelectedConnectionId(null);
        setDialogNodeId(children.length === 1 ? children[0].id : null);
    }, []);

    const appendCapturedImage = useCallback((node: CanvasNodeData, image: UploadedImage, title: string) => {
        appendCapturedNodes(node, [{ type: CanvasNodeType.Image, title, ...fitNodeSize(image.width, image.height, VIDEO_NODE_MAX_WIDTH, VIDEO_NODE_MAX_HEIGHT), metadata: imageMetadata(image) }]);
    }, [appendCapturedNodes]);

    const captureVideoNodeFrame = useCallback(
        async (nodeId: string, position: VideoFramePosition) => {
            setContextMenu(null);
            const node = nodesRef.current.find((item) => item.id === nodeId);
            const video = containerRef.current?.querySelector<HTMLVideoElement>(`video[data-canvas-video="${nodeId}"]`);
            if (node?.type !== CanvasNodeType.Video || !node.metadata?.content || !video) {
                message.error("无法截取该画面，请重试");
                return;
            }
            const hide = message.loading("正在截取画面…", 0);
            try {
                const image = await uploadImage(await captureVideoFrame(node.metadata.content, position, video.currentTime));
                const label = position === "first" ? "首帧" : position === "last" ? "尾帧" : "当前帧";
                appendCapturedImage(node, image, `${node.title || "视频"} · ${label}`);
                message.success("已生成图片节点");
            } catch (error) {
                message.error(error instanceof Error ? error.message : "无法截取该画面，请重试");
            } finally {
                hide();
            }
        },
        [appendCapturedImage, message],
    );

    const capturePanoramaNodeFrame = useCallback(
        async (source: CanvasNodeData, frame: Blob, signal: AbortSignal) => {
            signal.throwIfAborted();
            const image = await uploadImage(frame);
            const node = nodesRef.current.find((item) => item.id === source.id && item.type === CanvasNodeType.Image && item.metadata?.content === source.metadata?.content);
            if (signal.aborted || !node) {
                await deleteStoredImages([image.storageKey]);
                signal.throwIfAborted();
                throw new Error("原图片已更换或删除，请重新打开全景。");
            }
            commitCanvasHistory(createHistoryEntry());
            appendCapturedImage(node, image, `${node.title || "全景"} · 取景截图`);
            message.success("已保存取景截图到画布");
        },
        [appendCapturedImage, commitCanvasHistory, createHistoryEntry, message],
    );

    const captureDirectorNodeFrames = useCallback(
        async (nodeId: string, frames: { frame: Blob; name: string }[], signal: AbortSignal) => {
            const images: UploadedImage[] = [];
            try {
                for (const { frame } of frames) {
                    signal.throwIfAborted();
                    images.push(await uploadImage(frame));
                }
                signal.throwIfAborted();
                const node = nodesRef.current.find((item) => item.id === nodeId && item.type === CanvasNodeType.DirectorDesk);
                if (!node) throw new Error("导演台节点已删除，无法保存截图。");
                commitCanvasHistory(createHistoryEntry());
                appendCapturedNodes(node, images.map((image, index) => ({
                    type: CanvasNodeType.Image,
                    title: `${node.title} · ${frames[index].name}截图`,
                    ...fitNodeSize(image.width, image.height, VIDEO_NODE_MAX_WIDTH, VIDEO_NODE_MAX_HEIGHT),
                    metadata: { ...imageMetadata(image), ...directorOutputShot(node) },
                })));
            } catch (error) {
                await deleteStoredImages(images.map(({ storageKey }) => storageKey));
                throw error;
            }
            message.success(`已保存 ${frames.length} 张取景截图到画布`);
        },
        [appendCapturedNodes, commitCanvasHistory, createHistoryEntry, message],
    );

    const saveDirectorRecording = useCallback(
        async (nodeId: string, frame: Blob, durationMs: number, name: string, signal: AbortSignal) => {
            signal.throwIfAborted();
            const video = await uploadMediaFile(frame, "video", { requireVideoFrame: true });
            const node = nodesRef.current.find((item) => item.id === nodeId && item.type === CanvasNodeType.DirectorDesk);
            if (signal.aborted || !node) {
                await deleteStoredMedia([video.storageKey]);
                signal.throwIfAborted();
                throw new Error("导演台节点已删除，无法保存录像。");
            }
            commitCanvasHistory(createHistoryEntry());
            appendCapturedNodes(node, [{
                type: CanvasNodeType.Video,
                title: `${node.title} · ${name}预演录像`,
                ...fitNodeSize(video.width ?? 1280, video.height ?? 720, VIDEO_NODE_MAX_WIDTH, VIDEO_NODE_MAX_HEIGHT),
                metadata: { ...videoMetadata(video), ...directorOutputShot(node), durationMs: video.durationMs ?? durationMs, directorRecording: true },
            }]);
            message.success("已保存预演录像到画布");
        },
        [appendCapturedNodes, commitCanvasHistory, createHistoryEntry, message],
    );

    const exportSelectedNodes = useCallback(async () => {
        const selectedNodes = nodesRef.current.filter((node) => selectedNodeIdsRef.current.has(node.id));
        if (!selectedNodes.length) return;
        const hide = message.loading("正在导出选中元素…", 0);
        try {
            await exportCanvasNodes(selectedNodes, `画布元素-${selectedNodes.length}个`);
            message.success(`已导出 ${selectedNodes.length} 个元素`);
        } catch {
            message.error("导出失败，请重试");
        } finally {
            hide();
        }
    }, [message]);

    const saveNodeAsset = useCallback(
        async (node: CanvasNodeData) => {
            if (node.type === CanvasNodeType.Text) {
                const content = node.metadata?.content?.trim();
                if (!content) return message.error("没有可保存的文本");
                addAsset({ kind: "text", title: node.metadata?.prompt?.slice(0, 24) || "画布文本", coverUrl: "", tags: [], source: "Canvas", data: { content }, metadata: { source: "canvas", nodeId: node.id } });
                message.success("已加入我的素材");
                return;
            }
            if (node.type === CanvasNodeType.Video) {
                if (!node.metadata?.content) return message.error("没有可保存的视频");
                addAsset({ kind: "video", title: node.metadata?.prompt?.slice(0, 24) || "画布视频", coverUrl: "", tags: [], source: "Canvas", data: { url: node.metadata.content, storageKey: node.metadata.storageKey, width: node.width, height: node.height, bytes: node.metadata.bytes || 0, mimeType: node.metadata.mimeType || "video/mp4" }, metadata: { source: "canvas", nodeId: node.id, prompt: node.metadata?.prompt } });
                message.success("已加入我的素材");
                return;
            }
            if (!node.metadata?.content) return message.error("没有可保存的图片");
            const dataUrl = node.metadata.storageKey ? "" : node.metadata.content;
            addAsset({
                kind: "image",
                title: node.metadata?.prompt?.slice(0, 24) || "画布图片",
                coverUrl: node.metadata.content,
                tags: [],
                source: "Canvas",
                data: {
                    dataUrl,
                    storageKey: node.metadata.storageKey,
                    width: node.metadata.naturalWidth || node.width,
                    height: node.metadata.naturalHeight || node.height,
                    bytes: node.metadata.bytes || getDataUrlByteSize(dataUrl),
                    mimeType: node.metadata.mimeType || "image/png",
                },
                metadata: { source: "canvas", nodeId: node.id, prompt: node.metadata?.prompt },
            });
            message.success("已加入我的素材");
        },
        [addAsset, message],
    );

    const createImageReversePromptNodes = useCallback(
        (node: CanvasNodeData) => {
            if (node.type !== CanvasNodeType.Image || !node.metadata?.content) {
                message.warning("图片节点为空，无法反推提示词");
                return;
            }

            const gap = 96;
            const textSpec = NODE_DEFAULT_SIZE[CanvasNodeType.Text];
            const configSpec = NODE_DEFAULT_SIZE[CanvasNodeType.Config];
            const centerY = node.position.y + node.height / 2;
            const textNode = {
                ...createCanvasNode(
                    CanvasNodeType.Text,
                    { x: node.position.x + node.width + gap + textSpec.width / 2, y: centerY },
                    { content: IMAGE_PROMPT_REVERSE_PRESET, prompt: IMAGE_PROMPT_REVERSE_PRESET, status: NODE_STATUS_SUCCESS, fontSize: 14 },
                ),
                title: "反推提示词",
            };
            const configNode = {
                ...createCanvasNode(
                    CanvasNodeType.Config,
                    { x: textNode.position.x + textNode.width + gap + configSpec.width / 2, y: centerY },
                    {
                        generationMode: "text",
                        model: effectiveConfig.textModel || effectiveConfig.model || defaultConfig.textModel,
                        textModel: effectiveConfig.textModel || effectiveConfig.model || defaultConfig.textModel,
                        count: 1,
                        composerContent: `参考图片：@[node:${node.id}]\n任务说明：@[node:${textNode.id}]`,
                    },
                ),
                title: "反推提示词配置",
            };

            setNodes((prev) => [...prev, textNode, configNode]);
            setConnections((prev) => [
                ...prev,
                { id: nanoid(), fromNodeId: node.id, toNodeId: configNode.id },
                { id: nanoid(), fromNodeId: textNode.id, toNodeId: configNode.id },
            ]);
            setSelectedNodeIds(new Set([configNode.id]));
            setSelectedConnectionId(null);
            setDialogNodeId(configNode.id);
            setContextMenu(null);
        },
        [effectiveConfig.model, effectiveConfig.textModel, message],
    );

    const cropImageNode = useCallback(async (node: CanvasNodeData, crop: CanvasImageCropRect) => {
        if (!node.metadata?.content) return;
        const cropped = await cropDataUrl(node.metadata.content, crop);
        const image = await uploadImage(cropped);
        const width = Math.min(node.width, Math.max(220, image.width));
        const childId = nanoid();
        const child: CanvasNodeData = {
            id: childId,
            type: CanvasNodeType.Image,
            title: "Cropped Image",
            position: { x: node.position.x + node.width + 96, y: node.position.y },
            width,
            height: width * (image.height / image.width),
            metadata: {
                ...imageMetadata(image),
                prompt: node.metadata?.prompt,
            },
        };
        setNodes((prev) => [...prev, child]);
        setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: node.id, toNodeId: childId }]);
        setSelectedNodeIds(new Set([childId]));
        setDialogNodeId(childId);
        setCropNodeId(null);
    }, []);

    const splitImageNode = useCallback(
        async (node: CanvasNodeData, params: CanvasImageSplitParams) => {
            if (!node.metadata?.content) return;
            setSplitNodeId(null);
            const rows = params.horizontalLines?.length ? params.horizontalLines.length + 1 : Math.max(1, Math.floor(params.rows));
            const columns = params.verticalLines?.length ? params.verticalLines.length + 1 : Math.max(1, Math.floor(params.columns));
            const normalizedParams = { ...params, rows, columns };
            const pieces = await splitDataUrl(node.metadata.content, normalizedParams);
            const gap = 16;
            const cellWidth = node.width / columns;
            const cellHeight = node.height / rows;
            const startX = node.position.x + node.width + 96;
            const startY = node.position.y;
            const childNodes = await Promise.all(
                pieces.map(async (piece) => {
                    const image = await uploadImage(piece.dataUrl);
                    const id = nanoid();
                    return {
                        id,
                        type: CanvasNodeType.Image,
                        title: `${node.title || "图片"} ${piece.row + 1}-${piece.column + 1}`,
                        position: { x: startX + piece.column * (cellWidth + gap), y: startY + piece.row * (cellHeight + gap) },
                        width: cellWidth,
                        height: cellHeight,
                        metadata: {
                            ...imageMetadata(image),
                            prompt: node.metadata?.prompt,
                        },
                    } satisfies CanvasNodeData;
                }),
            );
            setNodes((prev) => [...prev, ...childNodes]);
            setConnections((prev) => [...prev, ...childNodes.map((child) => ({ id: nanoid(), fromNodeId: node.id, toNodeId: child.id }))]);
            setSelectedNodeIds(new Set(childNodes.map((child) => child.id)));
            setSelectedConnectionId(null);
            setDialogNodeId(null);
            message.success(`已切分为 ${childNodes.length} 个子节点`);
        },
        [message],
    );

    const maskEditImageNode = useCallback(
        async (node: CanvasNodeData, payload: CanvasImageMaskEditPayload) => {
            if (!node.metadata?.content) return;
            const generationConfig = { ...buildGenerationConfig(effectiveConfig, node, "image"), count: "1", size: node.metadata?.size || "auto" };
            const configError = modelRequestConfigError(generationConfig, generationConfig.model, "image");
            if (payload.action === "generate" && configError) {
                message.error(configError);
                openConfigDialog(true);
                return;
            }
            const userPrompt = payload.prompt.trim();
            let annotated: UploadedImage;
            try {
                annotated = await uploadImage(payload.annotatedDataUrl);
            } catch (error) {
                message.error(error instanceof Error ? error.message : "保存蒙版标注失败，请重试");
                return;
            }
            setMaskEditNodeId(null);
            const annotationId = nanoid();
            const annotationSource = { id: annotationId, name: `${node.title || node.id} · 蒙版标注.png`, type: annotated.mimeType || "image/png", dataUrl: annotated.url, storageKey: annotated.storageKey };
            const annotationNode: CanvasNodeData = {
                id: annotationId,
                type: CanvasNodeType.Image,
                title: `${node.title || "图片"} · 蒙版标注`,
                position: { x: node.position.x + node.width + 96, y: node.position.y },
                width: node.width,
                height: node.height,
                metadata: { ...imageMetadata(annotated), prompt: userPrompt },
            };
            if (payload.action === "export") {
                setNodes((prev) => [...prev, annotationNode]);
                setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: node.id, toNodeId: annotationId }]);
                setSelectedNodeIds(new Set([annotationId]));
                setSelectedConnectionId(null);
                setDialogNodeId(annotationId);
                return;
            }

            const prompt = `参考图中蓝色半透明标注区域为需要修改的局部，其他区域保持不变。${userPrompt}`;
            const childId = nanoid();
            const generationMetadata = buildImageGenerationMetadata("edit", generationConfig, 1, [annotationSource]);
            setRunningNodeId(childId);
            setNodes((prev) => [...prev, annotationNode, { id: childId, type: CanvasNodeType.Image, title: userPrompt.slice(0, 32) || "局部编辑结果", position: { x: annotationNode.position.x + annotationNode.width + 96, y: annotationNode.position.y }, width: node.width, height: node.height, metadata: { prompt, status: NODE_STATUS_LOADING, ...generationMetadata } }]);
            setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: node.id, toNodeId: annotationId }, { id: nanoid(), fromNodeId: annotationId, toNodeId: childId }]);
            setSelectedNodeIds(new Set([childId]));
            setSelectedConnectionId(null);
            setDialogNodeId(childId);
            const controller = startGenerationRequest(childId, node.id, childId);
            try {
                const image = await requestEdit(generationConfig, prompt, [annotationSource], { signal: controller.signal }).then((items) => items[0]);
                const uploaded = await uploadImage(image.dataUrl);
                const size = fitNodeSize(uploaded.width, uploaded.height, node.width, node.height);
                setNodes((prev) => prev.map((item) => (item.id === childId ? { ...item, width: size.width, height: size.height, metadata: { ...item.metadata, ...imageMetadata(uploaded), prompt, ...generationMetadata } } : item)));
            } catch (error) {
                if (isGenerationCanceled(error)) return;
                const errorDetails = error instanceof Error ? error.message : "局部修改失败";
                message.error(errorDetails);
                setNodes((prev) => prev.map((item) => (item.id === childId ? { ...item, metadata: { ...item.metadata, status: NODE_STATUS_ERROR, errorDetails } } : item)));
            } finally {
                finishGenerationRequest(childId, controller);
                setRunningNodeId(null);
            }
        },
        [effectiveConfig, finishGenerationRequest, message, openConfigDialog, startGenerationRequest],
    );

    const upscaleImageNode = useCallback(async (node: CanvasNodeData, params: CanvasImageUpscaleParams) => {
        if (!node.metadata?.content) return;
        setUpscaleNodeId(null);
        const upscaled = await upscaleDataUrl(node.metadata.content, params);
        const image = await uploadImage(upscaled);
        const size = fitNodeSize(image.width, image.height);
        const childId = nanoid();
        const child: CanvasNodeData = {
            id: childId,
            type: CanvasNodeType.Image,
            title: "Upscaled Image",
            position: { x: node.position.x + node.width + 96, y: node.position.y },
            width: size.width,
            height: size.height,
            metadata: {
                ...imageMetadata(image),
                prompt: node.metadata?.prompt,
            },
        };
        setNodes((prev) => [...prev, child]);
        setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: node.id, toNodeId: childId }]);
        setSelectedNodeIds(new Set([childId]));
        setDialogNodeId(childId);
    }, []);

    const generateAngleNode = useCallback(
        async (node: CanvasNodeData, params: CanvasImageAngleParams) => {
            if (!node.metadata?.content) return;
            const generationConfig = { ...buildGenerationConfig(effectiveConfig, node, "image"), count: "1" };
            const configError = modelRequestConfigError(generationConfig, generationConfig.model, "image");
            if (configError) {
                message.error(configError);
                openConfigDialog(true);
                return;
            }
            const childId = nanoid();
            const imageConfig = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
            const title = buildAngleLabel(params);
            const prompt = buildAnglePrompt(params);
            const generationMetadata = buildImageGenerationMetadata("edit", generationConfig, 1, [
                { id: node.id, name: `${node.title || node.id}.png`, type: node.metadata.mimeType || "image/png", dataUrl: node.metadata.content, storageKey: node.metadata.storageKey },
            ]);
            setAngleNodeId(null);
            setRunningNodeId(childId);
            setNodes((prev) => [
                ...prev,
                {
                    id: childId,
                    type: CanvasNodeType.Image,
                    title,
                    position: { x: node.position.x + node.width + 96, y: node.position.y },
                    width: imageConfig.width,
                    height: imageConfig.height,
                    metadata: { prompt, status: NODE_STATUS_LOADING, ...generationMetadata },
                },
            ]);
            setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: node.id, toNodeId: childId }]);
            setSelectedNodeIds(new Set([childId]));
            setDialogNodeId(childId);
            const controller = startGenerationRequest(childId, node.id, childId);
            try {
                const image = await requestEdit(generationConfig, prompt, [{ id: node.id, name: `${node.title || node.id}.png`, type: node.metadata.mimeType || "image/png", dataUrl: node.metadata.content, storageKey: node.metadata.storageKey }], { signal: controller.signal }).then(
                    (items) => items[0],
                );
                const uploaded = await uploadImage(image.dataUrl);
                const size = fitNodeSize(uploaded.width, uploaded.height, imageConfig.width, imageConfig.height);
                setNodes((prev) => prev.map((item) => (item.id === childId ? { ...item, width: size.width, height: size.height, metadata: { ...item.metadata, ...imageMetadata(uploaded), prompt, ...generationMetadata } } : item)));
            } catch (error) {
                if (isGenerationCanceled(error)) return;
                const errorDetails = error instanceof Error ? error.message : "生成失败";
                setNodes((prev) => prev.map((item) => (item.id === childId ? { ...item, metadata: { ...item.metadata, status: NODE_STATUS_ERROR, errorDetails } } : item)));
            } finally {
                finishGenerationRequest(childId, controller);
                setRunningNodeId(null);
            }
        },
        [effectiveConfig, finishGenerationRequest, message, openConfigDialog, startGenerationRequest],
    );

    const handleFontSizeChange = useCallback((nodeId: string, fontSize: number) => {
        setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, fontSize } } : node)));
    }, []);

    const handleUploadRequest = useCallback((nodeId?: string, position?: Position) => {
        uploadTargetRef.current = { nodeId, position };
        imageInputRef.current?.click();
    }, []);

    const handleImageInputChange = useCallback(
        async (event: ReactChangeEvent<HTMLInputElement>) => {
            const files = Array.from(event.target.files || []).filter((item) => item.type.startsWith("image/") || item.type.startsWith("video/") || isAudioFile(item));
            const file = files[0];
            const target = uploadTargetRef.current;
            if (!file) {
                event.target.value = "";
                return;
            }

            if (target?.nodeId) {
                if (files.length > 1) message.warning("替换节点时只使用第一个文件，其余文件已忽略");
                if (isAudioFile(file)) {
                    const audio = await uploadMediaFile(file, "audio");
                    const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Audio];
                    setNodes((prev) => prev.map((node) => (node.id === target.nodeId ? { ...node, type: CanvasNodeType.Audio, title: file.name, position: { x: node.position.x + node.width / 2 - spec.width / 2, y: node.position.y + node.height / 2 - spec.height / 2 }, width: spec.width, height: spec.height, metadata: { ...node.metadata, ...audioMetadata(audio), errorDetails: undefined } } : node)));
                    setSelectedNodeIds(new Set([target.nodeId]));
                    setSelectedConnectionId(null);
                    uploadTargetRef.current = null;
                    event.target.value = "";
                    return;
                }
                if (file.type.startsWith("video/")) {
                    const video = await uploadMediaFile(file, "video");
                    const nextSize = fitNodeSize(video.width || 1280, video.height || 720, VIDEO_NODE_MAX_WIDTH, VIDEO_NODE_MAX_HEIGHT);
                    setNodes((prev) => prev.map((node) => (node.id === target.nodeId ? { ...node, type: CanvasNodeType.Video, title: file.name, position: { x: node.position.x + node.width / 2 - nextSize.width / 2, y: node.position.y + node.height / 2 - nextSize.height / 2 }, width: nextSize.width, height: nextSize.height, metadata: { ...node.metadata, ...videoMetadata(video), errorDetails: undefined } } : node)));
                    setSelectedNodeIds(new Set([target.nodeId]));
                    setSelectedConnectionId(null);
                    setDialogNodeId(target.nodeId);
                    uploadTargetRef.current = null;
                    event.target.value = "";
                    return;
                }
                const image = await uploadImage(file);
                const size = fitNodeSize(image.width, image.height);
                setNodes((prev) =>
                    prev.map((node) =>
                        node.id === target.nodeId
                            ? {
                                  ...node,
                                  type: CanvasNodeType.Image,
                                  title: file.name,
                                  width: size.width,
                                  height: size.height,
                                  metadata: {
                                      ...node.metadata,
                                      ...imageMetadata(image),
                                      errorDetails: undefined,
                                      freeResize: false,
                                      isBatchRoot: undefined,
                                      batchRootId: undefined,
                                      batchChildIds: undefined,
                                      batchUsesReferenceImages: undefined,
                                      generationType: undefined,
                                      model: undefined,
                                      size: undefined,
                                      quality: undefined,
                                      imageBackground: undefined,
                                      count: undefined,
                                      references: undefined,
                                      primaryImageId: undefined,
                                      imageBatchExpanded: undefined,
                                  },
                              }
                            : node,
                    ),
                );
                setSelectedNodeIds(new Set([target.nodeId]));
                setSelectedConnectionId(null);
                setDialogNodeId(target.nodeId);
            } else {
                const basePosition = target?.position || screenToCanvas((containerRef.current?.getBoundingClientRect().left || 0) + size.width / 2, (containerRef.current?.getBoundingClientRect().top || 0) + size.height / 2);
                files.forEach((item, index) => {
                    const position = { x: basePosition.x + index * 36, y: basePosition.y + index * 36 };
                    void (isAudioFile(item) ? createAudioFileNode(item, position) : item.type.startsWith("video/") ? createVideoFileNode(item, position) : createImageFileNode(item, position));
                });
            }

            uploadTargetRef.current = null;
            event.target.value = "";
        },
        [createAudioFileNode, createImageFileNode, createVideoFileNode, message, screenToCanvas, size.height, size.width],
    );

    const handleDrop = useCallback(
        (event: ReactDragEvent<HTMLDivElement>) => {
            event.preventDefault();
            const files = Array.from(event.dataTransfer.files).filter((item) => item.type.startsWith("image/") || item.type.startsWith("video/") || isAudioFile(item));
            if (!files.length) return;

            const base = screenToCanvas(event.clientX, event.clientY);
            files.forEach((file, index) => {
                const pos = { x: base.x + index * 36, y: base.y + index * 36 };
                void (isAudioFile(file) ? createAudioFileNode(file, pos) : file.type.startsWith("video/") ? createVideoFileNode(file, pos) : createImageFileNode(file, pos));
            });
        },
        [createAudioFileNode, createImageFileNode, createVideoFileNode, screenToCanvas],
    );

    const pasteAssistantImage = useCallback(
        (file: File) => {
            const position = screenToCanvas((containerRef.current?.getBoundingClientRect().left || 0) + size.width / 2, (containerRef.current?.getBoundingClientRect().top || 0) + size.height / 2);
            void createImageFileNode(file, position);
            message.success("已从剪切板添加图片");
        },
        [createImageFileNode, message, screenToCanvas, size.height, size.width],
    );

    const startTitleEditing = useCallback(() => {
        setTitleDraft(currentProject?.title || "未命名画布");
        setTitleEditing(true);
    }, [currentProject?.title]);

    const finishTitleEditing = useCallback(() => {
        const nextTitle = titleDraft.trim();
        if (nextTitle) renameProject(projectId, nextTitle);
        setTitleEditing(false);
    }, [projectId, renameProject, titleDraft]);

    const preventCanvasContextMenu = useCallback((event: ReactMouseEvent) => {
        if ((event.target as HTMLElement).closest("[data-node-id]")) return;
        event.preventDefault();
        setContextMenu(null);
    }, []);

    const handleGenerateNode = useCallback(
        async (nodeId: string, mode: CanvasNodeGenerationMode, prompt: string) => {
            const sourceNode = nodesRef.current.find((node) => node.id === nodeId);
            if (!sourceNode) return;
            if (sourceNode.type === CanvasNodeType.DirectorDesk) {
                message.info("3D 导演台不执行生成，可将取景截图用作参考图。");
                return;
            }
            const generationConfig = buildGenerationConfig(effectiveConfig, sourceNode, mode);
            const configError = modelRequestConfigError(generationConfig, generationConfig.model, mode);
            if (configError) {
                message.error(configError);
                openConfigDialog(true);
                return;
            }

            setRunningNodeId(nodeId);
            const runController = startGenerationRequest(nodeId, nodeId, nodeId);
            const sourceTextContent = sourceNode?.type === CanvasNodeType.Text ? sourceNode.metadata?.content?.trim() || "" : "";
            const editingTextNode = mode === "text" && Boolean(sourceTextContent);
            const regenerateExistingNode = config.regenerateExistingNode && Boolean(sourceNode.metadata?.content) && sourceNode.type === mode;
            const restoreRegeneratedResult = (status?: CanvasNodeMetadata["status"], errorDetails?: string) => {
                if (!regenerateExistingNode) return;
                setNodes((prev) => prev.map((node) => {
                    if (node.id !== nodeId) return node;
                    const hasRemoteVideoTask = Boolean(node.metadata?.videoTaskId && node.metadata.videoTaskProvider && node.metadata.videoTaskModel);
                    return {
                        ...sourceNode,
                        metadata: {
                            ...sourceNode.metadata,
                            generationRecords: node.metadata?.generationRecords,
                            videoTaskId: node.metadata?.videoTaskId,
                            videoTaskProvider: node.metadata?.videoTaskProvider,
                            videoTaskModel: node.metadata?.videoTaskModel,
                            videoTaskRecord: node.metadata?.videoTaskRecord,
                            status: status || (hasRemoteVideoTask ? NODE_STATUS_ERROR : sourceNode.metadata?.status || NODE_STATUS_SUCCESS),
                            errorDetails: errorDetails || (hasRemoteVideoTask ? "已停止任务轮询；远端任务仍在运行，可点击重试继续查询。" : undefined),
                        },
                    };
                }));
            };
            const prepareRegeneratedNodeHistory = () => {
                if (!regenerateExistingNode) return;
                const current = createHistoryEntry();
                lastHistoryRef.current = { ...current, nodes: current.nodes.map((node) => (node.id === nodeId ? sourceNode : node)) };
            };
            let generationRecordId: string | null = null;
            let generationRecordStatus: "running" | "success" | "error" | "cancelled" = "running";
            let generationRecordError: string | undefined;
            let generationContext;
            try {
                generationContext = await hydrateNodeGenerationContext(
                    applyLockedShotReferences(buildNodeGenerationContext(nodeId, nodesRef.current, connectionsRef.current, editingTextNode ? `请根据要求修改以下文本。\n\n原文：\n${sourceTextContent}\n\n修改要求：\n${prompt}` : prompt), sourceNode, nodesRef.current),
                );
            } catch (error) {
                const errorDetails = error instanceof Error ? error.message : "参考素材读取失败";
                message.error(errorDetails);
                if (sourceNode?.type !== CanvasNodeType.Image && !editingTextNode) {
                    setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_ERROR, errorDetails } } : node)));
                }
                finishGenerationRequest(nodeId, runController);
                setRunningNodeId(null);
                return;
            }
            const effectivePrompt = generationContext.prompt.trim();
            const productionPreflight = preflightCanvasGeneration({
                node: sourceNode,
                nodes: nodesRef.current,
                mode,
                prompt: effectivePrompt,
                model: generationConfig.model,
                videoMode: generationConfig.videoMode,
                inputCount: {
                    text: generationContext.textCount,
                    image: generationContext.referenceImages.length,
                    video: generationContext.referenceVideos.length,
                    audio: generationContext.referenceAudios.length,
                },
            });
            if (!productionPreflight.canGenerate) {
                message.error(productionPreflight.issues.filter((item) => item.severity === "error").map((item) => item.message).join("；"));
                finishGenerationRequest(nodeId, runController);
                setRunningNodeId(null);
                return;
            }
            const preflightWarnings = productionPreflight.issues.filter((item) => item.severity === "warning");
            if (preflightWarnings.length) message.warning(`制作检查：${preflightWarnings.map((item) => item.message).join("；")}`);
            if (mode === "video") {
                const maxImages = resolveVideoReferenceImageLimit(generationConfig.model, generationConfig.baseUrl);
                if (generationContext.referenceImages.length > maxImages) {
                    message.warning(buildVideoReferenceLimitMessage(sourceNode?.title || "视频节点", maxImages, generationContext.referenceImages.length));
                    finishGenerationRequest(nodeId, runController);
                    setRunningNodeId(null);
                    return;
                }
            }
            if (runController.signal.aborted) {
                finishGenerationRequest(nodeId, runController);
                setRunningNodeId(null);
                return;
            }
            const markSourceStatus = sourceNode?.type !== CanvasNodeType.Image && (!editingTextNode || regenerateExistingNode);
            const statusPrompt = sourceNode?.type === CanvasNodeType.Config ? effectivePrompt : prompt;
            if (!effectivePrompt && (mode === "text" || mode === "audio")) {
                finishGenerationRequest(nodeId, runController);
                setRunningNodeId(null);
                return;
            }
            let pendingChildIds: string[] = [];
            generationRecordId = nanoid();
            const generationRecord = createGenerationRecord(generationRecordId, mode, generationConfig.model, effectivePrompt, productionPreflight, estimateGenerationCost(mode, generationConfig));
            setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...appendGenerationRecord(node.metadata, generationRecord), ...(node.metadata?.shotId ? { shotStage: "generating" as const } : {}) } } : node)));
            if (markSourceStatus) setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, prompt: statusPrompt, status: NODE_STATUS_LOADING, errorDetails: undefined } } : node)));

            try {
                if (mode === "image") {
                    const count = getGenerationCount(generationConfig.count);
                    const isConfigNode = sourceNode?.type === CanvasNodeType.Config;
                    const isImageNode = sourceNode?.type === CanvasNodeType.Image;
                    const isEmptyImageNode = isImageNode && !sourceNode?.metadata?.content;
                    const sourceReference =
                        isImageNode && sourceNode?.metadata?.content && !regenerateExistingNode
                            ? [{ id: sourceNode.id, name: `${sourceNode.title || sourceNode.id}.png`, type: sourceNode.metadata.mimeType || "image/png", dataUrl: sourceNode.metadata.content, storageKey: sourceNode.metadata.storageKey }]
                            : [];
                    const referenceImages = sourceReference.length ? sourceReference : generationContext.referenceImages;
                    const generationType = referenceImages.length ? ("edit" as const) : ("generation" as const);
                    const rootId = isEmptyImageNode || regenerateExistingNode ? nodeId : nanoid();
                    const effectiveCount = regenerateExistingNode ? 1 : count;
                    const generationMetadata = buildImageGenerationMetadata(generationType, generationConfig, effectiveCount, referenceImages);
                    const parentConfig = NODE_DEFAULT_SIZE[isConfigNode ? CanvasNodeType.Config : isImageNode ? CanvasNodeType.Image : CanvasNodeType.Text];
                    const imageConfig = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
                    const parentPosition = sourceNode?.position || { x: 0, y: 0 };
                    const gap = 96;
                    const rowGap = 36;
                    const childIds = effectiveCount > 1 ? Array.from({ length: effectiveCount }, () => nanoid()) : [];
                    const targetIds = effectiveCount > 1 ? childIds : [rootId];
                    pendingChildIds = isEmptyImageNode ? childIds : [rootId, ...childIds];
                    const rootNode: CanvasNodeData = {
                        id: rootId,
                        type: CanvasNodeType.Image,
                        title: effectivePrompt.slice(0, 32) || "Generated Image",
                        position: {
                            x: isEmptyImageNode || regenerateExistingNode ? parentPosition.x : parentPosition.x + parentConfig.width + gap,
                            y: isEmptyImageNode || regenerateExistingNode ? parentPosition.y : parentPosition.y + parentConfig.height / 2 - imageConfig.height / 2,
                        },
                        width: isEmptyImageNode || regenerateExistingNode ? sourceNode?.width || imageConfig.width : imageConfig.width,
                        height: isEmptyImageNode || regenerateExistingNode ? sourceNode?.height || imageConfig.height : imageConfig.height,
                        metadata: {
                            ...inheritProductionMetadata(sourceNode.metadata),
                            prompt: effectivePrompt,
                            status: NODE_STATUS_LOADING,
                            isBatchRoot: regenerateExistingNode ? sourceNode.metadata?.isBatchRoot : effectiveCount > 1,
                            batchChildIds: regenerateExistingNode ? sourceNode.metadata?.batchChildIds : effectiveCount > 1 ? childIds : undefined,
                            batchUsesReferenceImages: referenceImages.length > 0,
                            ...generationMetadata,
                            imageBatchExpanded: regenerateExistingNode ? sourceNode.metadata?.imageBatchExpanded : effectiveCount > 1 ? true : undefined,
                        },
                    };
                    const childNodes: CanvasNodeData[] = childIds.map((id, index) => ({
                        id,
                        type: CanvasNodeType.Image,
                        title: effectivePrompt.slice(0, 32) || "Generated Image",
                        position: {
                            x: rootNode.position.x + rootNode.width + 120 + (index % 2) * (imageConfig.width + 36),
                            y: rootNode.position.y + Math.floor(index / 2) * (imageConfig.height + rowGap),
                        },
                        width: imageConfig.width,
                        height: imageConfig.height,
                        metadata: { ...inheritProductionMetadata(sourceNode.metadata), prompt: effectivePrompt, status: NODE_STATUS_LOADING, batchRootId: effectiveCount > 1 ? rootId : undefined, ...generationMetadata },
                    }));
                    const batchConnections = [...(isEmptyImageNode || regenerateExistingNode ? [] : [{ id: nanoid(), fromNodeId: nodeId, toNodeId: rootId }]), ...childIds.map((childId) => ({ id: nanoid(), fromNodeId: rootId, toNodeId: childId }))];

                    setNodes((prev) => [
                        ...prev.map((node) =>
                            node.id === nodeId
                                ? isConfigNode
                                    ? {
                                          ...node,
                                          metadata: { ...node.metadata, prompt: effectivePrompt, status: NODE_STATUS_LOADING, errorDetails: undefined },
                                      }
                                      : isEmptyImageNode || (isImageNode && regenerateExistingNode)
                                      ? {
                                            ...node,
                                            position: rootNode.position,
                                            width: rootNode.width,
                                            height: rootNode.height,
                                            title: rootNode.title,
                                            metadata: { ...node.metadata, ...rootNode.metadata, errorDetails: undefined },
                                        }
                                      : isImageNode
                                        ? {
                                              ...node,
                                              metadata: { ...node.metadata, status: NODE_STATUS_SUCCESS, errorDetails: undefined },
                                          }
                                        : {
                                              ...node,
                                              type: CanvasNodeType.Text,
                                              title: prompt.slice(0, 32) || "Prompt",
                                              width: parentConfig.width,
                                              height: parentConfig.height,
                                              metadata: { ...node.metadata, content: prompt, prompt, status: NODE_STATUS_SUCCESS, fontSize: 14, errorDetails: undefined },
                                          }
                                : node,
                        ),
                        ...(isEmptyImageNode || regenerateExistingNode ? [] : [rootNode]),
                        ...childNodes,
                    ]);
                    setConnections((prev) => [...prev, ...batchConnections]);
                    setSelectedNodeIds(new Set([nodeId]));
                    setSelectedConnectionId(null);
                    setDialogNodeId(nodeId);

                    const controller = runController;
                    targetIds.forEach((targetId) => startGenerationRequest(targetId, nodeId, nodeId, controller));
                    if (effectiveCount > 1) startGenerationRequest(rootId, nodeId, nodeId, controller);
                    let hasSuccess = false;
                    let hasFailure = false;
                    await Promise.all(
                        targetIds.map(async (targetId) => {
                            try {
                                const image = referenceImages.length
                                    ? await requestEdit({ ...generationConfig, count: "1" }, effectivePrompt, referenceImages, { signal: controller.signal }).then((items) => items[0])
                                    : await requestGeneration({ ...generationConfig, count: "1" }, effectivePrompt, { signal: controller.signal }).then((items) => items[0]);
                                const uploaded = await uploadImage(image.dataUrl);
                                if (controller.signal.aborted) {
                                    await deleteStoredImages([uploaded.storageKey]).catch(() => undefined);
                                    throw new Error("请求已取消");
                                }
                                prepareRegeneratedNodeHistory();
                                const imageSize = fitNodeSize(uploaded.width, uploaded.height, imageConfig.width, imageConfig.height);
                                setNodes((prev) => {
                                    const root = prev.find((node) => node.id === rootId);
                                    const childIds = root?.metadata?.batchChildIds || [];
                                    const primaryImageId = childIds.includes(root?.metadata?.primaryImageId || "") ? root?.metadata?.primaryImageId : childIds[0];
                                    return prev.map((node) => {
                                        const updateBatchPrimary = targetId === rootId && Boolean(root?.metadata?.isBatchRoot) && node.id === primaryImageId;
                                        const updateBatchRoot = node.id === rootId && (targetId === rootId || root?.metadata?.primaryImageId === targetId || !root?.metadata?.primaryImageId);
                                        if (node.id !== targetId && !updateBatchRoot && !updateBatchPrimary) return node;
                                        const center = { x: node.position.x + node.width / 2, y: node.position.y + node.height / 2 };
                                        if (updateBatchRoot)
                                            return {
                                                ...node,
                                                position: { x: center.x - imageSize.width / 2, y: center.y - imageSize.height / 2 },
                                                width: imageSize.width,
                                                height: imageSize.height,
                                                metadata: { ...node.metadata, ...imageMetadata(uploaded), primaryImageId: targetId === rootId ? primaryImageId : targetId },
                                            };
                                        if (node.id === targetId || updateBatchPrimary)
                                            return {
                                                ...node,
                                                position: { x: center.x - imageSize.width / 2, y: center.y - imageSize.height / 2 },
                                                width: imageSize.width,
                                                height: imageSize.height,
                                                metadata: { ...node.metadata, ...imageMetadata(uploaded) },
                                            };
                                        return node;
                                    });
                                });
                                hasSuccess = true;
                                if (isConfigNode) setNodes((prev) => prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_SUCCESS, errorDetails: undefined } } : node)));
                                return true;
                            } catch (error) {
                                if (isGenerationCanceled(error)) return false;
                                const errorDetails = error instanceof Error ? error.message : "生成失败";
                                hasFailure = true;
                                if (regenerateExistingNode && targetId === nodeId) restoreRegeneratedResult(NODE_STATUS_ERROR, errorDetails);
                                else setNodes((prev) => prev.map((node) => (node.id === targetId ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_ERROR, errorDetails } } : node)));
                            } finally {
                                finishGenerationRequest(targetId, controller);
                            }
                            return false;
                        }),
                    );
                    if (effectiveCount > 1) finishGenerationRequest(rootId, controller);
                    if (controller.signal.aborted) {
                        generationRecordStatus = "cancelled";
                        restoreRegeneratedResult();
                        setNodes((prev) => prev.map((node) => (node.id === nodeId && isConfigNode && node.metadata?.status === NODE_STATUS_LOADING ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_IDLE, errorDetails: undefined } } : node)));
                        return;
                    }
                    if (hasFailure) message.error(hasSuccess ? "部分图片生成失败" : "全部图片生成失败");
                    generationRecordStatus = hasSuccess ? "success" : "error";
                    generationRecordError = hasSuccess ? undefined : "全部图片生成失败";
                    setNodes((prev) =>
                        prev.map((node) =>
                            node.id === nodeId && isConfigNode
                                ? { ...node, metadata: { ...node.metadata, status: hasSuccess ? NODE_STATUS_SUCCESS : NODE_STATUS_ERROR, errorDetails: hasSuccess ? undefined : "全部图片生成失败" } }
                                : node.id === nodeId && isEmptyImageNode
                                  ? { ...node, metadata: { ...node.metadata, status: hasSuccess ? NODE_STATUS_SUCCESS : NODE_STATUS_ERROR, errorDetails: hasSuccess ? undefined : "全部图片生成失败" } }
                                  : node.id === rootId && !hasSuccess
                                    ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_ERROR, errorDetails: "全部图片生成失败" } }
                                    : node,
                        ),
                    );
                    return;
                }

                if (mode === "video") {
                    const spec = nodeSizeFromRatio(generationConfig.size, NODE_DEFAULT_SIZE[CanvasNodeType.Video].width, NODE_DEFAULT_SIZE[CanvasNodeType.Video].height) || NODE_DEFAULT_SIZE[CanvasNodeType.Video];
                    const isEmptyVideoNode = sourceNode?.type === CanvasNodeType.Video && !sourceNode.metadata?.content;
                    const videoId = isEmptyVideoNode || regenerateExistingNode ? nodeId : nanoid();
                    const parent = sourceNode?.position || { x: 0, y: 0 };
                    const videoNode: CanvasNodeData = {
                        id: videoId,
                        type: CanvasNodeType.Video,
                        title: effectivePrompt.slice(0, 32) || "Generated Video",
                        position: isEmptyVideoNode || regenerateExistingNode ? sourceNode.position : { x: parent.x + (sourceNode?.width || spec.width) + 96, y: parent.y },
                        width: isEmptyVideoNode || regenerateExistingNode ? sourceNode.width : spec.width,
                        height: isEmptyVideoNode || regenerateExistingNode ? sourceNode.height : spec.height,
                        metadata: { ...(regenerateExistingNode ? sourceNode.metadata : inheritProductionMetadata(sourceNode.metadata)), prompt: effectivePrompt, status: NODE_STATUS_LOADING, model: generationConfig.model, size: generationConfig.size, seconds: generationConfig.videoSeconds, videoMode: generationConfig.videoMode, generateAudio: generationConfig.videoGenerateAudio, watermark: generationConfig.videoWatermark, references: generationReferenceUrls(generationContext), errorDetails: undefined },
                    };
                    pendingChildIds = [videoId];
                    setNodes((prev) => (isEmptyVideoNode || regenerateExistingNode ? prev.map((node) => (node.id === nodeId ? { ...node, ...videoNode, metadata: { ...videoNode.metadata, generationRecords: node.metadata?.generationRecords } } : node)) : [...prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_SUCCESS } } : node)), videoNode]));
                    if (!isEmptyVideoNode && !regenerateExistingNode) setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: nodeId, toNodeId: videoId }]);
                    const controller = startGenerationRequest(videoId, nodeId, nodeId, runController);
                    let taskKey: string | undefined;
                    try {
                        const video = await storeGeneratedVideo(
                            await requestVideoGeneration(generationConfig, effectivePrompt, generationContext.referenceImages, generationContext.referenceVideos, generationContext.referenceAudios, {
                                signal: controller.signal,
                                onTaskCreated: (task) => {
                                    taskKey = videoTaskKey(projectId, task);
                                    activeVideoTaskKeysRef.current.add(taskKey);
                                    setNodes((current) => current.map((item) => (item.id === videoId ? { ...item, metadata: { ...item.metadata, videoTaskId: task.id, videoTaskProvider: task.provider, videoTaskModel: task.model, videoTaskRecord: { nodeId, recordId: generationRecord.id } } } : item)));
                                },
                                onTaskFailed: () => setNodes((current) => current.map((item) => (item.id === videoId ? { ...item, metadata: { ...item.metadata, ...CLEARED_VIDEO_TASK } } : item))),
                            }),
                        );
                        if (controller.signal.aborted) {
                            if (video.storageKey) await deleteStoredMedia([video.storageKey]).catch(() => undefined);
                            throw new Error("请求已取消");
                        }
                        prepareRegeneratedNodeHistory();
                        const videoSize = fitNodeSize(video.width || spec.width, video.height || spec.height, VIDEO_NODE_MAX_WIDTH, VIDEO_NODE_MAX_HEIGHT);
                        setNodes((prev) => prev.map((node) => (node.id === videoId ? { ...node, width: videoSize.width, height: videoSize.height, position: { x: node.position.x + node.width / 2 - videoSize.width / 2, y: node.position.y + node.height / 2 - videoSize.height / 2 }, metadata: { ...node.metadata, ...videoMetadata(video), prompt: effectivePrompt, model: generationConfig.model, size: generationConfig.size, seconds: generationConfig.videoSeconds, videoMode: generationConfig.videoMode, generateAudio: generationConfig.videoGenerateAudio, watermark: generationConfig.videoWatermark, references: generationReferenceUrls(generationContext), ...CLEARED_VIDEO_TASK } } : node)));
                        generationRecordStatus = "success";
                    } finally {
                        if (taskKey) activeVideoTaskKeysRef.current.delete(taskKey);
                        finishGenerationRequest(videoId, controller);
                    }
                    return;
                }

                if (mode === "audio") {
                    const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Audio];
                    const isEmptyAudioNode = sourceNode?.type === CanvasNodeType.Audio && !sourceNode.metadata?.content;
                    const audioId = isEmptyAudioNode || regenerateExistingNode ? nodeId : nanoid();
                    const parent = sourceNode?.position || { x: 0, y: 0 };
                    const audioNode: CanvasNodeData = {
                        id: audioId,
                        type: CanvasNodeType.Audio,
                        title: effectivePrompt.slice(0, 32) || "Generated Audio",
                        position: isEmptyAudioNode || regenerateExistingNode ? sourceNode.position : { x: parent.x + (sourceNode?.width || spec.width) + 96, y: parent.y + ((sourceNode?.height || spec.height) - spec.height) / 2 },
                        width: isEmptyAudioNode || regenerateExistingNode ? sourceNode.width : spec.width,
                        height: isEmptyAudioNode || regenerateExistingNode ? sourceNode.height : spec.height,
                        metadata: { ...(regenerateExistingNode ? sourceNode.metadata : inheritProductionMetadata(sourceNode.metadata)), prompt: effectivePrompt, status: NODE_STATUS_LOADING, ...buildAudioGenerationMetadata(generationConfig), errorDetails: undefined },
                    };
                    pendingChildIds = [audioId];
                    setNodes((prev) => (isEmptyAudioNode || regenerateExistingNode ? prev.map((node) => (node.id === nodeId ? { ...node, ...audioNode, metadata: { ...audioNode.metadata, generationRecords: node.metadata?.generationRecords } } : node)) : [...prev.map((node) => (node.id === nodeId ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_SUCCESS } } : node)), audioNode]));
                    if (!isEmptyAudioNode && !regenerateExistingNode) setConnections((prev) => [...prev, { id: nanoid(), fromNodeId: nodeId, toNodeId: audioId }]);
                    const controller = startGenerationRequest(audioId, nodeId, nodeId, runController);
                    try {
                        const audio = await storeGeneratedAudio(await requestAudioGeneration(generationConfig, effectivePrompt, { signal: controller.signal }), generationConfig.audioFormat);
                        if (controller.signal.aborted) {
                            if (audio.storageKey) await deleteStoredMedia([audio.storageKey]).catch(() => undefined);
                            throw new Error("请求已取消");
                        }
                        prepareRegeneratedNodeHistory();
                        setNodes((prev) => prev.map((node) => (node.id === audioId ? { ...node, metadata: { ...node.metadata, ...audioMetadata(audio), prompt: effectivePrompt, ...buildAudioGenerationMetadata(generationConfig) } } : node)));
                        generationRecordStatus = "success";
                    } finally {
                        finishGenerationRequest(audioId, controller);
                    }
                    return;
                }

                let streamed = "";
                const isConfigNode = sourceNode?.type === CanvasNodeType.Config;
                const textCount = isConfigNode ? getGenerationCount(generationConfig.count) : 1;
                const parentConfig = NODE_DEFAULT_SIZE[isConfigNode ? CanvasNodeType.Config : CanvasNodeType.Text];
                const textConfig = NODE_DEFAULT_SIZE[CanvasNodeType.Text];
                const parentPosition = sourceNode?.position || { x: 0, y: 0 };
                const childIds = isConfigNode || (editingTextNode && !regenerateExistingNode) ? Array.from({ length: textCount }, () => nanoid()) : [];
                pendingChildIds = childIds;
                if (isConfigNode || (editingTextNode && !regenerateExistingNode)) {
                    const childNodes: CanvasNodeData[] = childIds.map((id, index) => ({
                        id,
                        type: CanvasNodeType.Text,
                        title: effectivePrompt.slice(0, 32) || "Generated Text",
                        position: {
                            x: parentPosition.x + parentConfig.width + 96,
                            y: parentPosition.y + parentConfig.height / 2 - textConfig.height / 2 + (index - (textCount - 1) / 2) * (textConfig.height + 36),
                        },
                        width: textConfig.width,
                        height: textConfig.height,
                        metadata: { ...inheritProductionMetadata(sourceNode.metadata), prompt: effectivePrompt, status: NODE_STATUS_LOADING, fontSize: 14 },
                    }));
                    setNodes((prev) => [...prev.map((node) => (node.id === nodeId && isConfigNode ? { ...node, metadata: { ...node.metadata, prompt: effectivePrompt, status: NODE_STATUS_LOADING, errorDetails: undefined } } : node)), ...childNodes]);
                    setConnections((prev) => [...prev, ...childIds.map((childId) => ({ id: nanoid(), fromNodeId: nodeId, toNodeId: childId }))]);
                }

                const controller = runController;
                const textTargetIds = childIds.length ? childIds : [nodeId];
                textTargetIds.forEach((targetNodeId) => startGenerationRequest(targetNodeId, nodeId, nodeId, controller));
                const answers = await Promise.all(
                    textTargetIds.map((targetNodeId) => {
                        let localStreamed = "";
                        return requestImageQuestion(generationConfig, buildNodeResponseMessages({ ...generationContext, prompt: effectivePrompt }), (text) => {
                            localStreamed = text;
                            streamed = text;
                            if (isConfigNode || regenerateExistingNode) return;
                            setNodes((prev) => prev.map((node) => (node.id === targetNodeId ? { ...node, type: CanvasNodeType.Text, metadata: { ...node.metadata, content: text, status: NODE_STATUS_LOADING } } : node)));
                        }, { signal: controller.signal }).then((answer) => ({ nodeId: targetNodeId, content: answer || localStreamed })).finally(() => finishGenerationRequest(targetNodeId, controller));
                    }),
                );
                if (controller.signal.aborted) {
                    generationRecordStatus = "cancelled";
                    restoreRegeneratedResult();
                    return;
                }
                const answerByNodeId = new Map(answers.map((item) => [item.nodeId, item.content]));
                prepareRegeneratedNodeHistory();
                setNodes((prev) =>
                    prev.map((node) =>
                        childIds.includes(node.id)
                            ? { ...node, metadata: { ...node.metadata, content: answerByNodeId.get(node.id) || streamed, status: NODE_STATUS_SUCCESS } }
                            : node.id === nodeId && isConfigNode
                              ? { ...node, metadata: { ...node.metadata, status: NODE_STATUS_SUCCESS } }
                            : node.id === nodeId && (!editingTextNode || regenerateExistingNode)
                                ? { ...node, type: CanvasNodeType.Text, title: prompt.slice(0, 32) || "Generated Text", metadata: { ...node.metadata, content: answerByNodeId.get(node.id) || streamed, status: NODE_STATUS_SUCCESS } }
                                : node,
                    ),
                );
                generationRecordStatus = "success";
            } catch (error) {
                if (isGenerationCanceled(error)) {
                    generationRecordStatus = "cancelled";
                    restoreRegeneratedResult();
                    return;
                }
                const errorDetails = error instanceof Error ? error.message : "生成失败";
                generationRecordStatus = "error";
                generationRecordError = errorDetails;
                message.error(errorDetails);
                if (regenerateExistingNode) restoreRegeneratedResult(NODE_STATUS_ERROR, errorDetails);
                else setNodes((prev) => prev.map((node) => (node.id === nodeId || pendingChildIds.includes(node.id) ? (node.id === nodeId && !markSourceStatus ? node : { ...node, metadata: { ...node.metadata, status: NODE_STATUS_ERROR, errorDetails } }) : node)));
            } finally {
                finishGenerationRequest(nodeId, runController);
                setRunningNodeId(null);
                if (generationRecordId) {
                    const status = runController.signal.aborted ? "cancelled" : generationRecordStatus;
                    setNodes((prev) =>
                        prev.map((node) =>
                            node.id === nodeId
                                ? {
                                      ...node,
                                      metadata: {
                                          ...finishGenerationRecord(node.metadata, generationRecordId, { status, error: status === "error" ? generationRecordError : undefined }),
                                          ...(node.metadata?.shotId ? { shotStage: status === "success" && mode === "video" ? "completed" : "ready" } : {}),
                                      },
                                  }
                                : node,
                        ),
                    );
                }
            }
        },
        [config.regenerateExistingNode, createHistoryEntry, effectiveConfig, finishGenerationRequest, message, openConfigDialog, projectId, startGenerationRequest],
    );
    useEffect(() => {
        generateNodeRef.current = handleGenerateNode;
    }, [handleGenerateNode]);

    const handleRetryNode = useCallback(
        async (node: CanvasNodeData) => {
            const sourceNode = findRetrySourceNode(node.id, nodesRef.current, connectionsRef.current) || node;
            if (node.type === CanvasNodeType.Video && node.metadata?.videoTaskId && node.metadata.videoTaskProvider && node.metadata.videoTaskModel) {
                const task: VideoGenerationTask = { id: node.metadata.videoTaskId, provider: node.metadata.videoTaskProvider, model: node.metadata.videoTaskModel };
                const controller = startGenerationRequest(node.id, node.id, node.id);
                resumingVideoTasksRef.current.set(node.id, { taskKey: `${projectId}:${task.provider}:${task.id}`, controller });
                let taskFailed = false;
                setRunningNodeId(node.id);
                setNodes((prev) => prev.map((item) => (item.id === node.id ? { ...item, metadata: { ...item.metadata, status: NODE_STATUS_LOADING, errorDetails: undefined } } : item)));
                try {
                    const video = await storeGeneratedVideo(await resumeVideoGenerationTask(effectiveConfig, task, { signal: controller.signal, onTaskFailed: () => (taskFailed = true) }));
                    const videoSize = fitNodeSize(video.width || node.width, video.height || node.height, VIDEO_NODE_MAX_WIDTH, VIDEO_NODE_MAX_HEIGHT);
                    if (!controller.signal.aborted && resumingVideoTasksRef.current.get(node.id)?.controller === controller) setNodes((prev) => updateCanvasVideoTask(prev, node.id, task.id, (item) => ({ ...item, width: videoSize.width, height: videoSize.height, position: { x: item.position.x + item.width / 2 - videoSize.width / 2, y: item.position.y + item.height / 2 - videoSize.height / 2 }, metadata: { ...item.metadata, ...videoMetadata(video), ...CLEARED_VIDEO_TASK } }), { status: "success" }));
                } catch (error) {
                    if (!isGenerationCanceled(error)) {
                        const errorDetails = error instanceof Error ? error.message : "视频任务恢复失败";
                        message.error(errorDetails);
                        if (!controller.signal.aborted && resumingVideoTasksRef.current.get(node.id)?.controller === controller) setNodes((prev) => updateCanvasVideoTask(prev, node.id, task.id, (item) => ({ ...item, metadata: { ...item.metadata, status: NODE_STATUS_ERROR, errorDetails, ...(taskFailed ? CLEARED_VIDEO_TASK : {}) } }), taskFailed ? { status: "error", error: errorDetails } : undefined));
                    }
                } finally {
                    finishGenerationRequest(node.id, controller);
                    if (resumingVideoTasksRef.current.get(node.id)?.controller === controller) resumingVideoTasksRef.current.delete(node.id);
                    setRunningNodeId(null);
                }
                return;
            }
            const batchRoot = node.metadata?.batchRootId ? nodesRef.current.find((item) => item.id === node.metadata?.batchRootId) : null;
            const savedImageMetadata = node.type === CanvasNodeType.Image ? { ...batchRoot?.metadata, ...node.metadata } : undefined;
            const hasSavedImageMetadata = Boolean(savedImageMetadata?.generationType);
            const retryMode = node.type === CanvasNodeType.Video ? "video" : node.type === CanvasNodeType.Audio ? "audio" : node.type === CanvasNodeType.Text ? "text" : "image";
            const generationConfig =
                hasSavedImageMetadata && savedImageMetadata
                    ? {
                          ...effectiveConfig,
                          model: savedImageMetadata.model || effectiveConfig.imageModel || effectiveConfig.model,
                          quality: savedImageMetadata.quality || effectiveConfig.quality,
                          imageResolution: savedImageMetadata.imageResolution || effectiveConfig.imageResolution,
                          imageBackground: savedImageMetadata.imageBackground || effectiveConfig.imageBackground,
                          size: savedImageMetadata.size || effectiveConfig.size,
                          count: "1",
                      }
                    : { ...buildGenerationConfig(effectiveConfig, sourceNode, node.type === CanvasNodeType.Text ? "text" : node.type === CanvasNodeType.Video ? "video" : node.type === CanvasNodeType.Audio ? "audio" : "image"), videoMode: node.metadata?.videoMode || sourceNode.metadata?.videoMode || effectiveConfig.videoMode, count: "1" };
            const configError = modelRequestConfigError(generationConfig, generationConfig.model, retryMode);
            if (configError) {
                message.error(configError);
                openConfigDialog(true);
                return;
            }

            const context = hasSavedImageMetadata ? null : await hydrateNodeGenerationContext(applyLockedShotReferences(buildNodeGenerationContext(sourceNode.id, nodesRef.current, connectionsRef.current, sourceNode.metadata?.prompt || node.metadata?.prompt || ""), sourceNode, nodesRef.current));
            const prompt = (savedImageMetadata?.prompt || context?.prompt || "").trim();
            if (!prompt) {
                message.warning("找不到提示词，无法重试");
                return;
            }
            const generationType = savedImageMetadata?.generationType;
            const useReferenceImages = generationType ? generationType === "edit" : Boolean(context?.referenceImages.length);
            const retryReferenceImages =
                hasSavedImageMetadata && savedImageMetadata ? await resolveMetadataReferences(savedImageMetadata) : useReferenceImages ? (context?.referenceImages.length ? context.referenceImages : sourceNodeReferenceImages(batchRoot || sourceNode)) : [];
            if (useReferenceImages && !retryReferenceImages) {
                message.error("参考图片已丢失，无法继续重试");
                setNodes((prev) => prev.map((item) => (item.id === node.id ? { ...item, metadata: { ...item.metadata, status: NODE_STATUS_ERROR, errorDetails: "参考图片已丢失，无法继续重试" } } : item)));
                return;
            }
            const retryImages = retryReferenceImages || [];
            if (node.type === CanvasNodeType.Video) {
                const maxImages = resolveVideoReferenceImageLimit(generationConfig.model, generationConfig.baseUrl);
                if (retryImages.length > maxImages) {
                    message.warning(buildVideoReferenceLimitMessage(node.title || "视频节点", maxImages, retryImages.length));
                    return;
                }
            }

            const retryPreflight = preflightCanvasGeneration({ node, nodes: nodesRef.current, mode: retryMode, prompt, model: generationConfig.model, videoMode: generationConfig.videoMode, inputCount: { text: context?.textCount || 0, image: retryImages.length, video: context?.videoCount || 0, audio: context?.audioCount || 0 } });
            if (!retryPreflight.canGenerate) {
                message.error(retryPreflight.issues.filter((item) => item.severity === "error").map((item) => item.message).join("；"));
                return;
            }
            const retryWarnings = retryPreflight.issues.filter((item) => item.severity === "warning");
            if (retryWarnings.length) message.warning(`制作检查：${retryWarnings.map((item) => item.message).join("；")}`);
            const retryRecordId = nanoid();
            let retryRecordStatus: "running" | "success" | "error" | "cancelled" = "running";
            let retryRecordError: string | undefined;
            const retryRecord = createGenerationRecord(retryRecordId, retryMode, generationConfig.model, prompt, retryPreflight, estimateGenerationCost(retryMode, generationConfig));

            setRunningNodeId(node.id);
            setNodes((prev) => prev.map((item) => (item.id === node.id ? { ...item, metadata: { ...appendGenerationRecord(item.metadata, retryRecord), ...(item.metadata?.shotId ? { shotStage: "generating" as const } : {}), status: NODE_STATUS_LOADING, errorDetails: undefined } } : item)));
            const controller = startGenerationRequest(node.id, sourceNode.id, node.id);
            let createdVideoTaskKey: string | undefined;

            try {
                if (node.type === CanvasNodeType.Text) {
                    if (!context) return;
                    let streamed = "";
                    const answer = await requestImageQuestion(generationConfig, buildNodeResponseMessages({ ...context, prompt }), (text) => {
                        streamed = text;
                        setNodes((prev) => prev.map((item) => (item.id === node.id ? { ...item, type: CanvasNodeType.Text, metadata: { ...item.metadata, content: text, status: NODE_STATUS_LOADING } } : item)));
                    }, { signal: controller.signal });
                    setNodes((prev) => prev.map((item) => (item.id === node.id ? { ...item, type: CanvasNodeType.Text, metadata: { ...item.metadata, content: answer || streamed, prompt, status: NODE_STATUS_SUCCESS } } : item)));
                    retryRecordStatus = "success";
                    return;
                }
                if (node.type === CanvasNodeType.Video) {
                    const video = await storeGeneratedVideo(
                        await requestVideoGeneration(generationConfig, prompt, retryImages, context?.referenceVideos || [], context?.referenceAudios || [], {
                            signal: controller.signal,
                            onTaskCreated: (task) => {
                                createdVideoTaskKey = videoTaskKey(projectId, task);
                                activeVideoTaskKeysRef.current.add(createdVideoTaskKey);
                                setNodes((current) => current.map((item) => (item.id === node.id ? { ...item, metadata: { ...item.metadata, videoTaskId: task.id, videoTaskProvider: task.provider, videoTaskModel: task.model, videoTaskRecord: { nodeId: node.id, recordId: retryRecordId } } } : item)));
                            },
                            onTaskFailed: () => setNodes((current) => current.map((item) => (item.id === node.id ? { ...item, metadata: { ...item.metadata, ...CLEARED_VIDEO_TASK } } : item))),
                        }),
                    );
                    const videoSize = fitNodeSize(video.width || node.width, video.height || node.height, VIDEO_NODE_MAX_WIDTH, VIDEO_NODE_MAX_HEIGHT);
                    setNodes((prev) => prev.map((item) => (item.id === node.id ? { ...item, width: videoSize.width, height: videoSize.height, position: { x: item.position.x + item.width / 2 - videoSize.width / 2, y: item.position.y + item.height / 2 - videoSize.height / 2 }, metadata: { ...item.metadata, ...videoMetadata(video), prompt, model: generationConfig.model, size: generationConfig.size, seconds: generationConfig.videoSeconds, videoMode: generationConfig.videoMode, generateAudio: generationConfig.videoGenerateAudio, watermark: generationConfig.videoWatermark, ...CLEARED_VIDEO_TASK } } : item)));
                    retryRecordStatus = "success";
                    return;
                }
                if (node.type === CanvasNodeType.Audio) {
                    const audio = await storeGeneratedAudio(await requestAudioGeneration(generationConfig, prompt, { signal: controller.signal }), generationConfig.audioFormat);
                    setNodes((prev) => prev.map((item) => (item.id === node.id ? { ...item, metadata: { ...item.metadata, ...audioMetadata(audio), prompt, ...buildAudioGenerationMetadata(generationConfig) } } : item)));
                    retryRecordStatus = "success";
                    return;
                }

                const image = useReferenceImages ? await requestEdit(generationConfig, prompt, retryImages, { signal: controller.signal }).then((items) => items[0]) : await requestGeneration(generationConfig, prompt, { signal: controller.signal }).then((items) => items[0]);
                const uploadedImage = await uploadImage(image.dataUrl);
                const imageConfig = NODE_DEFAULT_SIZE[CanvasNodeType.Image];
                const imageSize = fitNodeSize(uploadedImage.width, uploadedImage.height, imageConfig.width, imageConfig.height);
                const generationMetadata = savedImageMetadata?.generationType
                    ? { generationType: savedImageMetadata.generationType, model: generationConfig.model, size: generationConfig.size, quality: generationConfig.quality, imageResolution: generationConfig.imageResolution, imageBackground: generationConfig.imageBackground, count: savedImageMetadata.count || 1, references: savedImageMetadata.references }
                    : buildImageGenerationMetadata(useReferenceImages ? "edit" : "generation", generationConfig, 1, retryImages);
                setNodes((prev) =>
                    prev.map((item) =>
                        item.id === node.id
                            ? {
                                  ...item,
                                  type: CanvasNodeType.Image,
                                  width: imageSize.width,
                                  height: imageSize.height,
                                  metadata: { ...item.metadata, ...imageMetadata(uploadedImage), prompt, ...generationMetadata },
                              }
                            : item,
                    ),
                );
                retryRecordStatus = "success";
            } catch (error) {
                if (isGenerationCanceled(error)) {
                    retryRecordStatus = "cancelled";
                    return;
                }
                const errorDetails = error instanceof Error ? error.message : "生成失败";
                retryRecordStatus = "error";
                retryRecordError = errorDetails;
                message.error(errorDetails);
                setNodes((prev) => prev.map((item) => (item.id === node.id ? { ...item, metadata: { ...item.metadata, status: NODE_STATUS_ERROR, errorDetails } } : item)));
            } finally {
                if (createdVideoTaskKey) activeVideoTaskKeysRef.current.delete(createdVideoTaskKey);
                finishGenerationRequest(node.id, controller);
                setRunningNodeId(null);
                const status = controller.signal.aborted ? "cancelled" : retryRecordStatus;
                setNodes((prev) =>
                    prev.map((item) =>
                        item.id === node.id
                            ? {
                                  ...item,
                                  metadata: {
                                      ...finishGenerationRecord(item.metadata, retryRecordId, { status, error: status === "error" ? retryRecordError : undefined }),
                                      ...(item.metadata?.shotId ? { shotStage: status === "success" && retryMode === "video" ? "completed" : "ready" } : {}),
                                  },
                              }
                            : item,
                    ),
                );
            }
        },
        [effectiveConfig, finishGenerationRequest, message, openConfigDialog, projectId, startGenerationRequest],
    );

    const generateImageFromTextNode = useCallback(
        (node: CanvasNodeData) => {
            const prompt = (node.metadata?.content || node.metadata?.prompt || "").trim();
            if (!prompt) {
                message.warning("文本节点为空，无法生图");
                return;
            }
            const sourceNode = nodesRef.current.find((item) => item.id === node.id);
            if (!sourceNode) return;
            const nodeSize = getNodeSpec(CanvasNodeType.Config);
            const configNode = createCanvasNode(
                CanvasNodeType.Config,
                {
                    x: sourceNode.position.x + sourceNode.width + 96 + nodeSize.width / 2,
                    y: sourceNode.position.y + sourceNode.height / 2,
                },
                {
                    prompt: "",
                    model: effectiveConfig.imageModel || effectiveConfig.model,
                    imageModel: effectiveConfig.imageModel || effectiveConfig.model,
                    size: effectiveConfig.size,
                    count: getGenerationCount(effectiveConfig.canvasImageCount || effectiveConfig.count),
                },
            );
            const connection = { id: nanoid(), fromNodeId: sourceNode.id, toNodeId: configNode.id };
            const nextNodes = nodesRef.current.map((item) => (item.id === sourceNode.id ? { ...item, metadata: { ...item.metadata, content: prompt, prompt, status: NODE_STATUS_SUCCESS } } : item)).concat(configNode);
            const nextConnections = [...connectionsRef.current, connection];
            nodesRef.current = nextNodes;
            connectionsRef.current = nextConnections;
            setNodes(nextNodes);
            setConnections(nextConnections);
            setSelectedNodeIds(new Set([configNode.id]));
            setSelectedConnectionId(null);
            setDialogNodeId(configNode.id);
        },
        [effectiveConfig.canvasImageCount, effectiveConfig.count, effectiveConfig.imageModel, effectiveConfig.model, effectiveConfig.size, message],
    );

    const insertAssistantImage = useCallback(
        async (image: CanvasAssistantImage) => {
            const storedImage = image.storageKey ? { url: image.dataUrl, storageKey: image.storageKey, width: 1, height: 1, bytes: 0, mimeType: "image/png" } : await uploadImage(image.dataUrl);
            const meta = storedImage.width === 1 && storedImage.height === 1 ? await readImageMeta(storedImage.url) : storedImage;
            const config = fitNodeSize(meta.width, meta.height);
            const center = screenToCanvas((containerRef.current?.getBoundingClientRect().left || 0) + size.width / 2, (containerRef.current?.getBoundingClientRect().top || 0) + size.height / 2);
            const id = `image-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
            const node: CanvasNodeData = {
                id,
                type: CanvasNodeType.Image,
                title: image.prompt.slice(0, 32) || "Generated Image",
                position: { x: center.x - config.width / 2, y: center.y - config.height / 2 },
                width: config.width,
                height: config.height,
                metadata: { ...imageMetadata({ ...storedImage, width: meta.width, height: meta.height }), prompt: image.prompt },
            };

            setNodes((prev) => [...prev, node]);
            setSelectedNodeIds(new Set([id]));
            setSelectedConnectionId(null);
            setDialogNodeId(id);
        },
        [screenToCanvas, size.height, size.width],
    );

    const insertAssistantText = useCallback(
        (text: string) => {
            const center = screenToCanvas((containerRef.current?.getBoundingClientRect().left || 0) + size.width / 2, (containerRef.current?.getBoundingClientRect().top || 0) + size.height / 2);
            const node = {
                ...createCanvasNode(CanvasNodeType.Text, center, { content: text, status: NODE_STATUS_SUCCESS }),
                title: text.slice(0, 32) || "Assistant Text",
            };

            setNodes((prev) => [...prev, node]);
            setSelectedNodeIds(new Set([node.id]));
            setSelectedConnectionId(null);
        },
        [screenToCanvas, size.height, size.width],
    );

    const handleAssetInsert = useCallback(
        (payload: InsertAssetPayload) => {
            if (payload.kind === "text") {
                insertAssistantText(payload.content);
            } else if (payload.kind === "video") {
                const spec = NODE_DEFAULT_SIZE[CanvasNodeType.Video];
                const center = screenToCanvas((containerRef.current?.getBoundingClientRect().left || 0) + size.width / 2, (containerRef.current?.getBoundingClientRect().top || 0) + size.height / 2);
                const id = `video-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
                const nextSize = fitNodeSize(payload.width || spec.width, payload.height || spec.height, VIDEO_NODE_MAX_WIDTH, VIDEO_NODE_MAX_HEIGHT);
                setNodes((prev) => [...prev, { id, type: CanvasNodeType.Video, title: payload.title, position: { x: center.x - nextSize.width / 2, y: center.y - nextSize.height / 2 }, width: nextSize.width, height: nextSize.height, metadata: { content: payload.url, storageKey: payload.storageKey, status: NODE_STATUS_SUCCESS, naturalWidth: payload.width, naturalHeight: payload.height } }]);
                setSelectedNodeIds(new Set([id]));
            } else {
                insertAssistantImage({ id: `asset-${Date.now()}`, prompt: payload.title, dataUrl: payload.dataUrl, storageKey: payload.storageKey });
            }
            setAssetPickerOpen(false);
        },
        [insertAssistantImage, insertAssistantText, screenToCanvas, size.height, size.width],
    );

    const assistantOpen = assistantMounted && !assistantCollapsed;
    const openAgent = (mode: CanvasAgentMode = agentMode) => {
        if (agentCloseTimerRef.current) {
            clearTimeout(agentCloseTimerRef.current);
            agentCloseTimerRef.current = null;
        }
        setAgentMode(mode);
        setAssistantMounted(true);
        setAssistantClosing(false);
        setAssistantCollapsed(false);
    };
    const closeAgent = () => {
        if (!assistantMounted || assistantClosing) return;
        setAssistantCollapsed(true);
        setAssistantClosing(true);
        agentCloseTimerRef.current = setTimeout(() => {
            agentCloseTimerRef.current = null;
            setAssistantMounted(false);
            setAssistantClosing(false);
        }, CANVAS_AGENT_PANEL_MOTION_MS);
    };

    if (!projectLoaded) return <CanvasRefreshShell />;

    return (
        <main className="flex h-full min-h-0 overflow-hidden" style={{ background: theme.canvas.background, color: theme.node.text }}>
            <section className="relative min-w-0 flex-1 overflow-hidden">
                <CanvasTopBar
                    title={currentProject?.title || "未命名画布"}
                    titleDraft={titleDraft}
                    isTitleEditing={titleEditing}
                    onTitleDraftChange={setTitleDraft}
                    onStartTitleEditing={startTitleEditing}
                    onFinishTitleEditing={finishTitleEditing}
                    onCancelTitleEditing={() => setTitleEditing(false)}
                    canUndo={historyState.canUndo}
                    canRedo={historyState.canRedo}
                    onHome={() => router.push("/")}
                    onProjects={() => router.push("/canvas")}
                    onCreateProject={createAndOpenProject}
                    onDeleteProject={deleteCurrentProject}
                    onImportImage={() => handleUploadRequest()}
                    onUndo={undoCanvas}
                    onRedo={redoCanvas}
                    productionOpen={productionOpen}
                    onToggleProduction={() => setProductionOpen((value) => !value)}
                    nodeListOpen={nodeListOpen}
                    onToggleNodeList={() => {
                        if (nodeListOpen) setHoveredNodeId(null);
                        setNodeListOpen(!nodeListOpen);
                    }}
                    agentOpen={assistantOpen}
                    onToggleAgent={() => (assistantOpen ? closeAgent() : openAgent())}
                />

                <InfiniteCanvas
                    containerRef={containerRef}
                    viewport={viewport}
                    tool={canvasTool}
                    backgroundMode={backgroundMode}
                    onViewportChange={(next) => {
                        setViewport(next);
                        setContextMenu(null);
                    }}
                    onCanvasMouseDown={handleCanvasMouseDown}
                    onCanvasDeselect={deselectCanvas}
                    onCanvasDoubleClick={handleCanvasDoubleClick}
                    onContextMenu={preventCanvasContextMenu}
                    onDrop={handleDrop}
                >
                    {visualGroups.map((group) => (
                        <CanvasGroupFrame
                            key={group.id}
                            group={group}
                            scale={viewport.k}
                            selected={Array.from(group.memberIds).every((id) => selectedNodeIds.has(id))}
                            onSelect={() => selectVisualGroup(group.memberIds)}
                            onDragStart={(event) => {
                                if (event.button !== 0) return;
                                selectVisualGroup(group.memberIds);
                                startNodeDrag(event, group.memberIds);
                            }}
                            onUngroup={() => changeVisualGroup(group.memberIds)}
                        />
                    ))}
                    <svg className="absolute left-0 top-0 h-[10000px] w-[10000px] overflow-visible" style={{ pointerEvents: "none", transform: "translateZ(0)", zIndex: 0 }}>
                        {connections
                            .filter((connection) => {
                                const from = nodeById.get(connection.fromNodeId);
                                const to = nodeById.get(connection.toNodeId);
                                return Boolean(from && to && !isHiddenBatchConnectionEndpoint(from, nodes) && !isHiddenBatchConnectionEndpoint(to, nodes) && connectionMayEnterViewport(from, to, viewport, size));
                            })
                            .map((connection) => {
                                const from = nodeById.get(connection.fromNodeId);
                                const to = nodeById.get(connection.toNodeId);
                                if (!from || !to) return null;

                                return (
                                    <ConnectionPath
                                        key={connection.id}
                                        connection={connection}
                                        from={from}
                                        to={to}
                                        active={selectedConnectionId === connection.id || relatedHighlight.connectionIds.has(connection.id)}
                                        onSelect={() => {
                                            setSelectedConnectionId(connection.id);
                                            setSelectedNodeIds(new Set());
                                            setContextMenu(null);
                                        }}
                                        onContextMenu={(event) => {
                                            setSelectedConnectionId(connection.id);
                                            setSelectedNodeIds(new Set());
                                            setContextMenu({ type: "connection", x: event.clientX, y: event.clientY, connectionId: connection.id });
                                        }}
                                    />
                                );
                            })}
                        {connectingParams ? <ActiveConnectionPath node={nodeById.get(connectingParams.nodeId)} handle={connectingParams} mouseWorld={mouseWorld} target={connectionTargetNodeId ? nodeById.get(connectionTargetNodeId) : undefined} /> : null}
                    </svg>

                    {visibleNodes.map((node) => (
                        <CanvasNode
                            key={node.id}
                            data={node}
                            scale={viewport.k}
                            isSelected={selectedNodeIds.has(node.id)}
                            isRelated={relatedHighlight.nodeIds.has(node.id)}
                            isFocusRelated={activeNodeId === node.id}
                            isConnectionTarget={connectionTargetNodeId === node.id}
                            isConnecting={Boolean(connectingParams)}
                            editRequestNonce={editingNodeId === node.id ? editRequestNonce : 0}
                            showPanel={node.type !== CanvasNodeType.DirectorDesk && dialogNodeId === node.id && !selectionBox}
                            batchCount={batchChildCountById.get(node.id) || 0}
                            batchExpanded={Boolean(node.metadata?.imageBatchExpanded)}
                            batchClosing={Boolean(node.metadata?.batchRootId && collapsingBatchIds.has(node.metadata.batchRootId))}
                            batchOpening={openingBatchIds.has(node.id)}
                            batchRecovering={collapsingBatchIds.has(node.id)}
                            batchMotion={batchMotionById.get(node.id)}
                            showImageInfo={showImageInfo}
                            resourceLabel={resourceReferenceByNodeId.get(node.id)}
                            mentionReferences={mentionReferencesByNodeId.get(node.id) || []}
                            videoReferenceStats={videoReferenceStatsByNodeId.get(node.id)}
                            renderPanel={(panelNode) =>
                                panelNode.type === CanvasNodeType.Config ? (
                                    <CanvasConfigComposer
                                        value={panelNode.metadata?.composerContent ?? panelNode.metadata?.prompt ?? ""}
                                        inputs={configInputsById.get(panelNode.id) || []}
                                        onChange={(composerContent) => handleConfigNodeChange(panelNode.id, { composerContent })}
                                        onClose={() => setDialogNodeId(null)}
                                    />
                                ) : (
                                    <CanvasNodePromptPanel
                                        node={panelNode}
                                        isRunning={runningNodeId === panelNode.id || (panelNode.type === CanvasNodeType.Video && panelNode.metadata?.status === NODE_STATUS_LOADING && Boolean(panelNode.metadata.videoTaskId))}
                                        mentionReferences={mentionReferencesByNodeId.get(panelNode.id) || []}
                                        references={nodeReferencesByNodeId.get(panelNode.id) || []}
                                        availableReferences={availableReferencesByNodeId.get(panelNode.id) || []}
                                        onRemoveReference={(sourceNodeId) => removeNodeReference(panelNode.id, sourceNodeId)}
                                        onAddReference={(sourceNodeId) => addNodeReference(panelNode.id, sourceNodeId)}
                                        onPromptChange={handleNodePromptChange}
                                        onConfigChange={handleConfigNodeChange}
                                        onGenerate={handleGenerateNode}
                                        onStop={confirmStopGeneration}
                                        onImageSettingsOpenChange={(open) => {
                                            setNodeImageSettingsOpen(open);
                                            if (open) setToolbarNodeId(null);
                                        }}
                                    />
                                )
                            }
                            renderNodeContent={(contentNode) => (
                                <CanvasConfigNodePanel
                                    node={contentNode}
                                    isRunning={runningNodeId === contentNode.id}
                                    inputSummary={getInputSummary(configInputsById.get(contentNode.id) || [])}
                                    onConfigChange={handleConfigNodeChange}
                                    onComposerToggle={() => setDialogNodeId((current) => (current === contentNode.id ? null : contentNode.id))}
                                    onStop={confirmStopGeneration}
                                    onGenerate={(nodeId) => {
                                        const target = nodesRef.current.find((item) => item.id === nodeId);
                                        void handleGenerateNode(nodeId, target?.metadata?.generationMode || "image", target?.metadata?.composerContent ?? target?.metadata?.prompt ?? "");
                                    }}
                                />
                            )}
                            onMouseDown={handleNodeMouseDown}
                            onHoverStart={(nodeId) => {
                                if (nodeDraggingRef.current) return;
                                setHoveredNodeId(nodeId);
                                keepNodeToolbar(nodeId);
                            }}
                            onHoverEnd={(nodeId) => {
                                setHoveredNodeId((current) => (current === nodeId ? null : current));
                                hideNodeToolbar();
                            }}
                            onConnectStart={handleConnectStart}
                            onResize={handleNodeResize}
                            onResizeStateChange={handleNodeResizeStateChange}
                            onContentChange={handleNodeContentChange}
                            onToggleMarkdownPreview={toggleNodeMarkdownPreview}
                            onTitleChange={handleNodeTitleChange}
                            onToggleBatch={toggleBatchExpanded}
                            onSetBatchPrimary={setBatchPrimary}
                            onRetry={(node) => void handleRetryNode(node)}
                            onGenerateImage={generateImageFromTextNode}
                            onViewImage={(node) => setPreviewNodeId(node.id)}
                            onOpenDirectorDesk={setDirectorDeskNodeId}
                            onContextMenu={(event, id) => {
                                event.preventDefault();
                                event.stopPropagation();
                                setContextMenu({ type: "node", x: event.clientX, y: event.clientY, nodeId: id });
                            }}
                        />
                    ))}

                    {multiSelectionBounds && !selectionBox ? (
                        <div
                            className="pointer-events-none absolute rounded-xl border border-dashed"
                            style={{
                                left: multiSelectionBounds.left - 10,
                                top: multiSelectionBounds.top - 10,
                                width: multiSelectionBounds.right - multiSelectionBounds.left + 20,
                                height: multiSelectionBounds.bottom - multiSelectionBounds.top + 20,
                                borderColor: theme.node.accent,
                            }}
                        />
                    ) : null}
                    {selectionBox ? (
                        <div
                            className="pointer-events-none absolute z-[100] border"
                            style={{
                                left: Math.min(selectionBox.startWorldX, selectionBox.currentWorldX),
                                top: Math.min(selectionBox.startWorldY, selectionBox.currentWorldY),
                                width: Math.abs(selectionBox.currentWorldX - selectionBox.startWorldX),
                                height: Math.abs(selectionBox.currentWorldY - selectionBox.startWorldY),
                                borderColor: theme.canvas.selectionStroke,
                                background: theme.canvas.selectionFill,
                            }}
                        />
                    ) : null}
                    {pendingConnectionCreate ? <ConnectionCreateMenu pending={pendingConnectionCreate} scale={viewport.k} onCreate={(type) => createConnectedNode(type, pendingConnectionCreate)} onClose={cancelPendingConnectionCreate} /> : null}
                    {newNodeMenu ? (
                        <ConnectionCreateMenu
                            pending={newNodeMenu}
                            scale={viewport.k}
                            title="新建节点"
                            onCreate={(type) => {
                                createNode(type, newNodeMenu.position);
                                setNewNodeMenu(null);
                            }}
                            onClose={() => setNewNodeMenu(null)}
                        />
                    ) : null}
                </InfiniteCanvas>

                {nodeListOpen ? (
                    <CanvasNodeListPanel
                        nodes={nodes}
                        selectedNodeIds={selectedNodeIds}
                        onClose={() => {
                            setNodeListOpen(false);
                            setHoveredNodeId(null);
                        }}
                        onFocusNode={(nodeId) => {
                            setSelectedNodeIds(new Set([nodeId]));
                            setSelectedConnectionId(null);
                            setContextMenu(null);
                            setNewNodeMenu(null);
                            requestAnimationFrame(() => focusNodeRef.current(nodeId));
                        }}
                        onPreviewNode={(nodeId) => setPreviewNodeId(nodeId)}
                        onHoverNode={(nodeId) => setHoveredNodeId(nodeId)}
                    />
                ) : null}

                <CanvasNodeHoverToolbar
                    node={isNodeDragging || nodeImageSettingsOpen || resizingNodeId ? null : toolbarNode}
                    viewport={viewport}
                    onKeep={keepNodeToolbar}
                    onLeave={hideNodeToolbar}
                    onInfo={(node) => setInfoNodeId(node.id)}
                    onEditText={openTextEditor}
                    onDecreaseFont={(node) => handleFontSizeChange(node.id, Math.max(10, (node.metadata?.fontSize || 14) - 2))}
                    onIncreaseFont={(node) => handleFontSizeChange(node.id, Math.min(32, (node.metadata?.fontSize || 14) + 2))}
                    onToggleDialog={(node) => setDialogNodeId((current) => (current === node.id ? null : node.id))}
                    onGenerateImage={generateImageFromTextNode}
                    onUpload={(node) => handleUploadRequest(node.id)}
                    onDownload={downloadNodeImage}
                    onSaveAsset={(node) => void saveNodeAsset(node)}
                    onMaskEdit={(node) => setMaskEditNodeId(node.id)}
                    onCrop={(node) => setCropNodeId(node.id)}
                    onSplit={(node) => setSplitNodeId(node.id)}
                    onUpscale={(node) => setUpscaleNodeId(node.id)}
                    onSuperResolve={(node) => setSuperResolveNodeId(node.id)}
                    onAngle={(node) => setAngleNodeId(node.id)}
                    onViewImage={(node) => setPreviewNodeId(node.id)}
                    onReversePrompt={createImageReversePromptNodes}
                    onRetry={(node) => void handleRetryNode(node)}
                    onToggleFreeResize={(node) => toggleNodeFreeResize(node.id)}
                    onDelete={(node) => deleteNodes(new Set([node.id]))}
                />

                <CanvasToolbar
                    selectedCount={selectedNodeIds.size}
                    canvasTool={canvasTool}
                    canUndo={historyState.canUndo}
                    canRedo={historyState.canRedo}
                    backgroundMode={backgroundMode}
                    showImageInfo={showImageInfo}
                    onAddImage={() => createNode(CanvasNodeType.Image)}
                    onAddVideo={() => createNode(CanvasNodeType.Video)}
                    onAddAudio={() => createNode(CanvasNodeType.Audio)}
                    onAddText={() => createNode(CanvasNodeType.Text)}
                    onAddConfig={() => createNode(CanvasNodeType.Config)}
                    onAddDirectorDesk={() => createNode(CanvasNodeType.DirectorDesk)}
                    onUndo={undoCanvas}
                    onRedo={redoCanvas}
                    onUpload={() => handleUploadRequest()}
                    onExportSelected={() => void exportSelectedNodes()}
                    onFocusSelected={focusSelectedNodes}
                    onGroupSelected={groupableSelection ? () => changeVisualGroup(groupableSelection, nanoid()) : undefined}
                    onUngroupSelected={selectedGroup ? () => changeVisualGroup(selectedGroup.memberIds) : undefined}
                    onDelete={() => deleteNodes(new Set(selectedNodeIds))}
                    onClear={() => setClearConfirmOpen(true)}
                    onCanvasToolChange={setCanvasTool}
                    onBackgroundModeChange={setBackgroundMode}
                    onShowImageInfoChange={setShowImageInfo}
                    onOpenMyAssets={() => {
                        setAssetPickerOpen(true);
                    }}
                />

                <CanvasProductionPanel
                    open={productionOpen}
                    nodes={nodes}
                    selectedNodeIds={selectedNodeIds}
                    onClose={() => setProductionOpen(false)}
                    onUpdateMetadata={updateProductionMetadata}
                    onAssignShot={assignNodesToShot}
                    onRemoveFromShot={removeNodesFromShot}
                    onSelectNodeIds={setSelectedNodeIds}
                    onPreflight={runProductionPreflight}
                />

                {isMiniMapOpen ? <Minimap nodes={nodes} viewport={viewport} viewportSize={size} onViewportChange={setViewport} /> : null}

                <CanvasZoomControls scale={viewport.k} onScaleChange={setZoomScale} onReset={resetViewport} isMiniMapOpen={isMiniMapOpen} onToggleMiniMap={() => setIsMiniMapOpen((value) => !value)} />

                {contextMenu ? (
                    <CanvasNodeContextMenu
                        menu={contextMenu}
                        canCaptureVideoFrame={contextMenuNode?.type === CanvasNodeType.Video && Boolean(contextMenuNode.metadata?.content)}
                        onCaptureVideoFrame={(position) => {
                            if (contextMenu.type !== "node") return;
                            void captureVideoNodeFrame(contextMenu.nodeId, position);
                        }}
                        onClose={() => setContextMenu(null)}
                        onDuplicate={() => {
                            if (contextMenu.type !== "node") return;
                            duplicateNode(contextMenu.nodeId);
                            setContextMenu(null);
                        }}
                        onDelete={() => {
                            if (contextMenu.type === "node") {
                                deleteNodes(new Set([contextMenu.nodeId]));
                            } else {
                                deleteConnection(contextMenu.connectionId);
                            }
                            setContextMenu(null);
                        }}
                    />
                ) : null}

                <input ref={imageInputRef} type="file" multiple accept="image/*,video/*,audio/mpeg,audio/wav,audio/x-wav,.mp3,.wav" className="hidden" onChange={handleImageInputChange} />

                <CanvasNodeInfoModal node={infoNode} open={Boolean(infoNode)} onClose={() => setInfoNodeId(null)} />

                {cropNode?.metadata?.content ? <CanvasNodeCropDialog dataUrl={cropNode.metadata.content} open={Boolean(cropNode)} onClose={() => setCropNodeId(null)} onConfirm={(crop) => void cropImageNode(cropNode!, crop)} /> : null}

                {maskEditNode?.metadata?.content ? <CanvasNodeMaskEditDialog dataUrl={maskEditNode.metadata.content} open={Boolean(maskEditNode)} onClose={() => setMaskEditNodeId(null)} onConfirm={(payload) => maskEditImageNode(maskEditNode!, payload)} /> : null}

                {splitNode?.metadata?.content ? <CanvasNodeSplitDialog dataUrl={splitNode.metadata.content} open={Boolean(splitNode)} onClose={() => setSplitNodeId(null)} onConfirm={(params) => void splitImageNode(splitNode!, params)} /> : null}

                {upscaleNode?.metadata?.content ? <CanvasNodeUpscaleDialog dataUrl={upscaleNode.metadata.content} open={Boolean(upscaleNode)} onClose={() => setUpscaleNodeId(null)} onConfirm={(params) => void upscaleImageNode(upscaleNode!, params)} /> : null}

                <Modal title="AI 超分" open={Boolean(superResolveNode?.metadata?.content)} centered footer={null} onCancel={() => setSuperResolveNodeId(null)}>
                    <div className="py-8 text-center text-base font-medium">暂未实现</div>
                </Modal>

                {angleNode?.metadata?.content ? <CanvasNodeAngleDialog dataUrl={angleNode.metadata.content} open={Boolean(angleNode)} onClose={() => setAngleNodeId(null)} onConfirm={(params) => void generateAngleNode(angleNode!, params)} /> : null}

                {previewNode?.metadata?.content ? (
                    <CanvasMediaPreview key={previewNode.id} node={previewNode} source={previewNode.metadata.content} onClose={() => setPreviewNodeId(null)} onMarkPanorama={markPanoramaScene} onCapture={capturePanoramaNodeFrame} />
                ) : null}

                {directorDeskOpen ? (
                    <Modal title="3D 导演台" open centered width={1160} footer={null} mask={{ closable: false }} onCancel={() => setDirectorDeskNodeId(null)}>
                        <CanvasDirectorDesk key={directorDeskNode.id} node={directorDeskNode} backgroundImages={directorBackgroundImages} onSceneChange={handleDirectorSceneChange} onBackgroundChange={handleDirectorBackgroundChange} onCapture={captureDirectorNodeFrames} onRecord={saveDirectorRecording} />
                    </Modal>
                ) : null}

                <Modal
                    title="清空画布？"
                    open={clearConfirmOpen}
                    centered
                    onCancel={() => setClearConfirmOpen(false)}
                    footer={
                        <>
                            <Button onClick={() => setClearConfirmOpen(false)}>取消</Button>
                            <Button danger type="primary" onClick={clearCanvas}>
                                清空
                            </Button>
                        </>
                    }
                >
                    <p className="text-sm opacity-60">这会删除当前画布上的所有节点和连线。</p>
                </Modal>

                <AssetPickerModal open={assetPickerOpen} onInsert={handleAssetInsert} onClose={() => setAssetPickerOpen(false)} />
            </section>
            {assistantMounted ? (
                <CanvasAssistantPanel
                    nodes={nodes}
                    selectedNodeIds={selectedNodeIds}
                    snapshot={agentSnapshot}
                    sessions={chatSessions}
                    activeSessionId={activeChatId}
                    onSelectNodeIds={setSelectedNodeIds}
                    onSessionsChange={setChatSessions}
                    onActiveSessionChange={setActiveChatId}
                    onApplyOps={applyAgentOps}
                    canUndoOps={Boolean(agentUndoSnapshot)}
                    onUndoOps={undoAgentOps}
                    onPasteImage={pasteAssistantImage}
                    agentMode={agentMode}
                    onAgentModeChange={setAgentMode}
                    closing={assistantClosing}
                    onCollapse={closeAgent}
                />
            ) : null}
        </main>
    );
}

function CanvasTopBar({
    title,
    titleDraft,
    isTitleEditing,
    onTitleDraftChange,
    onStartTitleEditing,
    onFinishTitleEditing,
    onCancelTitleEditing,
    canUndo,
    canRedo,
    onHome,
    onProjects,
    onCreateProject,
    onDeleteProject,
    onImportImage,
    onUndo,
    onRedo,
    productionOpen,
    onToggleProduction,
    nodeListOpen,
    onToggleNodeList,
    agentOpen,
    onToggleAgent,
}: {
    title: string;
    titleDraft: string;
    isTitleEditing: boolean;
    onTitleDraftChange: (value: string) => void;
    onStartTitleEditing: () => void;
    onFinishTitleEditing: () => void;
    onCancelTitleEditing: () => void;
    canUndo: boolean;
    canRedo: boolean;
    onHome: () => void;
    onProjects: () => void;
    onCreateProject: () => void;
    onDeleteProject: () => void;
    onImportImage: () => void;
    onUndo: () => void;
    onRedo: () => void;
    productionOpen: boolean;
    onToggleProduction: () => void;
    nodeListOpen: boolean;
    onToggleNodeList: () => void;
    agentOpen: boolean;
    onToggleAgent: () => void;
}) {
    const colorTheme = useThemeStore((state) => state.theme);
    const theme = canvasThemes[colorTheme];
    const titleRef = useRef<HTMLDivElement>(null);
    const [shortcutsOpen, setShortcutsOpen] = useState(false);

    useEffect(() => {
        if (!isTitleEditing) return;
        const close = (event: PointerEvent) => {
            if (!titleRef.current?.contains(event.target as Node)) onFinishTitleEditing();
        };
        document.addEventListener("pointerdown", close, true);
        return () => document.removeEventListener("pointerdown", close, true);
    }, [isTitleEditing, onFinishTitleEditing]);

    return (
        <>
            <div data-canvas-occlusion="top" className="pointer-events-none absolute left-0 right-0 top-0 z-50 flex h-16 items-center justify-between px-4">
                <div className="pointer-events-auto flex min-w-0 items-center gap-3">
                    <Dropdown
                        trigger={["click"]}
                        menu={{
                            items: [
                                { key: "home", icon: <Home className="size-4" />, label: "主页", onClick: onHome },
                                { key: "projects", icon: <Images className="size-4" />, label: "我的画布", onClick: onProjects },
                                { type: "divider" },
                                { key: "new", icon: <Plus className="size-4" />, label: "新建画布", onClick: onCreateProject },
                                { key: "delete", danger: true, icon: <Trash2 className="size-4" />, label: "删除当前画布", onClick: onDeleteProject },
                                { type: "divider" },
                                { key: "import", icon: <Upload className="size-4" />, label: "导入素材", onClick: onImportImage },
                                { type: "divider" },
                                { key: "undo", disabled: !canUndo, icon: <Undo2 className="size-4" />, label: <MenuLabel text="撤销" shortcut="⌘ Z" />, onClick: onUndo },
                                { key: "redo", disabled: !canRedo, icon: <Redo2 className="size-4" />, label: <MenuLabel text="重做" shortcut="⌘ ⇧ Z / ⌘ Y" />, onClick: onRedo },
                            ],
                        }}
                    >
                        <button type="button" className="grid size-9 place-items-center rounded-full transition hover:bg-black/5 dark:hover:bg-white/10" style={{ color: theme.node.text }} aria-label="打开画布菜单">
                            <Menu className="size-5" />
                        </button>
                    </Dropdown>

                    <div ref={titleRef} className="flex min-w-0 items-center gap-2">
                        {isTitleEditing ? (
                            <input
                                autoFocus
                                value={titleDraft}
                                onChange={(event) => onTitleDraftChange(event.target.value)}
                                onBlur={onFinishTitleEditing}
                                onKeyDown={(event) => {
                                    if (isComposingKeyboardEvent(event)) return;
                                    if (event.key === "Enter") onFinishTitleEditing();
                                    if (event.key === "Escape") onCancelTitleEditing();
                                }}
                                className="max-w-[280px] bg-transparent p-0 text-left text-lg font-semibold tracking-normal outline-none"
                                style={{ color: theme.node.text }}
                            />
                        ) : (
                            <button
                                type="button"
                                className="max-w-[280px] truncate border-b border-dashed border-transparent text-left text-lg font-semibold tracking-normal transition hover:border-current"
                                onDoubleClick={onStartTitleEditing}
                                title="双击修改画布名称"
                            >
                                {title}
                            </button>
                        )}
                    </div>
                </div>

                <div className="pointer-events-auto flex items-center gap-1.5">
                    <UserStatusActions
                        variant="canvas"
                        onOpenShortcuts={() => setShortcutsOpen(true)}
                    />
                    <span className="h-6 w-px" style={{ background: theme.toolbar.border }} />
                    <Button
                        type="text"
                        className="!h-10 !rounded-xl !px-3 !font-medium"
                        style={{ background: nodeListOpen ? theme.toolbar.activeBg : theme.toolbar.panel, color: nodeListOpen ? theme.toolbar.activeText : theme.node.text, boxShadow: "0 10px 30px rgba(28,25,23,.10)" }}
                        icon={<PanelLeft className="size-4" />}
                        onClick={onToggleNodeList}
                    >
                        元素
                    </Button>
                    <Button
                        type="text"
                        className="!h-10 !rounded-xl !px-3 !font-medium"
                        style={{ background: productionOpen ? theme.toolbar.activeBg : theme.toolbar.panel, color: productionOpen ? theme.toolbar.activeText : theme.node.text, boxShadow: "0 10px 30px rgba(28,25,23,.10)" }}
                        icon={<Clapperboard className="size-4" />}
                        onClick={onToggleProduction}
                    >
                        制作
                    </Button>
                    <Button
                        type="text"
                        className="!h-10 !rounded-xl !px-3 !font-medium"
                        style={{ background: agentOpen ? theme.toolbar.activeBg : theme.toolbar.panel, color: theme.node.text, boxShadow: "0 10px 30px rgba(28,25,23,.10)" }}
                        icon={<Bot className="size-4" />}
                        onClick={onToggleAgent}
                    >
                        Agent
                    </Button>
                </div>
            </div>
            <Modal title="快捷键" open={shortcutsOpen} onCancel={() => setShortcutsOpen(false)} footer={null} centered>
                <div className="space-y-2 border-t pt-4 text-sm" style={{ borderColor: theme.node.stroke }}>
                    <Shortcut keys={["拖动画布"]} value="平移视图" />
                    <Shortcut keys={["滚轮"]} value="缩放画布" />
                    <Shortcut keys={["缩放滑杆"]} value="精确调整缩放" />
                    <Shortcut keys={["Ctrl / Cmd", "拖动"]} value="框选多个节点" />
                    <Shortcut keys={["Shift / Ctrl / Cmd", "点击"]} value="追加选择节点" />
                    <Shortcut keys={["Ctrl / Cmd", "A"]} value="全选节点" />
                    <Shortcut keys={["Ctrl / Cmd", "C / V"]} value="复制 / 粘贴节点，或粘贴剪切板文本/图片" />
                    <Shortcut keys={["Ctrl / Cmd", "Z"]} value="撤销" />
                    <Shortcut keys={["Ctrl / Cmd", "Shift", "Z"]} value="重做" />
                    <Shortcut keys={["Ctrl / Cmd", "Y"]} value="重做" />
                    <Shortcut keys={["Delete / Backspace"]} value="删除选中" />
                    <Shortcut keys={["Esc"]} value="取消选择并关闭浮层" />
                    <Shortcut keys={["拖入图片/视频/音频"]} value="上传到画布" />
                </div>
            </Modal>
        </>
    );
}

function MenuLabel({ text, shortcut }: { text: string; shortcut: string }) {
    return (
        <span className="flex min-w-36 items-center justify-between gap-8">
            <span>{text}</span>
            <span className="text-xs opacity-45">{shortcut}</span>
        </span>
    );
}

function Shortcut({ keys, value }: { keys: string[]; value: string }) {
    return (
        <div className="grid grid-cols-[minmax(0,1fr)_120px] items-center gap-6 rounded-lg px-1 py-1.5">
            <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                {keys.map((key, index) => (
                    <span key={`${key}-${index}`} className="flex items-center gap-1.5">
                        {index ? <span className="text-xs opacity-35">+</span> : null}
                        <kbd
                            className="min-w-9 rounded-md border px-2.5 py-1.5 text-center text-xs font-medium leading-none shadow-[inset_0_-1px_0_rgba(0,0,0,.08),0_1px_2px_rgba(0,0,0,.06)]"
                            style={{ borderColor: "rgba(120,113,108,.28)", background: "linear-gradient(#fff, rgba(245,245,244,.92))", color: "rgb(68,64,60)" }}
                        >
                            {key}
                        </kbd>
                    </span>
                ))}
            </span>
            <span className="text-right text-sm opacity-55">{value}</span>
        </div>
    );
}

function imageExtension(dataUrl: string) {
    return dataUrl.match(/^data:image[/]([^;]+)/)?.[1] || dataUrl.match(/image[/]([^;]+)/)?.[1] || "png";
}

function audioExtension(mimeType?: string) {
    if (mimeType?.includes("wav")) return "wav";
    if (mimeType?.includes("opus")) return "opus";
    if (mimeType?.includes("aac")) return "aac";
    if (mimeType?.includes("flac")) return "flac";
    if (mimeType?.includes("pcm")) return "pcm";
    return "mp3";
}

function imageMetadata(image: UploadedImage): CanvasNodeMetadata {
    return { content: image.url, storageKey: image.storageKey, status: "success", naturalWidth: image.width, naturalHeight: image.height, bytes: image.bytes, mimeType: image.mimeType };
}

function videoMetadata(video: UploadedFile): CanvasNodeMetadata {
    return { content: video.url, storageKey: video.storageKey, status: "success", naturalWidth: video.width, naturalHeight: video.height, bytes: video.bytes, mimeType: video.mimeType || "video/mp4", durationMs: video.durationMs, directorRecording: undefined };
}

function directorOutputShot(node: CanvasNodeData): Pick<CanvasNodeMetadata, "shotId" | "shotTitle" | "shotStage"> {
    const metadata = node.metadata;
    return metadata?.shotId ? { shotId: metadata.shotId, shotTitle: metadata.shotTitle, shotStage: "ready" } : {};
}

function audioMetadata(audio: UploadedFile): CanvasNodeMetadata {
    return { content: audio.url, storageKey: audio.storageKey, status: "success", bytes: audio.bytes, mimeType: audio.mimeType || "audio/mpeg", durationMs: audio.durationMs };
}

function buildImageGenerationMetadata(type: CanvasImageGenerationType, config: AiConfig, count: number, references: ReferenceImage[]): CanvasNodeMetadata {
    return {
        generationType: type,
        model: config.model,
        size: config.size,
        quality: config.quality,
        imageResolution: config.imageResolution,
        imageBackground: config.imageBackground,
        count,
        references: references.map(referenceUrl).filter((url): url is string => Boolean(url)),
    };
}

function buildAudioGenerationMetadata(config: AiConfig): CanvasNodeMetadata {
    return {
        model: config.model,
        audioVoice: config.audioVoice,
        audioFormat: config.audioFormat,
        audioSpeed: config.audioSpeed,
        audioInstructions: config.audioInstructions,
    };
}

function inheritProductionMetadata(metadata?: CanvasNodeMetadata): Partial<CanvasNodeMetadata> {
    return {
        resourceRole: metadata?.resourceRole,
        resourceLocked: metadata?.resourceLocked,
        shotId: metadata?.shotId,
        shotTitle: metadata?.shotTitle,
        shotStage: metadata?.shotStage,
    };
}

function applyLockedShotReferences(context: NodeGenerationContext, sourceNode: CanvasNodeData, nodes: CanvasNodeData[]): NodeGenerationContext {
    const shotId = sourceNode.metadata?.shotId;
    if (!shotId) return context;
    const lockedNodes = nodes.filter((node) => node.id !== sourceNode.id && node.metadata?.shotId === shotId && node.metadata?.resourceLocked);
    if (!lockedNodes.length) return context;

    const imageIds = new Set(context.referenceImages.map((image) => image.id));
    const videoIds = new Set(context.referenceVideos.map((video) => video.id));
    const audioIds = new Set(context.referenceAudios.map((audio) => audio.id));
    const referenceImages: ReferenceImage[] = [...context.referenceImages];
    const referenceVideos: ReferenceVideo[] = [...context.referenceVideos];
    const referenceAudios: ReferenceAudio[] = [...context.referenceAudios];
    const textAnchors: string[] = [];

    lockedNodes.forEach((node) => {
        const role = node.metadata?.resourceRole === "character" ? "角色" : node.metadata?.resourceRole === "scene" ? "场景" : node.metadata?.resourceRole === "prop" ? "道具" : node.metadata?.resourceRole === "style" ? "风格" : "资产";
        const description = (node.metadata?.prompt || (node.type === CanvasNodeType.Text ? node.metadata?.content : "") || node.title).trim();
        if (description) textAnchors.push(`【锁定${role}：${node.title}】${description.slice(0, 500)}`);
        if (node.type === CanvasNodeType.Image && node.metadata?.content && !imageIds.has(node.id)) {
            imageIds.add(node.id);
            referenceImages.push({ id: node.id, name: `${node.title || node.id}.png`, type: node.metadata.mimeType || "image/png", dataUrl: node.metadata.content, storageKey: node.metadata.storageKey });
        }
        if (node.type === CanvasNodeType.Video && node.metadata?.content && !videoIds.has(node.id)) {
            videoIds.add(node.id);
            referenceVideos.push({ id: node.id, name: `${node.title || node.id}.mp4`, type: node.metadata.mimeType || "video/mp4", url: node.metadata.content, storageKey: node.metadata.storageKey, bytes: node.metadata.bytes, width: node.metadata.naturalWidth, height: node.metadata.naturalHeight, durationMs: node.metadata.durationMs });
        }
        if (node.type === CanvasNodeType.Audio && node.metadata?.content && !audioIds.has(node.id)) {
            audioIds.add(node.id);
            referenceAudios.push({ id: node.id, name: `${node.title || node.id}.mp3`, type: node.metadata.mimeType || "audio/mpeg", url: node.metadata.content, storageKey: node.metadata.storageKey, durationMs: node.metadata.durationMs });
        }
    });

    return {
        ...context,
        prompt: textAnchors.length ? `${context.prompt}\n\n${textAnchors.join("\n")}`.trim() : context.prompt,
        referenceImages,
        referenceVideos,
        referenceAudios,
        textCount: context.textCount + textAnchors.length,
        imageCount: referenceImages.length,
        videoCount: referenceVideos.length,
        audioCount: referenceAudios.length,
    };
}

function referenceUrl(image: ReferenceImage) {
    return image.storageKey || image.url || (!image.dataUrl.startsWith("data:") ? image.dataUrl : undefined);
}

function generationReferenceUrls(context: { referenceImages: ReferenceImage[]; referenceVideos: Array<{ storageKey?: string; url?: string }>; referenceAudios?: Array<{ storageKey?: string; url?: string }> }) {
    return [
        ...context.referenceImages.map(referenceUrl).filter((url): url is string => Boolean(url)),
        ...context.referenceVideos.map((video) => video.storageKey || video.url).filter((url): url is string => Boolean(url)),
        ...(context.referenceAudios || []).map((audio) => audio.storageKey || audio.url).filter((url): url is string => Boolean(url)),
    ];
}

async function resolveMetadataReferences(metadata: CanvasNodeMetadata) {
    if (metadata.generationType !== "edit") return [];
    if (!metadata.references?.length) return null;
    const references = await Promise.all(
        metadata.references.map(async (url, index) => {
            const dataUrl = url.startsWith("image:") ? await resolveImageUrl(url, "") : url;
            return dataUrl ? { id: `${index}`, name: `reference-${index}.png`, type: "image/png", dataUrl, storageKey: url.startsWith("image:") ? url : undefined } : null;
        }),
    );
    return references.every(Boolean) ? (references as ReferenceImage[]) : null;
}

async function hydrateCanvasImages(nodes: CanvasNodeData[]) {
    return Promise.all(
        nodes.map(async (node) => {
            const content = node.metadata?.content;
            if ((node.type === CanvasNodeType.Video || node.type === CanvasNodeType.Audio) && node.metadata?.storageKey) return { ...node, metadata: { ...node.metadata, content: await resolveMediaUrl(node.metadata.storageKey, content) } };
            if (node.type !== CanvasNodeType.Image || !content) return node;
            if (node.metadata?.storageKey) return { ...node, metadata: { ...node.metadata, content: await resolveImageUrl(node.metadata.storageKey, content) } };
            if (!content.startsWith("data:image/")) return node;
            return { ...node, metadata: { ...node.metadata, ...imageMetadata(await uploadImage(content)) } };
        }),
    );
}

async function hydrateAssistantImages(sessions: CanvasAssistantSession[]) {
    const hydrateItem = async <T extends { dataUrl?: string; storageKey?: string }>(item: T) => {
        if (item.storageKey) return { ...item, dataUrl: await resolveImageUrl(item.storageKey, item.dataUrl) };
        if (item.dataUrl?.startsWith("data:image/")) {
            const image = await uploadImage(item.dataUrl);
            return { ...item, dataUrl: image.url, storageKey: image.storageKey };
        }
        return item;
    };
    return Promise.all(
        sessions.map(async (session) => ({
            ...session,
            messages: await Promise.all(
                session.messages.map(async (message) => ({
                    ...message,
                    references: await Promise.all((message.references || []).map(hydrateItem)),
                })),
            ),
        })),
    );
}

function getGenerationCount(count: string) {
    return Math.max(1, Math.min(15, Math.floor(Math.abs(Number(count)) || 1)));
}

function applyNodeConfigPatch(node: CanvasNodeData, patch: Partial<CanvasNodeData["metadata"]>) {
    const safePatch = patch || {};
    const next = { ...node, metadata: { ...node.metadata, ...safePatch } };
    const spec = node.type === CanvasNodeType.Video ? NODE_DEFAULT_SIZE[CanvasNodeType.Video] : NODE_DEFAULT_SIZE[CanvasNodeType.Image];
    const size = typeof safePatch.size === "string" && !node.metadata?.content ? nodeSizeFromRatio(safePatch.size, spec.width, spec.height) : null;
    return size && (node.type === CanvasNodeType.Image || node.type === CanvasNodeType.Video) ? { ...next, ...size, position: { x: node.position.x + node.width / 2 - size.width / 2, y: node.position.y + node.height / 2 - size.height / 2 } } : next;
}

function getConnectionTargetAnchor(node: CanvasNodeData, current: ConnectionHandle) {
    return {
        x: current.handleType === "source" ? node.position.x : node.position.x + node.width,
        y: node.position.y + node.height / 2,
    };
}

function normalizeConnection(firstNodeId: string, secondNodeId: string, nodes: CanvasNodeData[], firstHandleType: "source" | "target") {
    const first = nodes.find((node) => node.id === firstNodeId);
    const second = nodes.find((node) => node.id === secondNodeId);
    if (!first || !second || first.id === second.id) return null;
    const from = firstHandleType === "source" ? first : second;
    const to = firstHandleType === "source" ? second : first;
    if (from.type === CanvasNodeType.DirectorDesk || to.type === CanvasNodeType.DirectorDesk) {
        return from.type === CanvasNodeType.Image && to.type === CanvasNodeType.DirectorDesk ? { fromNodeId: from.id, toNodeId: to.id } : null;
    }
    if (first.type === CanvasNodeType.Config && second.type === CanvasNodeType.Config) return null;
    if (second.type === CanvasNodeType.Config) return { fromNodeId: first.id, toNodeId: second.id };
    if (first.type === CanvasNodeType.Config && firstHandleType === "target") return { fromNodeId: second.id, toNodeId: first.id };
    if (first.type === CanvasNodeType.Config) return { fromNodeId: first.id, toNodeId: second.id };
    return { fromNodeId: from.id, toNodeId: to.id };
}

function getVideoReferenceLimitError(connection: Pick<CanvasConnection, "fromNodeId" | "toNodeId">, nodes: CanvasNodeData[], connections: CanvasConnection[], config: AiConfig) {
    const nextConnections = [...connections, { id: "__preview__", ...connection }];
    for (const node of nodes) {
        if (!isVideoGenerationNode(node)) continue;
        const beforeCount = getInputSummary(buildNodeGenerationInputs(node.id, nodes, connections)).imageCount;
        const afterCount = getInputSummary(buildNodeGenerationInputs(node.id, nodes, nextConnections)).imageCount;
        if (afterCount <= beforeCount) continue;
        const nodeConfig = buildGenerationConfig(config, node, "video");
        const maxImages = resolveVideoReferenceImageLimit(nodeConfig.model, nodeConfig.baseUrl);
        if (afterCount > maxImages) return buildVideoReferenceLimitMessage(node.title || "视频节点", maxImages, afterCount);
    }
    return "";
}

function isVideoGenerationNode(node: CanvasNodeData) {
    if (node.type === CanvasNodeType.Video) return true;
    return node.type === CanvasNodeType.Config && (node.metadata?.generationMode || "image") === "video";
}

function buildVideoReferenceLimitMessage(nodeTitle: string, maxImages: number, currentImages: number) {
    return `「${nodeTitle}」最多支持 ${maxImages} 张参考图，当前已连接 ${currentImages} 张，请减少后再试。`;
}

function resolveVideoReferenceImageLimit(model: string, baseUrl = "") {
    void baseUrl;
    return resolveProductionVideoReferenceImageLimit(model);
}

function getInputSummary(inputs: NodeGenerationInput[]) {
    return {
        textCount: inputs.filter((input) => input.type === "text").length,
        imageCount: inputs.filter((input) => input.type === "image").length,
        videoCount: inputs.filter((input) => input.type === "video").length,
        audioCount: inputs.filter((input) => input.type === "audio").length,
    };
}

function estimateGenerationCost(mode: CanvasNodeGenerationMode, config: AiConfig) {
    if (mode !== "video") return undefined;
    return estimateListedVideoCost(modelOptionName(config.model), normalizeVideoDuration(config.videoSeconds, config.model));
}

function buildGenerationConfig(config: AiConfig, node: CanvasNodeData | undefined, mode: CanvasNodeGenerationMode): AiConfig {
    const defaultModel = mode === "image" ? config.imageModel : mode === "video" ? config.videoModel : mode === "audio" ? config.audioModel : config.textModel;
    return {
        ...config,
        model: resolveModelForCapability(config, resolveNodeModelByMode(node?.metadata, mode), defaultModel || (mode === "audio" ? defaultConfig.audioModel : config.model || defaultConfig.model), mode),
        quality: node?.metadata?.quality || config.quality || defaultConfig.quality,
        imageResolution: node?.metadata?.imageResolution || config.imageResolution || defaultConfig.imageResolution,
        imageBackground: node?.metadata?.imageBackground || config.imageBackground || defaultConfig.imageBackground,
        size: node?.metadata?.size || config.size || defaultConfig.size,
        videoSeconds: node?.metadata?.seconds || config.videoSeconds || defaultConfig.videoSeconds,
        videoMode: node?.metadata?.videoMode || config.videoMode || defaultConfig.videoMode,
        videoGenerateAudio: node?.metadata?.generateAudio || config.videoGenerateAudio || defaultConfig.videoGenerateAudio,
        videoWatermark: node?.metadata?.watermark || config.videoWatermark || defaultConfig.videoWatermark,
        audioVoice: node?.metadata?.audioVoice || config.audioVoice || defaultConfig.audioVoice,
        audioFormat: node?.metadata?.audioFormat || config.audioFormat || defaultConfig.audioFormat,
        audioSpeed: node?.metadata?.audioSpeed || config.audioSpeed || defaultConfig.audioSpeed,
        audioInstructions: node?.metadata?.audioInstructions || config.audioInstructions || defaultConfig.audioInstructions,
        count: String(node?.metadata?.count || (mode === "image" ? config.canvasImageCount || config.count : config.count) || defaultConfig.count),
    };
}

function resolveNodeModelByMode(metadata: CanvasNodeMetadata | undefined, mode: CanvasNodeGenerationMode) {
    if (!metadata) return "";
    const key = modelFieldByMode(mode);
    if (metadata[key]) return metadata[key];
    const hasModeSpecificModel = Boolean(metadata.imageModel || metadata.videoModel || metadata.textModel || metadata.audioModel);
    return hasModeSpecificModel ? "" : metadata.model || "";
}

function modelFieldByMode(mode: CanvasNodeGenerationMode) {
    if (mode === "image") return "imageModel" as const;
    if (mode === "video") return "videoModel" as const;
    if (mode === "audio") return "audioModel" as const;
    return "textModel" as const;
}

function resetInterruptedGeneration(nodes: CanvasNodeData[]) {
    return nodes.map((node) => (node.metadata?.status === "loading" && !(node.type === CanvasNodeType.Video && node.metadata.videoTaskId && node.metadata.videoTaskProvider && node.metadata.videoTaskModel) ? { ...node, metadata: { ...node.metadata, status: "error" as const, errorDetails: "页面刷新后生成已中断，请重新生成。" } } : node));
}

const CLEARED_VIDEO_TASK = { videoTaskId: undefined, videoTaskProvider: undefined, videoTaskModel: undefined, videoTaskRecord: undefined };

function videoTaskKey(projectId: string, task: Pick<VideoGenerationTask, "id" | "provider">) {
    return `${projectId}:${task.provider}:${task.id}`;
}

function connectionMayEnterViewport(from: CanvasNodeData, to: CanvasNodeData, viewport: ViewportTransform, size: { width: number; height: number }) {
    const padding = 24;
    const left = -viewport.x / viewport.k - padding;
    const top = -viewport.y / viewport.k - padding;
    const right = left + size.width / viewport.k + padding * 2;
    const bottom = top + size.height / viewport.k + padding * 2;
    const startX = from.position.x + from.width;
    const startY = from.position.y + from.height / 2;
    const endX = to.position.x;
    const endY = to.position.y + to.height / 2;
    const curvature = Math.max(Math.abs(endX - startX) * 0.5, 50);
    const minX = Math.min(startX, endX, startX + curvature, endX - curvature) - padding;
    const maxX = Math.max(startX, endX, startX + curvature, endX - curvature) + padding;
    const minY = Math.min(startY, endY) - padding;
    const maxY = Math.max(startY, endY) + padding;
    return maxX >= left && minX <= right && maxY >= top && minY <= bottom;
}

function isGenerationCanceled(error: unknown) {
    return error instanceof Error && (error.message === "请求已取消" || error.name === "AbortError");
}

function sourceNodeReferenceImages(node: CanvasNodeData | null) {
    if (!node || node.type !== CanvasNodeType.Image || !node.metadata?.content) return [];
    return [
        {
            id: node.id,
            name: `${node.title || node.id}.png`,
            type: node.metadata.mimeType || "image/png",
            dataUrl: node.metadata.content,
            storageKey: node.metadata.storageKey,
        },
    ];
}

function isAudioFile(file: File) {
    return file.type.startsWith("audio/") || /\.(mp3|wav)$/i.test(file.name);
}

function isHiddenBatchChild(node: CanvasNodeData, nodes: CanvasNodeData[], collapsingBatchIds?: Set<string>) {
    const rootId = node.metadata?.batchRootId;
    if (!rootId) return false;
    const root = nodes.find((item) => item.id === rootId);
    if (root && collapsingBatchIds?.has(rootId)) return false;
    return Boolean(root && !root.metadata?.imageBatchExpanded);
}

function isHiddenBatchConnectionEndpoint(node: CanvasNodeData, nodes: CanvasNodeData[]) {
    const rootId = node.metadata?.batchRootId;
    if (!rootId) return false;
    const root = nodes.find((item) => item.id === rootId);
    return Boolean(root && !root.metadata?.imageBatchExpanded);
}

function buildAngleLabel(params: CanvasImageAngleParams) {
    const horizontal = params.horizontalAngle === 0 ? "正面视角" : params.horizontalAngle > 0 ? `向右旋转 ${params.horizontalAngle} 度` : `向左旋转 ${Math.abs(params.horizontalAngle)} 度`;
    const pitch = params.pitchAngle === 0 ? "水平视角" : params.pitchAngle > 0 ? `俯视 ${params.pitchAngle} 度` : `仰视 ${Math.abs(params.pitchAngle)} 度`;
    return `AI 多角度：${horizontal}，${pitch}，镜头距离 ${params.cameraDistance.toFixed(1)}，${params.wideAngle ? "广角" : "标准"}镜头`;
}

function buildAnglePrompt(params: CanvasImageAngleParams) {
    return `基于参考图重新生成同一主体的新视角，保持主体、颜色、材质和画面风格一致，不要只做透视变形。${buildAngleLabel(params)}。`;
}
