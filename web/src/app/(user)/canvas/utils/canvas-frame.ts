export function fitCanvasFrameSize(cssWidth: number, pixelRatio: number) {
    const units = Math.max(1, Math.floor(Math.min(cssWidth * Math.min(pixelRatio, 2), 1920) / 16));
    return { width: units * 16, height: units * 9 };
}

export function encodeCanvasPng(canvas: HTMLCanvasElement, failureMessage: string) {
    return new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((blob) => (blob?.size ? resolve(blob) : reject(new Error(failureMessage))), "image/png");
    });
}
