export const directorObjectLabels = { actor: "角色", prop: "道具", camera: "机位" } as const;
export type DirectorObjectKind = keyof typeof directorObjectLabels;

export type DirectorPosition = { x: number; y: number; z: number };
export type DirectorObject = DirectorPosition & { id: string; name: string; yaw: number } & (
    | { kind: "actor" | "prop"; scale: number }
    | { kind: "camera"; pitch: number; fov: number }
);
export type DirectorScene = readonly DirectorObject[];

export const directorFieldLimits = {
    x: { min: -30, max: 30 },
    y: { min: 0, max: 12 },
    z: { min: -30, max: 30 },
    yaw: { min: -180, max: 180 },
    pitch: { min: -85, max: 85 },
    fov: { min: 20, max: 100 },
    scale: { min: 0.25, max: 5 },
} as const;

export function createDirectorObject(scene: DirectorScene, kind: DirectorObjectKind, id: string): DirectorObject {
    const names = new Set(scene.map((item) => item.name));
    let number = 1;
    let name = `${directorObjectLabels[kind]} ${number}`;
    while (names.has(name)) name = `${directorObjectLabels[kind]} ${++number}`;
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

function fitsField(value: unknown, field: keyof typeof directorFieldLimits) {
    const { min, max } = directorFieldLimits[field];
    return typeof value === "number" && value >= min && value <= max;
}
