import type { CanvasNodeData, Position } from "../types";
import { CONFIG_REFERENCE_PATTERN } from "./canvas-connections.ts";
import { CLEARED_VIDEO_TASK } from "./canvas-generation-records.ts";
import { isEquirectangularSize } from "./canvas-panorama.ts";
import type { CanvasBounds } from "./canvas-viewport";

export type CanvasVisualGroup = {
    id: string;
    memberIds: Set<string>;
    bounds: CanvasBounds;
};

export function getCanvasNodeBounds(nodes: readonly CanvasNodeData[]): CanvasBounds {
    return nodes.reduce(
        (bounds, { position, width, height }) => ({
            left: Math.min(bounds.left, position.x),
            top: Math.min(bounds.top, position.y),
            right: Math.max(bounds.right, position.x + width),
            bottom: Math.max(bounds.bottom, position.y + height),
        }),
        { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity },
    );
}

function batchRoot(node: CanvasNodeData, nodesById: ReadonlyMap<string, CanvasNodeData>) {
    const rootId = node.metadata?.batchRootId;
    return rootId ? nodesById.get(rootId) : undefined;
}

export function collectCanvasVisualGroups(nodesById: ReadonlyMap<string, CanvasNodeData>): CanvasVisualGroup[] {
    const groups = new Map<string, { memberIds: Set<string>; visible: CanvasNodeData[] }>();
    for (const node of nodesById.values()) {
        const root = batchRoot(node, nodesById);
        const id = (root ?? node).visualGroupId;
        if (!id || (root && !root.metadata?.imageBatchExpanded)) continue;
        const group = groups.get(id) ?? { memberIds: new Set<string>(), visible: [] };
        if (!root) group.memberIds.add(node.id);
        group.visible.push(node);
        groups.set(id, group);
    }
    return Array.from(groups, ([id, { memberIds, visible }]) => ({ id, memberIds, bounds: getCanvasNodeBounds(visible) }));
}

export function groupableCanvasSelection(selectedIds: ReadonlySet<string>, nodesById: ReadonlyMap<string, CanvasNodeData>) {
    const memberIds = new Set<string>();
    for (const id of selectedIds) {
        const node = nodesById.get(id);
        if (!node) continue;
        const member = batchRoot(node, nodesById) ?? node;
        if (member.visualGroupId) return null;
        memberIds.add(member.id);
    }
    return memberIds.size > 1 ? memberIds : null;
}

export function assignCanvasVisualGroup(nodes: CanvasNodeData[], memberIds: ReadonlySet<string>, visualGroupId?: string) {
    return nodes.map((node) => memberIds.has(node.id) ? { ...node, visualGroupId } : node);
}

export function withCanvasBatchChildren(nodes: readonly CanvasNodeData[], nodeIds: ReadonlySet<string>) {
    const ids = new Set(nodeIds);
    for (const node of nodes) {
        if (node.metadata?.batchRootId && nodeIds.has(node.metadata.batchRootId)) ids.add(node.id);
    }
    return ids;
}

export function applyCanvasBatchPrimary(root: CanvasNodeData, child: CanvasNodeData): CanvasNodeData {
    if (!root.metadata?.isBatchRoot || child.metadata?.batchRootId !== root.id || !child.metadata.content) return root;
    const next = copyImageMedia(root, child);
    return { ...next, metadata: { ...next.metadata, primaryImageId: child.id } };
}

export function replaceCanvasBatchImage(nodes: CanvasNodeData[], replacement: CanvasNodeData): CanvasNodeData[] {
    const { id, metadata } = replacement;
    return nodes.map((node) => {
        if (node.id === id) return replacement;
        if (node.id === metadata?.batchRootId && node.metadata?.primaryImageId === id) return applyCanvasBatchPrimary(node, replacement);
        if (metadata?.isBatchRoot && node.id === metadata.primaryImageId && node.metadata?.batchRootId === id) return copyImageMedia(node, replacement);
        return node;
    });
}

function copyImageMedia(target: CanvasNodeData, source: CanvasNodeData): CanvasNodeData {
    const { content, storageKey, mimeType, bytes, naturalWidth, naturalHeight, freeResize } = source.metadata ?? {};
    return {
        ...target,
        width: source.width,
        height: source.height,
        metadata: {
            ...target.metadata, content, storageKey, mimeType, bytes, naturalWidth, naturalHeight, freeResize,
            panoramaScene: isEquirectangularSize(naturalWidth, naturalHeight) ? target.metadata?.panoramaScene : undefined,
        },
    };
}

export function cloneCanvasNodes(nodes: CanvasNodeData[], offset: Position, createId: () => string) {
    const entries = nodes.map((source) => ({ source, id: createId() }));
    const idMap = new Map(entries.map(({ source, id }) => [source.id, id]));
    const groupIds = new Map<string, string | undefined>();
    for (const { visualGroupId } of nodes) {
        if (!visualGroupId || groupIds.get(visualGroupId)) continue;
        groupIds.set(visualGroupId, groupIds.has(visualGroupId) ? createId() : undefined);
    }
    const remap = (id?: string) => id ? idMap.get(id) : undefined;
    const copies = entries.map(({ source, id }) => {
        const metadata = source.metadata;
        const pending = metadata?.status === "loading" || Boolean(metadata?.videoTaskId);
        const composerContent = source.type === "config"
            ? metadata?.composerContent?.replace(CONFIG_REFERENCE_PATTERN, (token, id: string) => idMap.has(id) ? `@[node:${idMap.get(id)}]` : token)
            : metadata?.composerContent;
        return {
            ...source,
            id,
            position: { x: source.position.x + offset.x, y: source.position.y + offset.y },
            visualGroupId: source.visualGroupId ? groupIds.get(source.visualGroupId) : undefined,
            metadata: metadata ? {
                ...metadata,
                composerContent,
                batchRootId: remap(metadata.batchRootId),
                batchChildIds: metadata.batchChildIds?.map(remap).filter((childId): childId is string => childId !== undefined),
                primaryImageId: remap(metadata.primaryImageId),
                ...(metadata.directorBackgroundId ? { directorBackgroundId: remap(metadata.directorBackgroundId) ?? metadata.directorBackgroundId } : {}),
                generationRecords: undefined,
                ...CLEARED_VIDEO_TASK,
                ...(pending ? { status: metadata.content ? "success" as const : "idle" as const, errorDetails: undefined } : {}),
                shotStage: metadata.shotStage === "generating" ? "ready" as const : metadata.shotStage,
            } : undefined,
        };
    });
    return { copies, idMap };
}
