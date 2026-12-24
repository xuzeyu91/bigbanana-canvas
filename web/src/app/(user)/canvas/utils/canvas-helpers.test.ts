import assert from "node:assert/strict";
import test from "node:test";
import { PerspectiveCamera, Vector3 } from "three";

import { connectionsForCopy, findRetrySourceNode, remapCopiedConnections } from "./canvas-connections.ts";
import { createDirectorObject, defaultDirectorScene, directorMotionDuration, editDirectorObject, isDirectorScene, planDirectorOrbit, readDirectorDesk, recordDirectorKeyframe, sampleDirectorMotion } from "./canvas-director-scene.ts";
import { fitCanvasFrameSize } from "./canvas-frame.ts";
import { buildCanvasShotGenerationSummaries, getRecentCanvasGenerationRecords, recoverInterruptedCanvasGeneration, resolveCanvasShotStage, summarizeCanvasGeneration, updateCanvasVideoTask } from "./canvas-generation-records.ts";
import { applyCanvasBatchPrimary, assignCanvasVisualGroup, cloneCanvasNodes, collectCanvasVisualGroups, groupableCanvasSelection, replaceCanvasBatchImage, withCanvasBatchChildren } from "./canvas-groups.ts";
import { adjustPanoramaView, defaultPanoramaView, fitPanoramaTextureSize, isEquirectangularSize } from "./canvas-panorama.ts";
import { createCanvasSaveQueue } from "./canvas-save-queue.ts";
import { fitCanvasBounds, fitCanvasNodeBounds } from "./canvas-viewport.ts";
import { resolveVideoFrameTime } from "./canvas-video-frame.ts";
import { isComposingKeyboardEvent } from "../../../../lib/keyboard-event.ts";
import { collectMediaStorageKeys } from "../../../../lib/media-storage-keys.ts";
import { estimateListedVideoCost } from "../../../../lib/video-model-pricing.ts";
import { createPreferenceFile, parsePreferenceFile } from "../../../../services/config-file.ts";
import type { CanvasGenerationRecord, CanvasNodeData } from "../types";

const connection = (id: string, fromNodeId: string, toNodeId: string) => ({ id, fromNodeId, toNodeId });

test("全景仅接受 2:1 原图，超出设备纹理上限时保持比例", () => {
    assert.equal(isEquirectangularSize(8192, 4096), true);
    assert.equal(isEquirectangularSize(1920, 1080), false);
    assert.equal(isEquirectangularSize(0, 0), false);
    assert.deepEqual(fitPanoramaTextureSize(8192, 16384), { width: 4096, height: 2048 });
    assert.deepEqual(fitPanoramaTextureSize(4096, 1535), { width: 1534, height: 767 });
    assert.deepEqual(fitPanoramaTextureSize(1024, 4096), { width: 1024, height: 512 });
});

test("取景缓冲区在小窗和高 DPI 下都生成 16:9，输出上限为 1920×1080", () => {
    assert.deepEqual(fitCanvasFrameSize(347, 1.25), { width: 432, height: 243 });
    assert.deepEqual(fitCanvasFrameSize(320, 3), { width: 640, height: 360 });
    assert.deepEqual(fitCanvasFrameSize(1500, 2), { width: 1920, height: 1080 });
});

test("录制使用编码器支持的偶数分辨率，不改变 16:9 或截图尺寸", () => {
    assert.deepEqual(fitCanvasFrameSize(848, 1), { width: 848, height: 477 });
    assert.deepEqual(fitCanvasFrameSize(848, 1, true), { width: 832, height: 468 });
    assert.deepEqual(fitCanvasFrameSize(16, 1, true), { width: 32, height: 18 });
    assert.deepEqual(fitCanvasFrameSize(1600, 2, true), { width: 1920, height: 1080 });
});

test("全景可向两侧越过接缝，仰俯与变焦不会越界", () => {
    const next = adjustPanoramaView(defaultPanoramaView, { yaw: -370, pitch: 95, fov: -150 });
    assert.deepEqual(next, { yaw: 350, pitch: 85, fov: 30 });
    assert.deepEqual(adjustPanoramaView(next, { yaw: 30, pitch: -200, fov: 80 }), { yaw: 20, pitch: -85, fov: 85 });
});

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

