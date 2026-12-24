import { modelOptionName } from "@/stores/use-config-store";
import { getListedVideoPrice } from "./video-model-pricing";

export const videoAspectRatioOptions = [
    { value: "16:9", label: "横屏", width: 1280, height: 720 },
    { value: "9:16", label: "竖屏", width: 720, height: 1280 },
    { value: "1:1", label: "方形", width: 720, height: 720 },
    { value: "4:3", label: "标准横屏", width: 960, height: 720 },
    { value: "3:4", label: "标准竖屏", width: 720, height: 960 },
    { value: "3:2", label: "摄影横屏", width: 1080, height: 720 },
    { value: "2:3", label: "摄影竖屏", width: 720, height: 1080 },
    { value: "auto", label: "自适应", width: 0, height: 0 },
] as const;

export type VideoAspectRatio = (typeof videoAspectRatioOptions)[number]["value"];

export const omniVideoModeOptions = [
    { value: "first_frame", label: "首帧", description: "需要 1 张图片作为首帧，不支持参考视频。" },
    { value: "first_last_frame", label: "首尾帧", description: "需要 2 张图片，按输入顺序分别作为首帧、尾帧，不支持参考视频。" },
    { value: "references", label: "多参考", description: "支持 1-10 张参考图和最多 3 段参考视频，也可仅使用参考视频；不作为首尾帧。" },
] as const;

type VideoModelCapabilities = {
    defaultAspectRatio: VideoAspectRatio;
    supportedAspectRatios: VideoAspectRatio[];
    defaultDuration: number;
    supportedDurations: number[];
    referenceImageLimit?: number;
    requiresReferenceImage?: boolean;
    description?: string;
    priceHint?: string;
};

const SORA_CAPABILITIES: VideoModelCapabilities = {
    defaultAspectRatio: "16:9",
    supportedAspectRatios: ["16:9", "9:16", "1:1"],
    defaultDuration: 8,
    supportedDurations: [4, 8, 12],
};

const VEO_CAPABILITIES: VideoModelCapabilities = {
    defaultAspectRatio: "16:9",
    supportedAspectRatios: ["16:9", "9:16"],
    defaultDuration: 8,
    supportedDurations: [8],
};

const SEEDANCE_1_5_CAPABILITIES: VideoModelCapabilities = {
    defaultAspectRatio: "16:9",
    supportedAspectRatios: ["16:9", "9:16"],
    defaultDuration: 8,
    supportedDurations: [4, 8, 12],
};

const SEEDANCE_2_0_CAPABILITIES: VideoModelCapabilities = {
    defaultAspectRatio: "16:9",
    supportedAspectRatios: ["16:9", "9:16"],
    defaultDuration: 5,
    supportedDurations: [5, 10, 15],
};

const VIDU_Q3_CAPABILITIES: VideoModelCapabilities = {
    defaultAspectRatio: "16:9",
    supportedAspectRatios: ["16:9", "9:16"],
    defaultDuration: 8,
    supportedDurations: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16],
    referenceImageLimit: 7,
    description: "支持文生视频；1 张图为图生视频，2 张图按顺序为首尾帧，3-7 张图为场景/角色/道具多参考图。默认 720p，开启音频。",
};

const VIDU_Q4_CAPABILITIES: VideoModelCapabilities = {
    ...VIDU_Q3_CAPABILITIES,
    supportedDurations: [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16],
    referenceImageLimit: 15,
    requiresReferenceImage: true,
    description: "Vidu 最强参考模型；至少需要 1 张图片，2-15 张图为场景/角色/道具多参考图。不支持纯文本生成或首尾帧模式。默认 720p，开启音频。",
};

const VIDU_Q2_CAPABILITIES: VideoModelCapabilities = {
    defaultAspectRatio: "16:9",
    supportedAspectRatios: ["16:9", "9:16"],
    defaultDuration: 5,
    supportedDurations: [5, 10],
};

const MUSE_VIDEO_2_CAPABILITIES: VideoModelCapabilities = {
    defaultAspectRatio: "16:9",
    supportedAspectRatios: ["16:9", "9:16"],
    defaultDuration: 5,
    supportedDurations: Array.from({ length: 26 }, (_, index) => index + 5),
    referenceImageLimit: 10,
    description: "支持文生视频；5-30 秒，默认 720p。图片仅通过 reference_images 数组传入，最多 10 张参考图，不支持首帧/尾帧单帧字段。",
};

const KLING_4_5_CAPABILITIES: VideoModelCapabilities = {
    defaultAspectRatio: "16:9",
    supportedAspectRatios: ["16:9", "9:16", "1:1", "4:3", "3:4", "auto"],
    defaultDuration: 5,
    supportedDurations: Array.from({ length: 43 }, (_, index) => index + 3),
    referenceImageLimit: 1,
    description: "支持文生视频或单张首帧（image_url）；3-45 秒，默认 1080p。最多 1 张图片，不支持多参考图、参考视频或参考音频。",
};

const OMNI_CAPABILITIES: VideoModelCapabilities = {
    defaultAspectRatio: "16:9",
    supportedAspectRatios: ["16:9", "9:16", "auto"],
    defaultDuration: 5,
    supportedDurations: Array.from({ length: 13 }, (_, index) => index + 3),
    referenceImageLimit: 10,
    description: "支持首帧、首尾帧、多参考三种模式；首尾帧与多参考互斥。默认 720p。",
};

