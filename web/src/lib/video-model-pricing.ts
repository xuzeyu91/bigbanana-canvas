type VideoPrice = { usd: number; unit: "second" | "request" };

const prices: ReadonlyMap<string, VideoPrice> = new Map([
    ["viduq3-turbo", { usd: 0.4, unit: "second" }],
    ["viduq3-pro", { usd: 0.875, unit: "second" }],
    ["viduq4-preview", { usd: 0.875, unit: "second" }],
    ["muse-video-2", { usd: 0.3, unit: "second" }],
    ["kling-4.5", { usd: 0.6, unit: "second" }],
    ["gemini-omni-1.2-flash", { usd: 3, unit: "request" }],
]);

export function getListedVideoPrice(modelName: string) {
    return prices.get(modelName.trim().toLowerCase().replace(/^vidu-q([34])-/, "viduq$1-"));
}

export function estimateListedVideoCost(modelName: string, seconds: number) {
    const price = getListedVideoPrice(modelName);
    if (!price) return undefined;
    if (price.unit === "request") return price.usd;
    return Number.isInteger(seconds) && seconds > 0 ? price.usd * seconds : undefined;
}
