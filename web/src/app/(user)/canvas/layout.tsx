"use client";

import { useState, type ReactNode } from "react";
import { Alert, App, Button } from "antd";

import { flushCanvasSave, useCanvasStore } from "./stores/use-canvas-store";

export default function CanvasLayout({ children }: { children: ReactNode }) {
    const { message } = App.useApp();
    const loadFailed = useCanvasStore((state) => state.loadFailed);
    const saveFailed = useCanvasStore((state) => state.saveFailed);
    const hasProjects = useCanvasStore((state) => state.projects.length > 0);
    const [retrying, setRetrying] = useState(false);
    const [exporting, setExporting] = useState(false);

    const retry = async () => {
        setRetrying(true);
        try {
            if (loadFailed) {
                await useCanvasStore.persist.rehydrate();
            } else if (await flushCanvasSave()) {
                message.success("画布已保存到本地");
            } else {
                message.error("仍无法保存到本地，请检查浏览器存储空间。");
            }
        } finally {
            setRetrying(false);
        }
    };

    const downloadBackup = async () => {
        const { projects } = useCanvasStore.getState();
        setExporting(true);
        try {
            const { exportCanvasProjects } = await import("./utils/canvas-export");
            const { missingMedia } = await exportCanvasProjects(projects, "BigBanana Canvas-本地备份");
            if (missingMedia) message.warning(`画布备份已生成，但有 ${missingMedia} 处本地媒体缺失。`);
        } catch (error) {
            console.error("[canvas] 下载画布备份失败", error);
            message.error("无法下载画布备份，请保留此页面并重试。");
        } finally {
            setExporting(false);
        }
    };

    return (
        <div className="flex h-full min-h-0 flex-col">
            {loadFailed || saveFailed ? (
                <Alert
                    className="shrink-0 rounded-none"
                    showIcon
                    type="error"
                    title={loadFailed ? "无法读取本地画布" : "画布修改尚未保存"}
                    description={
                        <>
                            <p>{loadFailed ? "已暂停写入以保护本地数据。请确认浏览器存储可用后重试。" : "修改仍在此页面中。请检查浏览器存储空间，先重试或下载备份，再刷新或关闭页面。"}</p>
                            <div className="mt-2 flex flex-wrap gap-2">
                                <Button size="small" loading={retrying} onClick={() => void retry()}>{loadFailed ? "重试读取" : "重试保存"}</Button>
                                {!loadFailed && hasProjects ? <Button size="small" loading={exporting} onClick={() => void downloadBackup()}>下载画布备份</Button> : null}
                            </div>
                        </>
                    }
                />
            ) : null}
            <div className="min-h-0 flex-1">{children}</div>
        </div>
    );
}
