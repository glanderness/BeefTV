import { l, useI18n } from "@/i18n";
import { Minus, Plus } from "lucide-react";
import { DEFAULT_PROMPT_FONT_SIZE, MAX_PROMPT_FONT_SIZE, MIN_PROMPT_FONT_SIZE, useCreationPreferencesStore } from "@/stores/use-creation-preferences-store";

export function CanvasPromptFontControl({ defaultFontSize = DEFAULT_PROMPT_FONT_SIZE }: { defaultFontSize?: number }) {
    useI18n();
    const fontSize = useCreationPreferencesStore((state) => state.preferences.promptFontSize ?? defaultFontSize);
    const remember = useCreationPreferencesStore((state) => state.rememberPromptFontSize);
    return <div className="canvas-prompt-font-control" role="group" aria-label={l("提示词字号", "Prompt font size")} data-canvas-no-zoom>
        <span aria-hidden>{l("字号", "Font")}</span>
        <button type="button" aria-label={l("缩小提示词字号", "Decrease prompt font size")} title={l("缩小提示词字号", "Decrease prompt font size")} disabled={fontSize <= MIN_PROMPT_FONT_SIZE} onClick={() => remember(fontSize - 2)}><Minus size={12} /></button>
        <output aria-label={l("当前提示词字号", "Current prompt font size")}>{fontSize}</output>
        <button type="button" aria-label={l("放大提示词字号", "Increase prompt font size")} title={l("放大提示词字号", "Increase prompt font size")} disabled={fontSize >= MAX_PROMPT_FONT_SIZE} onClick={() => remember(fontSize + 2)}><Plus size={12} /></button>
    </div>;
}
