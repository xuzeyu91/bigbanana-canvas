import type { CanvasConnection, CanvasNodeData } from "../types";

export type ConnectionIdFactory = () => string;

export const CONFIG_REFERENCE_PATTERN = /@\[node:([^\]]+)\]/g;

const defaultConnectionId: ConnectionIdFactory = () => `conn-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

/** 复制节点时保留入边，让新节点仍然引用原来的上游节点。 */
export function connectionsForCopy(connections: CanvasConnection[], selectedIds: Set<string>) {
    return connections.filter((connection) => selectedIds.has(connection.toNodeId)).map((connection) => ({ ...connection }));
}

/** 粘贴时重映射内部连线；指向选区外的入边继续引用原节点。 */
export function remapCopiedConnections(connections: CanvasConnection[], idMap: Map<string, string>, createId: ConnectionIdFactory = defaultConnectionId) {
    return connections.flatMap((connection) => {
        const toNodeId = idMap.get(connection.toNodeId);
        if (!toNodeId) return [];
        return [
            {
                ...connection,
                id: createId(),
                fromNodeId: idMap.get(connection.fromNodeId) ?? connection.fromNodeId,
                toNodeId,
            },
        ];
    });
}

export function findRetrySourceNode(nodeId: string, nodes: CanvasNodeData[], connections: CanvasConnection[]) {
    const queue = connections.filter((connection) => connection.toNodeId === nodeId).map((connection) => connection.fromNodeId);
    const visited = new Set<string>();
    for (const id of queue) {
        if (visited.has(id)) continue;
        visited.add(id);
        const node = nodes.find((item) => item.id === id);
        if (node?.type === "config") return node;
        // A director desk's inputs are backdrops, not generation ancestry.
        if (node?.type === "director-desk") continue;
        for (const connection of connections) {
            if (connection.toNodeId === id) queue.push(connection.fromNodeId);
        }
    }
    return null;
}
