import type { CanvasGenerationMode, CanvasGenerationRecord, CanvasNodeData, CanvasNodeMetadata, CanvasShotStage } from "../types";
import type { CanvasProductionPreflight } from "./canvas-production";

export const CANVAS_GENERATION_RECORD_LIMIT = 20;
export type GenerationRecordOutcome = Pick<CanvasGenerationRecord, "status" | "error">;

export function createGenerationRecord(id: string, mode: CanvasGenerationMode, model: string, prompt: string, preflight: CanvasProductionPreflight, estimatedCostUsd?: number): CanvasGenerationRecord {
    return { id, mode, status: "running", model, prompt: prompt.trim().slice(0, 500), startedAt: new Date().toISOString(), warningCount: preflight.issues.filter((item) => item.severity === "warning").length, estimatedCostUsd };
}

export function appendGenerationRecord(metadata: CanvasNodeMetadata | undefined, record: CanvasGenerationRecord): CanvasNodeMetadata {
    return { ...metadata, generationRecords: [...(metadata?.generationRecords || []), record].slice(-CANVAS_GENERATION_RECORD_LIMIT) };
}

export function finishGenerationRecord(metadata: CanvasNodeMetadata | undefined, id: string, patch: GenerationRecordOutcome): CanvasNodeMetadata {
    return { ...metadata, generationRecords: (metadata?.generationRecords || []).map((record) => (record.id === id ? { ...record, status: patch.status, error: patch.error, finishedAt: new Date().toISOString() } : record)) };
}

export function updateCanvasVideoTask(nodes: CanvasNodeData[], nodeId: string, taskId: string, update: (node: CanvasNodeData) => CanvasNodeData, outcome?: GenerationRecordOutcome): CanvasNodeData[] {
    const target = nodes.find((node) => node.id === nodeId);
    if (!target || target.metadata?.videoTaskId !== taskId) return nodes;
    const record = outcome && target.metadata.videoTaskRecord;
    return nodes.map((node) => {
        const next = node === target ? update(node) : node;
        if (!record || !outcome || node.id !== record.nodeId || !next.metadata?.generationRecords?.some(({ id }) => id === record.recordId)) return next;
        const shotStage: CanvasShotStage = outcome.status === "success" ? "completed" : "ready";
        return {
            ...next,
            metadata: {
                ...finishGenerationRecord(next.metadata, record.recordId, outcome),
                ...(next.metadata.shotId ? { shotStage } : {}),
            },
        };
    });
}

function collectGenerationAttempts(nodes: readonly CanvasNodeData[]) {
    const attempts = new Map<string, { record: CanvasGenerationRecord; node: CanvasNodeData }>();
    for (const node of nodes) {
        for (const record of node.metadata?.generationRecords ?? []) {
            const first = attempts.get(record.id);
            if (!first) attempts.set(record.id, { record, node });
            else if (first.record.status === "running" && record.status !== "running") first.record = record;
        }
    }
    return attempts.values();
}

export function getRecentCanvasGenerationRecords(nodes: readonly CanvasNodeData[], selectedIds: ReadonlySet<string>, limit: number) {
    return Array.from(collectGenerationAttempts(nodes))
        .filter(({ node }) => selectedIds.has(node.id))
        .map(({ record }) => record)
        .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
        .slice(0, limit);
}

function summarizeAttempts(records: CanvasGenerationRecord[]) {
    const counts: Record<CanvasGenerationRecord["status"], number> = { success: 0, error: 0, cancelled: 0, running: 0 };
    let totalMs = 0;
    let measured = 0;
    let estimatedCostUsd = 0;
    let pricedSuccesses = 0;
    for (const record of records) {
        counts[record.status]++;
        if (record.status === "success" && typeof record.estimatedCostUsd === "number" && Number.isFinite(record.estimatedCostUsd) && record.estimatedCostUsd > 0) {
            estimatedCostUsd += record.estimatedCostUsd;
            pricedSuccesses++;
        }
        if ((record.status !== "success" && record.status !== "error") || !record.finishedAt) continue;
        const duration = Date.parse(record.finishedAt) - Date.parse(record.startedAt);
        if (!Number.isFinite(duration) || duration < 0) continue;
        totalMs += duration;
        measured++;
    }
    return { total: records.length, counts, averageMs: measured ? totalMs / measured : null, estimatedCostUsd, pricedSuccesses };
}

type GenerationSummary = ReturnType<typeof summarizeAttempts>;
export type CanvasShotGenerationSummary = GenerationSummary & { models: Array<GenerationSummary & { model: string }> };

export function summarizeCanvasGeneration(nodes: readonly CanvasNodeData[]) {
    return summarizeAttempts(Array.from(collectGenerationAttempts(nodes), ({ record }) => record));
}

export function buildCanvasShotGenerationSummaries(nodes: readonly CanvasNodeData[]) {
    const shotIdsByNode = new Map(nodes.map(({ id, metadata }) => [id, metadata?.shotId]));
    const shots = new Map<string, CanvasGenerationRecord[]>();
    for (const { record, node: { metadata } } of collectGenerationAttempts(nodes)) {
        const shotId = metadata?.shotId || (metadata?.batchRootId ? shotIdsByNode.get(metadata.batchRootId) : undefined);
        if (!shotId) continue;
        const records = shots.get(shotId);
        if (records) records.push(record);
        else shots.set(shotId, [record]);
    }
    return new Map<string, CanvasShotGenerationSummary>(
        Array.from(shots, ([shotId, records]) => {
            const models = new Map<string, CanvasGenerationRecord[]>();
            for (const record of records) {
                const model = record.model?.trim() || "";
                const group = models.get(model);
                if (group) group.push(record);
                else models.set(model, [record]);
            }
            return [shotId, {
                ...summarizeAttempts(records),
                models: Array.from(models, ([model, group]) => ({ model, ...summarizeAttempts(group) })).sort((a, b) => b.total - a.total || a.model.localeCompare(b.model)),
            }];
        }),
    );
}
