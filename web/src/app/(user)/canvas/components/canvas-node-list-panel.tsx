"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Box, Image as ImageIcon, LayoutGrid, ListFilter, Music2, PanelLeftClose, Search, Settings2, Type, Video } from "lucide-react";
import { Input } from "antd";

import { canvasThemes } from "@/lib/canvas-theme";
import { resolveImagePreviewUrl } from "@/services/image-storage";
import { useThemeStore } from "@/stores/use-theme-store";
import { CanvasNodeType, type CanvasNodeData } from "../types";

type Props = {
    nodes: CanvasNodeData[];
    selectedNodeIds: Set<string>;
    onClose: () => void;
    onFocusNode: (nodeId: string) => void;
    onPreviewNode: (nodeId: string) => void;
    onHoverNode: (nodeId: string | null) => void;
};

const NODE_TYPE_LABEL: Record<CanvasNodeType, string> = {
    [CanvasNodeType.Image]: "图片",
    [CanvasNodeType.Video]: "视频",
    [CanvasNodeType.Audio]: "音频",
    [CanvasNodeType.Text]: "文本",
    [CanvasNodeType.Config]: "配置",
    [CanvasNodeType.DirectorDesk]: "3D 导演台",
};

const NODE_TYPE_ICON = {
    [CanvasNodeType.Image]: ImageIcon,
    [CanvasNodeType.Video]: Video,
    [CanvasNodeType.Audio]: Music2,
    [CanvasNodeType.Text]: Type,
    [CanvasNodeType.Config]: Settings2,
    [CanvasNodeType.DirectorDesk]: Box,
};

const GRID_PREFERENCE_KEY = "canvas-node-list-grid";

