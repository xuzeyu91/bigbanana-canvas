import { RepeatWrapping, SRGBColorSpace, Texture } from "three";
import { fitPanoramaTextureSize, isEquirectangularSize } from "./canvas-panorama";

export async function decodePanoramaImage(source: string, signal: AbortSignal) {
    signal.throwIfAborted();
    const image = new Image();
    image.crossOrigin = "anonymous";
    const abort = () => image.removeAttribute("src");
    signal.addEventListener("abort", abort, { once: true });
    try {
        image.src = source;
        await image.decode();
    } catch (error) {
        signal.throwIfAborted();
        throw new Error("无法读取全景原图。若为外链，请先下载后作为本地图片导入。", { cause: error });
    } finally {
        signal.removeEventListener("abort", abort);
    }
    signal.throwIfAborted();
    if (!isEquirectangularSize(image.naturalWidth, image.naturalHeight)) throw new Error("全景需要 2:1 等距柱状原图。");
    return image;
}

export function createPanoramaTexture(image: HTMLImageElement, maxTextureSize: number) {
    const size = fitPanoramaTextureSize(image.naturalWidth, maxTextureSize);
    let source: HTMLImageElement | HTMLCanvasElement = image;
    if (size.width !== image.naturalWidth) {
        const canvas = document.createElement("canvas");
        canvas.width = size.width;
        canvas.height = size.height;
        const context = canvas.getContext("2d");
        if (!context) throw new Error("无法缩放全景原图，请导入较小的图片。");
        context.drawImage(image, 0, 0, size.width, size.height);
        source = canvas;
    }
    const texture = new Texture(source);
    texture.colorSpace = SRGBColorSpace;
    texture.wrapS = RepeatWrapping;
    texture.needsUpdate = true;
    return texture;
}
