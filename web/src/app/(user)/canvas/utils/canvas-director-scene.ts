import type { CanvasNodeData } from "../types";

export const directorObjectLabels = { actor: "角色", prop: "道具", camera: "机位" } as const;
export type DirectorObjectKind = keyof typeof directorObjectLabels;

export type DirectorPosition = { x: number; y: number; z: number };
export type DirectorKeyframe = DirectorPosition & { time: number; yaw: number; pitch?: number; fov?: number };
export type DirectorObject = DirectorPosition & { id: string; name: string; yaw: number; keyframes?: readonly DirectorKeyframe[] } & (
    | { kind: "actor" | "prop"; scale: number }
    | { kind: "camera"; pitch: number; fov: number }
);
export type DirectorScene = readonly DirectorObject[];
export type DirectorOrbitCamera = Omit<Extract<DirectorObject, { kind: "camera" }>, "id" | "keyframes">;

export const directorFieldLimits = {
    x: { min: -30, max: 30 },
    y: { min: 0, max: 12 },
    z: { min: -30, max: 30 },
    yaw: { min: -180, max: 180 },
    pitch: { min: -85, max: 85 },
    fov: { min: 20, max: 100 },
    scale: { min: 0.25, max: 5 },
} as const;

export const maxDirectorOrbitCameras = 12;
export const maxDirectorMotionSeconds = 30;
export const maxDirectorKeyframes = 16;

export function createDirectorObject(scene: DirectorScene, kind: DirectorObjectKind, id: string): DirectorObject {
    const names = new Set(scene.map((item) => item.name));
    const name = nextObjectName(names, directorObjectLabels[kind]);
    const isCamera = kind === "camera";
    const y = isCamera ? 2.6 : 0;
    const z = isCamera ? 6 : kind === "prop" ? -1 : 0;
    const step = isCamera ? -1.25 : 1.25;
    let x = isCamera ? 4 : kind === "prop" ? -1.6 : 0;
    while (Math.abs(x + step) <= directorFieldLimits.x.max && scene.some((object) => object.y === y && object.z === z && Math.abs(object.x - x) < 1)) x += step;

    if (isCamera) return { id, name, kind, x, y, z, yaw: 34, pitch: -13, fov: 46 };
    return { id, name, kind, x, y, z, yaw: 0, scale: 1 };
}

export const defaultDirectorScene: DirectorScene = [
    createDirectorObject([], "actor", "actor-1"),
    createDirectorObject([], "camera", "camera-1"),
];

export function readDirectorDesk(nodes: readonly CanvasNodeData[], nodeId: unknown) {
    const node = typeof nodeId === "string" ? nodes.find((item) => item.id === nodeId && item.type === "director-desk") : undefined;
    if (!node) throw new Error("请指定当前画布中已有的导演台节点 ID。");
    const scene = node.metadata?.directorScene === undefined ? defaultDirectorScene : node.metadata.directorScene;
    if (!isDirectorScene(scene)) throw new Error("无法读取此导演台的场景，请先检查节点数据。");
    return { node, scene };
}

export function editDirectorObject(scene: DirectorScene, id: string, edit: (object: DirectorObject) => DirectorObject): DirectorScene {
    const index = scene.findIndex((object) => object.id === id);
    if (index === -1) return scene;
    const next = edit(scene[index]);
    if (next === scene[index]) return scene;
    return scene.map((object, i) => (i === index ? next : object));
}

export function recordDirectorKeyframe(object: DirectorObject, time: number | null): { object: DirectorObject } | { error: string } {
    const frames = object.keyframes ?? [];
    if (object.kind === "prop") return { error: "只能为角色或机位设置轨迹。" };
    if (time === null || !Number.isFinite(time) || time < 0 || time > maxDirectorMotionSeconds) return { error: `请输入 0–${maxDirectorMotionSeconds} 秒之间的时间。` };
    if (!frames.length && time !== 0) return { error: "请先在 0 秒记录起始姿态。" };
    if (frames.length >= maxDirectorKeyframes && !frames.some((frame) => frame.time === time)) return { error: `每个对象最多 ${maxDirectorKeyframes} 个关键帧。` };
    const { x, y, z, yaw } = object;
    const frame = { time, x, y, z, yaw, ...(object.kind === "camera" ? { pitch: object.pitch, fov: object.fov } : {}) };
    return { object: { ...object, keyframes: [...frames.filter((entry) => entry.time !== time), frame].sort((a, b) => a.time - b.time) } };
}

export function directorMotionDuration(scene: DirectorScene) {
    return scene.reduce((longest, object) => Math.max(longest, object.keyframes?.at(-1)?.time ?? 0), 0);
}

export function applyDirectorKeyframe(object: DirectorObject, { x, y, z, yaw, pitch, fov }: DirectorKeyframe): DirectorObject {
    const position = { x, y, z, yaw };
    return object.kind === "camera" ? { ...object, ...position, pitch: pitch ?? object.pitch, fov: fov ?? object.fov } : { ...object, ...position };
}

