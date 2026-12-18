"use client";

import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { App, Button, Input, InputNumber } from "antd";
import { Box, Camera, Clapperboard, RotateCcw, Trash2, UserRound } from "lucide-react";
import { nanoid } from "nanoid";

import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import type { CanvasNodeData } from "../types";
import { createDirectorObject, defaultDirectorScene, directorFieldLimits, directorObjectLabels, editDirectorObject, isDirectorScene, type DirectorObject, type DirectorObjectKind, type DirectorScene } from "../utils/canvas-director-scene";
import { createDirectorViewport } from "./canvas-director-viewport";

type Props = {
    node: CanvasNodeData;
    onSceneChange: (nodeId: string, edit: (scene: DirectorScene) => DirectorScene) => void;
    onCapture: (nodeId: string, frame: Blob, viewName: string, signal: AbortSignal) => Promise<void>;
};

const kindIcons = { actor: UserRound, prop: Box, camera: Camera };
const positionFields = [["x", "X · 左右"], ["y", "Y · 高度"], ["z", "Z · 前后"], ["yaw", "转向 · °"]] as const;

export default function CanvasDirectorDesk({ node, onSceneChange, onCapture }: Props) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { message } = App.useApp();
    const storedScene = node.metadata?.directorScene;
    const objects = useMemo(() => storedScene === undefined ? defaultDirectorScene : isDirectorScene(storedScene) ? storedScene : null, [storedScene]);
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [cameraId, setCameraId] = useState<string | null>(null);
    const [ready, setReady] = useState(false);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const hostRef = useRef<HTMLDivElement>(null);
    const viewportRef = useRef<ReturnType<typeof createDirectorViewport> | null>(null);
    const savingRef = useRef(false);
    const selected = objects?.find((object) => object.id === selectedId) ?? objects?.[0];
    const camera = objects?.find((object) => object.kind === "camera" && object.id === cameraId);
    const hasScene = objects !== null;
    const nodeId = node.id;

    useLayoutEffect(() => {
        const host = hostRef.current;
        if (!host || !hasScene) return;
        function showError(cause: unknown) {
            console.error("[canvas] 3D 导演台失败", cause);
            setReady(false);
            setSaving(false);
            setError(cause instanceof Error ? cause.message : "无法打开 3D 导演台，请重试。");
        }
        try {
            const viewport = createDirectorViewport(host, (id, position) => {
                onSceneChange(nodeId, (scene) => editDirectorObject(scene, id, (object) => (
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
    }, [hasScene, nodeId, onSceneChange]);

    useLayoutEffect(() => {
        if (objects && !viewportRef.current?.signal.aborted) viewportRef.current?.update(objects, selected?.id, camera?.id ?? null, theme);
    }, [camera?.id, objects, selected?.id, theme]);

    function addObject(kind: DirectorObjectKind) {
        const id = nanoid();
        onSceneChange(nodeId, (scene) => [...scene, createDirectorObject(scene, kind, id)]);
        setSelectedId(id);
    }

    function editObject(edit: (object: DirectorObject) => DirectorObject) {
        if (selected) onSceneChange(nodeId, (scene) => editDirectorObject(scene, selected.id, edit));
    }

    function removeSelected() {
        if (!selected) return;
        onSceneChange(nodeId, (scene) => scene.filter((object) => object.id !== selected.id));
        if (selected.id === cameraId) setCameraId(null);
        setSelectedId(null);
    }

    async function saveFrame() {
        const viewport = viewportRef.current;
        if (!viewport || viewport.signal.aborted || savingRef.current) return;
        savingRef.current = true;
        setSaving(true);
        try {
            const png = await viewport.capture();
            viewport.signal.throwIfAborted();
            await onCapture(nodeId, png, camera?.name ?? "导演视角", viewport.signal);
        } catch (cause) {
            if (viewport.signal.aborted && cause === viewport.signal.reason) return;
            console.error("[canvas] 3D 截图保存失败", cause);
            message.error(cause instanceof Error ? cause.message : "3D 截图保存失败，请重试。");
        } finally {
            savingRef.current = false;
            if (viewportRef.current === viewport) setSaving(false);
        }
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
                    {camera ? (
                        <Button size="small" onClick={() => setCameraId(null)}>返回导演视角</Button>
                    ) : (
                        <Button size="small" type="text" disabled={!ready} icon={<RotateCcw className="size-3.5" />} onClick={() => viewportRef.current?.reset()}>重置视角</Button>
                    )}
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
                    <Button type="primary" disabled={!ready} loading={saving} icon={<Camera className="size-4" />} onClick={() => void saveFrame()}>截图到画布</Button>
                </div>
            </section>

            <aside aria-label="场景对象" className="min-w-0 space-y-3 border-t pt-3 md:border-t-0 md:border-l md:pt-0 md:pl-4" style={{ borderColor: theme.node.stroke }}>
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
                    </div>
                ) : null}
                <p className="text-xs" style={{ color: theme.node.muted }}>场景随画布保存在本机</p>
            </aside>
        </div>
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
