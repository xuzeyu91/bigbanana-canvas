import type { CanvasGenerationMode, CanvasGenerationRecord, CanvasNodeData, CanvasNodeMetadata, CanvasShotStage } from "../types";
import type { CanvasProductionPreflight } from "./canvas-production";

export const CANVAS_GENERATION_RECORD_LIMIT = 20;
export const CLEARED_VIDEO_TASK = { videoTaskId: undefined, videoTaskProvider: undefined, videoTaskModel: undefined, videoTaskRecord: undefined };
export type GenerationRecordOutcome = Pick<CanvasGenerationRecord, "status" | "error"> & { unmeasured?: boolean };

export function getCanvasVideoTask(node: CanvasNodeData) {
    const { videoTaskId: id, videoTaskProvider: provider, videoTaskModel: model } = node.metadata ?? {};
    return node.type === "video" && id && model && (provider === "openai" || provider === "seedance") ? { id, provider, model } : null;
}

export function recoverInterruptedCanvasGeneration(nodes: CanvasNodeData[]): CanvasNodeData[] {
    const resumable = new Map<string, Set<string>>();
    const pendingVideo = new Set<string>();
    for (const node of nodes) {
        if (node.metadata?.status !== "loading" || !getCanvasVideoTask(node)) continue;
        pendingVideo.add(node.id);
        const record = node.metadata.videoTaskRecord;
        if (!record) continue;
        const records = resumable.get(record.nodeId) ?? new Set<string>();
        records.add(record.recordId);
        resumable.set(record.nodeId, records);
    }
    const error = "页面刷新后生成已中断，请重试。";
    return nodes.map((node) => {
        const metadata = node.metadata;
        if (!metadata) return node;
        const records = resumable.get(node.id);
        const canResume = (record: CanvasGenerationRecord) => record.mode === "video" && records?.has(record.id);
        const resumes = pendingVideo.has(node.id) || metadata.generationRecords?.some(canResume);
        const interrupted = metadata.status === "loading" && !resumes;
        const stoppedStage = metadata.shotStage === "generating" && !resumes;
        const stopped = (record: CanvasGenerationRecord) => record.status === "running" && !canResume(record);
        const stoppedRecords = metadata.generationRecords?.some(stopped);
        if (!interrupted && !stoppedStage && !stoppedRecords) return node;
        return {
            ...node,
            metadata: {
                ...metadata,
                ...(interrupted ? { status: "error", errorDetails: error } : {}),
                ...(stoppedStage ? { shotStage: "ready" } : {}),
                ...(stoppedRecords ? {
                    generationRecords: metadata.generationRecords?.map((record) => stopped(record)
                        ? { ...record, status: "error", error, finishedAt: undefined }
                        : record),
                } : {}),
            },
        };
    });
}

export function createGenerationRecord(id: string, mode: CanvasGenerationMode, model: string, prompt: string, preflight: CanvasProductionPreflight, estimatedCostUsd?: number): CanvasGenerationRecord {
    return { id, mode, status: "running", model, prompt: prompt.trim().slice(0, 500), startedAt: new Date().toISOString(), warningCount: preflight.issues.filter((item) => item.severity === "warning").length, estimatedCostUsd };
}

export function appendGenerationRecord(metadata: CanvasNodeMetadata | undefined, record: CanvasGenerationRecord): CanvasNodeMetadata {
    return { ...metadata, generationRecords: [...(metadata?.generationRecords || []), record].slice(-CANVAS_GENERATION_RECORD_LIMIT) };
}

export function finishGenerationRecord(metadata: CanvasNodeMetadata | undefined, id: string, patch: GenerationRecordOutcome): CanvasNodeMetadata {
    return { ...metadata, generationRecords: (metadata?.generationRecords || []).map((record) => (record.id === id ? { ...record, status: patch.status, error: patch.error, finishedAt: patch.unmeasured ? undefined : new Date().toISOString() } : record)) };
}

export function updateCanvasVideoTask(nodes: CanvasNodeData[], nodeId: string, task: NonNullable<ReturnType<typeof getCanvasVideoTask>>, update: (node: CanvasNodeData) => CanvasNodeData, outcome: GenerationRecordOutcome): CanvasNodeData[] {
    const target = nodes.find((node) => node.id === nodeId);
    if (!target) return nodes;
    const currentTask = getCanvasVideoTask(target);
    if (!currentTask || currentTask.id !== task.id || currentTask.provider !== task.provider || currentTask.model !== task.model) return nodes;
    const record = target.metadata?.videoTaskRecord;
    const shotStage: CanvasShotStage = outcome.status === "success" ? "completed" : "ready";
    return nodes.map((node) => {
        const next = node === target ? update(node) : node;
        const recordId = node.id === record?.nodeId ? record.recordId : undefined;
        const matchesRecord = recordId && next.metadata?.generationRecords?.some(({ id, mode }) => id === recordId && mode === "video");
        if (!matchesRecord && !(node === target && next.metadata?.shotId)) return next;
        return {
            ...next,
            metadata: {
                ...(matchesRecord ? finishGenerationRecord(next.metadata, recordId, outcome) : next.metadata),
                ...(next.metadata?.shotId ? { shotStage } : {}),
            },
        };
    });
}

export function resolveCanvasShotStage(nodes: readonly CanvasNodeData[]): CanvasShotStage {
    if (nodes.some(({ metadata }) => metadata?.status === "loading" || metadata?.shotStage === "generating")) return "generating";
    if (nodes.some(({ type, metadata }) => type === "video" && metadata?.content && !metadata.directorRecording)) return "completed";
    return nodes.some(({ metadata }) => metadata?.shotStage === "ready" || metadata?.shotStage === "completed") ? "ready" : "draft";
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
