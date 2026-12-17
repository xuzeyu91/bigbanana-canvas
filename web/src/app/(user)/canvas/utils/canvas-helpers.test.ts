import assert from "node:assert/strict";
import test from "node:test";

import { connectionsForCopy, remapCopiedConnections } from "./canvas-connections.ts";
import { assignCanvasVisualGroup, cloneCanvasNodes, collectCanvasVisualGroups, groupableCanvasSelection, withCanvasBatchChildren } from "./canvas-groups.ts";
import { createCanvasSaveQueue } from "./canvas-save-queue.ts";
import { fitCanvasBounds, fitCanvasNodeBounds } from "./canvas-viewport.ts";
import { resolveVideoFrameTime } from "./canvas-video-frame.ts";
import { isComposingKeyboardEvent } from "../../../../lib/keyboard-event.ts";
import { createPreferenceFile, parsePreferenceFile } from "../../../../services/config-file.ts";
import type { CanvasNodeData } from "../types";

const connection = (id: string, fromNodeId: string, toNodeId: string) => ({ id, fromNodeId, toNodeId });

test("复制节点会带上来自选区外的入边", () => {
    const connections = [connection("a", "source", "selected"), connection("b", "selected", "other"), connection("c", "x", "y")];
    assert.deepEqual(connectionsForCopy(connections, new Set(["selected"])), [connection("a", "source", "selected")]);
});

test("粘贴时只重映射指向复制节点的连线，外部来源保持原节点", () => {
    const connections = [connection("a", "source", "selected"), connection("b", "selected", "selected2")];
    const remapped = remapCopiedConnections(connections, new Map([["selected", "copy1"], ["selected2", "copy2"]]), () => "new-id");
    assert.deepEqual(remapped, [
        { id: "new-id", fromNodeId: "source", toNodeId: "copy1" },
        { id: "new-id", fromNodeId: "copy1", toNodeId: "copy2" },
    ]);
});

test("复制单个节点会复制全部入边到新节点", () => {
    const connections = [connection("a", "source1", "node"), connection("b", "source2", "node"), connection("c", "node", "downstream")];
    assert.deepEqual(remapCopiedConnections(connectionsForCopy(connections, new Set(["node"])), new Map([["node", "copy"]]), () => "new-id"), [
        { id: "new-id", fromNodeId: "source1", toNodeId: "copy" },
        { id: "new-id", fromNodeId: "source2", toNodeId: "copy" },
    ]);
});

const frameNode = (id: string, x: number, patch?: Partial<CanvasNodeData>): CanvasNodeData => ({
    id, title: id, type: "image" as CanvasNodeData["type"], position: { x, y: 0 }, width: 100, height: 80, ...patch,
});
const indexNodes = (nodes: CanvasNodeData[]) => new Map(nodes.map((node) => [node.id, node]));

test("打组不改变节点位置或镜头归属；批次按主图选择，解散仅解除布局关系", () => {
    const root = frameNode("root", 0, { metadata: { isBatchRoot: true, batchChildIds: ["child"], shotId: "shot-1", resourceLocked: true } });
    const child = frameNode("child", 240, { metadata: { batchRootId: "root" } });
    const reference = frameNode("reference", -120, { metadata: { shotId: "shot-2" } });
    const nodes = [root, child, reference];
    assert.equal(groupableCanvasSelection(new Set(["root", "child"]), indexNodes(nodes)), null);
    const selection = groupableCanvasSelection(new Set(["child", "reference"]), indexNodes(nodes));
    assert.deepEqual(selection, new Set(["root", "reference"]));
    assert.ok(selection);
    const grouped = assignCanvasVisualGroup(nodes, selection, "frame");
    const [frame] = collectCanvasVisualGroups(indexNodes(grouped));
    assert.deepEqual(frame.bounds, { left: -120, top: 0, right: 100, bottom: 80 });
    assert.deepEqual(withCanvasBatchChildren(grouped, frame.memberIds), new Set(["root", "reference", "child"]));
    assert.equal(groupableCanvasSelection(new Set(["child", "reference"]), indexNodes(grouped)), null);

    const expanded = [{ ...grouped[0], metadata: { ...root.metadata, imageBatchExpanded: true } }, ...grouped.slice(1)];
    assert.equal(collectCanvasVisualGroups(indexNodes(expanded))[0].bounds.right, 340);
    const disbanded = assignCanvasVisualGroup(grouped, frame.memberIds);
    assert.deepEqual(collectCanvasVisualGroups(indexNodes(disbanded)), []);
    assert.equal(JSON.stringify(disbanded), JSON.stringify(nodes));
});

test("复制分组和批次会重建各自 ID，单独复制成员不会加入原组", () => {
    const original = [
        frameNode("root", 0, { visualGroupId: "frame", metadata: { isBatchRoot: true, batchChildIds: ["child"], primaryImageId: "child" } }),
        frameNode("child", 240, { metadata: { batchRootId: "root" } }),
        frameNode("reference", -120, { visualGroupId: "frame", metadata: { shotId: "shot-2" } }),
    ];
    let serial = 0;
    const nextId = () => `copy-${++serial}`;
    const { copies, idMap } = cloneCanvasNodes(original, { x: 25, y: 50 }, nextId);
    const [root, child, reference] = copies;
    assert.equal(root.visualGroupId, reference.visualGroupId);
    assert.ok(root.visualGroupId && root.visualGroupId !== "frame");
    assert.equal(child.metadata?.batchRootId, idMap.get("root"));
    assert.deepEqual(root.metadata?.batchChildIds, [child.id]);
    assert.equal(root.metadata?.primaryImageId, child.id);
    assert.deepEqual(reference.position, { x: -95, y: 50 });
    assert.equal(reference.metadata?.shotId, "shot-2");
    assert.equal(cloneCanvasNodes([original[2]], { x: 0, y: 0 }, nextId).copies[0].visualGroupId, undefined);
});