test("备份和清理保留仅在生成重试与会话中引用的本地媒体", () => {
    const data = { projects: [{
        nodes: [frameNode("result", 0, { metadata: {
            storageKey: "image:result",
            references: ["image:deleted-source", "image:result", "https://example.test/image:a", "image:/not-a-key", "data:image/png;base64,AAAA"],
            prompt: "image:not-media",
        } })],
        chatSessions: [{ messages: [{ references: [{ storageKey: "image:chat" }, { storageKey: "video-reference:clip" }] }] }],
    }], assets: [{ data: { storageKey: "audio:asset" } }] };
    assert.deepEqual(collectMediaStorageKeys(data), new Set(["image:result", "image:deleted-source", "image:chat", "video-reference:clip", "audio:asset"]));
});

test("角色和机位的持久化轨迹按各自时间插值，转向走最短弧且预演不覆盖编辑姿态", () => {
    const [actor, camera] = defaultDirectorScene;
    assert.ok(camera.kind === "camera");
    const actorStart = recordDirectorKeyframe({ ...actor, yaw: 170 }, 0);
    const cameraStart = recordDirectorKeyframe({ ...camera, pitch: -20, fov: 40 }, 0);
    assert.ok("object" in actorStart && "object" in cameraStart && cameraStart.object.kind === "camera");
    const actorEnd = recordDirectorKeyframe({ ...actorStart.object, x: 8, yaw: -170 }, 2);
    const cameraEnd = recordDirectorKeyframe({ ...cameraStart.object, y: 10, pitch: -40, fov: 60 }, 4);
    assert.ok("object" in actorEnd && "object" in cameraEnd);
    const restored: unknown = JSON.parse(JSON.stringify([actorEnd.object, cameraEnd.object]));
    assert.ok(isDirectorScene(restored));
    assert.equal(directorMotionDuration(restored), 4);
    const halfWalk = sampleDirectorMotion(restored[0], 1);
    assert.equal(halfWalk.x, 4);
    assert.equal(Math.abs(halfWalk.yaw), 180);
    assert.equal(sampleDirectorMotion(restored[0], 3).x, 8);
    assert.equal(restored[0].x, 8);
    const halfCamera = sampleDirectorMotion(restored[1], 2);
    assert.ok(halfCamera.kind === "camera");
    assert.equal(halfCamera.pitch, -30);
    assert.equal(halfCamera.fov, 50);
    assert.ok("error" in recordDirectorKeyframe(actor, 1));
    assert.ok("error" in recordDirectorKeyframe(actorEnd.object, 31));
    assert.equal(isDirectorScene([{ ...actorEnd.object, keyframes: actorEnd.object.keyframes?.slice().reverse() }]), false);
});

test("Agent 只读取指定导演台的有效场景，空场景不回退到预设", () => {
    const image = frameNode("image", 0);
    const desk = frameNode("desk", 0, { type: "director-desk" as CanvasNodeData["type"] });
    assert.throws(() => readDirectorDesk([image, desk], image.id), /导演台节点 ID/);
    assert.equal(readDirectorDesk([image, desk], desk.id).scene, defaultDirectorScene);
    assert.deepEqual(readDirectorDesk([{ ...desk, metadata: { directorScene: [] } }], desk.id).scene, []);
});

test("使用导演台截图生成后，重试不会沿背景连线继承无关的模型配置", () => {
    const backdropConfig = frameNode("backdrop-config", 0, { type: "config" as CanvasNodeData["type"] });
    const resultConfig = frameNode("result-config", 0, { type: "config" as CanvasNodeData["type"] });
    const desk = frameNode("desk", 0, { type: "director-desk" as CanvasNodeData["type"] });
    const nodes = [backdropConfig, resultConfig, desk, frameNode("backdrop", 0), frameNode("capture", 0), frameNode("result", 0)];
    const connections = [
        connection("a", backdropConfig.id, "backdrop"),
        connection("b", "backdrop", desk.id),
        connection("c", desk.id, "capture"),
        connection("d", "capture", "result"),
    ];
    assert.equal(findRetrySourceNode("result", nodes, connections), null);
    assert.equal(findRetrySourceNode("backdrop", nodes, connections), backdropConfig);
    assert.equal(findRetrySourceNode("result", nodes, [...connections, connection("e", resultConfig.id, "result")]), resultConfig);
});

