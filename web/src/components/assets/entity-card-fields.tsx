import { Tabs } from "@/components/ui/base/tabs";
import { useId, useRef, useState, type ReactNode } from "react";

import { entityVoiceHasBinding } from "@/lib/entity-card";
import type { EntityCategory, EntityVoiceBinding } from "@/stores/asset-types";
import { Input, TextArea } from "@/components/ui/base/input";

type Field = [key: string, label: string, placeholder: string, rows?: number];

const visualFields = {
    environment: {
        description: ["description", "场景描述", "例如，街角的便利店，入口左侧是收银台，两排货架一直延伸到后墙", 7],
        direction: ["lighting", "光影与氛围", "例如，雨夜，冷白灯光从店内透出，地面映着霓虹", 4],
        extras: [["atmosphere", "氛围与色彩", "例如，潮湿阴郁的冷蓝暗调，仅中央有克制的翡翠冷光点亮", 2]] as Field[],
        continuity: ["consistencyPrompt", "固定细节", "例如，收银台靠左，窗边的红色冰柜位置不变", 4],
        alias: "用于搜索和 @ 引用，例如街角小店",
    },
    prop: {
        description: ["description", "道具描述", "例如，掌心大小的黄铜怀表，表盖刻着一朵磨损的玫瑰，连着一条细链", 7],
        direction: ["usage", "使用与状态", "例如，按下表冠弹开表盖，秒针停在十二点", 4],
        extras: [
            ["material", "材质与质感", "例如，温润翡翠核心配暗青铜锻造护框，表面带微细划痕", 2],
            ["sizeScale", "尺寸比例", "例如，单手可握的圆柱体，高约 22 厘米、直径约 8 厘米", 2],
        ] as Field[],
        continuity: ["consistencyPrompt", "固定细节", "例如，表盘右下角有裂纹，表盖内刻着 1927", 4],
        alias: "用于搜索和 @ 引用，例如旧怀表",
    },
} satisfies Record<Exclude<EntityCategory, "character">, {
    description: Field;
    direction: Field;
    extras: Field[];
    continuity: Field;
    alias: string;
}>;

// Preserve structured values on old cards without presenting empty legacy fields on new ones.
const legacyFields: Record<EntityCategory, Field[]> = {
    character: [
        ["role", "剧情身份", ""], ["clothing", "服装造型", "", 2],
        ["physique", "体型姿态", ""], ["personality", "性格气质", ""], ["props", "标志道具", ""],
    ],
    environment: [["architecture", "建筑与陈设", "", 2]],
    prop: [],
};
const voiceDetails = [
    ["language", "语言与口音"], ["voiceAge", "声音年龄感"], ["timbre", "音色气质"],
] as const;

export function useEntityTabs() {
    const formRef = useRef<HTMLDivElement>(null);
    const [activeTab, setActiveTab] = useState("basic");
    const switchTab = (next: string) => {
        setActiveTab(next);
        const form = formRef.current;
        if (!form) return;
        form.scrollTop = 0;
        // In the stacked layout the modal body scrolls, with the images above the tabs.
        if (getComputedStyle(form).overflowY === "visible") {
            const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
            form.scrollIntoView({ block: "start", behavior: reducedMotion ? "instant" : "smooth" });
        }
    };

    return { formRef, activeTab, setActiveTab, switchTab };
}

