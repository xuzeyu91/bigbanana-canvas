"use client";

import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { App, Button, Input, InputNumber, Popover, Select } from "antd";
import { Box, Camera, Clapperboard, Globe, Orbit, Play, RotateCcw, Square, Trash2, UserRound, Video } from "lucide-react";
import { nanoid } from "nanoid";

import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import type { CanvasNodeData } from "../types";
import { applyDirectorKeyframe, createDirectorObject, defaultDirectorScene, directorFieldLimits, directorMotionDuration, directorObjectLabels, editDirectorObject, isDirectorScene, maxDirectorMotionSeconds, maxDirectorOrbitCameras, planDirectorOrbit, recordDirectorKeyframe, type DirectorObject, type DirectorObjectKind, type DirectorOrbitCamera, type DirectorScene } from "../utils/canvas-director-scene";
import { createDirectorViewport } from "./canvas-director-viewport";

type Props = {
    node: CanvasNodeData;
    backgroundImages: CanvasNodeData[];
    onSceneChange: (nodeId: string, edit: (scene: DirectorScene) => DirectorScene, commitPrevious?: boolean) => void;
    onBackgroundChange: (nodeId: string, imageId?: string) => void;
    onCapture: (nodeId: string, frames: { frame: Blob; name: string }[], signal: AbortSignal) => Promise<void>;
    onRecord: (nodeId: string, video: Blob, durationMs: number, name: string, signal: AbortSignal) => Promise<void>;
};

type BackdropLoad = { source: string; kind: "loading" | "ready" } | { source: string; kind: "error"; message: string };
type DirectorJob = "preview" | "capture" | "record";
const kindIcons = { actor: UserRound, prop: Box, camera: Camera };
const positionFields = [["x", "X · 左右"], ["y", "Y · 高度"], ["z", "Z · 前后"], ["yaw", "转向 · °"]] as const;