test("导演台副本移动机位后能重新读取，原场景不变", () => {
    const source = frameNode("desk", 0, { type: "director-desk" as CanvasNodeData["type"], metadata: { directorScene: defaultDirectorScene } });
    const [copy] = cloneCanvasNodes([source], { x: 36, y: 36 }, () => "desk-copy").copies;
    const scene = copy.metadata?.directorScene;
    assert.ok(isDirectorScene(scene));
    const camera = scene.find((object) => object.kind === "camera");
    assert.ok(camera);
    const changed = editDirectorObject(scene, camera.id, (object) => ({ ...object, y: 7 }));
    const savedScene: unknown = JSON.parse(JSON.stringify(changed));
    assert.ok(isDirectorScene(savedScene));
    assert.equal(savedScene.find((object) => object.id === camera.id)?.y, 7);
    assert.deepEqual(source.metadata?.directorScene, scene);
    assert.notEqual(source.metadata?.directorScene?.find((object) => object.id === camera.id)?.y, 7);
});

test("导演台新增对象有独立名称及位置；拒绝无效机位参数及重复对象 ID", () => {
    const first = createDirectorObject(defaultDirectorScene, "prop", "prop-1");
    const second = createDirectorObject([...defaultDirectorScene, first], "prop", "prop-2");
    assert.notEqual(first.name, second.name);
    assert.notEqual(first.x, createDirectorObject([{ ...first, name: "桌子" }], "prop", "prop-3").x);
    assert.ok(isDirectorScene([...defaultDirectorScene, first, second]));
    assert.ok(isDirectorScene([]));
    assert.equal(isDirectorScene([first, { ...second, id: first.id }]), false);
    const camera = defaultDirectorScene.find((object) => object.kind === "camera");
    assert.ok(camera);
    assert.equal(isDirectorScene([{ ...camera, fov: 170 }]), false);
    assert.equal(isDirectorScene([{ ...camera, x: "4" }]), false);
});

test("环绕机位等距分布且都对准移动和缩放后的目标，保留已有机位的名称", () => {
    const prop = { ...createDirectorObject([], "prop", "table"), x: 3, y: 2, z: -4, scale: 2, name: "桌子" };
    const existing = { ...createDirectorObject([], "camera", "old"), name: "桌子 · 环绕 1" };
    const scene = [prop, existing];
    const plan = planDirectorOrbit(scene, prop.id, 5, -1, 5);
    assert.ok("cameras" in plan);
    assert.equal(plan.cameras.length, 5);
    assert.equal(new Set([existing.name, ...plan.cameras.map(({ name }) => name)]).size, 6);
    const center = new Vector3(3, 2.8, -4);
    const camera = new PerspectiveCamera();
    const directions = plan.cameras.map((pose) => {
        assert.ok(Math.abs(Math.hypot(pose.x - center.x, pose.z - center.z) - 5) < 1e-9);
        assert.ok(Math.abs(pose.y - 1.8) < 1e-9);
        camera.position.set(pose.x, pose.y, pose.z);
        camera.rotation.set(pose.pitch * Math.PI / 180, pose.yaw * Math.PI / 180, 0, "YXZ");
        const towardTarget = center.clone().sub(camera.position).normalize();
        assert.ok(camera.getWorldDirection(new Vector3()).dot(towardTarget) > 1 - 1e-10);
        return new Vector3(pose.x - center.x, 0, pose.z - center.z).normalize();
    });
    directions.forEach((direction, i) => assert.ok(Math.abs(direction.dot(directions[(i + 1) % directions.length]) - Math.cos(2 * Math.PI / 5)) < 1e-9));
});

