import { create } from "zustand";
import { persist, type PersistStorage, type StorageValue } from "zustand/middleware";

import { nanoid } from "nanoid";
import { appStateStorage } from "@/lib/localforage-storage";
import type { CanvasBackgroundMode } from "@/lib/canvas-theme";
import type { CanvasAssistantSession, CanvasConnection, CanvasNodeData, ViewportTransform } from "../types";
import { createCanvasSaveQueue } from "../utils/canvas-save-queue";

export type CanvasProject = {
    id: string;
    title: string;
    createdAt: string;
    updatedAt: string;
    nodes: CanvasNodeData[];
    connections: CanvasConnection[];
    chatSessions: CanvasAssistantSession[];
    activeChatId: string | null;
    backgroundMode: CanvasBackgroundMode;
    showImageInfo: boolean;
    viewport: ViewportTransform;
};

export type CanvasDeletedProject = {
    id: string;
    deletedAt: string;
};

type CanvasStore = {
    hydrated: boolean;
    loadFailed: boolean;
    saveFailed: boolean;
    projects: CanvasProject[];
    deletedProjects: CanvasDeletedProject[];
    createProject: (title?: string) => string;
    importProject: (project: Partial<CanvasProject>) => string;
    openProject: (id: string) => CanvasProject | null;
    renameProject: (id: string, title: string) => void;
    deleteProjects: (ids: string[]) => void;
    replaceProjects: (projects: CanvasProject[], deletedProjects?: CanvasDeletedProject[]) => void;
    updateProject: (id: string, patch: Partial<Pick<CanvasProject, "nodes" | "connections" | "chatSessions" | "activeChatId" | "backgroundMode" | "showImageInfo" | "viewport">>) => void;
};

const initialViewport: ViewportTransform = { x: 0, y: 0, k: 1 };
const CANVAS_STORE_KEY = "infinite-canvas:canvas_store";
type PersistedCanvasState = Pick<CanvasStore, "projects" | "deletedProjects">;
let queuedPersistState: PersistedCanvasState | null = null;

function warnBeforeLeaving(event: BeforeUnloadEvent) {
    event.preventDefault();
    event.returnValue = "";
}

const canvasSaveQueue = createCanvasSaveQueue<StorageValue<PersistedCanvasState>>(
    async (value) => {
        await appStateStorage.setItem(CANVAS_STORE_KEY, JSON.stringify(value));
    },
    (result) => {
        if (result.ok) window.removeEventListener("beforeunload", warnBeforeLeaving);
        else console.error("[canvas] 本地保存失败", result.error);
        const saveFailed = !result.ok;
        if (useCanvasStore.getState().saveFailed !== saveFailed) useCanvasStore.setState({ saveFailed });
    },
);

export const flushCanvasSave = canvasSaveQueue.flush;

const canvasStorage: PersistStorage<PersistedCanvasState> = {
    getItem: async (name) => {
        if (typeof window === "undefined") return null;
        const value = await appStateStorage.getItem<string>(name);
        if (value === null) return null;
        const parsed = JSON.parse(value) as StorageValue<PersistedCanvasState>;
        if (!Array.isArray(parsed.state?.projects)) throw new Error("本地画布数据格式不正确");
        if (!Array.isArray(parsed.state.deletedProjects)) parsed.state.deletedProjects = [];
        return parsed;
    },
    setItem: (_name, value) => {
        if (typeof window === "undefined" || !useCanvasStore.getState().hydrated) return;
        const nextState = value.state;
        if (queuedPersistState?.projects === nextState.projects && queuedPersistState.deletedProjects === nextState.deletedProjects) return;
        queuedPersistState = nextState;
        window.addEventListener("beforeunload", warnBeforeLeaving);
        canvasSaveQueue.enqueue(value);
    },
    removeItem: (name) => appStateStorage.removeItem(name),
};

export const useCanvasStore = create<CanvasStore>()(
    persist<CanvasStore, [], [], PersistedCanvasState>(
        (set, get) => ({
            hydrated: false,
            loadFailed: false,
            saveFailed: false,
            projects: [],
            deletedProjects: [],
            createProject: (title = "未命名画布") => {
                const now = new Date().toISOString();
                const id = nanoid();
                const project: CanvasProject = {
                    id,
                    title,
                    createdAt: now,
                    updatedAt: now,
                    nodes: [],
                    connections: [],
                    chatSessions: [],
                    activeChatId: null,
                    backgroundMode: "lines",
                    showImageInfo: false,
                    viewport: initialViewport,
                };
                set((state) => ({ projects: [project, ...state.projects] }));
                return id;
            },
            importProject: (source) => {
                const now = new Date().toISOString();
                const project: CanvasProject = {
                    id: nanoid(),
                    title: source.title || "导入画布",
                    createdAt: source.createdAt || now,
                    updatedAt: now,
                    nodes: source.nodes || [],
                    connections: source.connections || [],
                    chatSessions: source.chatSessions || [],
                    activeChatId: source.activeChatId || null,
                    backgroundMode: source.backgroundMode || "lines",
                    showImageInfo: source.showImageInfo || false,
                    viewport: source.viewport || initialViewport,
                };
                set((state) => ({ projects: [project, ...state.projects] }));
                return project.id;
            },
            openProject: (id) => {
                return get().projects.find((item) => item.id === id) || null;
            },
            renameProject: (id, title) =>
                set((state) => ({
                    projects: state.projects.map((project) => (project.id === id ? { ...project, title: title.trim() || project.title, updatedAt: new Date().toISOString() } : project)),
                })),
            deleteProjects: (ids) =>
                set((state) => {
                    const now = new Date().toISOString();
                    const removing = new Set(ids);
                    const projects = state.projects.filter((project) => !removing.has(project.id));
                    const deletedProjects = [...state.deletedProjects.filter((item) => !removing.has(item.id)), ...ids.map((id) => ({ id, deletedAt: now }))];
                    return { projects, deletedProjects };
                }),
            replaceProjects: (projects, deletedProjects) => set((state) => ({ projects, deletedProjects: deletedProjects || state.deletedProjects })),
            updateProject: (id, patch) =>
                set((state) => ({
                    projects: state.projects.map((project) => (project.id === id ? { ...project, ...patch, updatedAt: new Date().toISOString() } : project)),
                })),
        }),
        {
            name: CANVAS_STORE_KEY,
            storage: canvasStorage,
            partialize: (state) => ({ projects: state.projects, deletedProjects: state.deletedProjects }),
            onRehydrateStorage: () => (state, error) => {
                if (!state) {
                    console.error("[canvas] 本地读取失败", error);
                    useCanvasStore.setState({ loadFailed: true });
                    return;
                }
                queuedPersistState = { projects: state.projects, deletedProjects: state.deletedProjects };
                useCanvasStore.setState({ hydrated: true, loadFailed: false });
            },
        },
    ),
);
