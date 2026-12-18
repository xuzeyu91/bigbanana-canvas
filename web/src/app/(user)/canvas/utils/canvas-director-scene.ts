export const directorObjectLabels = { actor: "角色", prop: "道具", camera: "机位" } as const;
export type DirectorObjectKind = keyof typeof directorObjectLabels;

export type DirectorPosition = { x: number; y: number; z: number };
export type DirectorObject = DirectorPosition & { id: string; name: string; yaw: number } & (
    | { kind: "actor" | "prop"; scale: number }
    | { kind: "camera"; pitch: number; fov: number }
);
export type DirectorScene = readonly DirectorObject[];
export type DirectorOrbitCamera = Omit<Extract<DirectorObject, { kind: "camera" }>, "id">;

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

export function editDirectorObject(scene: DirectorScene, id: string, edit: (object: DirectorObject) => DirectorObject): DirectorScene {
    const index = scene.findIndex((object) => object.id === id);
    if (index === -1) return scene;
    const next = edit(scene[index]);
    if (next === scene[index]) return scene;
    return scene.map((object, i) => (i === index ? next : object));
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
        ids.add(object.id);
        return object.kind === "camera"
            ? "pitch" in object && fitsField(object.pitch, "pitch") && "fov" in object && fitsField(object.fov, "fov")
            : (object.kind === "actor" || object.kind === "prop") && "scale" in object && fitsField(object.scale, "scale");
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
