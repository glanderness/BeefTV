import { useEffect, useRef, useState } from "react";
import { ChevronDown, ImagePlus, Loader2, Minus, Pencil, Plus, Trash2, X } from "lucide-react";

import { ACTOR_COLOR_ORDER, BODY_PRESETS, COLOR_TAG_HEX, DIRECTOR_POSES, poseLabel } from "@/lib/director-v2/presets";
import type { ActorStyle, CompiledCastMember } from "@/lib/director-v2/types";
import { resourceFileUrl } from "@/services/api/resources";
import type { DirectorImageOption } from "./director-v2-workbench";
import { DirectorPoseIcon, QUICK_POSE_PRESETS } from "./director-v2-pose-icons";

const POSE_GROUPS = [
    {
        title: "基础站走",
        ids: ["stand", "walk", "run", "sit", "squat", "kneel", "lean", "look_back"],
    },
    {
        title: "交互情绪",
        ids: ["talk", "argue", "reach", "hold_cup", "phone", "arms_crossed", "hands_hips", "bow", "wave"],
    },
    {
        title: "动作格斗",
        ids: ["fight_guard", "punch", "kick", "push", "collapse"],
    },
] as const;

type DirectorV2ActorBarProps = {
    cast: CompiledCastMember[];
    selectedActor: CompiledCastMember | null;
    actorStyle: ActorStyle;
    imageOptions?: DirectorImageOption[];
    readOnly: boolean;
    onSelectActor: (actorId: string) => void;
    onAddActor: () => void;
    onChangeActorStyle: (style: ActorStyle) => void;
    onUpdateSelectedActor: (patch: Partial<CompiledCastMember>) => void;
    onUpdateActorById?: (actorId: string, patch: Partial<CompiledCastMember>) => void;
    onRemoveSelectedActor: () => void;
    onUploadReferenceImage?: (file: File) => Promise<DirectorImageOption | null>;
    onClose: () => void;
};

