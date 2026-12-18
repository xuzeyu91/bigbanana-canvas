const storageKeyPattern = /^(image|video|audio|file|video-reference|audio-reference):[\w-]+$/;

export function collectMediaStorageKeys(value: unknown, keys = new Set<string>()) {
    if (!value || typeof value !== "object") return keys;
    if ("storageKey" in value && typeof value.storageKey === "string" && storageKeyPattern.test(value.storageKey)) keys.add(value.storageKey);
    if ("references" in value && Array.isArray(value.references)) {
        for (const reference of value.references) {
            if (typeof reference === "string" && storageKeyPattern.test(reference)) keys.add(reference);
        }
    }
    for (const child of Object.values(value)) collectMediaStorageKeys(child, keys);
    return keys;
}