test("环绕布局拒绝缺失目标、不合法参数和部分机位越界，不生成一部分机位", () => {
    const actor = { ...defaultDirectorScene[0], x: 29 };
    const scene = [actor, defaultDirectorScene[1]];
    for (const [result, expected] of [
        [planDirectorOrbit(scene, defaultDirectorScene[1].id, 5, 1, 4), /角色或道具/],
        [planDirectorOrbit(scene, actor.id, 0, 1, 4), /距离/],
        [planDirectorOrbit(scene, actor.id, 0.5, 1, 2.5), /数量/],
        [planDirectorOrbit(scene, actor.id, 0.5, 1, 13), /数量/],
        [planDirectorOrbit(scene, actor.id, 0.5, -2, 4), /高度/],
        [planDirectorOrbit(scene, actor.id, 5, 1, 4), /超出场景/],
    ] as const) {
        assert.ok("error" in result);
        assert.match(result.error, expected);
    }
});

test("复制导演台保留外部背景，连同背景复制时同时重映射背景与输入连线", () => {
    const image = frameNode("panorama", 0);
    const desk = frameNode("desk", 200, { type: "director-desk" as CanvasNodeData["type"], metadata: { directorBackgroundId: image.id } });
    const incoming = [connection("edge", image.id, desk.id)];
    for (const originals of [[desk], [image, desk]]) {
        const { copies, idMap } = cloneCanvasNodes(originals, { x: 20, y: 20 }, (() => {
            let id = 0;
            return () => `copy-${++id}`;
        })());
        const [copiedLink] = remapCopiedConnections(connectionsForCopy(incoming, new Set(originals.map(({ id }) => id))), idMap, () => "copied-edge");
        const copiedDesk = copies.find(({ id }) => id === idMap.get(desk.id));
        assert.equal(copiedDesk?.metadata?.directorBackgroundId, idMap.get(image.id) ?? image.id);
        assert.equal(copiedDesk?.metadata?.directorBackgroundId, copiedLink.fromNodeId);
        assert.equal(copiedDesk?.id, copiedLink.toNodeId);
    }
});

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
        frameNode("config", -120, { type: "config" as CanvasNodeData["type"], visualGroupId: "frame", metadata: { shotId: "shot-2", composerContent: "@[node:root] 与 @[node:external]" } }),
    ];
    let serial = 0;
    const nextId = () => `copy-${++serial}`;
    const { copies, idMap } = cloneCanvasNodes(original, { x: 25, y: 50 }, nextId);
    const [root, child, config] = copies;
    assert.equal(root.visualGroupId, config.visualGroupId);
    assert.ok(root.visualGroupId && root.visualGroupId !== "frame");
    assert.equal(child.metadata?.batchRootId, idMap.get("root"));
    assert.deepEqual(root.metadata?.batchChildIds, [child.id]);
    assert.equal(root.metadata?.primaryImageId, child.id);
    assert.deepEqual(config.position, { x: -95, y: 50 });
    assert.equal(config.metadata?.shotId, "shot-2");
    const links = remapCopiedConnections([connection("a", "root", "config"), connection("b", "external", "config")], idMap, nextId);
    assert.equal(config.metadata?.composerContent, `@[node:${links[0].fromNodeId}] 与 @[node:${links[1].fromNodeId}]`);
    assert.equal(cloneCanvasNodes([original[2]], { x: 0, y: 0 }, nextId).copies[0].visualGroupId, undefined);
});

test("切换批次主图同步本地 Blob 和原始尺寸，不残留旧媒体或无效全景标记", () => {
    const root = frameNode("root", 0, { metadata: { isBatchRoot: true, primaryImageId: "old", panoramaScene: true, storageKey: "image:old", mimeType: "image/jpeg", bytes: 21, naturalWidth: 512, naturalHeight: 256, references: ["image:ref"] } });
    const child = frameNode("child", 100, { width: 128, height: 128, metadata: { batchRootId: root.id, content: "blob:child", storageKey: "image:child", mimeType: "image/png", bytes: 64, naturalWidth: 256, naturalHeight: 256 } });
    const cover = applyCanvasBatchPrimary(root, child);
    assert.deepEqual(cover.metadata, { ...root.metadata, content: "blob:child", storageKey: "image:child", mimeType: "image/png", bytes: 64, naturalWidth: 256, naturalHeight: 256, primaryImageId: child.id, freeResize: undefined, panoramaScene: undefined });
    assert.equal(cover.width, 128);
    const external = applyCanvasBatchPrimary(cover, { ...child, metadata: { batchRootId: root.id, content: "https://example.test/new.png" } });
    assert.equal(external.metadata?.storageKey, undefined);
    assert.equal(external.metadata?.mimeType, undefined);
    assert.deepEqual([...collectMediaStorageKeys(external)], ["image:ref"]);
    assert.equal(applyCanvasBatchPrimary(cover, { ...child, metadata: { batchRootId: root.id, status: "error" } }), cover);
});

