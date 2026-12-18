"use client";

import { useEffect, useRef, useState } from "react";
import { App, Button } from "antd";
import { Camera, Minus, Plus, RotateCcw } from "lucide-react";
import { MathUtils, Mesh, MeshBasicMaterial, PerspectiveCamera, RepeatWrapping, Scene, SphereGeometry, SRGBColorSpace, Texture, WebGLRenderer } from "three";

import { adjustPanoramaView, defaultPanoramaView, fitPanoramaFrameSize, fitPanoramaTextureSize, isEquirectangularSize, type PanoramaView } from "../utils/canvas-panorama";

type Props = {
    source: string;
    onBack: () => void;
    onCapture: (frame: Blob, signal: AbortSignal) => Promise<void>;
};

type Session = {
    signal: AbortSignal;
    move: (delta: Partial<PanoramaView>) => void;
    reset: () => void;
    capture: () => Promise<Blob>;
};

const keys: Partial<Record<string, Partial<PanoramaView>>> = {
    ArrowLeft: { yaw: 8 },
    ArrowRight: { yaw: -8 },
    ArrowUp: { pitch: 8 },
    ArrowDown: { pitch: -8 },
    "+": { fov: -5 },
    "-": { fov: 5 },
};

export default function CanvasPanoramaView({ source, onBack, onCapture }: Props) {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const sessionRef = useRef<Session | null>(null);
    const pointerRef = useRef<{ id: number; x: number; y: number } | null>(null);
    const savingRef = useRef(false);
    const [phase, setPhase] = useState<{ kind: "loading" | "ready" } | { kind: "error"; message: string }>({ kind: "loading" });
    const [saving, setSaving] = useState(false);
    const { message } = App.useApp();

    useEffect(() => {
        const element = canvasRef.current;
        if (!element) return;
        const canvas = element;

        const controller = new AbortController();
        const { signal } = controller;
        const image = new Image();
        const scene = new Scene();
        const camera = new PerspectiveCamera(defaultPanoramaView.fov, 16 / 9, 0.01, 10);
        let view = defaultPanoramaView;
        let renderer: WebGLRenderer | undefined;
        let geometry: SphereGeometry | undefined;
        let material: MeshBasicMaterial | undefined;
        let texture: Texture | undefined;
        let observer: ResizeObserver | undefined;
        let frame = 0;

        function dispose() {
            if (signal.aborted) return;
            controller.abort();
            sessionRef.current = null;
            pointerRef.current = null;
            canvas.removeEventListener("wheel", onWheel);
            canvas.removeEventListener("webglcontextlost", onContextLost);
            cancelAnimationFrame(frame);
            observer?.disconnect();
            image.removeAttribute("src");
            material?.dispose();
            geometry?.dispose();
            texture?.dispose();
            renderer?.dispose();
            renderer?.forceContextLoss();
        }

        function fail(error: unknown) {
            if (signal.aborted) return;
            console.error("[canvas] 全景查看失败", error);
            dispose();
            setSaving(false);
            setPhase({ kind: "error", message: error instanceof Error ? error.message : "无法打开全景图，请重试。" });
        }

        function onContextLost() {
            fail(new Error("全景图形上下文已断开，请返回图片后重新打开。"));
        }

        function render() {
            signal.throwIfAborted();
            const width = canvas.clientWidth;
            if (!renderer || !width) return false;
            const size = fitPanoramaFrameSize(width, window.devicePixelRatio);
            if (canvas.width !== size.width || canvas.height !== size.height) renderer.setSize(size.width, size.height, false);
            camera.fov = view.fov;
            camera.updateProjectionMatrix();
            camera.rotation.set(MathUtils.degToRad(view.pitch), MathUtils.degToRad(view.yaw + 90), 0, "YXZ");
            renderer.render(scene, camera);
            return true;
        }

        function renderSoon() {
            if (frame || signal.aborted) return;
            frame = requestAnimationFrame(() => {
                frame = 0;
                try { render(); } catch (error) { fail(error); }
            });
        }

        function move(delta: Partial<PanoramaView>) {
            view = adjustPanoramaView(view, delta);
            renderSoon();
        }

        function onWheel(event: WheelEvent) {
            event.preventDefault();
            event.stopPropagation();
            move({ fov: event.deltaY * (event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 0.6 : 0.04) });
        }

        async function load() {
            image.crossOrigin = "anonymous";
            image.src = source;
            try {
                await image.decode();
            } catch (error) {
                fail(new Error("无法读取全景原图。若为外链，请先下载后作为本地图片导入。", { cause: error }));
                return;
            }
            if (signal.aborted) return;
            try {
                if (!isEquirectangularSize(image.naturalWidth, image.naturalHeight)) throw new Error("全景查看需要 2:1 等距柱状图片。");
                const context = canvas.getContext("webgl2", { alpha: false, antialias: true });
                if (!context) throw new Error("当前设备无法使用 WebGL 2，仍可返回查看普通图片。");
                renderer = new WebGLRenderer({ canvas, context });
                texture = new Texture(fitTexture(image, renderer.capabilities.maxTextureSize));
                texture.colorSpace = SRGBColorSpace;
                texture.wrapS = RepeatWrapping;
                texture.needsUpdate = true;
                geometry = new SphereGeometry(1, 64, 32).scale(-1, 1, 1);
                material = new MeshBasicMaterial({ map: texture });
                scene.add(new Mesh(geometry, material));
                canvas.addEventListener("wheel", onWheel, { passive: false });
                observer = new ResizeObserver(renderSoon);
                observer.observe(canvas);
                render();
                sessionRef.current = {
                    signal,
                    move,
                    reset: () => { view = defaultPanoramaView; renderSoon(); },
                    capture: () => {
                        // Render immediately before encoding; the WebGL drawing buffer is not preserved.
                        if (context.isContextLost() || !render()) throw new Error("当前无法截取全景画面，请重新打开。");
                        return new Promise((resolve, reject) => canvas.toBlob((blob) => blob?.size ? resolve(blob) : reject(new Error("无法编码全景截图，请重试。")), "image/png"));
                    },
                };
                setPhase({ kind: "ready" });
            } catch (error) {
                fail(error);
            }
        }

        canvas.addEventListener("webglcontextlost", onContextLost);
        void load();
        return dispose;
    }, [source]);

    async function saveFrame() {
        const session = sessionRef.current;
        if (!session || savingRef.current) return;
        savingRef.current = true;
        setSaving(true);
        try {
            const frame = await session.capture();
            session.signal.throwIfAborted();
            await onCapture(frame, session.signal);
        } catch (error) {
            if (session.signal.aborted && error === session.signal.reason) return;
            console.error("[canvas] 全景截图失败", error);
            message.error(error instanceof Error ? error.message : "全景截图保存失败，请重试。");
        } finally {
            savingRef.current = false;
            if (sessionRef.current === session) setSaving(false);
        }
    }

    const ready = phase.kind === "ready";
    return (
        <div data-canvas-no-zoom className="space-y-3">
            <div className="relative mx-auto aspect-video w-full max-w-[96dvh] overflow-hidden rounded-lg bg-muted">
                <canvas
                    ref={canvasRef}
                    aria-label="全景取景画面，方向键转向，加减键缩放"
                    tabIndex={ready ? 0 : -1}
                    className="absolute inset-0 block size-full touch-none cursor-grab active:cursor-grabbing"
                    onPointerDown={(event) => {
                        if (!ready || event.button !== 0 || pointerRef.current !== null) return;
                        pointerRef.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
                        event.currentTarget.focus({ preventScroll: true });
                        event.currentTarget.setPointerCapture(event.pointerId);
                    }}
                    onPointerMove={(event) => {
                        const pointer = pointerRef.current;
                        if (pointer?.id !== event.pointerId) return;
                        sessionRef.current?.move({ yaw: (event.clientX - pointer.x) * 0.25, pitch: (event.clientY - pointer.y) * 0.25 });
                        pointer.x = event.clientX;
                        pointer.y = event.clientY;
                    }}
                    onLostPointerCapture={(event) => {
                        if (pointerRef.current?.id === event.pointerId) pointerRef.current = null;
                    }}
                    onKeyDown={(event) => {
                        const delta = keys[event.key];
                        if (!delta && event.key !== " ") return;
                        event.preventDefault();
                        event.stopPropagation();
                        if (delta) sessionRef.current?.move(delta);
                    }}
                />
                {!ready ? (
                    <div className="absolute inset-0 grid place-items-center px-4 text-center text-sm text-muted-foreground" role={phase.kind === "error" ? "alert" : "status"}>
                        {phase.kind === "error" ? phase.message : "正在读取全景原图…"}
                    </div>
                ) : null}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-muted-foreground">拖动转向 · 滚轮缩放 · 16:9 PNG</span>
                <div className="flex flex-wrap gap-1.5">
                    <Button type="text" disabled={!ready} aria-label="缩小取景" icon={<Minus className="size-4" />} onClick={() => sessionRef.current?.move({ fov: 5 })} />
                    <Button type="text" disabled={!ready} aria-label="放大取景" icon={<Plus className="size-4" />} onClick={() => sessionRef.current?.move({ fov: -5 })} />
                    <Button type="text" disabled={!ready} aria-label="重置视角" icon={<RotateCcw className="size-4" />} onClick={() => sessionRef.current?.reset()} />
                    <Button onClick={onBack}>返回图片</Button>
                    <Button type="primary" disabled={!ready} loading={saving} icon={<Camera className="size-4" />} onClick={() => void saveFrame()}>截图到画布</Button>
                </div>
            </div>
        </div>
    );
}

function fitTexture(image: HTMLImageElement, maxTextureSize: number) {
    const size = fitPanoramaTextureSize(image.naturalWidth, maxTextureSize);
    if (size.width === image.naturalWidth) return image;
    const canvas = document.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("无法缩放全景原图，请导入较小的图片。");
    context.drawImage(image, 0, 0, size.width, size.height);
    return canvas;
}