test("视口适配默认最多放大 5 倍，元素列表聚焦最多放大 1 倍", () => {
    const bounds = { left: 0, top: 0, right: 100, bottom: 100 };
    const available = { left: 0, top: 0, right: 1000, bottom: 1000 };
    assert.equal(fitCanvasBounds(bounds, available).k, 5);
    assert.equal(fitCanvasNodeBounds(bounds, available).k, 1);
});

test("视口适配会把节点范围居中到可用区域", () => {
    const viewport = fitCanvasBounds({ left: 100, top: 100, right: 300, bottom: 300 }, { left: 0, top: 0, right: 800, bottom: 600 });
    assert.equal(viewport.k, 2.76);
    assert.equal(viewport.x, 400 - 200 * 2.76);
    assert.equal(viewport.y, 300 - 200 * 2.76);
});

test("视频截帧时间限制在合法范围内", () => {
    assert.equal(resolveVideoFrameTime("first", 10, 4), 0);
    assert.equal(resolveVideoFrameTime("last", 10, 4), 9.999);
    assert.equal(resolveVideoFrameTime("current", 10, 4), 4);
    assert.equal(resolveVideoFrameTime("current", 10, 99), 9.999);
    assert.equal(resolveVideoFrameTime("last", Number.NaN, 2), 0);
});

test("中文输入法组合输入不会被当作回车提交", () => {
    assert.equal(isComposingKeyboardEvent({ isComposing: true }), true);
    assert.equal(isComposingKeyboardEvent({ nativeEvent: { isComposing: true } }), true);
    assert.equal(isComposingKeyboardEvent({ keyCode: 229 }), true);
    assert.equal(isComposingKeyboardEvent({ keyCode: 13 }), false);
});

test("生成偏好导出后可原样导入，未知字段忽略", () => {
    const config = {
        quality: "high",
        imageResolution: "2k",
        imageBackground: "transparent",
        size: "16:9",
        count: "1",
        canvasImageCount: "3",
        videoSeconds: "8",
        videoMode: "first_frame",
        videoGenerateAudio: "true",
        videoWatermark: "false",
        audioVoice: "alloy",
        audioFormat: "mp3",
        audioSpeed: "1",
        audioInstructions: "",
        systemPrompt: "test",
        regenerateExistingNode: true,
        autoFocusOnSelect: true,
        channels: [{ id: "should-not-export" }],
    };
    const file = createPreferenceFile(config as never, "2026-01-01T00:00:00.000Z");
    assert.equal((file.preferences as Record<string, unknown>).channels, undefined);
    assert.deepEqual(parsePreferenceFile(file), file.preferences);

    const imported = parsePreferenceFile({ ...file, preferences: { ...file.preferences, unknown: "x", count: 4 }, extra: true });
    assert.equal(imported.count, "4");
    assert.equal((imported as Record<string, unknown>).unknown, undefined);
});

test("生成偏好导入会拒绝非法结构", () => {
    assert.throws(() => parsePreferenceFile(null), /格式不正确/);
    assert.throws(() => parsePreferenceFile({ preferences: { quality: {} } }), /文本或数字/);
    assert.throws(() => parsePreferenceFile({ preferences: { autoFocusOnSelect: "yes" } }), /true 或 false/);
    assert.throws(() => parsePreferenceFile({ preferences: { unknown: "x" } }), /没有可导入/);
});

test("本地保存失败会报告错误，重试成功写入最新的修改", async () => {
    const quotaError = new DOMException("Storage is full", "QuotaExceededError");
    const reports: unknown[] = [];
    let quotaExceeded = true;
    let savedTitle = "已保存的标题";
    const queue = createCanvasSaveQueue(
        async (snapshot: { title: string }) => {
            if (quotaExceeded) throw quotaError;
            savedTitle = snapshot.title;
        },
        (result) => reports.push(result),
    );

    queue.enqueue({ title: "保存失败的编辑" });
    assert.equal(await queue.flush(), false);
    assert.equal(savedTitle, "已保存的标题");
    assert.deepEqual(reports, [{ ok: false, error: quotaError }]);

    queue.enqueue({ title: "失败后继续编辑" });
    quotaExceeded = false;
    assert.equal(await queue.flush(), true);
    assert.equal(savedTitle, "失败后继续编辑");
    assert.deepEqual(reports.at(-1), { ok: true });
});

test("写入尚未完成时继续编辑，保存按顺序且只再写最新快照", async () => {
    const firstWrite = Promise.withResolvers<void>();
    const canFinishWrite = Promise.withResolvers<void>();
    const written: number[] = [];
    const queue = createCanvasSaveQueue(
        async (snapshot: { revision: number }) => {
            if (snapshot.revision === 1) {
                firstWrite.resolve();
                await canFinishWrite.promise;
            }
            written.push(snapshot.revision);
        },
        () => {},
    );

    queue.enqueue({ revision: 1 });
    const saving = queue.flush();
    await firstWrite.promise;
    queue.enqueue({ revision: 2 });
    queue.enqueue({ revision: 3 });
    const retry = queue.flush();
    assert.deepEqual(written, []);
    canFinishWrite.resolve();
    assert.deepEqual(await Promise.all([saving, retry]), [true, true]);
    assert.deepEqual(written, [1, 3]);
});