export function CanvasNodeListPanel({ nodes, selectedNodeIds, onClose, onFocusNode, onPreviewNode, onHoverNode }: Props) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const [keyword, setKeyword] = useState("");
    const [gridView, setGridView] = useState(() => {
        if (typeof window === "undefined") return false;
        try {
            return window.localStorage.getItem(GRID_PREFERENCE_KEY) === "1";
        } catch (error) {
            console.warn("[canvas] 读取元素列表视图偏好失败", error);
            return false;
        }
    });
    const [hoveredId, setHoveredId] = useState<string | null>(null);
    const [previewId, setPreviewId] = useState<string | null>(null);
    const items = useMemo(() => {
        const query = keyword.trim().toLowerCase();
        return nodes
            .filter((node) => !node.metadata?.batchRootId)
            .filter((node) => {
                if (!query) return true;
                const { content, prompt, composerContent } = node.metadata ?? {};
                return [node.title, node.type === CanvasNodeType.Text ? content : undefined, prompt, composerContent].some((text) => text?.toLowerCase().includes(query));
            })
            .sort((left, right) => left.position.y - right.position.y || left.position.x - right.position.x);
    }, [keyword, nodes]);
    const preview = hoveredId && previewId === hoveredId ? items.find((node) => node.id === hoveredId) : undefined;
    const updateHover = (id: string | null) => {
        setHoveredId(id);
        onHoverNode(id);
    };

    useEffect(() => {
        if (!hoveredId) return;
        const timer = window.setTimeout(() => setPreviewId(hoveredId), 180);
        return () => window.clearTimeout(timer);
    }, [hoveredId]);

    const toggleView = () => {
        setGridView(!gridView);
        updateHover(null);
        try {
            window.localStorage.setItem(GRID_PREFERENCE_KEY, gridView ? "0" : "1");
        } catch (error) {
            console.warn("[canvas] 保存元素列表视图偏好失败", error);
        }
    };

    return (
        <div className="pointer-events-none absolute inset-x-3 bottom-4 top-20 z-40 flex gap-2">
            <aside
                data-canvas-occlusion="left"
                className="pointer-events-auto flex w-[248px] max-w-full shrink-0 flex-col overflow-hidden rounded-2xl border shadow-2xl backdrop-blur"
                style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}
                onMouseLeave={() => updateHover(null)}
            >
                <div className="flex items-center gap-1 px-3 pb-2 pt-3">
                    <div className="mr-auto flex min-w-0 items-center gap-2">
                        <ListFilter className="size-4 shrink-0 opacity-60" />
                        <span className="truncate text-sm font-semibold">元素列表</span>
                        <span className="text-xs opacity-50">{items.length}</span>
                    </div>
                    <button
                        type="button"
                        aria-label="缩略图视图"
                        aria-pressed={gridView}
                        title={gridView ? "切换到列表视图" : "切换到缩略图视图"}
                        className="grid size-7 shrink-0 place-items-center rounded-lg opacity-65 transition hover:opacity-100"
                        style={gridView ? { color: theme.toolbar.activeText, background: theme.toolbar.activeBg, opacity: 1 } : undefined}
                        onClick={toggleView}
                    >
                        <LayoutGrid className="size-4" />
                    </button>
                    <button type="button" className="grid size-7 shrink-0 place-items-center rounded-lg opacity-65 transition hover:opacity-100" onClick={onClose} aria-label="收起元素列表">
                        <PanelLeftClose className="size-4" />
                    </button>
                </div>
                <div className="px-3 pb-2">
                    <Input
                        size="small"
                        allowClear
                        prefix={<Search className="size-3.5 opacity-45" />}
                        placeholder="搜索节点"
                        value={keyword}
                        onChange={(event) => {
                            setKeyword(event.target.value);
                            updateHover(null);
                        }}
                    />
                </div>
                <div className="thin-scrollbar min-h-0 flex-1 overflow-y-auto px-2 pb-2">
                    {items.length ? (
                        <div className={gridView ? "grid grid-cols-2 gap-1.5" : "space-y-1"}>
                            {items.map((node) => {
                                const Icon = NODE_TYPE_ICON[node.type] || Type;
                                const selected = selectedNodeIds.has(node.id);
                                const canPreview = Boolean(node.metadata?.content && (node.type === CanvasNodeType.Image || node.type === CanvasNodeType.Video));
                                return (
                                    <button
                                        key={node.id}
                                        type="button"
                                        className={`flex w-full min-w-0 cursor-pointer rounded-xl px-2 py-1.5 text-left ${gridView ? "flex-col gap-1" : "items-center gap-2"}`}
                                        style={{ background: selected ? theme.toolbar.activeBg : hoveredId === node.id ? theme.node.fill : "transparent", color: selected ? theme.toolbar.activeText : theme.node.text }}
                                        onMouseEnter={() => updateHover(node.id)}
                                        onMouseLeave={() => updateHover(null)}
                                        onClick={() => onFocusNode(node.id)}
                                        onDoubleClick={canPreview ? () => {
                                            updateHover(null);
                                            onPreviewNode(node.id);
                                        } : undefined}
                                        title={node.title}
                                    >
                                        <span className={`grid shrink-0 place-items-center overflow-hidden rounded-lg border ${gridView ? "aspect-square w-full" : "size-9"}`} style={{ borderColor: theme.toolbar.border, background: theme.node.fill }}>
                                            <NodeThumbnail node={node} icon={<Icon className={gridView ? "size-6 opacity-65" : "size-4 opacity-65"} />} />
                                        </span>
                                        <span className={gridView ? "w-full min-w-0" : "min-w-0 flex-1"}>
                                            <span className="block truncate text-xs font-medium">{node.title || "未命名节点"}</span>
                                            <span className="mt-0.5 flex items-center gap-1 whitespace-nowrap text-[10px] opacity-65">
                                                <span className="size-1.5 shrink-0 rounded-full" style={{ background: statusColor(node.metadata?.status, theme) }} />
                                                <span>{NODE_TYPE_LABEL[node.type]}</span>
                                                {node.metadata?.status === "loading" ? <span>生成中</span> : null}
                                                {node.metadata?.status === "error" ? <span>失败</span> : null}
                                                {node.metadata?.isBatchRoot ? <span>{node.metadata.batchChildIds?.length || 0} 张</span> : null}
                                            </span>
                                        </span>
                                    </button>
                                );
                            })}
                        </div>
                    ) : (
                        <div className="grid place-items-center px-4 py-10 text-center text-xs opacity-45">没有匹配的节点</div>
                    )}
                </div>
            </aside>
            {preview?.metadata?.content && (preview.type === CanvasNodeType.Image || preview.type === CanvasNodeType.Video) ? (
                <figure aria-hidden="true" className="hidden min-w-0 max-w-[360px] flex-1 self-start overflow-hidden rounded-xl border shadow-lg sm:block" style={{ background: theme.toolbar.panel, borderColor: theme.toolbar.border, color: theme.node.text }}>
                    {preview.type === CanvasNodeType.Video ? (
                        <video key={preview.id} src={preview.metadata.content} muted playsInline preload="auto" className="max-h-[min(45dvh,320px)] w-full object-contain" />
                    ) : (
                        <img src={preview.metadata.content} alt="" className="max-h-[min(45dvh,320px)] w-full object-contain" />
                    )}
                    <figcaption className="truncate px-3 py-2 text-xs">{preview.title || "未命名节点"}</figcaption>
                </figure>
            ) : null}
        </div>
    );
}

function NodeThumbnail({ node, icon }: { node: CanvasNodeData; icon: ReactNode }) {
    const content = node.type === CanvasNodeType.Image ? node.metadata?.content || "" : "";
    const storageKey = node.type === CanvasNodeType.Image ? node.metadata?.storageKey : undefined;
    const [preview, setPreview] = useState<{ storageKey: string; content: string; url: string } | null>(null);

    useEffect(() => {
        if (!storageKey) return;
        let active = true;
        void resolveImagePreviewUrl(storageKey, content).then((url) => {
            if (active) setPreview({ storageKey, content, url });
        });
        return () => {
            active = false;
        };
    }, [content, storageKey]);

    const url = storageKey ? (preview?.storageKey === storageKey && preview.content === content ? preview.url : "") : content;
    if (url) return <img src={url} alt="" loading="lazy" className="size-full object-cover" />;
    return <>{icon}</>;
}

function statusColor(status: string | undefined, theme: (typeof canvasThemes)[keyof typeof canvasThemes]) {
    if (status === "loading") return "#f59e0b";
    if (status === "error") return "#ef4444";
    if (status === "success") return "#22c55e";
    return theme.node.muted;
}
