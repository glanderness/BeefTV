import { describe, expect, it } from "bun:test";

import { cloudSyncStateMeta, formatCloudSyncBytes, type CloudSyncState } from "../src/services/api/cloud-sync";

describe("cloud-sync formatting and status helpers", () => {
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
});
