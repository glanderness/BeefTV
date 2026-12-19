import { expect, test } from "bun:test";

import { retiredPluginNotice } from "@/lib/plugins/retired-plugin-notices";

test("retired official plugin notice points to the built-in workflow and matches package specs", () => {
    for (const id of [
        "beeftv-plugin-character-replacement",
        "npm:beeftv-plugin-character-replacement",
        "beeftv-plugin-character-replacement@1.2.3",
    ]) {
        const notice = retiredPluginNotice(id);
        expect(notice?.label).toBe("官方目录已下架");
        expect(notice?.guidance).toContain("单人物替换工作流");
    }
    expect(retiredPluginNotice("beeftv-plugin-other")).toBeUndefined();
    expect(retiredPluginNotice(undefined)).toBeUndefined();
});
