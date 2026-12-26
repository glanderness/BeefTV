import { AutoComplete, Select } from "@/components/ui/base/select";
import { ChevronDown, ImageIcon, Plus, RefreshCw, ShieldCheck, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import type {
    CreativeBibleCharacter,
    CreativeBibleLocation,
    CreativeBibleProductionPolicy,
    CreativeBibleProp,
} from "@/services/api/creative-bible";
import type { EntityAsset } from "@/stores/use-asset-store";
import { Switch } from "@/components/ui/base/switch";
import { Button } from "@/components/ui/base/buttons";
import { Input, TextArea } from "@/components/ui/base/input";

export type VisualBindingOption = {
    value: string;
    label: string;
    sourceLabel: string;
    previewUrl?: string;
    nodeId?: string;
    assetId?: string;
};

export function hasProductionPolicyValue(policy?: CreativeBibleProductionPolicy): boolean {
    if (!policy) return false;
    return Boolean(
        policy.primaryVideoModel?.trim()
        || policy.draftVideoModel?.trim()
        || policy.imageModel?.trim()
        || policy.audioModel?.trim()
        || policy.auxiliaryNotes?.trim()
        || policy.firstHandAnchorsOnly === true
        || policy.stagingRules?.trim(),
    );
}

export function ReferenceVisualBindingField({
    label,
    placeholder,
    referenceNodeId,
    referenceAssetId,
    nodeOptions,
    assetOptions,
    onChange,
}: {
    label: string;
    placeholder: string;
    referenceNodeId?: string;
    referenceAssetId?: string;
    nodeOptions: VisualBindingOption[];
    assetOptions: VisualBindingOption[];
    onChange: (patch: { referenceNodeId?: string; referenceAssetId?: string }) => void;
}) {
    const selectedValue = referenceNodeId ? `node:${referenceNodeId}` : referenceAssetId ? `asset:${referenceAssetId}` : undefined;
    const allOptions = [...nodeOptions, ...assetOptions];
    const matched = selectedValue ? allOptions.find((item) => item.value === selectedValue) : undefined;
    const selectGroups = [
        ...(nodeOptions.length ? [{ label: "当前画布定妆节点", options: nodeOptions.map((item) => ({ value: item.value, label: item.label })) }] : []),
        ...(assetOptions.length ? [{ label: "个人资产库定妆图", options: assetOptions.map((item) => ({ value: item.value, label: item.label })) }] : []),
    ];

    const handleSelect = (nextValue?: string) => {
        if (!nextValue) {
            onChange({ referenceNodeId: "", referenceAssetId: "" });
            return;
        }
        const picked = allOptions.find((item) => item.value === nextValue);
        if (!picked) return;
        if (picked.nodeId) {
            onChange({ referenceNodeId: picked.nodeId, referenceAssetId: picked.assetId || "" });
            return;
        }
        onChange({ referenceNodeId: "", referenceAssetId: picked.assetId || "" });
    };

    return (
        <div className="grid gap-1.5">
            <span className="text-xs font-medium text-[var(--user-ink-muted)]">{label}</span>
            {selectedValue ? (
                <div className="flex items-center gap-2.5 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-2">
                    {matched?.previewUrl ? (
                        <img
                            src={matched.previewUrl}
                            alt={matched.label}
                            className="size-10 shrink-0 rounded-md border border-[var(--border)] object-cover"
                        />
                    ) : (
                        <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-md border border-[var(--border)] bg-[var(--bg-secondary)] text-[var(--user-ink-muted)]">
                            <ImageIcon size={15} aria-hidden="true" />
                        </span>
                    )}
                    <div className="min-w-0 flex-1">
                        <div className="truncate text-xs font-medium text-[var(--foreground)]">
                            {matched?.label || (referenceNodeId ? `已绑定画布节点 (${referenceNodeId.slice(0, 8)})` : `已绑定素材 (${referenceAssetId?.slice(0, 8)})`)}
                        </div>
                        <div className="truncate text-[var(--fs-label)] text-[var(--user-ink-muted)]">
                            {matched?.sourceLabel || "已记录参考来源，可重新选择更新"}
                        </div>
                    </div>
                    <Button
                        variant="text"
                        size="sm"
                        aria-label={`清除${label}`}
                        icon={<X size={13} />}
                        onClick={() => handleSelect(undefined)}
                    />
                </div>
            ) : null}
            <Select
                size="small"
                allowClear
                showSearch
                optionFilterProp="label"
                aria-label={label}
                placeholder={selectGroups.length ? placeholder : "当前画布与资产库暂无可选参考图"}
                value={matched ? matched.value : undefined}
                options={selectGroups}
                disabled={!selectGroups.length && !selectedValue}
                onChange={(next) => handleSelect(next)}
            />
        </div>
    );
}

export function ProductionPolicySection({
    policy,
    locked,
    videoModelOptions = [],
    imageModelOptions = [],
    audioModelOptions = [],
    onChange,
    onClear,
}: {
    policy: CreativeBibleProductionPolicy;
    locked: boolean;
    videoModelOptions?: Array<{ value: string; label: string }>;
    imageModelOptions?: Array<{ value: string; label: string }>;
    audioModelOptions?: Array<{ value: string; label: string }>;
    onChange: (patch: Partial<CreativeBibleProductionPolicy>) => void;
    onClear: () => void;
}) {
    const active = hasProductionPolicyValue(policy);
    const [expanded, setExpanded] = useState(active);
    const wasActiveRef = useRef(active);
    useEffect(() => {
        if (active && !wasActiveRef.current) {
            setExpanded(true);
        }
        wasActiveRef.current = active;
    }, [active]);
    const isOpen = expanded;
    const filterModelOption = (inputValue: string, option?: { value: string; label: string }) =>
        Boolean(option?.label.toLowerCase().includes(inputValue.trim().toLowerCase()));

    return (
        <div className="rounded-lg border border-[var(--border)] bg-[var(--bg-secondary)]">
            <button
                type="button"
                className="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-left text-xs font-medium text-[var(--foreground)]"
                onClick={() => setExpanded((prev) => !prev)}
            >
                <span className="inline-flex items-center gap-1.5">
                    <ShieldCheck size={14} aria-hidden="true" />
                    <span>模型锁定与制作规则（可选）</span>
                    {active ? (
                        <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[var(--fs-label)] text-amber-700 dark:text-amber-300">
                            已生效
                        </span>
                    ) : null}
                </span>
                <ChevronDown size={14} className={`transition-transform ${isOpen ? "rotate-180" : ""}`} />
            </button>
            {isOpen ? (
                <div className="grid gap-3 border-t border-[var(--border)] px-3 py-3">
                    <div className="flex items-center justify-between gap-2">
                        <span className="text-xs text-[var(--user-ink-muted)]">
                            为本项目固定推荐模型与拍摄约定，供助手和创作者统一遵守，减少跨镜头画风变化。
                        </span>
                        {active && !locked ? (
                            <Button size="sm" onClick={onClear}>清空锁定</Button>
                        ) : null}
                    </div>
                    <div className="grid gap-2.5 sm:grid-cols-2">
                        <label className="grid gap-1">
                            <span className="text-xs font-medium text-[var(--user-ink-muted)]">主力视频模型</span>
                            <AutoComplete
                                size="small"
                                allowClear
                                disabled={locked}
                                suffixIcon={<ChevronDown size={13} className="opacity-55" />}
                                options={videoModelOptions}
                                filterOption={filterModelOption}
                                placeholder="选择模型（留空不锁定）"
                                value={policy.primaryVideoModel || ""}
                                onChange={(value) => onChange({ primaryVideoModel: value })}
                            />
                        </label>
                        <label className="grid gap-1">
                            <span className="text-xs font-medium text-[var(--user-ink-muted)]">草稿 / 试样视频模型</span>
                            <AutoComplete
                                size="small"
                                allowClear
                                disabled={locked}
                                suffixIcon={<ChevronDown size={13} className="opacity-55" />}
                                options={videoModelOptions}
                                filterOption={filterModelOption}
                                placeholder="选择模型（留空不锁定）"
                                value={policy.draftVideoModel || ""}
                                onChange={(value) => onChange({ draftVideoModel: value })}
                            />
                        </label>
                        <label className="grid gap-1">
                            <span className="text-xs font-medium text-[var(--user-ink-muted)]">定妆与首帧图片模型</span>
                            <AutoComplete
                                size="small"
                                allowClear
                                disabled={locked}
                                suffixIcon={<ChevronDown size={13} className="opacity-55" />}
                                options={imageModelOptions}
                                filterOption={filterModelOption}
                                placeholder="选择模型（留空不锁定）"
                                value={policy.imageModel || ""}
                                onChange={(value) => onChange({ imageModel: value })}
                            />
                        </label>
                        <label className="grid gap-1">
                            <span className="text-xs font-medium text-[var(--user-ink-muted)]">配音 / 音频模型</span>
                            <AutoComplete
                                size="small"
                                allowClear
                                disabled={locked}
                                suffixIcon={<ChevronDown size={13} className="opacity-55" />}
                                options={audioModelOptions}
                                filterOption={filterModelOption}
                                placeholder="选择模型（留空不锁定）"
                                value={policy.audioModel || ""}
                                onChange={(value) => onChange({ audioModel: value })}
                            />
                        </label>
                    </div>
                    <div className="flex items-center justify-between gap-2 rounded-md border border-[var(--border)] bg-[var(--background)] px-2.5 py-2">
                        <div className="min-w-0">
                            <div className="text-xs font-medium text-[var(--foreground)]">优先使用原始设定图参考</div>
                            <div className="text-[var(--fs-label)] text-[var(--user-ink-muted)]">提醒优先引用角色卡/场景卡原图，避免拿旧生成图反复套娃导致角色走样</div>
                        </div>
                        <Switch
                            size="sm"
                            disabled={locked}
                            checked={policy.firstHandAnchorsOnly === true}
                            onChange={(checked) => onChange({ firstHandAnchorsOnly: checked })}
                        />
                    </div>
                    <label className="grid gap-1">
                        <span className="text-xs font-medium text-[var(--user-ink-muted)]">机位站位与方向约定</span>
                        <TextArea
                            rows={2}
                            placeholder="例如：双人对话保持视角连贯，女主固定在画面左侧、男主在右侧"
                            value={policy.stagingRules || ""}
                            onChange={(e) => onChange({ stagingRules: e.target.value })}
                        />
                    </label>
                    <label className="grid gap-1">
                        <span className="text-xs font-medium text-[var(--user-ink-muted)]">其他模型与制作备注（可选）</span>
                        <Input
                            size="sm"
                            placeholder="例如：特写补光统一走 Seedream 5.0，特效镜头允许切用备用视频模型"
                            value={policy.auxiliaryNotes || ""}
                            onChange={(e) => onChange({ auxiliaryNotes: e.target.value })}
                        />
                    </label>
                </div>
            ) : null}
        </div>
    );
}

export function CreativeBibleCharactersTab({
    characters,
    entityCards,
    syncingEntryId,
    visualNodeOptions,
    visualAssetOptions,
    onImport,
    onAdd,
    onUpdate,
    onRemove,
    onSync,
}: {
    characters: CreativeBibleCharacter[];
    entityCards: EntityAsset[];
    syncingEntryId: string | null;
    visualNodeOptions: VisualBindingOption[];
    visualAssetOptions: VisualBindingOption[];
    onImport: (assetId: string) => void;
    onAdd: () => void;
    onUpdate: (id: string, patch: Partial<CreativeBibleCharacter>) => void;
    onRemove: (id: string) => void;
    onSync: (char: CreativeBibleCharacter) => void;
}) {
    return (
        <div className="grid gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-[var(--user-ink-muted)]">只记跨镜头不变的外观锚点与音色，并与资产库角色卡同步。</span>
                <div className="flex items-center gap-1.5">
                    {entityCards.length > 0 ? (
                        <Select<string>
                            size="small"
                            className="w-36"
                            placeholder="从角色卡导入"
                            aria-label="从角色卡导入"
                            value={undefined}
                            options={entityCards.map((item) => ({ value: item.id, label: item.title }))}
                            onChange={(assetId) => { if (assetId) onImport(assetId); }}
                        />
                    ) : null}
                    <Button size="sm" icon={<Plus size={14} />} onClick={onAdd}>新增角色</Button>
                </div>
            </div>
            {characters.length === 0 ? (
                <p className="m-0 rounded-lg border border-dashed border-[var(--border)] p-4 text-xs text-[var(--user-ink-muted)]">
                    还没有角色档案。点右上角「新增角色」，或直接让画布助手帮你整理并写入设定集。
                </p>
            ) : characters.map((char, idx) => (
                <div key={char.id} className="grid gap-3 rounded-xl border border-[var(--border)] bg-[var(--bg-secondary)] p-3.5">
                    <div className="flex items-center gap-2">
                        <span aria-hidden="true" className="inline-flex size-6 shrink-0 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--background)] text-[var(--fs-label)] font-semibold text-[var(--foreground)]">
                            {char.name.trim().slice(0, 1) || idx + 1}
                        </span>
                        <Input placeholder="角色名（必填）" value={char.name} onChange={(e) => onUpdate(char.id, { name: e.target.value })} />
                        <Button
                            size="sm"
                            disabled={!char.name.trim()}
                            loading={syncingEntryId === char.id}
                            icon={<RefreshCw size={12} />}
                            onClick={() => onSync(char)}
                            title={!char.name.trim() ? "请先填写角色名" : char.referenceAssetId ? "同步更改到已关联角色卡" : "保存为个人资产库角色卡"}
                        >
                            {entityCards.some((item) => item.id === char.referenceAssetId && !item.id.startsWith("canvas-entity:")) ? "同步更新角色卡" : "存为新角色卡"}
                        </Button>
                        <Button variant="text" size="sm" danger aria-label={`删除角色 ${char.name || "未命名"}`} icon={<Trash2 size={14} />} onClick={() => onRemove(char.id)} />
                    </div>
                    <label className="grid gap-1">
                        <span className="text-xs font-medium text-[var(--user-ink-muted)]">核心外观与画风锚点</span>
                        <TextArea
                            rows={2}
                            placeholder="跨镜头不变的五官、发型、年龄与画风特征（服装按单镜头提示词自由变化）"
                            value={char.appearance || ""}
                            onChange={(e) => onUpdate(char.id, { appearance: e.target.value })}
                        />
                    </label>
                    <label className="grid gap-1">
                        <span className="text-xs font-medium text-[var(--user-ink-muted)]">音色与说话风格</span>
                        <Input
                            placeholder="例如：普通话青年女声，清冷克制、语速偏慢"
                            value={char.voice || ""}
                            onChange={(e) => onUpdate(char.id, { voice: e.target.value })}
                        />
                    </label>
                    <ReferenceVisualBindingField
                        label="关联角色卡 / 定妆图"
                        placeholder="从画布节点或资产库绑定定妆参考（可选）"
                        referenceNodeId={char.referenceNodeId}
                        referenceAssetId={char.referenceAssetId}
                        nodeOptions={visualNodeOptions}
                        assetOptions={visualAssetOptions}
                        onChange={(patch) => onUpdate(char.id, patch)}
                    />
                </div>
            ))}
        </div>
    );
}

export function CreativeBibleLocationsTab({
    locations,
    entityCards,
    syncingEntryId,
    visualNodeOptions,
    visualAssetOptions,
    onImport,
    onAdd,
    onUpdate,
    onRemove,
    onSync,
}: {
    locations: CreativeBibleLocation[];
    entityCards: EntityAsset[];
    syncingEntryId: string | null;
    visualNodeOptions: VisualBindingOption[];
    visualAssetOptions: VisualBindingOption[];
    onImport: (assetId: string) => void;
    onAdd: () => void;
    onUpdate: (id: string, patch: Partial<CreativeBibleLocation>) => void;
    onRemove: (id: string) => void;
    onSync: (loc: CreativeBibleLocation) => void;
}) {
    return (
        <div className="grid gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-[var(--user-ink-muted)]">记录高频场景陈设与光影，并与资产库场景卡同步。</span>
                <div className="flex items-center gap-1.5">
                    {entityCards.length > 0 ? (
                        <Select<string>
                            size="small"
                            className="w-36"
                            placeholder="从场景卡导入"
                            aria-label="从场景卡导入"
                            value={undefined}
                            options={entityCards.map((item) => ({ value: item.id, label: item.title }))}
                            onChange={(assetId) => { if (assetId) onImport(assetId); }}
                        />
                    ) : null}
                    <Button size="sm" icon={<Plus size={14} />} onClick={onAdd}>新增场景</Button>
                </div>
            </div>
            {locations.length === 0 ? (
                <p className="m-0 rounded-lg border border-dashed border-[var(--border)] p-4 text-xs text-[var(--user-ink-muted)]">
                    还没有场景档案。点右上角「新增场景」，统一核心场景与光影。
                </p>
            ) : locations.map((loc, idx) => (
                <div key={loc.id} className="grid gap-3 rounded-xl border border-[var(--border)] bg-[var(--bg-secondary)] p-3.5">
                    <div className="flex items-center gap-2">
                        <span aria-hidden="true" className="inline-flex size-6 shrink-0 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--background)] text-[var(--fs-label)] font-semibold tabular-nums text-[var(--foreground)]">
                            {idx + 1}
                        </span>
                        <Input placeholder="场景名称（必填）" value={loc.name} onChange={(e) => onUpdate(loc.id, { name: e.target.value })} />
                        <Button
                            size="sm"
                            disabled={!loc.name.trim()}
                            loading={syncingEntryId === loc.id}
                            icon={<RefreshCw size={12} />}
                            onClick={() => onSync(loc)}
                            title={!loc.name.trim() ? "请先填写场景名称" : loc.referenceAssetId ? "同步更改到已关联场景卡" : "保存为个人资产库场景卡"}
                        >
                            {entityCards.some((item) => item.id === loc.referenceAssetId && !item.id.startsWith("canvas-entity:")) ? "同步更新场景卡" : "存为新场景卡"}
                        </Button>
                        <Button variant="text" size="sm" danger aria-label={`删除场景 ${loc.name || "未命名"}`} icon={<Trash2 size={14} />} onClick={() => onRemove(loc.id)} />
                    </div>
                    <label className="grid gap-1">
                        <span className="text-xs font-medium text-[var(--user-ink-muted)]">空间与陈设</span>
                        <TextArea rows={2} placeholder="建筑风格、核心道具、材质质感与空间布局" value={loc.description || ""} onChange={(e) => onUpdate(loc.id, { description: e.target.value })} />
                    </label>
                    <label className="grid gap-1">
                        <span className="text-xs font-medium text-[var(--user-ink-muted)]">光影与氛围</span>
                        <Input placeholder="例如：雨夜冷蓝街灯 + 室内暖色台灯逆光" value={loc.lighting || ""} onChange={(e) => onUpdate(loc.id, { lighting: e.target.value })} />
                    </label>
                    <ReferenceVisualBindingField
                        label="关联场景卡 / 场景图"
                        placeholder="从画布节点或资产库绑定场景参考（可选）"
                        referenceNodeId={loc.referenceNodeId}
                        referenceAssetId={loc.referenceAssetId}
                        nodeOptions={visualNodeOptions}
                        assetOptions={visualAssetOptions}
                        onChange={(patch) => onUpdate(loc.id, patch)}
                    />
                </div>
            ))}
        </div>
    );
}

export function CreativeBiblePropsTab({
    propsList,
    entityCards,
    syncingEntryId,
    visualNodeOptions,
    visualAssetOptions,
    onImport,
    onAdd,
    onUpdate,
    onRemove,
    onSync,
}: {
    propsList: CreativeBibleProp[];
    entityCards: EntityAsset[];
    syncingEntryId: string | null;
    visualNodeOptions: VisualBindingOption[];
    visualAssetOptions: VisualBindingOption[];
    onImport: (assetId: string) => void;
    onAdd: () => void;
    onUpdate: (id: string, patch: Partial<CreativeBibleProp>) => void;
    onRemove: (id: string) => void;
    onSync: (prop: CreativeBibleProp) => void;
}) {
    return (
        <div className="grid gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-[var(--user-ink-muted)]">锁定关键剧情道具外观与材质，并与资产库道具卡同步。</span>
                <div className="flex items-center gap-1.5">
                    {entityCards.length > 0 ? (
                        <Select<string>
                            size="small"
                            className="w-36"
                            placeholder="从道具卡导入"
                            aria-label="从道具卡导入"
                            value={undefined}
                            options={entityCards.map((item) => ({ value: item.id, label: item.title }))}
                            onChange={(assetId) => { if (assetId) onImport(assetId); }}
                        />
                    ) : null}
                    <Button size="sm" icon={<Plus size={14} />} onClick={onAdd}>新增道具</Button>
                </div>
            </div>
            {propsList.length === 0 ? (
                <p className="m-0 rounded-lg border border-dashed border-[var(--border)] p-4 text-xs text-[var(--user-ink-muted)]">
                    还没有道具档案。点右上角「新增道具」，固定贯穿全片的关键物件。
                </p>
            ) : propsList.map((prop, idx) => (
                <div key={prop.id} className="grid gap-3 rounded-xl border border-[var(--border)] bg-[var(--bg-secondary)] p-3.5">
                    <div className="flex items-center gap-2">
                        <span aria-hidden="true" className="inline-flex size-6 shrink-0 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--background)] text-[var(--fs-label)] font-semibold tabular-nums text-[var(--foreground)]">
                            {idx + 1}
                        </span>
                        <Input placeholder="道具名称（必填）" value={prop.name} onChange={(e) => onUpdate(prop.id, { name: e.target.value })} />
                        <Button
                            size="sm"
                            disabled={!prop.name.trim()}
                            loading={syncingEntryId === prop.id}
                            icon={<RefreshCw size={12} />}
                            onClick={() => onSync(prop)}
                            title={!prop.name.trim() ? "请先填写道具名称" : prop.referenceAssetId ? "同步更改到已关联道具卡" : "保存为个人资产库道具卡"}
                        >
                            {entityCards.some((item) => item.id === prop.referenceAssetId && !item.id.startsWith("canvas-entity:")) ? "同步更新道具卡" : "存为新道具卡"}
                        </Button>
                        <Button variant="text" size="sm" danger aria-label={`删除道具 ${prop.name || "未命名"}`} icon={<Trash2 size={14} />} onClick={() => onRemove(prop.id)} />
                    </div>
                    <label className="grid gap-1">
                        <span className="text-xs font-medium text-[var(--user-ink-muted)]">外观与材质特征</span>
                        <TextArea rows={2} placeholder="造型、材质、尺寸比例与标志细节" value={prop.description || ""} onChange={(e) => onUpdate(prop.id, { description: e.target.value })} />
                    </label>
                    <ReferenceVisualBindingField
                        label="关联道具卡 / 道具图"
                        placeholder="从画布节点或资产库绑定道具参考（可选）"
                        referenceNodeId={prop.referenceNodeId}
                        referenceAssetId={prop.referenceAssetId}
                        nodeOptions={visualNodeOptions}
                        assetOptions={visualAssetOptions}
                        onChange={(patch) => onUpdate(prop.id, patch)}
                    />
                </div>
            ))}
        </div>
    );
}
