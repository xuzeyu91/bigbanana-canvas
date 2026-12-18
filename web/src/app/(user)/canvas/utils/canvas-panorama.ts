export function isEquirectangularSize(width: number, height: number) {
    return Number.isInteger(width) && Number.isInteger(height) && height > 0 && width === 2 * height;
}

export function fitPanoramaTextureSize(width: number, maxTextureSize: number) {
    const height = Math.floor(Math.min(width, maxTextureSize, 4096) / 2);
    return { width: 2 * height, height };
}

export function fitPanoramaFrameSize(cssWidth: number, pixelRatio: number) {
    const units = Math.max(1, Math.floor(Math.min(cssWidth * Math.min(pixelRatio, 2), 1920) / 16));
    return { width: units * 16, height: units * 9 };
}

export type PanoramaView = { yaw: number; pitch: number; fov: number };

export const defaultPanoramaView: PanoramaView = { yaw: 0, pitch: 0, fov: 65 };

export function adjustPanoramaView(view: PanoramaView, { yaw = 0, pitch = 0, fov = 0 }: Partial<PanoramaView>): PanoramaView {
    return {
        yaw: (((view.yaw + yaw) % 360) + 360) % 360,
        pitch: Math.max(-85, Math.min(85, view.pitch + pitch)),
        fov: Math.max(30, Math.min(85, view.fov + fov)),
    };
}
