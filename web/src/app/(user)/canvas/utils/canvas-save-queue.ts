type CanvasSaveResult = { ok: true } | { ok: false; error: unknown };

export function createCanvasSaveQueue<T extends object>(write: (snapshot: T) => Promise<void>, report: (result: CanvasSaveResult) => void) {
    let pending: T | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let saving: Promise<boolean> | null = null;

    function flush(): Promise<boolean> {
        if (timer !== null) clearTimeout(timer);
        timer = null;
        if (saving) return saving;
        if (!pending) return Promise.resolve(true);

        saving = Promise.resolve().then(async () => {
            let result: CanvasSaveResult = { ok: true };
            try {
                while (pending) {
                    const snapshot = pending;
                    await write(snapshot);
                    if (pending === snapshot) pending = null;
                }
            } catch (error) {
                result = { ok: false, error };
            } finally {
                saving = null;
            }
            report(result);
            return result.ok;
        });
        return saving;
    }

    return {
        enqueue(snapshot: T) {
            pending = snapshot;
            if (saving) return;
            if (timer !== null) clearTimeout(timer);
            timer = setTimeout(() => void flush(), 400);
        },
        flush,
    };
}
