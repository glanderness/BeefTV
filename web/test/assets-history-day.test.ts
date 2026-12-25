import { describe, expect, test } from "bun:test";

import { historyDay } from "@/pages/assets/assets-shared";

describe("historyDay", () => {
    test("formats timestamps using local calendar day instead of UTC", () => {
        const samples = [
            "2026-12-25T17:29:00.000Z",
            "2026-01-01T00:05:00.000Z",
            "2026-06-30T23:59:59.000Z",
        ];
        for (const iso of samples) {
            const d = new Date(iso);
            const expected = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
            expect(historyDay(iso)).toBe(expected);
        }
    });

    test("returns 未知日期 for invalid input", () => {
        expect(historyDay("")).toBe("未知日期");
        expect(historyDay("not-a-date")).toBe("未知日期");
    });
});