export default function CanvasDirectorDesk({ node, backgroundImages, onSceneChange, onBackgroundChange, onCapture, onRecord }: Props) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { message } = App.useApp();
    const storedScene = node.metadata?.directorScene;
    const objects = useMemo(() => storedScene === undefined ? defaultDirectorScene : isDirectorScene(storedScene) ? storedScene : null, [storedScene]);
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [cameraId, setCameraId] = useState<string | null>(null);
    const [ready, setReady] = useState(false);
    const [job, setJob] = useState<DirectorJob | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [orbitOpen, setOrbitOpen] = useState(false);
    const [backdropLoad, setBackdropLoad] = useState<BackdropLoad | null>(null);
    const hostRef = useRef<HTMLDivElement>(null);
    const viewportRef = useRef<ReturnType<typeof createDirectorViewport> | null>(null);
    const onSceneChangeRef = useRef(onSceneChange);
    const jobRef = useRef<AbortController | null>(null);
    const selected = objects?.find((object) => object.id === selectedId) ?? objects?.[0];
    const camera = objects?.find((object) => object.kind === "camera" && object.id === cameraId);
    const hasScene = objects !== null;
    const nodeId = node.id;
    const backdropId = node.metadata?.directorBackgroundId ?? "";
    const backdrop = backgroundImages.find((image) => image.id === backdropId);
    const backdropSource = backdrop?.metadata?.content;
    const backdropState = backdropLoad?.source === backdropSource ? backdropLoad : null;
    const backdropError = backdropId && (!backdrop ? "全景背景已断开，请重新连线或选择无背景。" : !backdropSource ? "背景图片没有可用的原图。" : backdropState?.kind === "error" ? backdropState.message : null);
    const backdropLoading = ready && backdropSource && (!backdropState || backdropState.kind === "loading");
    const canCapture = ready && (!backdropId || backdropState?.kind === "ready");
    const motionSeconds = objects ? directorMotionDuration(objects) : 0;

    useLayoutEffect(() => {
        onSceneChangeRef.current = onSceneChange;
    }, [onSceneChange]);

    useLayoutEffect(() => {
        const host = hostRef.current;
        if (!host || !hasScene) return;
        function showError(cause: unknown) {
            console.error("[canvas] 3D 导演台失败", cause);
            setReady(false);
            setError(cause instanceof Error ? cause.message : "无法打开 3D 导演台，请重试。");
        }
        try {
            const viewport = createDirectorViewport(host, (id, position) => {
                onSceneChangeRef.current(nodeId, (scene) => editDirectorObject(scene, id, (object) => (
                    object.x === position.x && object.y === position.y && object.z === position.z ? object : { ...object, ...position }
                )));
            }, showError);
            viewportRef.current = viewport;
            setError(null);
            setReady(true);
            return () => {
                viewportRef.current = null;
                viewport.dispose();
            };
        } catch (cause) {
            showError(cause);
        }
    }, [hasScene, nodeId]);

    useLayoutEffect(() => {
        if (objects && !viewportRef.current?.signal.aborted) viewportRef.current?.update(objects, selected?.id, camera?.id ?? null, theme);
    }, [camera?.id, objects, selected?.id, theme]);

    useLayoutEffect(() => {
        const viewport = viewportRef.current;
        if (!hasScene || !ready || !viewport || !backdropSource) {
            setBackdropLoad(null);
            return;
        }
        const controller = new AbortController();
        const { signal } = controller;
        setBackdropLoad({ source: backdropSource, kind: "loading" });
        void viewport.loadBackdrop(backdropSource, signal).then(() => {
            if (!signal.aborted && !viewport.signal.aborted) setBackdropLoad({ source: backdropSource, kind: "ready" });
        }, (cause: unknown) => {
            if (signal.aborted || viewport.signal.aborted) return;
            console.warn("[canvas] 3D 全景背景读取失败", cause);
            setBackdropLoad({ source: backdropSource, kind: "error", message: cause instanceof Error ? cause.message : "无法加载全景背景，请选择其他图片。" });
        });
        return () => {
            controller.abort();
            viewport.clearBackdrop();
        };
    }, [backdropSource, hasScene, ready]);

    function addObject(kind: DirectorObjectKind) {
        const id = nanoid();
        onSceneChange(nodeId, (scene) => [...scene, createDirectorObject(scene, kind, id)]);
        setSelectedId(id);
    }

    function editObject(edit: (object: DirectorObject) => DirectorObject, commitPrevious = false) {
        if (selected) onSceneChange(nodeId, (scene) => editDirectorObject(scene, selected.id, edit), commitPrevious);
    }

    function removeSelected() {
        if (!selected) return;
        onSceneChange(nodeId, (scene) => scene.filter((object) => object.id !== selected.id));
        if (selected.id === cameraId) setCameraId(null);
        setSelectedId(null);
    }

    function addOrbit(cameras: DirectorOrbitCamera[]) {
        const additions = cameras.map((pose) => ({ ...pose, id: nanoid() }));
        onSceneChange(nodeId, (scene) => [...scene, ...additions], true);
        setSelectedId(additions[0]?.id ?? null);
        setCameraId(null);
        setOrbitOpen(false);
    }

    async function runJob(kind: DirectorJob, run: (viewport: NonNullable<typeof viewportRef.current>, stop: AbortSignal) => Promise<void>) {
        const viewport = viewportRef.current;
        if (!canCapture || !viewport || viewport.signal.aborted || jobRef.current) return;
        const stop = new AbortController();
        jobRef.current = stop;
        setJob(kind);
        try {
            await run(viewport, stop.signal);
        } catch (cause) {
            if (viewport.signal.aborted && cause === viewport.signal.reason) return;
            console.error("[canvas] 3D 取景操作失败", cause);
            message.error(cause instanceof Error ? cause.message : "3D 取景操作失败，请重试。");
        } finally {
            jobRef.current = null;
            if (viewportRef.current === viewport) setJob(null);
        }
    }

    function saveFrames(poses?: DirectorOrbitCamera[]) {
        setOrbitOpen(false);
        void runJob("capture", async (viewport) => {
            const frames = [];
            if (poses) {
                for (const pose of poses) frames.push({ frame: await viewport.capture(pose), name: pose.name });
            } else frames.push({ frame: await viewport.capture(), name: camera?.name ?? "导演视角" });
            viewport.signal.throwIfAborted();
            await onCapture(nodeId, frames, viewport.signal);
        });
    }

    function record() {
        void runJob("record", async (viewport, stop) => {
            const { blob, durationMs } = await viewport.captureVideo(motionSeconds || 5, stop);
            await onRecord(nodeId, blob, durationMs, camera?.name ?? "导演视角", viewport.signal);
        });
    }

    if (!objects) return <p role="alert" className="py-8 text-center">无法读取此节点的 3D 场景。原有数据未被修改。</p>;

    return (
        <div data-canvas-no-zoom className="grid max-h-[calc(100dvh-116px)] gap-4 overflow-y-auto md:grid-cols-[minmax(0,1fr)_236px]">
            <section aria-label="取景视口" className="min-w-0 space-y-3">
                <div className="flex min-h-8 flex-wrap items-center justify-between gap-2">
                    <div className="inline-flex min-w-0 items-center gap-2 text-sm font-medium">
                        {camera ? <Camera className="size-4 shrink-0" /> : <Clapperboard className="size-4 shrink-0" />}
                        <span className="truncate">{camera ? `机位 · ${camera.name}` : "导演视角"}</span>
                    </div>
                    <div className="flex flex-wrap gap-1">
                        <Popover
                            title="环绕目标布置机位"
                            trigger="click"
                            placement="bottomRight"
                            open={orbitOpen}
                            onOpenChange={setOrbitOpen}
                            content={orbitOpen ? <DirectorOrbitForm scene={objects} defaultTargetId={selected?.id} onAdd={addOrbit} onCapture={canCapture ? saveFrames : undefined} onCancel={() => setOrbitOpen(false)} /> : null}
                        >
                            <Button size="small" disabled={Boolean(job)} aria-expanded={orbitOpen} icon={<Orbit className="size-3.5" />}>环绕机位</Button>
                        </Popover>
                        {camera ? (
                            <Button size="small" disabled={Boolean(job)} onClick={() => setCameraId(null)}>返回导演视角</Button>
                        ) : (
                            <Button size="small" type="text" disabled={!ready || Boolean(job)} icon={<RotateCcw className="size-3.5" />} onClick={() => viewportRef.current?.reset()}>重置视角</Button>
                        )}
                    </div>
                </div>
                <div className="relative aspect-video overflow-hidden rounded-lg border" style={{ background: theme.canvas.background, borderColor: theme.node.stroke }}>
                    <div ref={hostRef} className="absolute inset-0" />
                    {!ready ? (
                        <p role={error ? "alert" : "status"} className="absolute inset-0 grid place-content-center px-4 text-center text-sm" style={{ color: theme.node.muted }}>
                            {error ?? "正在打开 3D 视口…"}
                        </p>
                    ) : null}
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs leading-5" style={{ color: theme.node.muted }}>
                        {camera ? "按机位参数取景，截图不包含辅助标记。" : "拖动空白处环绕，滚轮缩放；拖动坐标轴移动选中对象。"}
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                        {job === "preview" ? <Button icon={<Square className="size-3.5" />} onClick={() => jobRef.current?.abort()}>停止预演</Button> : (
                            <Button disabled={!canCapture || !motionSeconds || Boolean(job)} icon={<Play className="size-3.5" />} onClick={() => void runJob("preview", (viewport, stop) => viewport.playMotion(motionSeconds, stop))}>预演轨迹</Button>
                        )}
                        {job === "record" ? <Button danger icon={<Square className="size-3.5" />} onClick={() => jobRef.current?.abort()}>结束并保存录像</Button> : (
                            <Button disabled={!canCapture || Boolean(job)} icon={<Video className="size-3.5" />} onClick={record}>录制 {motionSeconds || 5} 秒</Button>
                        )}
                        <Button type="primary" disabled={!canCapture || Boolean(job)} loading={job === "capture"} icon={<Camera className="size-4" />} onClick={() => saveFrames()}>截图到画布</Button>
                    </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 border-t pt-3" style={{ borderColor: theme.node.stroke }}>
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium"><Globe className="size-3.5" />全景背景</span>
                    <Select<string>
                        size="small"
                        aria-label="全景背景"
                        className="w-48 max-w-full"
                        value={backdropId}
                        disabled={Boolean(job) || (!backgroundImages.length && !backdropId)}
                        options={[
                            { value: "", label: "无背景" },
                            ...backgroundImages.map((image) => ({ value: image.id, label: image.title })),
                            ...(backdropId && !backdrop ? [{ value: backdropId, label: "原背景（已断开）", disabled: true }] : []),
                        ]}
                        onChange={(id) => onBackgroundChange(nodeId, id || undefined)}
                    />
                    {backdropError ? <p role="alert" className="basis-full text-xs text-destructive">{backdropError}</p> : backdropLoading ? (
                        <p role="status" className="text-xs" style={{ color: theme.node.muted }}>正在读取全景背景…</p>
                    ) : !backgroundImages.length ? (
                        <p className="text-xs" style={{ color: theme.node.muted }}>将 2:1 全景图片连到导演台左侧。</p>
                    ) : null}
                </div>
            </section>

            <aside aria-label="场景对象" className="min-w-0 space-y-3 border-t pt-3 md:border-t-0 md:border-l md:pt-0 md:pl-4" style={{ borderColor: theme.node.stroke }}>
              <fieldset disabled={Boolean(job)} className="min-w-0 space-y-3">
                <div className="flex items-center justify-between gap-2">
                    <h3 className="m-0 text-sm font-medium">场景对象</h3>
                    <span className="text-xs tabular-nums" style={{ color: theme.node.muted }}>{objects.length} 个</span>
                </div>
                <div className="grid grid-cols-3 gap-1">
                    {(Object.keys(directorObjectLabels) as DirectorObjectKind[]).map((kind) => (
                        <Button key={kind} size="small" onClick={() => addObject(kind)}>+ {directorObjectLabels[kind]}</Button>
                    ))}
                </div>
                <div className="thin-scrollbar max-h-36 space-y-0.5 overflow-y-auto" role="group" aria-label="选择对象">
                    {objects.length ? objects.map((object) => {
                        const Icon = kindIcons[object.kind];
                        const active = selected?.id === object.id;
                        return (
                            <Button key={object.id} block size="small" variant={active ? "filled" : "text"} color="default" aria-pressed={active} className="!justify-start !gap-2" icon={<Icon className="size-3.5" />} onClick={() => setSelectedId(object.id)}>
                                <span className="truncate">{object.name}</span>
                            </Button>
                        );
                    }) : <p className="py-3 text-center text-xs" style={{ color: theme.node.muted }}>添加对象开始布景</p>}
                </div>
                {selected ? (
                    <div className="space-y-2 border-t pt-3" style={{ borderColor: theme.node.stroke }}>
                        <div className="flex items-end gap-1">
                            <label className="min-w-0 flex-1 space-y-1">
                                <span className="block text-xs" style={{ color: theme.node.muted }}>名称</span>
                                <Input
                                    key={`${selected.id}:${selected.name}`}
                                    size="small"
                                    maxLength={32}
                                    defaultValue={selected.name}
                                    onPressEnter={(event) => event.currentTarget.blur()}
                                    onBlur={(event) => {
                                        const name = event.target.value.trim() || selected.name;
                                        if (name !== selected.name) editObject((object) => ({ ...object, name }));
                                        else event.target.value = name;
                                    }}
                                />
                            </label>
                            <Button size="small" type="text" danger aria-label="移除选中对象" icon={<Trash2 className="size-3.5" />} onClick={removeSelected} />
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                            {positionFields.map(([field, label]) => (
                                <DirectorNumberField key={field} field={field} label={label} value={selected[field]} onChange={(value) => editObject((object) => ({ ...object, [field]: value }))} />
                            ))}
                            {selected.kind === "camera" ? (
                                <>
                                    <DirectorNumberField field="pitch" label="俯仰 · °" value={selected.pitch} onChange={(pitch) => editObject((object) => object.kind === "camera" ? { ...object, pitch } : object)} />
                                    <DirectorNumberField field="fov" label="镜头视野 · °" value={selected.fov} onChange={(fov) => editObject((object) => object.kind === "camera" ? { ...object, fov } : object)} />
                                </>
                            ) : (
                                <DirectorNumberField field="scale" label="缩放" value={selected.scale} onChange={(scale) => editObject((object) => object.kind !== "camera" ? { ...object, scale } : object)} />
                            )}
                        </div>
                        {selected.kind === "camera" ? <Button block size="small" disabled={camera?.id === selected.id} icon={<Camera className="size-3.5" />} onClick={() => setCameraId(selected.id)}>从此机位查看</Button> : null}
                        {selected.kind !== "prop" ? <DirectorMotionEditor key={selected.id} object={selected} onEdit={editObject} /> : null}
                    </div>
                ) : null}
                <p className="text-xs" style={{ color: theme.node.muted }}>场景随画布保存在本机</p>
              </fieldset>
            </aside>
        </div>
    );
}

