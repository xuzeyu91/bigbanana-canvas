import { saveAs } from "file-saver";

import { collectMediaStorageKeys } from "@/lib/media-storage-keys";
import { createZip, readZip } from "@/lib/zip";
import { getMediaBlob, setMediaBlob } from "@/services/file-storage";
import { getImageBlob, setImageBlob } from "@/services/image-storage";
import type { CanvasExportAsset, CanvasExportFile } from "../export-types";
import type { CanvasProject } from "../stores/use-canvas-store";
import { CanvasNodeType, type CanvasNodeData } from "../types";

export async function exportCanvasProjects(projects: CanvasProject[], fileName = "BigBanana Canvas") {
    const zipFiles: { name: string; data: BlobPart }[] = [];
    let missingMedia = 0;
    const exportedProjects = await Promise.all(
        projects.map(async (project) => {
            const files: CanvasExportAsset[] = [];
            await Promise.all(
                Array.from(collectMediaStorageKeys(project), async (storageKey) => {
                    const blob = storageKey.startsWith("image:") ? await getImageBlob(storageKey) : await getMediaBlob(storageKey);
                    if (!blob?.size) {
                        missingMedia += 1;
                        return;
                    }
                    const path = `projects/${project.id}/files/${safeFileName(storageKey)}.${fileExtension(blob.type, storageKey)}`;
                    files.push({ storageKey, path, mimeType: blob.type || "application/octet-stream", bytes: blob.size });
                    zipFiles.push({ name: path, data: blob });
                }),
            );
            return { project, files };
        }),
    );

    const data: CanvasExportFile = { app: "infinite-canvas", version: 3, exportedAt: new Date().toISOString(), projects: exportedProjects };
    const zip = await createZip([{ name: "projects.json", data: JSON.stringify(data, null, 2) }, ...zipFiles]);
    saveAs(zip, `${safeFileName(fileName)}.zip`);
    return { missingMedia };
}

export async function importCanvasProjects(file: Blob) {
    const zip = await readZip(file);
    const manifest = zip.get("projects.json");
    if (!manifest) throw new Error("画布备份缺少项目清单。");
    const data = JSON.parse(await manifest.text()) as CanvasExportFile;
    if (data?.app !== "infinite-canvas" || !Array.isArray(data.projects) || !data.projects.length || data.projects.some((item) => (
        typeof item?.project?.id !== "string" || !Array.isArray(item.project.nodes) || !Array.isArray(item.project.connections) || !Array.isArray(item.files)
    ))) throw new Error("不是有效的画布备份。");

    const projects = data.projects.map(({ project }) => project);
    const files = new Map<string, { blob: Blob; mimeType: string }>();
    for (const project of data.projects) {
        for (const item of project.files) {
            if (!item || typeof item.mimeType !== "string") continue;
            const blob = zip.get(item.path);
            if (blob?.size && blob.size === item.bytes) files.set(item.storageKey, { blob, mimeType: item.mimeType });
        }
    }
    let missingMedia = 0;
    await Promise.all(Array.from(collectMediaStorageKeys(projects), async (key) => {
        const isImage = key.startsWith("image:");
        // Storage keys are immutable and may be shared by other local projects.
        if ((await (isImage ? getImageBlob(key) : getMediaBlob(key)))?.size) return;
        const entry = files.get(key);
        if (!entry) {
            missingMedia++;
            return;
        }
        const blob = entry.blob.slice(0, entry.blob.size, entry.mimeType);
        await (isImage ? setImageBlob(key, blob) : setMediaBlob(key, blob));
    }));
    return { projects, missingMedia };
}

export async function exportCanvasNodes(nodes: CanvasNodeData[], fileName = "画布元素") {
    const zipFiles: { name: string; data: BlobPart }[] = [];
    const used = new Set<string>();
    const uniqueName = (base: string, ext: string) => {
        const safe = safeFileName(base) || "元素";
        let name = `${safe}.${ext}`;
        for (let index = 1; used.has(name); index += 1) name = `${safe}-${index}.${ext}`;
        used.add(name);
        return name;
    };

    await Promise.all(
        nodes.map(async (node) => {
            const title = node.title || node.type;
            const storageKey = node.metadata?.storageKey || "";
            if (storageKey) {
                const blob = storageKey.startsWith("image:") ? await getImageBlob(storageKey) : await getMediaBlob(storageKey);
                if (blob) return void zipFiles.push({ name: uniqueName(title, fileExtension(blob.type, storageKey)), data: blob });
            }
            if (node.type === CanvasNodeType.Text) return void zipFiles.push({ name: uniqueName(title, "txt"), data: node.metadata?.content || node.metadata?.prompt || "" });
            const content = node.metadata?.content;
            if (content?.startsWith("data:")) {
                const blob = await (await fetch(content)).blob();
                return void zipFiles.push({ name: uniqueName(title, fileExtension(blob.type, storageKey)), data: blob });
            }
            zipFiles.push({ name: uniqueName(title, "json"), data: JSON.stringify(node, null, 2) });
        }),
    );

    const zip = await createZip(zipFiles);
    saveAs(zip, `${safeFileName(fileName)}.zip`);
}

function safeFileName(value: string) {
    return value.replace(/[\\/:*?"<>|]/g, "_");
}

function fileExtension(mimeType: string, storageKey: string) {
    if (mimeType.includes("png")) return "png";
    if (mimeType.includes("jpeg")) return "jpg";
    if (mimeType.includes("webp")) return "webp";
    if (mimeType.includes("gif")) return "gif";
    if (mimeType.includes("mp4")) return "mp4";
    if (mimeType.includes("webm")) return "webm";
    if (mimeType.includes("mpeg") || mimeType.includes("mp3")) return "mp3";
    if (mimeType.includes("wav")) return "wav";
    if (mimeType.includes("ogg")) return "ogg";
    return storageKey.startsWith("image:") ? "png" : "bin";
}
