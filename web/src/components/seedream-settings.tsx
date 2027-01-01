import { useI18n } from "@/i18n";
import type { AiConfig } from "@/stores/use-config-store";
import type { ImageCapabilityConfig } from "@/lib/model-capabilities";
import { seedreamSupportsLayerSplit } from "@/lib/seedream-image";
import { Switch } from "@/components/ui/base/switch";

type Key = "size" | "transparentBackground" | "seedreamMode" | "seedreamMaxImages" | "seedreamOutputFormat" | "seedreamOptimize" | "seedreamWatermark";

export function SeedreamSettings({ config, family, profile, onChange }: {
    config: AiConfig; family: string; profile: ImageCapabilityConfig; onChange: (key: Key, value: string) => void;
}) {
    const { l } = useI18n();
    const modern = seedreamSupportsLayerSplit(family);
    const supportsFast = family === "pro" || family === "4.0";
    const layers = config.seedreamMode === "layers";
    const toggleLayers = (checked: boolean) => {
        onChange("seedreamMode", checked ? "layers" : "image");
        if (checked) onChange("transparentBackground", "false");
        if (checked && !profile.size.values.includes(config.size)) onChange("size", "auto");
        if (!checked && config.size === "auto") onChange("size", profile.size.default);
    };
    return <>
        {modern && <div className="image-output-row">
            <span>{l("图层拆分", "Layers")}</span><Switch aria-label={l("图层拆分", "Layers")} size="sm" checked={layers} onChange={toggleLayers} />
        </div>}
        {modern && layers && <p className="image-size-hint">{l("连接一张参考图，可在提示词中指定要分离的元素。", "Connect a reference image and specify which elements to separate in the prompt.")}</p>}
        <div className="image-output-row"><span>{l("AI 水印", "AI watermark")}</span><Switch aria-label={l("AI 水印", "AI watermark")} size="sm" checked={config.seedreamWatermark === "true"} onChange={checked => onChange("seedreamWatermark", checked ? "true" : "false")} /></div>
        {supportsFast && <div className="image-setting-inline"><span>{l("提示词优化", "Prompt optimization")}</span><div className="image-size-tiers">
            {["standard", "fast"].map(value => <button type="button" key={value}
                aria-pressed={(config.seedreamOptimize === "fast" ? "fast" : "standard") === value}
                onClick={() => onChange("seedreamOptimize", value)}>{value === "fast" ? l("快速", "Fast") : l("标准", "Standard")}</button>)}
        </div></div>}
    </>;
}
