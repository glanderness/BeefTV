import { describe, expect, test } from "bun:test";

import { historyDay } from "@/pages/assets/assets-shared";

describe("historyDay", () => {
    test("formats timestamps using local calendar day instead of UTC", () => {
        const previousTz = process.env.TZ;
        try {
            process.env.TZ = "Asia/Shanghai";
            expect(historyDay("2026-12-25T17:29:00.000Z")).toBe("2026-12-26");
            expect(historyDay("2026-01-01T00:05:00.000Z")).toBe("2026-01-01");
            expect(historyDay("2026-06-30T16:00:00.000Z")).toBe("2026-07-01");
        } finally {
            if (previousTz === undefined) delete process.env.TZ;
            else process.env.TZ = previousTz;
        }
    });

    test("returns 未知日期 for invalid input", () => {
        expect(historyDay("")).toBe("未知日期");
        expect(historyDay("not-a-date")).toBe("未知日期");
    });
});