test("重试批次根节点或主图同步双方媒体，非主图不覆盖封面", () => {
    const primary = frameNode("primary", 120, { metadata: { batchRootId: "root", content: "blob:primary", storageKey: "image:primary" } });
    const other = frameNode("other", 240, { metadata: { batchRootId: "root", content: "blob:other", storageKey: "image:other" } });
    const root = applyCanvasBatchPrimary(frameNode("root", 0, { metadata: { isBatchRoot: true, batchChildIds: [primary.id, other.id] } }), primary);
    const replace = (node: CanvasNodeData) => ({ ...node, metadata: { ...node.metadata, storageKey: "image:retry", content: "blob:new" } });
    for (const target of [primary, root]) {
        const next = replaceCanvasBatchImage([root, primary, other], replace(target));
        assert.deepEqual(next.map((node) => node.metadata?.storageKey), ["image:retry", "image:retry", "image:other"]);
        assert.equal(next[0].metadata?.primaryImageId, primary.id);
        assert.equal(next[1].metadata?.batchRootId, root.id);
    }
    assert.equal(replaceCanvasBatchImage([root, primary, other], replace(other))[0], root);
});

const attempt = (id: string, patch?: Partial<CanvasGenerationRecord>): CanvasGenerationRecord => ({
    id, mode: "image", status: "success", model: "channel-a::image-model", startedAt: "2026-01-01T00:00:10.000Z", finishedAt: "2026-01-01T00:00:11.500Z", ...patch,
});

test("镜头按记录中的渠道和模型分组，平均耗时只纳入有效的成功或失败记录", () => {
    const nodes = [
        frameNode("shot-node", 0, { metadata: { shotId: "shot", generationRecords: [
            attempt("success"),
            attempt("failure", { status: "error", finishedAt: "2026-01-01T00:00:12.500Z" }),
            attempt("invalid-time", { finishedAt: "2026-01-01T00:00:09.000Z" }),
            attempt("cancelled", { status: "cancelled", model: "channel-b::image-model" }),
            attempt("unfinished", { status: "running", model: "channel-b::image-model", finishedAt: undefined }),
            attempt("old", { model: undefined, finishedAt: undefined }),
        ] } }),
        frameNode("unassigned", 0, { metadata: { generationRecords: [attempt("excluded")] } }),
    ];
    assert.deepEqual(buildCanvasShotGenerationSummaries(nodes).get("shot"), {
        total: 6,
        counts: { success: 3, error: 1, cancelled: 1, running: 1 },
        averageMs: 2000,
        estimatedCostUsd: 0,
        pricedSuccesses: 0,
        models: [
            { model: "channel-a::image-model", total: 3, counts: { success: 2, error: 1, cancelled: 0, running: 0 }, averageMs: 2000, estimatedCostUsd: 0, pricedSuccesses: 0 },
            { model: "channel-b::image-model", total: 2, counts: { success: 0, error: 0, cancelled: 1, running: 1 }, averageMs: null, estimatedCostUsd: 0, pricedSuccesses: 0 },
            { model: "", total: 1, counts: { success: 1, error: 0, cancelled: 0, running: 0 }, averageMs: null, estimatedCostUsd: 0, pricedSuccesses: 0 },
        ],
    });
});