function DirectorOrbitForm({ scene, defaultTargetId, onAdd, onCapture, onCancel }: { scene: DirectorScene; defaultTargetId?: string; onAdd: (cameras: DirectorOrbitCamera[]) => void; onCapture?: (cameras: DirectorOrbitCamera[]) => void; onCancel: () => void }) {
    const targets = scene.filter((object) => object.kind !== "camera");
    const [targetId, setTargetId] = useState(() => targets.some((item) => item.id === defaultTargetId) ? defaultTargetId : targets[0]?.id);
    const [distance, setDistance] = useState<number | null>(6);
    const [height, setHeight] = useState<number | null>(1.5);
    const [count, setCount] = useState<number | null>(4);
    const plan = planDirectorOrbit(scene, targetId ?? "", distance, height, count);
    return (
        <form className="grid w-64 max-w-[calc(100vw-64px)] gap-2.5" onSubmit={(event) => {
            event.preventDefault();
            if ("cameras" in plan) onAdd(plan.cameras);
        }}>
            <label className="space-y-1">
                <span className="block text-xs opacity-70">环绕目标</span>
                <Select<string> size="small" aria-label="环绕目标" className="relative w-full" value={targetId} placeholder="选择角色或道具" options={targets.map((item) => ({ value: item.id, label: item.name }))} getPopupContainer={(trigger) => trigger.parentElement ?? trigger} onChange={setTargetId} />
            </label>
            <div className="grid grid-cols-2 gap-2">
                <label className="space-y-1">
                    <span className="block text-xs opacity-70">环绕距离</span>
                    <InputNumber<number> size="small" className="!w-full" value={distance} step={0.5} onChange={setDistance} />
                </label>
                <label className="space-y-1">
                    <span className="block text-xs opacity-70">相对高度</span>
                    <InputNumber<number> size="small" className="!w-full" value={height} step={0.5} onChange={setHeight} />
                </label>
            </div>
            <label className="space-y-1">
                <span className="block text-xs opacity-70">机位数量（1–{maxDirectorOrbitCameras}）</span>
                <InputNumber<number> size="small" className="!w-full" value={count} onChange={setCount} />
            </label>
            <div className="flex gap-1">
                <Button size="small" onClick={() => setCount(4)}>四方位</Button>
                <Button size="small" onClick={() => setCount(12)}>十二方位</Button>
            </div>
            {"error" in plan ? <p role="alert" className="text-xs text-destructive">{plan.error}</p> : <p className="text-xs opacity-70">{plan.cameras.length} 个等距方位。可添加机位，或仅将当前布景按这些方位截图。</p>}
            <div className="flex justify-end gap-2">
                <Button size="small" onClick={onCancel}>取消</Button>
                <Button size="small" disabled={!onCapture || "error" in plan} onClick={() => { if ("cameras" in plan) onCapture?.(plan.cameras); }}>批量截图</Button>
                <Button size="small" type="primary" htmlType="submit" disabled={"error" in plan}>添加机位</Button>
            </div>
        </form>
    );
}

