import { afterEach, describe, expect, test } from "bun:test";
import React from "react";
import { useVideoAudioTrack } from "../src/hooks/use-video-audio-track";

type HookState = { value: unknown };
type EffectRecord = { deps: unknown[] | undefined; cleanup?: () => void; fn: () => void | (() => void) };

function mountHook<P, R>(hook: (props: P) => R, initialProps: P) {
    const internals = (React as unknown as {
        __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: { H: Record<string, unknown> | null };
    }).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
    const states: HookState[] = [];
    const refs: Array<{ current: unknown }> = [];
    const callbacks: Array<{ fn: unknown; deps: unknown[] | undefined }> = [];
    const effects: EffectRecord[] = [];
    let latestResult!: R;
    let currentProps = initialProps;
    let stateIdx = 0;
    let refIdx = 0;
    let cbIdx = 0;
    let effIdx = 0;

    const depsChanged = (prev: unknown[] | undefined, next: unknown[] | undefined) => {
        if (!prev || !next || prev.length !== next.length) return true;
        return next.some((item, i) => !Object.is(prev[i], item));
    };

    const dispatcher = {
        useState(init: unknown) {
            const idx = stateIdx++;
            if (!states[idx]) {
                states[idx] = { value: typeof init === "function" ? (init as () => unknown)() : init };
            }
            const setState = (next: unknown) => {
                states[idx].value = typeof next === "function" ? (next as (prev: unknown) => unknown)(states[idx].value) : next;
            };
            return [states[idx].value, setState];
        },
        useRef(init: unknown) {
            const idx = refIdx++;
            if (!refs[idx]) refs[idx] = { current: init };
            return refs[idx];
        },
        useCallback(fn: unknown, deps: unknown[] | undefined) {
            const idx = cbIdx++;
            const prev = callbacks[idx];
            if (!prev || depsChanged(prev.deps, deps)) {
                callbacks[idx] = { fn, deps };
            }
            return callbacks[idx].fn;
        },
        useEffect(fn: () => void | (() => void), deps: unknown[] | undefined) {
            const idx = effIdx++;
            const prev = effects[idx];
            if (!prev || depsChanged(prev.deps, deps)) {
                effects[idx] = { fn, deps, cleanup: prev?.cleanup };
            }
        },
    };

    const render = (nextProps?: P) => {
        if (nextProps !== undefined) currentProps = nextProps;
        stateIdx = 0;
        refIdx = 0;
        cbIdx = 0;
        effIdx = 0;
        const prevH = internals.H;
        internals.H = dispatcher;
        try {
            latestResult = hook(currentProps);
        } finally {
            internals.H = prevH;
        }
        for (const record of effects) {
            if (!record) continue;
            if (!record.cleanup) {
                const cleanup = record.fn();
                if (typeof cleanup === "function") record.cleanup = cleanup;
            }
        }
        return latestResult;
    };

    render();
    return {
        get current() { return latestResult; },
        rerender: (nextProps?: P) => render(nextProps),
        unmount: () => {
            for (const record of effects) record?.cleanup?.();
        },
    };
}

const originalFetch = globalThis.fetch;

afterEach(() => {
    globalThis.fetch = originalFetch;
});

describe("useVideoAudioTrack short-circuiting", () => {
    test("skips captureStream and Range fetch when hasAudio is explicitly true", async () => {
        let fetchCalls = 0;
        let captureCalls = 0;
        globalThis.fetch = (async () => {
            fetchCalls += 1;
            return new Response(new Uint8Array(0), { status: 206 });
        }) as unknown as typeof fetch;

        const video = {
            readyState: 4,
            captureStream: () => {
                captureCalls += 1;
                return { getAudioTracks: () => [], getTracks: () => [] };
            },
        } as unknown as HTMLVideoElement;

        const harness = mountHook(({ src, hasAudio }: { src: string; hasAudio?: boolean }) => useVideoAudioTrack(src, hasAudio), {
            src: "http://127.0.0.1:9999/media/token/known-audio.mp4",
            hasAudio: true,
        });

        harness.current.probeVideoAudio(video);
        await new Promise((resolve) => setTimeout(resolve, 10));

        expect(fetchCalls).toBe(0);
        expect(captureCalls).toBe(0);
        expect(harness.current.noAudio).toBe(false);
        expect(harness.current.effectiveHasAudio).toBe(true);
    });

    test("skips captureStream and Range fetch when hasAudio is explicitly false, while allowing decoded byte self-heal", async () => {
        let fetchCalls = 0;
        let captureCalls = 0;
        globalThis.fetch = (async () => {
            fetchCalls += 1;
            return new Response(new Uint8Array(0), { status: 206 });
        }) as unknown as typeof fetch;

        const silentVideo = {
            readyState: 4,
            webkitAudioDecodedByteCount: 0,
            captureStream: () => {
                captureCalls += 1;
                return { getAudioTracks: () => [{}], getTracks: () => [] };
            },
        } as unknown as HTMLVideoElement;

        const harness = mountHook(({ src, hasAudio }: { src: string; hasAudio?: boolean }) => useVideoAudioTrack(src, hasAudio), {
            src: "http://127.0.0.1:9999/media/token/known-silent.mp4",
            hasAudio: false,
        });

        harness.current.probeVideoAudio(silentVideo);
        await new Promise((resolve) => setTimeout(resolve, 10));

        expect(fetchCalls).toBe(0);
        expect(captureCalls).toBe(0);
        expect(harness.current.noAudio).toBe(true);

        const healedVideo = {
            readyState: 4,
            webkitAudioDecodedByteCount: 256,
            captureStream: () => {
                captureCalls += 1;
                return { getAudioTracks: () => [{}], getTracks: () => [] };
            },
        } as unknown as HTMLVideoElement;

        harness.current.probeVideoAudio(healedVideo);
        harness.rerender();
        expect(fetchCalls).toBe(0);
        expect(captureCalls).toBe(0);
        expect(harness.current.noAudio).toBe(false);
        expect(harness.current.effectiveHasAudio).toBe(true);
    });

    test("falls back to Range fetch when hasAudio is undefined", async () => {
        let fetchCalls = 0;
        globalThis.fetch = (async () => {
            fetchCalls += 1;
            return new Response(new Uint8Array(0), { status: 404 });
        }) as unknown as typeof fetch;

        const video = { readyState: 2 } as unknown as HTMLVideoElement;
        const harness = mountHook(({ src, hasAudio }: { src: string; hasAudio?: boolean }) => useVideoAudioTrack(src, hasAudio), {
            src: "http://127.0.0.1:9999/media/token/unknown-audio.mp4",
            hasAudio: undefined,
        });

        harness.current.probeVideoAudio(video);
        await new Promise((resolve) => setTimeout(resolve, 10));

        expect(fetchCalls).toBeGreaterThanOrEqual(1);
    });
});
