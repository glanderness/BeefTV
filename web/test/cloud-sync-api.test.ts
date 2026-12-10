import { beforeEach, describe, expect, it } from "bun:test";

import {
    getCachedCloudSyncAvailability,
    resetCloudSyncAvailabilityCache,
    resolveCloudSyncAvailability,
} from "../src/components/cloud-sync/use-cloud-sync-available";
import { cloudSyncStateMeta, formatCloudSyncBytes, type CloudSyncState, type CloudSyncStatus } from "../src/services/api/cloud-sync";

function makeStatus(overrides: Partial<CloudSyncStatus> = {}): CloudSyncStatus {
    return {
        connected: true,
        enabled: true,
        user_id: "1",
        username: "beta",
        used_bytes: 0,
        quota_bytes: 1024 * 1024 * 1024,
        canvas_count: 0,
        blob_count: 0,
        max_blob_bytes: 500 * 1024 * 1024,
        device_name: "Mac",
        local_synced_count: 0,
        ...overrides,
    };
}

describe("cloud-sync formatting and status helpers", () => {
    beforeEach(() => {
        resetCloudSyncAvailabilityCache();
    });

    it("formats byte sizes consistently", () => {
        expect(formatCloudSyncBytes(0)).toBe("0 B");
        expect(formatCloudSyncBytes(-5)).toBe("0 B");
        expect(formatCloudSyncBytes(512)).toBe("512 B");
        expect(formatCloudSyncBytes(1536)).toBe("1.5 KB");
        expect(formatCloudSyncBytes(10 * 1024 * 1024)).toBe("10 MB");
        expect(formatCloudSyncBytes(1024 * 1024 * 1024)).toBe("1.0 GB");
    });

    it("maps all cloud sync states to user-facing Chinese labels", () => {
        const states: CloudSyncState[] = ["synced", "ahead", "behind", "diverged", "local_only", "cloud_only"];
        for (const state of states) {
            const meta = cloudSyncStateMeta(state);
            expect(meta.label.length).toBeGreaterThan(0);
            expect(["success", "info", "warning", "neutral"]).toContain(meta.tone);
        }
        expect(cloudSyncStateMeta("synced")).toEqual({ label: "已同步", tone: "success" });
        expect(cloudSyncStateMeta("diverged")).toEqual({ label: "双端均有改动", tone: "warning" });
    });

    it("gates cloud sync button visibility cleanly by connection, beta allowlist, cache, and account switch", async () => {
        let calls = 0;
        let clock = 1_000;
        const now = () => clock;

        // Disconnected user: returns false with zero network calls.
        expect(await resolveCloudSyncAvailability("", async () => {
            calls++;
            return makeStatus();
        }, now)).toBe(false);
        expect(calls).toBe(0);

        // Allowlisted beta user: returns true and caches for TTL.
        const enabledFetcher = async () => {
            calls++;
            return makeStatus({ connected: true, enabled: true });
        };
        expect(await resolveCloudSyncAvailability("u1:refA", enabledFetcher, now)).toBe(true);
        expect(getCachedCloudSyncAvailability("u1:refA", now)).toBe(true);
        expect(await resolveCloudSyncAvailability("u1:refA", enabledFetcher, now)).toBe(true);
        expect(calls).toBe(1);

        // Switching to a non-allowlisted user invalidates cache and hides entry.
        const disabledFetcher = async () => {
            calls++;
            return makeStatus({ connected: true, enabled: false });
        };
        expect(await resolveCloudSyncAvailability("u3:refB", disabledFetcher, now)).toBe(false);
        expect(getCachedCloudSyncAvailability("u3:refB", now)).toBe(false);
        expect(calls).toBe(2);

        // After TTL expiry, availability refreshes (e.g. GA rollout removes allowlist).
        clock += 61_000;
        expect(getCachedCloudSyncAvailability("u3:refB", now)).toBeNull();
        expect(await resolveCloudSyncAvailability("u3:refB", enabledFetcher, now)).toBe(true);
        expect(calls).toBe(3);

        // Transient fetch failure fails closed without poisoning cache.
        resetCloudSyncAvailabilityCache();
        expect(await resolveCloudSyncAvailability("u1:refA", async () => {
            calls++;
            throw new Error("network blink");
        }, now)).toBe(false);
        expect(getCachedCloudSyncAvailability("u1:refA", now)).toBeNull();
    });
});
