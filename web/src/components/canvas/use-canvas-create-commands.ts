import { useI18n } from "@/i18n";
import { resolveAddNodeMenuCommands, type AddNodeMenuContext } from "@/lib/canvas/tool-registry";
import { usePluginStore } from "@/stores/use-plugin-store";
import { CanvasNodeType } from "@/types/canvas";

import type { CanvasCreateCommand } from "./canvas-create-menu";

const ADD_NODE_COMMAND_LABEL_EN: Record<string, string> = {
    style: "Visual Style",
    [CanvasNodeType.Image]: "Image",
    [CanvasNodeType.Video]: "Video",
    [CanvasNodeType.Text]: "Text",
    [CanvasNodeType.Audio]: "Audio",
    director: "3D Director Stage",
    [CanvasNodeType.Script]: "Storyboard",
    [CanvasNodeType.Drawing]: "Sketch",
    folder: "Group",
    [CanvasNodeType.BatchTable]: "Batch Table",
    workflow: "Preset Config",
    upload: "Upload",
    "project-character": "Subject Cards",
    "generation-history": "Generation History",
    assets: "Asset Library",
};

export function useCanvasCreateCommands(context: AddNodeMenuContext, runCommand?: (command: () => void) => void): CanvasCreateCommand[] {
    const { isEn } = useI18n();
    const installations = usePluginStore((state) => state.installations);
    const pluginStates = usePluginStore((state) => state.pluginStates);
    const enabledPluginIds = new Set(installations.filter((item) => pluginStates[item.manifest.id]?.effectiveEnabled ?? item.enabled).map((item) => item.manifest.id));

    return resolveAddNodeMenuCommands({ ...context, enabledPluginIds }).map((command) => ({
        id: command.id,
        label: isEn ? (ADD_NODE_COMMAND_LABEL_EN[command.id] ?? command.label) : command.label,
        icon: command.icon,
        badge: command.badge,
        section: command.section,
        disabledReason: command.disabledReason,
        onClick: () => {
            const run = () => command.run(context);
            if (runCommand) runCommand(run);
            else run();
        },
    }));
}
