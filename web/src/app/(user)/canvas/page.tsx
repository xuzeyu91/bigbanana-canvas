"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { App, Button } from "antd";
import { Download, FileUp, Plus } from "lucide-react";

import { bootstrapNewApiSession } from "@/services/new-api-service";
import { useConfigStore } from "@/stores/use-config-store";
import { CanvasDeleteProjectsDialog } from "./components/canvas-delete-projects-dialog";
import { CanvasProjectCard } from "./components/canvas-project-card";
import { useCanvasStore } from "./stores/use-canvas-store";
import { useCanvasUiStore } from "./stores/use-canvas-ui-store";
import { exportCanvasProjects, importCanvasProjects } from "./utils/canvas-export";

export default function CanvasPage() {
    const { message } = App.useApp();
    const router = useRouter();
    const inputRef = useRef<HTMLInputElement>(null);
    const hydrated = useCanvasStore((state) => state.hydrated);
    const projects = useCanvasStore((state) => state.projects);
    const createProject = useCanvasStore((state) => state.createProject);
    const importProject = useCanvasStore((state) => state.importProject);
    const openConfigDialog = useConfigStore((state) => state.openConfigDialog);
    const selectedIds = useCanvasUiStore((state) => state.selectedProjectIds);
    const setDeleteIds = useCanvasUiStore((state) => state.setDeleteProjectIds);
    const firstProjectId = projects[0]?.id;
    const checkingSessionRef = useRef(false);

    const hasLocalApiKey = () => {
        const state = useConfigStore.getState();
        return Boolean(state.config.apiKey.trim() || state.config.channels.some((channel) => channel.apiKey.trim()));
    };

    useEffect(() => {
        if (!hydrated || !firstProjectId) return;
        const targetPath = `/canvas/${firstProjectId}`;
        const prefetch = () => {
            void router.prefetch(targetPath);
        };
        if (typeof window === "undefined") return;
        if ("requestIdleCallback" in window) {
            const idleId = window.requestIdleCallback(prefetch, { timeout: 1200 });
            return () => window.cancelIdleCallback(idleId);
        }
        const timer = window.setTimeout(prefetch, 180);
        return () => window.clearTimeout(timer);
    }, [firstProjectId, hydrated, router]);

    const ensureAccountReady = async () => {
        if (hasLocalApiKey()) return true;
        if (checkingSessionRef.current) return false;
        checkingSessionRef.current = true;
        try {
            const session = await bootstrapNewApiSession();
            if (session?.userId) return true;
            message.warning("请先在账号中心登录同步 Key，或在渠道页手动填写 API Key");
            openConfigDialog(true);
            return false;
        } catch {
            message.warning("请先在账号中心登录同步 Key，或在渠道页手动填写 API Key");
            openConfigDialog(true);
            return false;
        } finally {
            checkingSessionRef.current = false;
        }
    };

    const enterProject = async (id: string) => {
        if (!(await ensureAccountReady())) return;
        router.push(`/canvas/${id}`);
    };
    const createAndEnter = async () => {
        if (!(await ensureAccountReady())) return;
        const id = createProject(`BigBanana Canvas ${projects.length + 1}`);
        router.push(`/canvas/${id}`);
    };
    const exportSelected = async () => {
        try {
            const { missingMedia } = await exportCanvasProjects(projects.filter((project) => selectedIds.includes(project.id)), `BigBanana Canvas-${selectedIds.length}个项目`);
            if (missingMedia) message.warning(`画布备份已生成，但有 ${missingMedia} 处本地媒体缺失。`);
        } catch (error) {
            console.error("[canvas] 导出画布失败", error);
            message.error("无法导出画布，请重试。");
        }
    };
    const importCanvas = async (file?: File) => {
        if (!file) return;
        try {
            const { projects: imported, missingMedia } = await importCanvasProjects(file);
            imported.forEach(importProject);
            if (missingMedia) message.warning(`已导入 ${imported.length} 个画布，但有 ${missingMedia} 个本地媒体文件缺失。`);
            else message.success(`已导入 ${imported.length} 个画布`);
        } catch (error) {
            console.error("[canvas] 导入画布备份失败", error);
            message.error("导入失败，请选择有效的画布压缩包");
        } finally {
            if (inputRef.current) inputRef.current.value = "";
        }
    };

    return (
        <main className="h-full overflow-auto bg-background text-foreground">
            <div className="mx-auto flex w-full max-w-6xl flex-col gap-8 px-6 py-10">
                <header className="flex flex-wrap items-end justify-between gap-4 border-b border-border pb-6">
                    <div>
                        <p className="text-xs text-muted-foreground">画布库</p>
                        <h1 className="mt-3 text-3xl font-semibold">BigBanana Canvas</h1>
                    </div>
                    <div className="flex items-center gap-2">
                        {selectedIds.length ? (
                            <>
                                <Button disabled={!hydrated} icon={<Download className="size-4" />} onClick={() => void exportSelected()}>
                                    导出选中
                                </Button>
                                <Button disabled={!hydrated} onClick={() => setDeleteIds(selectedIds)}>
                                    删除选中
                                </Button>
                            </>
                        ) : null}
                        {projects.length ? (
                            <Button disabled={!hydrated} onClick={() => setDeleteIds(projects.map((project) => project.id))}>
                                删除全部
                            </Button>
                        ) : null}
                        <Button disabled={!hydrated} icon={<FileUp className="size-4" />} onClick={() => inputRef.current?.click()}>
                            导入画布
                        </Button>
                        <Button disabled={!hydrated} type="primary" icon={<Plus className="size-4" />} onClick={() => void createAndEnter()}>
                            新建画布
                        </Button>
                    </div>
                </header>

                {!hydrated ? (
                    <section className="flex min-h-[360px] items-center justify-center border-y border-border text-sm text-muted-foreground">正在加载画布...</section>
                ) : projects.length ? (
                    <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
                        {projects.map((project) => (
                            <CanvasProjectCard key={project.id} project={project} onOpen={enterProject} />
                        ))}
                    </div>
                ) : (
                    <section className="flex min-h-[360px] flex-col items-center justify-center border-y border-border text-center">
                        <h2 className="text-xl font-medium">还没有画布</h2>
                        <p className="mt-3 text-sm text-muted-foreground">新建一个画布后，就可以独立保存节点、连线和画布外观。</p>
                        <Button type="primary" className="mt-6" icon={<Plus className="size-4" />} onClick={() => void createAndEnter()}>
                            新建画布
                        </Button>
                    </section>
                )}
            </div>

            <input ref={inputRef} type="file" accept="application/zip,.zip" className="hidden" onChange={(event) => void importCanvas(event.target.files?.[0])} />
            <CanvasDeleteProjectsDialog />
        </main>
    );
}
