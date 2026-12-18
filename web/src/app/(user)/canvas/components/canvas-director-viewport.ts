import {
    BoxGeometry, BufferGeometry, Color, CylinderGeometry, DirectionalLight, EquirectangularReflectionMapping, GridHelper, Group, HemisphereLight, Line, LineBasicMaterial, MathUtils,
    Mesh, MeshStandardMaterial, PerspectiveCamera, PlaneGeometry, Scene, SphereGeometry, type Texture, Vector3, WebGLRenderer,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { TransformControls } from "three/addons/controls/TransformControls.js";

import type { CanvasTheme } from "@/lib/canvas-theme";
import { directorFieldLimits, sampleDirectorMotion, type DirectorObject, type DirectorObjectKind, type DirectorOrbitCamera, type DirectorPosition, type DirectorScene } from "../utils/canvas-director-scene";
import { encodeCanvasPng, fitCanvasFrameSize } from "../utils/canvas-frame";
import { createPanoramaTexture, decodePanoramaImage } from "../utils/canvas-panorama-texture";

export function createDirectorViewport(host: HTMLElement, onMove: (id: string, position: DirectorPosition) => void, onError: (error: unknown) => void) {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2", { alpha: false, antialias: true });
    if (!gl) throw new Error("当前设备无法使用 WebGL 2，不能打开 3D 视口。");
    const context = gl;

    const renderer = new WebGLRenderer({ canvas, context });
    canvas.className = "block size-full touch-none cursor-grab active:cursor-grabbing";
    canvas.setAttribute("aria-label", "3D 场景取景画面");
    canvas.setAttribute("role", "img");
    host.append(canvas);
    const controller = new AbortController();
    const scene = new Scene();
    const background = new Color();
    scene.background = background;
    const world = new Group();
    const markers = new Group();
    const geometry = { box: new BoxGeometry(), sphere: new SphereGeometry(1, 18, 12), lens: new CylinderGeometry(1, 1, 1, 16), floor: new PlaneGeometry(200, 200) };
    const materials = {
        actor: new MeshStandardMaterial({ color: "#b87952" }),
        prop: new MeshStandardMaterial({ color: "#4b8184" }),
        camera: new MeshStandardMaterial({ color: "#b29355" }),
        floor: new MeshStandardMaterial(),
    };
    const floor = new Mesh(geometry.floor, materials.floor);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.025;
    const grid = new GridHelper(64, 64, 0xffffff, 0xffffff);
    grid.material.transparent = true;
    grid.material.opacity = 0.32;
    const path = new Line(new BufferGeometry(), new LineBasicMaterial({ depthTest: false }));
    path.renderOrder = 1;
    const keyLight = new DirectionalLight(0xfff1db, 2);
    keyLight.position.set(4, 9, 5);
    scene.add(world, markers, floor, grid, path, keyLight, new HemisphereLight(0xe4efff, 0x736154, 1.65));

    const director = new PerspectiveCamera(45, 16 / 9, 0.05, 240);
    const shot = new PerspectiveCamera(46, 16 / 9, 0.05, 240);
    const captureCamera = shot.clone();
    const transform = new TransformControls(director, canvas);
    const gizmo = transform.getHelper();
    const orbit = new OrbitControls(director, canvas);
    transform.size = 0.8;
    transform.translationSnap = 0.1;
    transform.minY = directorFieldLimits.y.min;
    transform.maxY = directorFieldLimits.y.max;
    orbit.minDistance = 1;
    orbit.maxDistance = 60;
    orbit.maxPolarAngle = Math.PI / 2 - 0.03;
    director.position.set(6, 5, 9);
    orbit.target.set(0, 1, 0);
    orbit.update();
    orbit.saveState();
    scene.add(gizmo);

    const models = new Map<string, { kind: DirectorObjectKind; group: Group }>();
    let objects: DirectorScene = [];
    let cameraId: string | null = null;
    let usingShot = false;
    let playing = false;
    let recording = false;
    let hasPath = false;
    let backdrop: Texture | undefined;
    let frame = 0;

    function makeModel(kind: DirectorObjectKind, id: string) {
        const group = new Group();
        group.name = id;
        function part(shape: "box" | "sphere" | "lens", position: [number, number, number], size: [number, number, number]) {
            const mesh = new Mesh(geometry[shape], materials[kind]);
            mesh.position.set(...position);
            mesh.scale.set(...size);
            group.add(mesh);
            return mesh;
        }
        if (kind === "actor") {
            part("sphere", [0, 1.62, 0], [0.15, 0.19, 0.16]);
            part("box", [0, 1.62, 0.14], [0.07, 0.07, 0.09]);
            part("box", [0, 1.08, 0], [0.43, 0.58, 0.26]);
            for (const sign of [-1, 1]) {
                part("box", [sign * 0.29, 1.06, 0], [0.11, 0.57, 0.12]).rotation.z = sign * 0.15;
                part("box", [sign * 0.11, 0.44, 0], [0.17, 0.78, 0.18]);
                part("box", [sign * 0.11, 0.055, 0.06], [0.18, 0.11, 0.32]);
            }
        } else if (kind === "prop") {
            part("box", [0, 0.4, 0], [1, 0.8, 1]);
        } else {
            part("box", [0, 0, 0.08], [0.43, 0.3, 0.35]);
            part("lens", [0, 0, -0.17], [0.11, 0.28, 0.11]).rotation.x = Math.PI / 2;
        }
        (kind === "camera" ? markers : world).add(group);
        return { kind, group };
    }

    function setPose(group: Group | PerspectiveCamera, object: DirectorObject | DirectorOrbitCamera) {
        group.position.set(object.x, object.y, object.z);
        group.rotation.set(MathUtils.degToRad(object.kind === "camera" ? object.pitch : 0), MathUtils.degToRad(object.yaw), 0, "YXZ");
    }

    function setCamera(camera: PerspectiveCamera, pose: DirectorOrbitCamera) {
        setPose(camera, pose);
        if (camera.fov !== pose.fov) {
            camera.fov = pose.fov;
            camera.updateProjectionMatrix();
        }
    }

    function render(capture = recording, view = usingShot ? shot : director) {
        const width = host.clientWidth;
        if (!width || context.isContextLost()) return false;
        const size = fitCanvasFrameSize(width, window.devicePixelRatio);
        if (canvas.width !== size.width || canvas.height !== size.height) renderer.setSize(size.width, size.height, false);
        grid.visible = markers.visible = !usingShot && !capture;
        path.visible = grid.visible && hasPath;
        gizmo.visible = grid.visible && !playing && Boolean(transform.object);
        renderer.render(scene, view);
        return true;
    }

    function renderSoon() {
        if (frame || controller.signal.aborted) return;
        frame = requestAnimationFrame(() => {
            frame = 0;
            try { render(); } catch (error) { fail(error); }
        });
    }

    function finishMove() {
        const object = transform.object;
        if (!object) return;
        const { x, y, z } = object.position;
        const bound = (value: number, axis: keyof DirectorPosition) => {
            const { min, max } = directorFieldLimits[axis];
            return MathUtils.clamp(Math.round(value * 100) / 100, min, max);
        };
        const next = { x: bound(x, "x"), y: bound(y, "y"), z: bound(z, "z") };
        object.position.set(next.x, next.y, next.z);
        onMove(object.name, next);
    }

    function cancelMove() {
        if (!transform.dragging) return;
        transform.reset();
        transform.pointerUp(null);
    }

    function onContextLost(event: Event) {
        event.preventDefault();
        fail(new Error("3D 图形上下文已断开，请关闭后重新打开导演台。"));
    }

    function fail(error: unknown) {
        if (controller.signal.aborted) return;
        dispose();
        onError(error);
    }

    function setBackdrop(texture?: Texture) {
        backdrop?.dispose();
        backdrop = texture;
        scene.background = texture ?? background;
        floor.visible = !texture;
        renderSoon();
    }

    function applyMotion(time?: number) {
        for (const object of objects) {
            const model = models.get(object.id);
            if (!model || (transform.dragging && transform.object === model.group)) continue;
            const pose = time === undefined ? object : sampleDirectorMotion(object, time);
            setPose(model.group, pose);
            model.group.scale.setScalar(pose.kind === "camera" ? 1 : pose.scale);
            if (pose.kind === "camera" && pose.id === cameraId) setCamera(shot, pose);
        }
    }

    async function playMotion(seconds: number, stop: AbortSignal, captureFrame?: (time: number) => void) {
        controller.signal.throwIfAborted();
        if (playing || transform.dragging || document.hidden) throw new Error("请结束当前操作并保持导演台页面可见后重试。");
        playing = true;
        recording = Boolean(captureFrame);
        transform.enabled = false;
        let request = 0;
        try {
            await new Promise<void>((resolve, reject) => {
                const { signal } = controller;
                const start = performance.now();
                function finish(error?: unknown) {
                    cancelAnimationFrame(request);
                    stop.removeEventListener("abort", onStop);
                    signal.removeEventListener("abort", onAbort);
                    document.removeEventListener("visibilitychange", onVisibility);
                    if (error !== undefined) reject(error);
                    else resolve();
                }
                const onStop = () => finish();
                const onAbort = () => finish(signal.reason);
                const onVisibility = () => { if (document.hidden) finish(new Error("页面已切换到后台，请保持导演台可见后重试。")); };
                const tick = (now: number) => {
                    try {
                        const time = Math.min(seconds, Math.max(0, (now - start) / 1000));
                        applyMotion(time);
                        if (!render()) throw new Error("当前无法绘制取景画面。");
                        captureFrame?.(time);
                        if (time === seconds) finish();
                        else request = requestAnimationFrame(tick);
                    } catch (error) {
                        finish(error);
                    }
                };
                stop.addEventListener("abort", onStop, { once: true });
                signal.addEventListener("abort", onAbort, { once: true });
                document.addEventListener("visibilitychange", onVisibility);
                if (stop.aborted) finish();
                else tick(start);
            });
        } finally {
            playing = recording = false;
            if (!controller.signal.aborted) {
                applyMotion();
                transform.enabled = Boolean(transform.object);
                renderSoon();
            }
        }
    }

    async function captureVideo(seconds: number, stop: AbortSignal) {
        controller.signal.throwIfAborted();
        if (typeof MediaRecorder === "undefined" || typeof canvas.captureStream !== "function") throw new Error("当前浏览器不支持录制 3D 画面，请改用截图。");
        const player = document.createElement("video");
        const mimeType = ["video/webm;codecs=vp8", "video/mp4;codecs=avc1"].find((type) => MediaRecorder.isTypeSupported(type) && player.canPlayType(type));
        if (!mimeType) throw new Error("当前浏览器没有可用的视频编码器，请改用截图。");
        if (playing || transform.dragging || !render(true)) throw new Error("当前无法录制 3D 画面，请完成移动后重试。");
        // Copy each frame before WebGL clears its drawing buffer; keep the encoder size fixed.
        const size = fitCanvasFrameSize(canvas.width, 1, true);
        const output = document.createElement("canvas");
        output.width = size.width;
        output.height = size.height;
        const capture = output.getContext("2d", { alpha: false });
        if (!capture) throw new Error("无法创建视频录制画面，请改用截图。");
        const stream = output.captureStream(30);
        const cancel = new AbortController();
        const { signal } = controller;
        let recorder: MediaRecorder | undefined;
        let stopTimer: number | undefined;
        let removeEncodingListeners: (() => void) | undefined;
        try {
            const encoder = recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 4_000_000 });
            const chunks: Blob[] = [];
            encoder.ondataavailable = ({ data }) => { if (data.size) chunks.push(data); };
            let rejectEncoding: (error: Error) => void = () => {};
            const encoded = new Promise<Blob>((resolve, reject) => {
                rejectEncoding = reject;
                const onAbort = () => reject(signal.reason);
                const onVisibility = () => { if (document.hidden) reject(new Error("页面已切换到后台，请保持导演台可见后重试。")); };
                signal.addEventListener("abort", onAbort, { once: true });
                document.addEventListener("visibilitychange", onVisibility);
                removeEncodingListeners = () => {
                    signal.removeEventListener("abort", onAbort);
                    document.removeEventListener("visibilitychange", onVisibility);
                };
                encoder.onstop = () => {
                    if (chunks.length) resolve(new Blob(chunks, { type: encoder.mimeType.split(";")[0] }));
                    else reject(new Error("没有录制到视频帧，请延长录制后重试。"));
                };
                encoder.onerror = () => reject(new Error("视频编码失败，请重试。"));
            });
            encoder.start();
            const start = performance.now();
            let durationMs = 0;
            let lastFrame = -1;
            const [blob] = await Promise.all([
                encoded,
                playMotion(seconds, AbortSignal.any([stop, cancel.signal]), (time) => {
                    const frame = Math.floor(time * 30);
                    if (frame === lastFrame) return;
                    capture.drawImage(canvas, 0, 0, output.width, output.height);
                    lastFrame = frame;
                }).finally(() => {
                    durationMs = Math.min(seconds * 1000, Math.round(performance.now() - start));
                    if (cancel.signal.aborted || encoder.state === "inactive") return;
                    stopTimer = window.setTimeout(() => rejectEncoding(new Error("视频编码超时，请重试或改用截图。")), 8000);
                    encoder.stop();
                }),
            ]);
            signal.throwIfAborted();
            return { blob, durationMs };
        } catch (error) {
            signal.throwIfAborted();
            throw error;
        } finally {
            window.clearTimeout(stopTimer);
            removeEncodingListeners?.();
            if (recorder) recorder.ondataavailable = recorder.onerror = recorder.onstop = null;
            cancel.abort();
            stream.getTracks().forEach((track) => track.stop());
            renderSoon();
        }
    }

    const observer = new ResizeObserver(renderSoon);
    observer.observe(host);
    canvas.addEventListener("webglcontextlost", onContextLost);
    canvas.addEventListener("pointercancel", cancelMove);
    orbit.addEventListener("change", renderSoon);
    transform.addEventListener("change", renderSoon);
    transform.addEventListener("mouseUp", finishMove);
    transform.addEventListener("dragging-changed", () => { orbit.enabled = !usingShot && !transform.dragging; });

    function dispose() {
        if (controller.signal.aborted) return;
        controller.abort();
        observer.disconnect();
        cancelAnimationFrame(frame);
        canvas.removeEventListener("webglcontextlost", onContextLost);
        canvas.removeEventListener("pointercancel", cancelMove);
        transform.dispose();
        orbit.dispose();
        grid.dispose();
        path.geometry.dispose();
        path.material.dispose();
        backdrop?.dispose();
        Object.values(geometry).forEach((item) => item.dispose());
        Object.values(materials).forEach((item) => item.dispose());
        renderer.dispose();
        renderer.forceContextLoss();
        canvas.remove();
    }

    return {
        signal: controller.signal,
        update(nextObjects: DirectorScene, selectedId: string | undefined, nextCameraId: string | null, theme: CanvasTheme) {
            objects = nextObjects;
            cameraId = nextCameraId;
            const ids = new Set(objects.map(({ id }) => id));
            models.forEach(({ group }, id) => {
                if (ids.has(id)) return;
                group.removeFromParent();
                models.delete(id);
            });
            for (const object of objects) {
                let model = models.get(object.id);
                if (!model || model.kind !== object.kind) {
                    model?.group.removeFromParent();
                    model = makeModel(object.kind, object.id);
                    models.set(object.id, model);
                }
            }
            usingShot = objects.some((object) => object.kind === "camera" && object.id === cameraId);
            if (!playing) applyMotion();
            const keyframes = objects.find((object) => object.id === selectedId)?.keyframes;
            hasPath = Boolean(keyframes && keyframes.length > 1);
            path.geometry.dispose();
            path.geometry = new BufferGeometry().setFromPoints(keyframes?.map(({ x, y, z }) => new Vector3(x, y + 0.04, z)) ?? []);
            path.material.color.set(theme.node.accent);
            const target = !usingShot && selectedId ? models.get(selectedId)?.group : undefined;
            if (transform.object !== target) {
                cancelMove();
                if (target) transform.attach(target);
                else transform.detach();
            }
            transform.enabled = !playing && Boolean(target);
            orbit.enabled = !usingShot && !transform.dragging;
            background.set(theme.canvas.background);
            materials.floor.color.set(theme.node.faint);
            grid.material.color.set(theme.node.muted);
            renderSoon();
        },
        async loadBackdrop(source: string, signal: AbortSignal) {
            const image = await decodePanoramaImage(source, signal);
            signal.throwIfAborted();
            controller.signal.throwIfAborted();
            const texture = createPanoramaTexture(image, renderer.capabilities.maxTextureSize);
            texture.mapping = EquirectangularReflectionMapping;
            setBackdrop(texture);
        },
        clearBackdrop() {
            if (!controller.signal.aborted) setBackdrop();
        },
        reset: () => orbit.reset(),
        playMotion,
        captureVideo,
        capture(pose?: DirectorOrbitCamera) {
            controller.signal.throwIfAborted();
            if (pose) setCamera(captureCamera, pose);
            if (playing || transform.dragging || !render(true, pose ? captureCamera : undefined)) throw new Error("当前无法截取 3D 画面，请完成移动后重试。");
            // Capture before the drawing buffer is cleared; the next frame restores the guides.
            const png = encodeCanvasPng(canvas, "无法编码 3D 截图，请重试。");
            renderSoon();
            return png;
        },
        dispose,
    };
}