export function EntityCardFields({
    category, nameField, definition, initial, readOnly, onChange, activeTab, onTabChange, filing, character,
}: {
    category: EntityCategory;
    nameField: ReactNode;
    definition: Record<string, string>;
    initial: Record<string, string>;
    readOnly: boolean;
    onChange: (key: string, value: string) => void;
    activeTab: string;
    onTabChange: (key: string) => void;
    filing: ReactNode;
    character?: {
        voice: EntityVoiceBinding;
        voiceBusy: boolean;
        onVoiceChange: (value: EntityVoiceBinding) => void;
        audio: ReactNode;
    };
}) {
    const continuityId = useId();
    const [expandedExtrasByCategory, setExpandedExtrasByCategory] = useState<Partial<Record<EntityCategory, boolean>>>({});
    const field = ([key, label, placeholder, rows]: Field) => {
        const props = {
            placeholder,
            value: definition[key] || "",
            disabled: readOnly,
            onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange(key, event.target.value),
        };
        return (
            <label className="entity-field" key={key}>
                <span>{label}</span>
                {rows ? <TextArea rows={rows} {...props} /> : <Input {...props} />}
            </label>
        );
    };
    const visual = category === "character" ? null : visualFields[category];
    const hasPopulatedExtras = Boolean(visual?.extras.some(([key]) => Boolean(initial[key]?.trim() || definition[key]?.trim())));
    const extrasOpen = Boolean(visual && (expandedExtrasByCategory[category] || hasPopulatedExtras));
    const existing = legacyFields[category].filter(([key]) => initial[key]?.trim());
    const continuityField = (item: Field) => {
        const [key, label, placeholder, rows] = item;
        const canToggleExtras = Boolean(visual && visual.extras.length > 0 && !hasPopulatedExtras);
        if (!canToggleExtras) {
            return field(item);
        }
        return (
            <div className="entity-field" key={key}>
                <div className="entity-field-header">
                    <label htmlFor={continuityId}>{label}</label>
                    <button
                        type="button"
                        className="entity-extras-toggle"
                        aria-expanded={extrasOpen}
                        onClick={() => setExpandedExtrasByCategory(current => ({ ...current, [category]: !current[category] }))}
                    >
                        {extrasOpen ? "收起细项" : "+ 展开细项"}
                    </button>
                </div>
                <TextArea
                    id={continuityId}
                    rows={rows}
                    placeholder={placeholder}
                    value={definition[key] || ""}
                    disabled={readOnly}
                    onChange={(event: React.ChangeEvent<HTMLTextAreaElement>) => onChange(key, event.target.value)}
                />
            </div>
        );
    };
    const settings = (
        <div className="entity-fields">
            {visual && <>{field(visual.direction)}{continuityField(visual.continuity)}{extrasOpen && visual.extras.map(field)}</>}
            {character && <>
                {character.audio}
                <div className="entity-note">
                    <label className="entity-field">
                        配音要求
                        <TextArea
                            rows={2}
                            placeholder="例如，语速稍慢，句尾轻轻上扬"
                            disabled={readOnly || character.voiceBusy}
                            value={character.voice.instructions || ""}
                            onChange={event => character.onVoiceChange({ ...character.voice, instructions: event.target.value })}
                        />
                    </label>
                    <span>{entityVoiceHasBinding(character.voice) ? "仅用于支持声音指令的配音模型" : "绑定音色后，可用于支持声音指令的配音模型"}</span>
                </div>
            </>}
            {existing.map(field)}
            {character && voiceDetails.map(([key, label]) => character.voice[key] !== undefined && (
                <label key={key} className="entity-field">
                    {label}
                    <Input disabled={readOnly || character.voiceBusy} value={character.voice[key]}
                        onChange={event => character.onVoiceChange({ ...character.voice, [key]: event.target.value })} />
                </label>
            ))}
        </div>
    );
    return (
        <Tabs
            className="entity-tabs"
            activeKey={activeTab}
            onChange={onTabChange}
            tabBarGutter={0}
            items={[
                {
                    key: "basic",
                    label: "基本信息",
                    children: (
                        <>
                            {nameField}
                            {visual ? field(visual.description) : (
                                <div className="entity-note">
                                    {field(["consistencyPrompt", "外观与特征", "例如，黑发马尾女刑警，穿深灰风衣，左眼角有泪痣，始终戴银框眼镜", 5])}
                                    <span>用于图片生成和画布引用，尽量写具体外貌与服装细节</span>
                                </div>
                            )}
                        </>
                    ),
                },
                { key: "settings", label: character ? "音色与设定" : "创作设定", children: settings },
                { key: "assets", label: "资产管理", children: (
                    <div className="entity-fields">
                        {field(["aliasesText", "别名", visual?.alias ?? "用于搜索和 @ 引用，例如晚晚、林警官"])}
                        {filing}
                    </div>
                ) },
            ]}
        />
    );
}
