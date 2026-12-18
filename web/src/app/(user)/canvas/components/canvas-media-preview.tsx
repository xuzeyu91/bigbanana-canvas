"use client";

import { useState } from "react";
import dynamic from "next/dynamic";
import { App, Button, Modal } from "antd";
import { Globe } from "lucide-react";

import { CanvasNodeType, type CanvasNodeData } from "../types";
import { isEquirectangularSize } from "../utils/canvas-panorama";

const CanvasPanoramaView = dynamic(() => import("./canvas-panorama-view"), {
    ssr: false,
    loading: () => <p role="status" className="py-8 text-center">正在打开全景…</p>,
});

type Props = {
    node: CanvasNodeData;
    source: string;
    onClose: () => void;
    onMarkPanorama: (nodeId: string, enabled: boolean) => void;
    onCapture: (node: CanvasNodeData, frame: Blob, signal: AbortSignal) => Promise<void>;
};

export function CanvasMediaPreview({ node, source, onClose, onMarkPanorama, onCapture }: Props) {
    const [eligibleSource, setEligibleSource] = useState<string | null>(null);
    const [panoramaSource, setPanoramaSource] = useState<string | null>(() => node.type === CanvasNodeType.Image && node.metadata?.panoramaScene ? source : null);
    const { message } = App.useApp();
    const isVideo = node.type === CanvasNodeType.Video;
    const isPanorama = node.type === CanvasNodeType.Image && panoramaSource === source;
    const canOpenPanorama = node.type === CanvasNodeType.Image && eligibleSource === source;

    return (
        <Modal
            title={isPanorama ? "360° 全景取景" : isVideo ? "视频预览" : "图片详情"}
            open
            centered
            onCancel={onClose}
            width={isPanorama ? 980 : "auto"}
            styles={isPanorama ? undefined : { body: { padding: 0, display: "flex", justifyContent: "center", alignItems: "center", maxHeight: "80vh" } }}
            footer={
                !isVideo && !isPanorama && (canOpenPanorama || node.metadata?.panoramaScene) ? (
                    <>
                        <Button onClick={() => onMarkPanorama(node.id, !node.metadata?.panoramaScene)}>{node.metadata?.panoramaScene ? "取消全景标记" : "标记为全景场景"}</Button>
                        {canOpenPanorama ? <Button icon={<Globe className="size-4" />} onClick={() => setPanoramaSource(source)}>全景查看</Button> : null}
                    </>
                ) : null
            }
        >
            {isPanorama ? (
                <CanvasPanoramaView source={source} onBack={() => setPanoramaSource(null)} onCapture={(frame, signal) => onCapture(node, frame, signal)} />
            ) : isVideo ? (
                <video
                    src={source}
                    controls
                    playsInline
                    aria-label={node.title || "视频"}
                    className="max-h-[80vh] max-w-full object-contain"
                    onError={() => message.warning("无法播放该视频，请确认文件完整且格式受浏览器支持。")}
                />
            ) : (
                <img
                    src={source}
                    alt={node.title || "图片"}
                    className="max-h-[80vh] max-w-full object-contain"
                    onLoad={({ currentTarget }) => setEligibleSource(isEquirectangularSize(currentTarget.naturalWidth, currentTarget.naturalHeight) ? source : null)}
                    onError={() => setEligibleSource(null)}
                />
            )}
        </Modal>
    );
}