test("全画布和镜头只估算标价已知的成功任务，按秒或按次且不重复计入", () => {
    const bySecond = estimateListedVideoCost("viduq3-pro", 3);
    const byRequest = estimateListedVideoCost("gemini-omni-1.2-flash", 60);
    assert.equal(bySecond, 2.625);
    assert.equal(byRequest, 3);
    assert.equal(estimateListedVideoCost("muse-video-2", 5), 1.5);
    assert.equal(estimateListedVideoCost("kling-4.5", 5), 3);
    assert.equal(estimateListedVideoCost("muse-video", 60), undefined);
    assert.equal(estimateListedVideoCost("viduq3-custom", 3), undefined);
    assert.equal(estimateListedVideoCost("viduq4-preview", -1), undefined);
    const priced = attempt("priced", { mode: "video", estimatedCostUsd: bySecond });
    const shot = frameNode("shot", 0, { metadata: { shotId: "s", generationRecords: [
        priced, attempt("old"), attempt("failed", { status: "error", estimatedCostUsd: 50 }),
        attempt("pending", { status: "running", estimatedCostUsd: 10 }),
    ] } });
    const extra = frameNode("other", 100, { metadata: { generationRecords: [priced, attempt("unassigned", { mode: "video", estimatedCostUsd: byRequest })] } });
    const summary = buildCanvasShotGenerationSummaries([shot, extra]).get("s");
    assert.equal(summary?.estimatedCostUsd, 2.625);
    assert.equal(summary?.pricedSuccesses, 1);
    const overall = summarizeCanvasGeneration([shot, extra]);
    assert.equal(overall.estimatedCostUsd, 5.625);
    assert.equal(overall.pricedSuccesses, 2);
    assert.equal(overall.counts.success, 3);
});

test("折叠批次子图的重试计入主图镜头，副本和旧重复记录不增加生成次数", () => {
    const batch = attempt("batch");
    const root = frameNode("root", 0, { metadata: { shotId: "shot", isBatchRoot: true, batchChildIds: ["child"], generationRecords: [batch] } });
    const child = frameNode("child", 120, { metadata: { batchRootId: root.id, generationRecords: [attempt("child-retry", { status: "error" })] } });
    const legacy = frameNode("old-copy", 240, { metadata: { shotId: "other-shot", generationRecords: [batch, attempt("new")] } });
    let serial = 0;
    const { copies } = cloneCanvasNodes([root, child], { x: 0, y: 50 }, () => `copy-${++serial}`);
    const summaries = buildCanvasShotGenerationSummaries([root, child, legacy, ...copies]);
    assert.equal(summaries.get("shot")?.total, 2);
    assert.equal(summaries.get("shot")?.counts.error, 1);
    assert.equal(summaries.get("other-shot")?.total, 1);
    assert.equal(buildCanvasShotGenerationSummaries(copies).size, 0);
    assert.deepEqual(getRecentCanvasGenerationRecords([root, legacy], new Set([legacy.id]), 5).map(({ id }) => id), ["new"]);
});

const videoTask = { id: "task", model: "channel-a::video-model", provider: "openai" as const };
const videoResult = (sourceId: string, recordId: string) => frameNode("result", 120, {
    type: "video" as CanvasNodeData["type"],
    metadata: { status: "loading", videoTaskId: videoTask.id, videoTaskProvider: videoTask.provider, videoTaskModel: videoTask.model, videoTaskRecord: { nodeId: sourceId, recordId } },
});

test("视频续查失败后仍可重试原任务，完成只更新匹配的渠道和尝试", () => {
    const source = frameNode("source", 0, { metadata: {
        shotId: "shot", shotStage: "generating", generationRecords: [
            attempt("pending", { mode: "video", status: "running", finishedAt: undefined }),
            attempt("previous", { mode: "video", status: "cancelled" }),
        ],
    } });
    const result = videoResult(source.id, "pending");
    const nodes = [source, result];
    const markDone = (node: CanvasNodeData): CanvasNodeData => ({ ...node, metadata: { ...node.metadata, status: "success", videoTaskId: undefined, videoTaskRecord: undefined } });
    assert.equal(updateCanvasVideoTask(nodes, result.id, { ...videoTask, model: "other-channel::video-model" }, markDone, { status: "success" }), nodes);
    const paused = updateCanvasVideoTask(nodes, result.id, videoTask, (node) => ({ ...node, metadata: { ...node.metadata, status: "error" } }), { status: "error", unmeasured: true });
    assert.equal(paused[1].metadata?.videoTaskId, videoTask.id);
    assert.equal(paused[0].metadata?.shotStage, "ready");
    assert.equal(paused[0].metadata?.generationRecords?.[0].finishedAt, undefined);
    const resumed = updateCanvasVideoTask(recoverInterruptedCanvasGeneration(paused), result.id, videoTask, markDone, { status: "success" });
    assert.equal(resumed[1].metadata?.status, "success");
    assert.equal(resumed[0].metadata?.shotStage, "completed");
    assert.deepEqual(resumed[0].metadata?.generationRecords?.map(({ id, status }) => [id, status]), [["pending", "success"], ["previous", "cancelled"]]);
    assert.equal(buildCanvasShotGenerationSummaries(resumed).get("shot")?.total, 2);
});

