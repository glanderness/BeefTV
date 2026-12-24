import { afterEach, describe, expect, test } from "bun:test";
import React from "react";
import { useResourceVideoPlayback } from "../src/hooks/use-resource-video-playback";
import { apiClient } from "../src/services/api/request";
import { clearMediaTicketCache, MEDIA_TICKET_REFRESH_MARGIN_MS, setDirectMediaAssetsEnabled } from "../src/services/media-asset-url";

type HookState = { value: unknown };
type EffectRecord = { deps: unknown[] | undefined; cleanup?: () => void; fn: () => void | (() => void); dirty: boolean };

function mountHook<P, R>(hook: (props: P) => R, initialProps: P) {
    const internals = (React as unknown as {
        __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: { H: Record<string, unknown> | null };
    }).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
    const states: HookState[] = [];
    const refs: Array<{ current: unknown }> = [];
    const effects: EffectRecord[] = [];
    let latestResult!: R;
    let currentProps = initialProps;
    let stateIdx = 0;
    let refIdx = 0;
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
        useEffect(fn: () => void | (() => void), deps: unknown[] | undefined) {
            const idx = effIdx++;
            const prev = effects[idx];
            if (!prev || depsChanged(prev.deps, deps)) {
                effects[idx] = { fn, deps, cleanup: prev?.cleanup, dirty: true };
            }
        },
    };

    const render = (nextProps?: P) => {
        if (nextProps !== undefined) currentProps = nextProps;
        stateIdx = 0;
        refIdx = 0;
        effIdx = 0;
        const prevH = internals.H;
        internals.H = dispatcher;
        try {
            latestResult = hook(currentProps);
        } finally {
            internals.H = prevH;
        }
        for (const record of effects) {
            if (!record || !record.dirty) continue;
            record.dirty = false;
            record.cleanup?.();
            const cleanup = record.fn();
            record.cleanup = typeof cleanup === "function" ? cleanup : undefined;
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

const originalAdapter = apiClient.defaults.adapter;

afterEach(() => {
    apiClient.defaults.adapter = originalAdapter;
    setDirectMediaAssetsEnabled(null);
    clearMediaTicketCache();
});

describe("useResourceVideoPlayback proactive ticket renewal", () => {
    test("returns false while ticket is fresh and renews cleanly inside the expiry margin", async () => {
        setDirectMediaAssetsEnabled(true);
        let ticketCounter = 0;
        let currentExpiryMs = Date.now() + 15 * 60 * 1000;

        apiClient.defaults.adapter = async (config) => {
            if (config.url?.includes("/media-ticket")) {
                ticketCounter += 1;
                return {
                    data: {
                        code: 0,
                        data: {
                            ticket: `tok-${ticketCounter}`,
                            path: `/media/tok-${ticketCounter}/clip.mp4`,
                            expiresAt: new Date(currentExpiryMs).toISOString(),
                            mimeType: "video/mp4",
                            size: 1024,
                            variant: "original",
                        },
                    },
                    status: 200,
                    statusText: "OK",
                    headers: {},
                    config,
                };
            }
            return {
                data: { code: 0, data: { resource: { id: "res-renew", playbackStatus: "none" } } },
                status: 200,
                statusText: "OK",
                headers: {},
                config,
            };
        };

        const originalNow = Date.now;
        let fakeNow = currentExpiryMs - 15 * 60 * 1000;
        Date.now = () => fakeNow;

        try {
            const harness = mountHook(() => useResourceVideoPlayback("resource:res-renew", "/api/resources/res-renew/file", true), undefined);
            await new Promise((resolve) => setTimeout(resolve, 20));
            harness.rerender();

            expect(ticketCounter).toBe(1);
            expect(harness.current.url).toContain("tok-1");
            expect(harness.current.error).toBe("");

            // Still well before expiry margin: must not renew.
            expect(harness.current.ensureFreshStream()).toBe(false);
            expect(ticketCounter).toBe(1);

            // Advance inside expiry margin: must proactively invalidate and fetch a fresh ticket without error.
            fakeNow = currentExpiryMs - MEDIA_TICKET_REFRESH_MARGIN_MS + 1_000;
            currentExpiryMs = fakeNow + 15 * 60 * 1000;
            expect(harness.current.ensureFreshStream()).toBe(true);
            harness.rerender();
            await new Promise((resolve) => setTimeout(resolve, 20));
            harness.rerender();

            expect(ticketCounter).toBe(2);
            expect(harness.current.url).toContain("tok-2");
            expect(harness.current.error).toBe("");
        } finally {
            Date.now = originalNow;
        }
    });
});
