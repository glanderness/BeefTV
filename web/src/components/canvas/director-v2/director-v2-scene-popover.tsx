import { useEffect, useRef, useState } from "react";
import { Cloud, Cpu, Loader2, RefreshCw, Upload } from "lucide-react";

import type { CanvasTheme } from "@/lib/canvas-theme";
import { STAGE_TEMPLATES } from "@/lib/director-v2/presets";
import { templatePropsFor } from "@/lib/director-v2/compiler";
import type { DirectorStageSpec, ReconstructionMode } from "@/lib/director-v2/types";
import type { DirectorCloudImageOption } from "./director-v2-cloud-panels";

type DirectorV2ScenePopoverProps = {
    spec: DirectorStageSpec;
    theme?: CanvasTheme;
    imageOptions: DirectorCloudImageOption[];
    allowLocalEngine: boolean;
    engineMode: ReconstructionMode;
    reconstructing: boolean;
    readOnly: boolean;
    onChangeSpec: (next: DirectorStageSpec) => void;
    onReconstruct: (mode: ReconstructionMode, sourceNodeId?: string) => void;
    onUploadReferenceImage?: (file: File) => Promise<DirectorCloudImageOption | null>;
};

export function DirectorV2ScenePopover({
    spec,
    imageOptions,
    allowLocalEngine,
    engineMode,
    reconstructing,
    readOnly,
    onChangeSpec,
    onReconstruct,
    onUploadReferenceImage,
}: DirectorV2ScenePopoverProps) {
    const fileInputRef = useRef<HTMLInputElement | null>(null);
    const mountedRef = useRef(true);
    const specRef = useRef(spec);
    specRef.current = spec;
    const [uploadingImage, setUploadingImage] = useState(false);

    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);

    const handleSceneImagePick = async (file?: File) => {
        if (!file || !onUploadReferenceImage || readOnly) return;
        setUploadingImage(true);
        try {
            const uploaded = await onUploadReferenceImage(file);
            if (!mountedRef.current) return;
            if (uploaded) {
                const latestSpec = specRef.current;
                onChangeSpec({
                    ...latestSpec,
                    stage: {
                        ...latestSpec.stage,
                        sourceImageNodeId: uploaded.nodeId,
                        sourceImageTitle: uploaded.title,
                    },
                });
            }
        } finally {
            if (mountedRef.current) setUploadingImage(false);
        }
    };

    return (
        <div
            data-testid="director-v2-scene-popover"
            data-canvas-no-zoom="true"
            onMouseDown={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            className="director-glass-panel director-popover-down absolute top-full left-0 z-[var(--z-popover)] mt-2 flex w-[min(344px,100%)] flex-col gap-3 rounded-2xl p-3.5 text-[12px]"
        >
            <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-medium" style={{ color: "var(--director-hud-muted)" }}>
                        内置场景模板（免费）
                    </span>
                    <span className="text-[11px]" style={{ color: "var(--director-hud-faint)" }}>
                        保留已有 3D 道具
                    </span>
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                    {STAGE_TEMPLATES.map((t) => {
                        const active = spec.stage.kind !== "metric_3d" && (spec.stage.templateId || "empty_studio") === t.id;
                        return (
                            <button
                                key={t.id}
                                type="button"
                                aria-pressed={active}
                                disabled={readOnly}
                                onClick={() => {
                                    if (readOnly) return;
                                    const customProps = spec.props.filter((p) => Boolean(p.glbResourceId));
                                    onChangeSpec({
                                        ...spec,
                                        stage: { ...spec.stage, kind: "template", templateId: t.id },
                                        props: [...templatePropsFor(t.id), ...customProps],
                                    });
                                }}
                                className="director-btn-spring h-7 rounded-lg border px-2 text-[11px] font-medium disabled:opacity-45"
                                style={{
                                    borderColor: active ? "var(--director-primary-bg)" : "var(--director-glass-border)",
                                    background: active ? "var(--director-primary-bg)" : "var(--director-chip-bg)",
                                    color: active ? "var(--director-primary-fg)" : "var(--director-hud-text)",
                                }}
                            >
                                {t.label}
                            </button>
                        );
                    })}
                </div>
            </div>

            <div
                className="flex flex-col gap-2 border-t pt-2.5"
                style={{ borderColor: "var(--director-glass-border)" }}
            >
                <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-medium" style={{ color: "var(--director-hud-muted)" }}>
                        单图 3D 空间重建
                    </span>
                    {onUploadReferenceImage ? (
                        <>
                            <input
                                ref={fileInputRef}
                                type="file"
                                accept="image/*"
                                className="hidden"
                                onChange={(e) => {
                                    const file = e.target.files?.[0];
                                    e.target.value = "";
                                    void handleSceneImagePick(file);
                                }}
                            />
                            <button
                                type="button"
                                disabled={readOnly || uploadingImage || reconstructing}
                                onClick={() => fileInputRef.current?.click()}
                                className="director-btn-spring inline-flex h-6 items-center gap-1 rounded-full border px-2 text-[11px] font-medium disabled:opacity-45"
                                style={{ borderColor: "var(--director-glass-border)", background: "var(--director-chip-bg)" }}
                            >
                                {uploadingImage ? <Loader2 className="size-3 animate-spin" /> : <Upload className="size-3" />}
                                <span>{uploadingImage ? "上传中…" : "上传实景图"}</span>
                            </button>
                        </>
                    ) : null}
                </div>
                {allowLocalEngine ? (
                    <div
                        className="grid grid-cols-2 gap-1 rounded-xl p-0.5 text-[11px]"
                        style={{ background: "var(--director-chip-bg)" }}
                    >
                        <button
                            type="button"
                            aria-pressed={engineMode === "cloud"}
                            disabled={readOnly}
                            onClick={() => {
                                if (readOnly) return;
                                onChangeSpec({ ...spec, stage: { ...spec.stage, reconstructionMode: "cloud" } });
                            }}
                            className="director-btn-spring inline-flex h-7 items-center justify-center gap-1 whitespace-nowrap rounded-lg px-2 font-medium disabled:opacity-45"
                            style={{
                                background: engineMode === "cloud" ? "var(--director-primary-bg)" : "transparent",
                                color: engineMode === "cloud" ? "var(--director-primary-fg)" : "var(--director-hud-muted)",
                            }}
                        >
                            <Cloud className="size-3 shrink-0" />
                            <span>云端 3D 重建（推荐）</span>
                        </button>
                        <button
                            type="button"
                            aria-pressed={engineMode === "local"}
                            disabled={readOnly}
                            onClick={() => {
                                if (readOnly) return;
                                onChangeSpec({ ...spec, stage: { ...spec.stage, reconstructionMode: "local" } });
                            }}
                            className="director-btn-spring inline-flex h-7 items-center justify-center gap-1 whitespace-nowrap rounded-lg px-2 font-medium disabled:opacity-45"
                            style={{
                                background: engineMode === "local" ? "var(--director-primary-bg)" : "transparent",
                                color: engineMode === "local" ? "var(--director-primary-fg)" : "var(--director-hud-muted)",
                            }}
                        >
                            <Cpu className="size-3 shrink-0" />
                            <span>本地免费深度</span>
                        </button>
                    </div>
                ) : (
                    <span
                        data-testid="director-v2-web-cloud-badge"
                        className="inline-flex h-7 w-fit items-center gap-1 rounded-lg border px-2.5 text-[11px] font-medium"
                        style={{ borderColor: "var(--director-glass-border)" }}
                    >
                        <Cloud className="size-3" />
                        云端 3D 重建
                    </span>
                )}

                {imageOptions.length > 0 ? (
                    <div className="flex flex-col gap-2">
                        <div
                            className="flex max-h-24 flex-wrap gap-1 overflow-y-auto"
                            role="group"
                            aria-label="选择实景参考图"
                        >
                            {imageOptions.map((img) => {
                                const selected = spec.stage.sourceImageNodeId === img.nodeId;
                                return (
                                    <button
                                        key={img.nodeId}
                                        type="button"
                                        aria-pressed={selected}
                                        disabled={readOnly}
                                        onClick={() => {
                                            if (readOnly) return;
                                            onChangeSpec({
                                                ...spec,
                                                stage: {
                                                    ...spec.stage,
                                                    sourceImageNodeId: selected ? undefined : img.nodeId,
                                                    sourceImageTitle: selected ? undefined : img.title,
                                                },
                                            });
                                        }}
                                        className="director-btn-spring h-7 max-w-[160px] truncate rounded-lg border px-2 text-[11px] font-medium disabled:opacity-45"
                                        style={{
                                            borderColor: selected ? "var(--director-primary-bg)" : "var(--director-glass-border)",
                                            background: selected ? "var(--director-primary-bg)" : "var(--director-chip-bg)",
                                            color: selected ? "var(--director-primary-fg)" : "var(--director-hud-text)",
                                        }}
                                        title={img.title || img.nodeId}
                                    >
                                        {img.title || img.nodeId}
                                    </button>
                                );
                            })}
                        </div>
                        <button
                            type="button"
                            disabled={readOnly || reconstructing || !spec.stage.sourceImageNodeId}
                            onClick={() => {
                                if (readOnly) return;
                                onReconstruct(engineMode, spec.stage.sourceImageNodeId);
                            }}
                            className="director-btn-spring inline-flex h-7 w-full items-center justify-center gap-1 rounded-full border px-2.5 text-[11px] font-medium disabled:opacity-40"
                            style={{
                                borderColor: "var(--director-glass-border-strong)",
                                background: "var(--director-chip-bg)",
                            }}
                        >
                            <RefreshCw className={`size-3 ${reconstructing ? "animate-spin" : ""}`} />
                            <span>{reconstructing ? "重建中…" : "用选中实景图重建 3D"}</span>
                        </button>
                    </div>
                ) : (
                    <div className="text-[11px]" style={{ color: "var(--director-hud-muted)" }}>
                        上传一张实景参考图，即可把平面图变成可调机位的 3D 空间。
                    </div>
                )}
            </div>
        </div>
    );
}
