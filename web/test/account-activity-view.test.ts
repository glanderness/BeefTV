import { describe, expect, test } from "bun:test";
import { formatActivityDate, formatActivityTimestamp } from "@/components/account-settings/account-activity-view";

describe("account-activity-view formatting", () => {
    test("formats valid unix timestamps and rejects empty or invalid values", () => {
        expect(formatActivityTimestamp(undefined)).toBe("");
        expect(formatActivityTimestamp(0)).toBe("");
        expect(formatActivityDate(undefined)).toBe("");
        expect(formatActivityDate(0)).toBe("");
        expect(formatActivityTimestamp(1735300000)).toMatch(/^\d{2}-\d{2} \d{2}:\d{2}$/);
        expect(formatActivityDate(1801411199)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    });
});