export function resolveVideoModelCapabilities(model: string): VideoModelCapabilities {
    const name = modelOptionName(model).trim().toLowerCase();
    if (isMuseVideoModel(name)) return withVideoPrice(MUSE_VIDEO_2_CAPABILITIES, name);
    if (isKling45VideoModel(name)) return withVideoPrice(KLING_4_5_CAPABILITIES, name);
    if (isOmniVideoModel(name)) return withVideoPrice(OMNI_CAPABILITIES, name);
    if (isViduQ4VideoModel(name)) return withVideoPrice(VIDU_Q4_CAPABILITIES, name);
    if (name.includes("viduq3") || name.includes("vidu-q3")) return withVideoPrice(VIDU_Q3_CAPABILITIES, name);
    if (name.includes("viduq2") || name.includes("vidu-q2")) return VIDU_Q2_CAPABILITIES;
    if (name.includes("seedance-2-0") || name.includes("happyhorse")) return SEEDANCE_2_0_CAPABILITIES;
    if (name.includes("seedance-1-5")) return SEEDANCE_1_5_CAPABILITIES;
    if (name.includes("veo")) return VEO_CAPABILITIES;
    return SORA_CAPABILITIES;
}

function withVideoPrice(capabilities: VideoModelCapabilities, modelName: string): VideoModelCapabilities {
    const price = getListedVideoPrice(modelName);
    return price ? { ...capabilities, priceHint: `${price.usd}$/${price.unit === "request" ? "次" : "秒"}` } : capabilities;
}

export function isMuseVideoModel(model: string) {
    return modelOptionName(model).trim().toLowerCase() === "muse-video-2";
}

export function isKling45VideoModel(model: string) {
    return modelOptionName(model).trim().toLowerCase() === "kling-4.5";
}

export function isOmniVideoModel(model: string) {
    return modelOptionName(model).trim().toLowerCase() === "gemini-omni-1.2-flash";
}

export function isMuseOmniVideoModel(model: string) {
    return isMuseVideoModel(model) || isKling45VideoModel(model) || isOmniVideoModel(model);
}

export function museOmniReferenceError(model: string, mode: string, count: { image: number; video: number; audio: number }) {
    if (isMuseVideoModel(model)) {
        if (count.video || count.audio) return "Muse Video 2 不支持参考视频或参考音频，请只保留参考图片。";
        return count.image > 10 ? "Muse Video 2 最多支持 10 张参考图。" : "";
    }
    if (isKling45VideoModel(model)) {
        if (count.video || count.audio) return "Kling 4.5 不支持参考视频或参考音频，请移除参考素材。";
        return count.image > 1 ? "Kling 4.5 仅支持单张首帧，最多使用 1 张图片。" : "";
    }
    if (!isOmniVideoModel(model)) return "";
    if (count.audio) return "Gemini Omni 不支持参考音频，请移除参考音频。";
    if (count.image > 10 || count.video > 3) return "Gemini Omni 最多支持 10 张参考图和 3 段参考视频。";
    if (mode === "references") return count.image || count.video ? "" : "Gemini Omni 多参考模式至少需要 1 张参考图或 1 段参考视频。";
    if (mode === "first_frame" || mode === "first_last_frame") {
        if (count.video) return "Gemini Omni 首帧/首尾帧与多参考模式互斥，请移除参考视频或切换到多参考模式。";
        const images = mode === "first_frame" ? 1 : 2;
        return count.image === images ? "" : `Gemini Omni ${images === 1 ? "首帧" : "首尾帧"}模式需要且只能使用 ${images} 张图片。`;
    }
    return "请选择有效的 Gemini Omni 视频生成模式。";
}

export function isViduQ4VideoModel(model: string) {
    const name = modelOptionName(model).trim().toLowerCase();
    return name.includes("viduq4") || name.includes("vidu-q4");
}

export function isViduGatewayModel(model: string) {
    const name = modelOptionName(model).trim().toLowerCase();
    return name.includes("viduq3") || name.includes("vidu-q3") || isViduQ4VideoModel(name);
}

export function viduReferenceImageError(model: string, count: number) {
    if (!isViduGatewayModel(model)) return "";
    const capabilities = resolveVideoModelCapabilities(model);
    if (capabilities.requiresReferenceImage && count < 1) return "Vidu Q4 不支持纯文本生成，请至少添加一张参考图片。";
    if (capabilities.referenceImageLimit && count > capabilities.referenceImageLimit) return `当前 Vidu 模型最多支持 ${capabilities.referenceImageLimit} 张参考图。`;
    return "";
}

export function normalizeVideoAspectRatio(value: string, model: string): VideoAspectRatio {
    const capabilities = resolveVideoModelCapabilities(model);
    if (capabilities.supportedAspectRatios.includes(value as VideoAspectRatio)) return value as VideoAspectRatio;
    const [width, height] = String(value || "").split("x").map(Number);
    if (width > 0 && height > 0) {
        const ratio = width / height;
        return capabilities.supportedAspectRatios.reduce((closest, option) => Math.abs(aspectRatioValue(option) - ratio) < Math.abs(aspectRatioValue(closest) - ratio) ? option : closest, capabilities.defaultAspectRatio);
    }
    return capabilities.defaultAspectRatio;
}

export function normalizeVideoDuration(value: string, model: string) {
    const capabilities = resolveVideoModelCapabilities(model);
    const duration = Math.floor(Number(value));
    if (capabilities.supportedDurations.includes(duration)) return duration;
    return capabilities.defaultDuration;
}

function aspectRatioValue(value: VideoAspectRatio) {
    if (value === "auto") return NaN;
    const [width, height] = value.split(":").map(Number);
    return width / height;
}
