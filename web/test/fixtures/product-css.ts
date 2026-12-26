import { readFileSync } from "node:fs";
import { build } from "vite";
import { readAppWorkspaceProductSource } from "../helpers/app-styles";

const CELADON_PRIMITIVE_CSS = [
    "../../src/components/ui/base/buttons/button.css",
    "../../src/components/ui/base/input/input.css",
    "../../src/components/ui/product/feedback/feedback.css",
    "../../src/components/ui/product/app-modal/app-modal.css",
    "../../src/components/ui/product/app-drawer/app-drawer.css",
    "../../src/components/ui/base/popover/popover.css",
    "../../src/components/ui/base/popconfirm/popconfirm.css",
    "../../src/components/ui/base/dropdown/dropdown.css",
    "../../src/components/ui/base/select/select.css",
    "../../src/components/ui/base/skeleton/skeleton.css",
    "../../src/components/ui/base/spin/spin.css",
    "../../src/components/ui/base/tag/tag.css",
    "../../src/components/ui/base/slider/slider.css",
    "../../src/components/ui/base/progress/progress.css",
    "../../src/components/ui/base/tabs/tabs.css",
    "../../src/components/ui/base/radio/radio.css",
    "../../src/components/ui/base/table/table.css",
    "../../src/components/ui/base/color-picker/color-picker.css",
    "../../src/components/ui/base/upload/upload.css",
    "../../src/components/ui/base/form/form.css",
];

export async function productCss() {
    const result = await build({ configFile: false, root: import.meta.dir + "/../..", logLevel: "error", build: { write: false, rollupOptions: { input: import.meta.dir + "/../../src/styles/globals.css" } } });
    if (Array.isArray(result) || !("output" in result)) throw new Error("Expected one CSS build");
    const celadonCss = CELADON_PRIMITIVE_CSS.map((rel) => readFileSync(new URL(rel, import.meta.url), "utf8")).join("\n");
    return result.output.filter(output => output.type === "asset" && output.fileName.endsWith(".css")).map(output => output.source).join("\n") + "\n" + celadonCss + "\n" + readAppWorkspaceProductSource();
}