test("刷新结束中断的生成记录但不伪造耗时；可恢复的视频尝试保持运行", () => {
    const source = frameNode("source", 0, { type: "config" as CanvasNodeData["type"], metadata: {
        status: "success", shotStage: "generating", shotId: "shot", generationRecords: [
            attempt("partial-batch", { status: "running", finishedAt: undefined }),
            attempt("remote", { mode: "video", status: "running", finishedAt: undefined }),
        ],
    } });
    const empty = frameNode("empty", 100, { metadata: { status: "loading", shotStage: "generating" } });
    const result = videoResult(source.id, "remote");
    const [restored, invalid, resumed] = recoverInterruptedCanvasGeneration([source, empty, result]);
    assert.equal(restored.metadata?.status, "success");
    assert.equal(restored.metadata?.shotStage, "generating");
    assert.deepEqual(restored.metadata?.generationRecords?.map(({ status, finishedAt }) => [status, finishedAt]), [["error", undefined], ["running", undefined]]);
    assert.equal(invalid.metadata?.status, "error");
    assert.equal(invalid.metadata?.shotStage, "ready");
    assert.equal(resumed, result);
    assert.equal(summarizeCanvasGeneration([restored]).averageMs, null);
    assert.equal(recoverInterruptedCanvasGeneration([source])[0].metadata?.shotStage, "ready");
});

test("复制仍在轮询的节点不继承远端任务，也不丢弃旧媒体", () => {
    const result = videoResult("source", "remote");
    const [pending, regenerating] = cloneCanvasNodes([
        result,
        { ...result, id: "regenerating", metadata: { ...result.metadata, content: "blob:old", storageKey: "video:old", shotStage: "generating" } },
    ], { x: 20, y: 20 }, (() => { let id = 0; return () => `copy-${++id}`; })()).copies;
    assert.equal(pending.metadata?.status, "idle");
    assert.equal(regenerating.metadata?.status, "success");
    assert.equal(regenerating.metadata?.storageKey, "video:old");
    assert.equal(regenerating.metadata?.shotStage, "ready");
    for (const { metadata } of [pending, regenerating]) {
        assert.equal(metadata?.videoTaskId, undefined);
        assert.equal(metadata?.videoTaskProvider, undefined);
        assert.equal(metadata?.videoTaskModel, undefined);
        assert.equal(metadata?.videoTaskRecord, undefined);
    }
});

test("取景产出让镜头就绪，删除成片后不会沿用旧完成态", () => {
    const draft = frameNode("desk", 0, { metadata: { shotStage: "draft" } });
    const capture = frameNode("capture", 100, { metadata: { shotStage: "ready", content: "blob:frame" } });
    const stale = frameNode("config", 200, { metadata: { shotStage: "completed" } });
    const recording = frameNode("preview", 300, { type: "video" as CanvasNodeData["type"], metadata: { content: "blob:preview", directorRecording: true } });
    const final = frameNode("final", 400, { type: "video" as CanvasNodeData["type"], metadata: { content: "blob:final" } });
    assert.equal(resolveCanvasShotStage([draft, capture]), "ready");
    assert.equal(resolveCanvasShotStage([stale, recording]), "ready");
    assert.equal(resolveCanvasShotStage([stale, recording, final]), "completed");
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