export function DirectorV2ActorBar({
    cast,
    selectedActor,
    actorStyle,
    imageOptions = [],
    readOnly,
    onSelectActor,
    onAddActor,
    onChangeActorStyle,
    onUpdateSelectedActor,
    onUpdateActorById,
    onRemoveSelectedActor,
    onUploadReferenceImage,
    onClose,
}: DirectorV2ActorBarProps) {
    const [subPanel, setSubPanel] = useState<"pose" | "body" | null>(null);
    const [uploadingCharacter, setUploadingCharacter] = useState(false);
    const fileInputRef = useRef<HTMLInputElement | null>(null);
    const mountedRef = useRef(true);
    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);
    const activeBodyLabel = BODY_PRESETS.find((b) => b.id === (selectedActor?.bodyPreset || "standard_male"))?.label || "标准成年男性 (1.72m)";
    const boundImage = selectedActor?.characterNodeId
        ? imageOptions.find((img) => img.nodeId === selectedActor.characterNodeId)
        : undefined;
    const boundImageSrc = boundImage?.resourceId ? resourceFileUrl(boundImage.resourceId) : boundImage?.url;

    const handleUploadCharacterImage = async (file: File) => {
        if (!onUploadReferenceImage || !selectedActor || readOnly) return;
        const targetActorId = selectedActor.id;
        setUploadingCharacter(true);
        try {
            const uploaded = await onUploadReferenceImage(file);
            if (!uploaded?.nodeId) return;
            if (onUpdateActorById) {
                onUpdateActorById(targetActorId, { characterNodeId: uploaded.nodeId });
            } else if (mountedRef.current) {
                onUpdateSelectedActor({ characterNodeId: uploaded.nodeId });
            }
        } finally {
            if (mountedRef.current) setUploadingCharacter(false);
        }
    };

    const selectPose = (poseId: string) => {
        if (readOnly) return;
        onUpdateSelectedActor({ pose: poseId });
    };

    const stepPos = (axis: 0 | 2, delta: number) => {
        if (!selectedActor || readOnly) return;
        const nextPos: [number, number, number] = [
            selectedActor.position[0],
            0,
            selectedActor.position[2],
        ];
        nextPos[axis] = Math.max(-7, Math.min(7, +(nextPos[axis] + delta).toFixed(2)));
        onUpdateSelectedActor({ position: nextPos });
    };

    const facingOptions = [
        { id: "camera", label: "看镜头" },
        { id: "back", label: "背对" },
        { id: "left", label: "向左" },
        { id: "right", label: "向右" },
        ...cast
            .filter((c) => c.id !== selectedActor?.id)
            .slice(0, 2)
            .map((c) => ({ id: `actor:${c.id}`, label: `看${c.name}` })),
    ];

    return (
        <div
            data-testid="director-v2-actor-bar"
            data-canvas-no-zoom="true"
            onMouseDown={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            className="director-glass-panel director-popover-enter relative mb-2 flex w-[min(660px,100%)] flex-col gap-2 rounded-2xl p-3 text-[12px]"
        >
            {/* Expanded Pose or Body Sub-Grid */}
            {subPanel && selectedActor ? (
                <div
                    className="director-popover-enter flex flex-col gap-2 border-b pb-2.5"
                    style={{ borderColor: "var(--director-glass-border)" }}
                >
                    {subPanel === "pose" ? (
                        <div className="flex flex-col gap-1.5" role="group" aria-label="角色动作姿态">
                            {POSE_GROUPS.map((grp) => (
                                <div key={grp.title} className="flex flex-wrap items-center gap-1">
                                    <span className="w-14 shrink-0 text-[11px]" style={{ color: "var(--director-hud-faint)" }}>
                                        {grp.title}
                                    </span>
                                    {grp.ids.map((id) => {
                                        const pose = DIRECTOR_POSES.find((p) => p.id === id);
                                        if (!pose) return null;
                                        const active = (selectedActor.pose || "stand") === pose.id;
                                        return (
                                            <button
                                                key={pose.id}
                                                type="button"
                                                aria-pressed={active}
                                                disabled={readOnly}
                                                onClick={() => {
                                                    selectPose(pose.id);
                                                    setSubPanel(null);
                                                }}
                                                className="director-btn-spring h-7 rounded-lg border px-2 text-[11px] font-medium disabled:opacity-45"
                                                style={{
                                                    borderColor: active ? "var(--director-primary-bg)" : "var(--director-glass-border)",
                                                    background: active ? "var(--director-primary-bg)" : "var(--director-chip-bg)",
                                                    color: active ? "var(--director-primary-fg)" : "var(--director-hud-text)",
                                                }}
                                            >
                                                {pose.label}
                                            </button>
                                        );
                                    })}
                                </div>
                            ))}
                        </div>
                    ) : (
                        <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3" role="group" aria-label="角色身形比例">
                            {BODY_PRESETS.map((b) => {
                                const active = (selectedActor.bodyPreset || "standard_male") === b.id;
                                return (
                                    <button
                                        key={b.id}
                                        type="button"
                                        aria-pressed={active}
                                        disabled={readOnly}
                                        onClick={() => {
                                            onUpdateSelectedActor({ bodyPreset: b.id });
                                            setSubPanel(null);
                                        }}
                                        className="director-btn-spring h-7 rounded-lg border px-2 text-[11px] font-medium disabled:opacity-45"
                                        style={{
                                            borderColor: active ? "var(--director-primary-bg)" : "var(--director-glass-border)",
                                            background: active ? "var(--director-primary-bg)" : "var(--director-chip-bg)",
                                            color: active ? "var(--director-primary-fg)" : "var(--director-hud-text)",
                                        }}
                                    >
                                        {b.label}
                                    </button>
                                );
                            })}
                        </div>
                    )}
                </div>
            ) : null}

            {/* Row 1: Cast Pills + Add + Actor Style Toggle + Close */}
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                    {cast.map((actor) => {
                        const active = selectedActor?.id === actor.id;
                        return (
                            <button
                                key={actor.id}
                                type="button"
                                aria-pressed={active}
                                onClick={() => onSelectActor(actor.id)}
                                className="director-btn-spring inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-[12px] font-medium"
                                style={{
                                    borderColor: active ? "var(--director-primary-bg)" : "var(--director-glass-border)",
                                    background: active ? "var(--director-chip-hover)" : "transparent",
                                }}
                            >
                                <span
                                    className="size-2 rounded-full"
                                    style={{ background: COLOR_TAG_HEX[actor.colorTag] || "#3b82f6" }}
                                />
                                <span>{actor.name}</span>
                                {actor.characterNodeId && imageOptions.some((img) => img.nodeId === actor.characterNodeId) ? (
                                    <span
                                        className="rounded px-1 text-[10px] font-medium"
                                        style={{ background: "var(--director-chip-bg)", color: "var(--director-hud-muted)" }}
                                    >
                                        已绑图
                                    </span>
                                ) : null}
                            </button>
                        );
                    })}
                    <button
                        type="button"
                        disabled={readOnly}
                        onClick={onAddActor}
                        className="director-btn-spring inline-flex h-7 items-center gap-1 rounded-full border border-dashed px-2.5 text-[12px] hover:border-[var(--director-glass-border-strong)] disabled:opacity-40"
                        style={{ borderColor: "var(--director-glass-border)" }}
                    >
                        <Plus className="size-3" />
                        <span>添加角色</span>
                    </button>
                </div>

                <div className="flex items-center gap-2">
                    <div
                        className="flex items-center gap-0.5 rounded-xl p-0.5 text-[11px]"
                        style={{ background: "var(--director-chip-bg)" }}
                        role="group"
                        aria-label="角色形态"
                    >
                        {(
                            [
                                ["capsule", "色块胶囊"],
                                ["mannequin", "写实人形"],
                            ] as const
                        ).map(([styleId, label]) => {
                            const active = actorStyle === styleId;
                            return (
                                <button
                                    key={styleId}
                                    type="button"
                                    aria-pressed={active}
                                    disabled={readOnly}
                                    onClick={() => onChangeActorStyle(styleId)}
                                    className="director-btn-spring inline-flex h-6 items-center rounded-lg px-2 font-medium disabled:opacity-45"
                                    style={{
                                        background: active ? "var(--director-primary-bg)" : "transparent",
                                        color: active ? "var(--director-primary-fg)" : "var(--director-hud-muted)",
                                    }}
                                >
                                    {label}
                                </button>
                            );
                        })}
                    </div>

                    <button
                        type="button"
                        aria-label="收起角色调整条"
                        onClick={onClose}
                        className="director-btn-spring grid size-6 shrink-0 place-items-center rounded-full"
                        style={{ background: "var(--director-chip-bg)" }}
                    >
                        <X className="size-3.5" />
                    </button>
                </div>
            </div>

            {/* Row 2: Inline Actor Name + Color Swatches + Pose & Body Triggers */}
            {selectedActor ? (
                <div className="flex flex-col gap-2 pt-0.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                            <label
                                className="inline-flex h-7 items-center gap-1.5 rounded-lg border px-2"
                                style={{ borderColor: "var(--director-glass-border)", background: "var(--director-chip-bg)" }}
                            >
                                <Pencil className="size-3 shrink-0 opacity-60" />
                                <input
                                    value={selectedActor.name}
                                    disabled={readOnly}
                                    aria-label="角色名称"
                                    placeholder="如：主角 / 反派"
                                    onChange={(e) => onUpdateSelectedActor({ name: e.target.value })}
                                    className="w-24 bg-transparent text-[12px] font-medium outline-none disabled:opacity-50"
                                />
                            </label>

                            <div
                                className="flex items-center gap-1.5 rounded-full px-2 py-1"
                                style={{ background: "var(--director-chip-bg)" }}
                            >
                                {ACTOR_COLOR_ORDER.map((tag) => (
                                    <button
                                        key={tag}
                                        type="button"
                                        aria-pressed={selectedActor.colorTag === tag}
                                        disabled={readOnly}
                                        aria-label={`角色颜色 ${tag}`}
                                        onClick={() => onUpdateSelectedActor({ colorTag: tag })}
                                        className="size-3.5 rounded-full transition-transform hover:scale-110 disabled:opacity-40"
                                        style={{
                                            background: COLOR_TAG_HEX[tag],
                                            outline: selectedActor.colorTag === tag ? "2px solid currentColor" : "none",
                                            outlineOffset: "1px",
                                        }}
                                    />
                                ))}
                            </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                            <button
                                type="button"
                                aria-expanded={subPanel === "pose"}
                                disabled={readOnly}
                                onClick={() => setSubPanel(subPanel === "pose" ? null : "pose")}
                                className="director-btn-spring inline-flex h-7 items-center gap-1 rounded-lg border px-2.5 text-[11px] font-medium disabled:opacity-45"
                                style={{
                                    borderColor: subPanel === "pose" ? "var(--director-primary-bg)" : "var(--director-glass-border)",
                                    background: "var(--director-chip-bg)",
                                }}
                            >
                                <span>更多姿态：{poseLabel(selectedActor.pose)}</span>
                                <ChevronDown className="size-3 opacity-65" />
                            </button>

                            <button
                                type="button"
                                aria-expanded={subPanel === "body"}
                                disabled={readOnly}
                                onClick={() => setSubPanel(subPanel === "body" ? null : "body")}
                                className="director-btn-spring inline-flex h-7 items-center gap-1 rounded-lg border px-2.5 text-[11px] font-medium disabled:opacity-45"
                                style={{
                                    borderColor: subPanel === "body" ? "var(--director-primary-bg)" : "var(--director-glass-border)",
                                    background: "var(--director-chip-bg)",
                                }}
                            >
                                <span>{activeBodyLabel}</span>
                                <ChevronDown className="size-3 opacity-65" />
                            </button>

                            <button
                                type="button"
                                aria-label="移除选中角色"
                                disabled={readOnly}
                                onClick={onRemoveSelectedActor}
                                className="director-btn-spring grid size-7 place-items-center rounded-lg border text-red-600 hover:bg-red-500/10 disabled:opacity-40 dark:text-red-400"
                                style={{ borderColor: "var(--director-glass-border)" }}
                            >
                                <Trash2 className="size-3.5" />
                            </button>
                        </div>
                    </div>

                    {/* Row 2.5: Visual Quick-Pose Silhouette Strip (auto-switches capsule -> mannequin) */}
                    <div
                        data-testid="director-v2-quick-poses"
                        className="flex flex-wrap items-center gap-1"
                        role="group"
                        aria-label="常用动作姿态快捷栏"
                    >
                        {QUICK_POSE_PRESETS.map((preset) => {
                            const active = (selectedActor.pose || "stand") === preset.id;
                            return (
                                <button
                                    key={preset.id}
                                    type="button"
                                    aria-pressed={active}
                                    disabled={readOnly}
                                    onClick={() => selectPose(preset.id)}
                                    className="director-btn-spring inline-flex h-7 items-center gap-1 rounded-lg border px-2 text-[11px] font-medium disabled:opacity-45"
                                    style={{
                                        borderColor: active ? "var(--director-primary-bg)" : "var(--director-glass-border)",
                                        background: active ? "var(--director-primary-bg)" : "var(--director-chip-bg)",
                                        color: active ? "var(--director-primary-fg)" : "var(--director-hud-text)",
                                    }}
                                >
                                    <DirectorPoseIcon poseId={preset.id} className="size-3.5 shrink-0" />
                                    <span>{preset.label}</span>
                                </button>
                            );
                        })}
                    </div>

                    {/* Row 2c: Bind Character Portrait / Reference Sheet (locks actor appearance on export) */}
                    <div
                        data-testid="director-actor-character-binding"
                        className="flex flex-wrap items-center gap-2 border-t pt-2 text-[11px]"
                        style={{ borderColor: "var(--director-glass-border)" }}
                    >
                        <span className="shrink-0 font-medium" style={{ color: "var(--director-hud-muted)" }}>
                            角色定妆图
                        </span>
                        {boundImageSrc ? (
                            <img
                                src={boundImageSrc}
                                alt={boundImage?.title || "角色定妆图"}
                                className="size-6 shrink-0 rounded-md border object-cover"
                                style={{ borderColor: "var(--director-glass-border-strong)" }}
                            />
                        ) : null}
                        <select
                            aria-label="绑定角色定妆图"
                            value={boundImage ? selectedActor.characterNodeId || "" : ""}
                            disabled={readOnly}
                            onChange={(e) =>
                                onUpdateSelectedActor({
                                    characterNodeId: e.target.value || undefined,
                                })
                            }
                            className="h-7 min-w-[160px] flex-1 rounded-lg border px-2 text-[11px] outline-none disabled:opacity-45"
                            style={{
                                borderColor: "var(--director-glass-border)",
                                background: "var(--director-chip-bg)",
                            }}
                        >
                            <option value="">不绑定（导出时按白模自由生成）</option>
                            {imageOptions.map((img) => (
                                <option key={img.nodeId} value={img.nodeId}>
                                    画布图片：{img.title}
                                </option>
                            ))}
                        </select>
                        {onUploadReferenceImage ? (
                            <>
                                <input
                                    ref={fileInputRef}
                                    type="file"
                                    accept="image/png,image/jpeg,image/webp"
                                    className="hidden"
                                    onChange={(e) => {
                                        const file = e.target.files?.[0];
                                        e.target.value = "";
                                        if (file) void handleUploadCharacterImage(file);
                                    }}
                                />
                                <button
                                    type="button"
                                    disabled={readOnly || uploadingCharacter}
                                    onClick={() => fileInputRef.current?.click()}
                                    className="director-btn-spring inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border px-2.5 text-[11px] font-medium disabled:opacity-45"
                                    style={{
                                        borderColor: "var(--director-glass-border)",
                                        background: "var(--director-chip-bg)",
                                    }}
                                >
                                    {uploadingCharacter ? <Loader2 className="size-3 animate-spin" /> : <ImagePlus className="size-3" />}
                                    <span>{uploadingCharacter ? "上传中…" : "传定妆图"}</span>
                                </button>
                            </>
                        ) : null}
                    </div>

                    {/* Row 3: Direct X/Z Position Steppers + Facing Quick Buttons */}
                    <div
                        className="flex flex-wrap items-center justify-between gap-2 border-t pt-2"
                        style={{ borderColor: "var(--director-glass-border)" }}
                    >
                        <div className="flex flex-wrap items-center gap-2 text-[11px]">
                            <div
                                className="inline-flex h-7 items-center gap-1 rounded-full border px-1.5"
                                style={{ borderColor: "var(--director-glass-border)", background: "var(--director-chip-bg)" }}
                            >
                                <span style={{ color: "var(--director-hud-muted)" }}>左右</span>
                                <button
                                    type="button"
                                    aria-label="角色向左移"
                                    disabled={readOnly}
                                    onClick={() => stepPos(0, -0.4)}
                                    className="director-btn-spring grid size-5 place-items-center rounded-full hover:bg-[var(--director-chip-hover)] disabled:opacity-40"
                                >
                                    <Minus className="size-3" />
                                </button>
                                <span className="director-tabular w-11 text-center font-mono">
                                    {selectedActor.position[0].toFixed(1)}m
                                </span>
                                <button
                                    type="button"
                                    aria-label="角色向右移"
                                    disabled={readOnly}
                                    onClick={() => stepPos(0, 0.4)}
                                    className="director-btn-spring grid size-5 place-items-center rounded-full hover:bg-[var(--director-chip-hover)] disabled:opacity-40"
                                >
                                    <Plus className="size-3" />
                                </button>
                            </div>

                            <div
                                className="inline-flex h-7 items-center gap-1 rounded-full border px-1.5"
                                style={{ borderColor: "var(--director-glass-border)", background: "var(--director-chip-bg)" }}
                            >
                                <span style={{ color: "var(--director-hud-muted)" }}>前后</span>
                                <button
                                    type="button"
                                    aria-label="角色向前移"
                                    disabled={readOnly}
                                    onClick={() => stepPos(2, -0.4)}
                                    className="director-btn-spring grid size-5 place-items-center rounded-full hover:bg-[var(--director-chip-hover)] disabled:opacity-40"
                                >
                                    <Minus className="size-3" />
                                </button>
                                <span className="director-tabular w-11 text-center font-mono">
                                    {selectedActor.position[2].toFixed(1)}m
                                </span>
                                <button
                                    type="button"
                                    aria-label="角色向后移"
                                    disabled={readOnly}
                                    onClick={() => stepPos(2, 0.4)}
                                    className="director-btn-spring grid size-5 place-items-center rounded-full hover:bg-[var(--director-chip-hover)] disabled:opacity-40"
                                >
                                    <Plus className="size-3" />
                                </button>
                            </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1" role="group" aria-label="角色朝向">
                            {facingOptions.map((opt) => {
                                const active = (selectedActor.facing || "camera") === opt.id;
                                return (
                                    <button
                                        key={opt.id}
                                        type="button"
                                        aria-pressed={active}
                                        disabled={readOnly}
                                        onClick={() => onUpdateSelectedActor({ facing: opt.id })}
                                        className="director-btn-spring h-6 rounded-full border px-2 text-[11px] font-medium disabled:opacity-45"
                                        style={{
                                            borderColor: active ? "var(--director-primary-bg)" : "var(--director-glass-border)",
                                            background: active ? "var(--director-primary-bg)" : "transparent",
                                            color: active ? "var(--director-primary-fg)" : "var(--director-hud-muted)",
                                        }}
                                    >
                                        {opt.label}
                                    </button>
                                );
                            })}
                        </div>
                    </div>
                </div>
            ) : (
                <div className="text-[11px]" style={{ color: "var(--director-hud-muted)" }}>
                    暂无角色，点击「添加角色」后可直接拖拽站位，或给角色改名以便导出时自动对应提示词。
                </div>
            )}
        </div>
    );
}