export function sampleDirectorMotion(object: DirectorObject, seconds: number): DirectorObject {
    const frames = object.keyframes;
    if (!frames || frames.length < 2) return object;
    const nextIndex = frames.findIndex((frame) => frame.time > seconds);
    if (nextIndex <= 0) return applyDirectorKeyframe(object, nextIndex === 0 ? frames[0] : frames[frames.length - 1]);
    const start = frames[nextIndex - 1];
    const end = frames[nextIndex];
    const progress = (seconds - start.time) / (end.time - start.time);
    const lerp = (a: number, b: number) => a + (b - a) * progress;
    const deltaYaw = (end.yaw - start.yaw + 540) % 360 - 180;
    const yaw = (start.yaw + deltaYaw * progress + 540) % 360 - 180;
    return applyDirectorKeyframe(object, {
        time: seconds, x: lerp(start.x, end.x), y: lerp(start.y, end.y), z: lerp(start.z, end.z), yaw,
        pitch: start.pitch !== undefined && end.pitch !== undefined ? lerp(start.pitch, end.pitch) : undefined,
        fov: start.fov !== undefined && end.fov !== undefined ? lerp(start.fov, end.fov) : undefined,
    });
}

export function planDirectorOrbit(scene: DirectorScene, targetId: string, distance: number | null, height: number | null, count: number | null): { cameras: DirectorOrbitCamera[] } | { error: string } {
    const target = scene.find((object) => object.id === targetId);
    if (!target || target.kind === "camera") return { error: "请选择一个角色或道具作为环绕目标。" };
    if (distance === null || !Number.isFinite(distance) || distance <= 0) return { error: "环绕距离必须大于 0。" };
    if (height === null || !Number.isFinite(height)) return { error: "请输入相对目标中心的机位高度。" };
    if (count === null || !Number.isInteger(count) || count < 1 || count > maxDirectorOrbitCameras) return { error: `机位数量须为 1–${maxDirectorOrbitCameras} 的整数。` };

    const y = target.y + (target.kind === "actor" ? 0.9 : 0.4) * target.scale + height;
    const pitch = -Math.atan2(height, distance) * 180 / Math.PI;
    if (!fitsField(y, "y") || !fitsField(pitch, "pitch")) return { error: "机位高度或俯仰超出场景范围，请调整相对高度或距离。" };
    const names = new Set(scene.map(({ name }) => name));
    const cameras = Array.from({ length: count }, (_, index): DirectorOrbitCamera => {
        const angle = 2 * Math.PI * index / count;
        const yaw = 360 * index / count;
        const name = nextObjectName(names, `${target.name} · 环绕`);
        names.add(name);
        return {
            kind: "camera", name,
            x: target.x + Math.sin(angle) * distance,
            y,
            z: target.z + Math.cos(angle) * distance,
            yaw: yaw > 180 ? yaw - 360 : yaw,
            pitch, fov: 50,
        };
    });
    return cameras.every(({ x, z }) => fitsField(x, "x") && fitsField(z, "z"))
        ? { cameras }
        : { error: "部分机位超出场景范围，请缩短环绕距离或移动目标。" };
}

export function isDirectorScene(value: unknown): value is DirectorScene {
    if (!Array.isArray(value)) return false;
    const ids = new Set<string>();
    return value.every((object: unknown) => {
        if (!object || typeof object !== "object" || !("id" in object) || typeof object.id !== "string" || !object.id || ids.has(object.id)) return false;
        if (!("name" in object) || typeof object.name !== "string" || !object.name.trim() || !("kind" in object)) return false;
        if (!("x" in object) || !fitsField(object.x, "x") || !("y" in object) || !fitsField(object.y, "y") || !("z" in object) || !fitsField(object.z, "z") || !("yaw" in object) || !fitsField(object.yaw, "yaw")) return false;
        if ("keyframes" in object && object.keyframes !== undefined && !validDirectorKeyframes(object.keyframes, object.kind)) return false;
        ids.add(object.id);
        return object.kind === "camera"
            ? "pitch" in object && fitsField(object.pitch, "pitch") && "fov" in object && fitsField(object.fov, "fov")
            : (object.kind === "actor" || object.kind === "prop") && "scale" in object && fitsField(object.scale, "scale");
    });
}

function validDirectorKeyframes(value: unknown, kind: unknown) {
    if (kind === "prop" || !Array.isArray(value) || !value.length || value.length > maxDirectorKeyframes) return false;
    let previous = -1;
    return value.every((frame: unknown, index) => {
        if (!frame || typeof frame !== "object" || !("time" in frame) || typeof frame.time !== "number" || !(frame.time > previous && frame.time <= maxDirectorMotionSeconds) || (index === 0 && frame.time !== 0)) return false;
        if (!("x" in frame) || !fitsField(frame.x, "x") || !("y" in frame) || !fitsField(frame.y, "y") || !("z" in frame) || !fitsField(frame.z, "z") || !("yaw" in frame) || !fitsField(frame.yaw, "yaw")) return false;
        previous = frame.time;
        return kind === "camera" ? "pitch" in frame && fitsField(frame.pitch, "pitch") && "fov" in frame && fitsField(frame.fov, "fov") : !("pitch" in frame) && !("fov" in frame);
    });
}

function nextObjectName(names: Set<string>, prefix: string) {
    let number = 1;
    while (names.has(`${prefix} ${number}`)) number++;
    return `${prefix} ${number}`;
}

function fitsField(value: unknown, field: keyof typeof directorFieldLimits) {
    const { min, max } = directorFieldLimits[field];
    return typeof value === "number" && value >= min && value <= max;
}