function DirectorMotionEditor({ object, onEdit }: { object: DirectorObject; onEdit: (edit: (object: DirectorObject) => DirectorObject, commitPrevious?: boolean) => void }) {
    const { message } = App.useApp();
    const frames = object.keyframes ?? [];
    const [time, setTime] = useState<number | null>(() => frames.length ? Math.min(frames[frames.length - 1].time + 2, maxDirectorMotionSeconds) : 0);
    return (
        <details className="space-y-2 rounded-md border border-current/15 p-2" open={frames.length > 0 || undefined}>
            <summary className="cursor-pointer text-xs font-medium">运动轨迹{frames.length ? ` · ${frames.length} 帧` : ""}</summary>
            <p className="text-[11px] leading-relaxed opacity-60">先记录 0 秒姿态；移动角色或调整机位后，填写下一时刻并记录。点击时间可恢复该姿态。</p>
            <div className="flex flex-wrap gap-1">
                {frames.map((frame) => (
                    <span key={frame.time} className="inline-flex items-center">
                        <Button size="small" type="text" onClick={() => { onEdit((current) => applyDirectorKeyframe(current, frame)); setTime(frame.time); }}>{frame.time} 秒</Button>
                        {frame.time ? <Button size="small" type="text" aria-label={`删除 ${frame.time} 秒关键帧`} icon={<Trash2 className="size-3" />} onClick={() => onEdit((current) => ({ ...current, keyframes: current.keyframes?.filter((item) => item.time !== frame.time) }), true)} /> : null}
                    </span>
                ))}
            </div>
            <label className="block text-xs">
                <span className="block opacity-70">关键帧时间 · 秒</span>
                <InputNumber<number> className="!w-full" size="small" min={0} max={maxDirectorMotionSeconds} step={0.5} precision={2} value={time} onChange={setTime} />
            </label>
            <div className="flex flex-wrap gap-1">
                <Button size="small" onClick={() => {
                    const result = recordDirectorKeyframe(object, time);
                    if ("error" in result) { message.warning(result.error); return; }
                    onEdit(() => result.object, true);
                    if (time !== null) setTime(Math.min(time + 2, maxDirectorMotionSeconds));
                }}>记录姿态</Button>
                {frames.length ? <Button size="small" type="text" onClick={() => { onEdit((current) => ({ ...current, keyframes: undefined }), true); setTime(0); }}>清除轨迹</Button> : null}
            </div>
        </details>
    );
}

function DirectorNumberField({ field, label, value, onChange }: { field: keyof typeof directorFieldLimits; label: string; value: number; onChange: (value: number) => void }) {
    const isAngle = field === "yaw" || field === "pitch" || field === "fov";
    return (
        <label className="min-w-0 space-y-1 text-xs">
            <span className="block opacity-70">{label}</span>
            <InputNumber<number>
                className="!w-full"
                size="small"
                value={value}
                {...directorFieldLimits[field]}
                step={isAngle ? 1 : 0.1}
                precision={isAngle ? 0 : 2}
                onChange={(next) => { if (next !== null && next !== value) onChange(next); }}
            />
        </label>
    );
}
