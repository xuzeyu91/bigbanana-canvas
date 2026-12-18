import {
    BoxGeometry, Color, CylinderGeometry, DirectionalLight, EquirectangularReflectionMapping, GridHelper, Group, HemisphereLight, MathUtils,
    Mesh, MeshStandardMaterial, PerspectiveCamera, PlaneGeometry, Scene, SphereGeometry, type Texture, WebGLRenderer,
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { TransformControls } from "three/addons/controls/TransformControls.js";

import type { CanvasTheme } from "@/lib/canvas-theme";
import { directorFieldLimits, type DirectorObject, type DirectorObjectKind, type DirectorPosition, type DirectorScene } from "../utils/canvas-director-scene";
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
    const keyLight = new DirectionalLight(0xfff1db, 2);
    keyLight.position.set(4, 9, 5);
    scene.add(world, markers, floor, grid, keyLight, new HemisphereLight(0xe4efff, 0x736154, 1.65));

    const director = new PerspectiveCamera(45, 16 / 9, 0.05, 240);
    const shot = new PerspectiveCamera(46, 16 / 9, 0.05, 240);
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
    let usingShot = false;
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

    function setPose(group: Group | PerspectiveCamera, object: DirectorObject) {
        group.position.set(object.x, object.y, object.z);
        group.rotation.set(MathUtils.degToRad(object.kind === "camera" ? object.pitch : 0), MathUtils.degToRad(object.yaw), 0, "YXZ");
    }

    function render(capture = false) {
        const width = host.clientWidth;
        if (!width || context.isContextLost()) return false;
        const size = fitCanvasFrameSize(width, window.devicePixelRatio);
        if (canvas.width !== size.width || canvas.height !== size.height) renderer.setSize(size.width, size.height, false);
        grid.visible = markers.visible = !usingShot && !capture;
        gizmo.visible = !usingShot && !capture && Boolean(transform.object);
        renderer.render(scene, usingShot ? shot : director);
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
        backdrop?.dispose();
        Object.values(geometry).forEach((item) => item.dispose());
        Object.values(materials).forEach((item) => item.dispose());
        renderer.dispose();
        renderer.forceContextLoss();
        canvas.remove();
    }

    return {
        signal: controller.signal,
        update(objects: DirectorScene, selectedId: string | undefined, cameraId: string | null, theme: CanvasTheme) {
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
                if (transform.dragging && transform.object === model.group) continue;
                setPose(model.group, object);
                model.group.scale.setScalar(object.kind === "camera" ? 1 : object.scale);
            }
            const camera = objects.find((object) => object.kind === "camera" && object.id === cameraId);
            usingShot = camera?.kind === "camera";
            if (camera?.kind === "camera") {
                setPose(shot, camera);
                shot.fov = camera.fov;
                shot.updateProjectionMatrix();
            }
            const target = !usingShot && selectedId ? models.get(selectedId)?.group : undefined;
            if (transform.object !== target) {
                cancelMove();
                if (target) transform.attach(target);
                else transform.detach();
            }
            transform.enabled = Boolean(target);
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
        capture() {
            controller.signal.throwIfAborted();
            if (transform.dragging || !render(true)) throw new Error("当前无法截取 3D 画面，请完成移动后重试。");
            // Capture before the drawing buffer is cleared; the next frame restores the guides.
            const png = encodeCanvasPng(canvas, "无法编码 3D 截图，请重试。");
            renderSoon();
            return png;
        },
        dispose,
    };
}
