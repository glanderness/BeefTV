import { useRef, useState } from "react";
import { AlertCircle, CheckCircle2, Download, ExternalLink, Film, ImagePlus, Layers, Loader2, Sparkles, Video } from "lucide-react";

import type { CloudPrevisModelId } from "@/services/api/director-cloud";
import type { DirectorImageOption } from "./director-v2-workbench";
import { formatPrevisTier, useAvailablePrevisModels } from "./director-v2-cloud-panels";

export const CINEMA_STYLE_PRESETS = [
    {
        id: "cinematic",
        label: "电影实拍",
        prompt: "35mm 院线电影实拍质感，自然真实皮肤与服装纹理，电影级戏剧光影与浅景深，无 3D 塑料感",
    },
    {
        id: "cyber_rain",
        label: "雨夜霓虹",
        prompt: "赛博朋克雨夜霓虹电影感，潮湿地面反射冷暖霓虹光，空气微雾，35mm 实拍质感",
    },
    {
        id: "anime",
        label: "日系剧场版",
        prompt: "高规格日系剧场版动画质感，通透光影层次，细腻人物表情与手绘电影背景",
    },
    {
        id: "product_studio",
        label: "商业棚拍",
        prompt: "高级商业广告棚拍质感，柔和轮廓光与真实材质反射，干净背景，4K 电影级清晰度",
    },
    {
        id: "dark_fantasy",
        label: "暗黑奇幻",
        prompt: "暗黑史诗奇幻电影质感，厚重体积光与冷峻大气光影，写实材质细节",
    },
] as const;

export type DirectorInStageRenderStage =
    | "idle"
    | "exporting_clay"
    | "generating_hero"
    | "generating_video"
    | "done"
    | "error";

export type DirectorInStageRenderState = {
    stage: DirectorInStageRenderStage;
    heroNodeId?: string;
    videoNodeId?: string;
    heroImageUrl?: string;
    finalVideoUrl?: string;
    errorMessage?: string;
};

type DirectorV2RenderPanelProps = {
    shotCount: number;
    totalDurationSec: number;
    lightingMood?: string;
    exportSequence: boolean;
    exporting: boolean;
    readOnly: boolean;
    imageOptions: DirectorImageOption[];
    previsModel: CloudPrevisModelId;
    renderState: DirectorInStageRenderState;
    onChangePrevisModel: (model: CloudPrevisModelId) => void;
    onToggleExportSequence: (next: boolean) => void;
    onUploadReferenceImage?: (file: File) => Promise<DirectorImageOption | null>;
    onStartInStageRender: (params: { stylePrompt: string; styleReferenceNodeId?: string; sequence: boolean }) => void;
    onResetInStageRender: () => void;
    onRevealCanvasDrafts: () => void;
    onExportLocalDrafts: () => void;
    onCreateCloudPrevisDraft?: (model: CloudPrevisModelId) => void;
};

export function DirectorV2RenderPanel({
    shotCount,
    totalDurationSec,
    lightingMood,
    exportSequence,
    exporting,
    readOnly,
    imageOptions,
    previsModel,
    renderState,
    onChangePrevisModel,
    onToggleExportSequence,
    onUploadReferenceImage,
    onStartInStageRender,
    onResetInStageRender,
    onRevealCanvasDrafts,
    onExportLocalDrafts,
    onCreateCloudPrevisDraft,
}: DirectorV2RenderPanelProps) {
    const previsModels = useAvailablePrevisModels();
    const initialPreset =
        lightingMood === "night"
            ? CINEMA_STYLE_PRESETS[1]
            : lightingMood === "studio"
              ? CINEMA_STYLE_PRESETS[3]
              : CINEMA_STYLE_PRESETS[0];
    const [activeStyleId, setActiveStyleId] = useState<string>(initialPreset.id);
    const [stylePrompt, setStylePrompt] = useState<string>(initialPreset.prompt);
    const [styleRefNodeId, setStyleRefNodeId] = useState<string>("");
    const [uploadingRef, setUploadingRef] = useState(false);
    const [showAdvancedRoutes, setShowAdvancedRoutes] = useState(false);
    const fileInputRef = useRef<HTMLInputElement | null>(null);

    const isRunning =
        renderState.stage === "exporting_clay" ||
        renderState.stage === "generating_hero" ||
        renderState.stage === "generating_video";

    const handleUploadRef = async (file: File) => {
        if (!onUploadReferenceImage || readOnly) return;
        setUploadingRef(true);
        try {
            const uploaded = await onUploadReferenceImage(file);
            if (uploaded?.nodeId) {
                setStyleRefNodeId(uploaded.nodeId);
            }
        } finally {
            setUploadingRef(false);
        }
    };

    const stepStatus = (idx: 1 | 2 | 3) => {
        if (renderState.stage === "done") return "done";
        if (renderState.stage === "exporting_clay") return idx === 1 ? "active" : "pending";
        if (renderState.stage === "generating_hero") return idx === 1 ? "done" : idx === 2 ? "active" : "pending";
        if (renderState.stage === "generating_video") return idx <= 2 ? "done" : "active";
        if (renderState.stage === "error") {
            if (idx === 1 && renderState.heroNodeId) return "done";
            if (idx === 2 && renderState.heroImageUrl) return "done";
        }
        return "pending";
    };

    return (
        <div
            data-testid="director-v2-export-popover"
            data-canvas-no-zoom="true"
            onMouseDown={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            className="director-glass-panel director-popover-down absolute top-full right-0 z-[var(--z-popover)] mt-2 flex w-[min(416px,calc(100vw-24px))] max-h-[78vh] flex-col gap-3 overflow-y-auto rounded-2xl p-3.5 text-[12px]"
        >
            {/* Primary Route: One-Click In-Stage Cinema Render */}
            <div className="flex flex-col gap-2.5">
                <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold">
                        <Sparkles className="size-3.5 text-sky-400" />
                        <span>原地一键出成片</span>
                    </span>
                    <span
                        className="rounded-full px-2 py-0.5 text-[11px]"
                        style={{ background: "var(--director-chip-bg)", color: "var(--director-hud-muted)" }}
                    >
                        留在片场直接看结果
                    </span>
                </div>

                {renderState.stage === "idle" ? (
                    <>
                        <p className="text-[11px] leading-relaxed" style={{ color: "var(--director-hud-muted)" }}>
                            自动走两步法：先免费渲染 3D 白模锁定走位运镜，再用默认生图和视频模型原地出高清首帧与电影成片（按实耗结算）。
                        </p>

                        {/* Style preset chips */}
                        <div className="flex flex-wrap gap-1.5" role="group" aria-label="画面风格预设">
                            {CINEMA_STYLE_PRESETS.map((preset) => {
                                const active = activeStyleId === preset.id;
                                return (
                                    <button
                                        key={preset.id}
                                        type="button"
                                        aria-pressed={active}
                                        disabled={readOnly}
                                        onClick={() => {
                                            setActiveStyleId(preset.id);
                                            setStylePrompt(preset.prompt);
                                        }}
                                        className="director-btn-spring h-7 rounded-lg border px-2.5 text-[11px] font-medium disabled:opacity-45"
                                        style={{
                                            borderColor: active ? "var(--director-primary-bg)" : "var(--director-glass-border)",
                                            background: active ? "var(--director-primary-bg)" : "var(--director-chip-bg)",
                                            color: active ? "var(--director-primary-fg)" : "var(--director-hud-text)",
                                        }}
                                    >
                                        {preset.label}
                                    </button>
                                );
                            })}
                        </div>

                        <textarea
                            rows={2}
                            value={stylePrompt}
                            disabled={readOnly}
                            onChange={(e) => {
                                setActiveStyleId("custom");
                                setStylePrompt(e.target.value);
                            }}
                            placeholder="补充想要的画面质感、光影或角色穿搭（可不填，默认用上方风格）"
                            aria-label="成片画面风格描述"
                            className="w-full resize-none rounded-xl border px-2.5 py-2 text-[12px] leading-snug outline-none"
                            style={{
                                borderColor: "var(--director-glass-border)",
                                background: "var(--director-chip-bg)",
                            }}
                        />

                        {/* Optional style reference image */}
                        <div className="flex items-center gap-1.5">
                            <select
                                aria-label="可选风格参考图"
                                value={styleRefNodeId}
                                disabled={readOnly}
                                onChange={(e) => setStyleRefNodeId(e.target.value)}
                                className="h-7 min-w-0 flex-1 rounded-lg border px-2 text-[11px] outline-none"
                                style={{
                                    borderColor: "var(--director-glass-border)",
                                    background: "var(--director-chip-bg)",
                                }}
                            >
                                <option value="">不附加参考图（按文字风格生成）</option>
                                {imageOptions.map((img) => (
                                    <option key={img.nodeId} value={img.nodeId}>
                                        参考图：{img.title}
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
                                            if (file) void handleUploadRef(file);
                                        }}
                                    />
                                    <button
                                        type="button"
                                        disabled={readOnly || uploadingRef}
                                        onClick={() => fileInputRef.current?.click()}
                                        className="director-btn-spring inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border px-2 text-[11px] font-medium disabled:opacity-45"
                                        style={{
                                            borderColor: "var(--director-glass-border)",
                                            background: "var(--director-chip-bg)",
                                        }}
                                    >
                                        {uploadingRef ? <Loader2 className="size-3 animate-spin" /> : <ImagePlus className="size-3" />}
                                        <span>传风格图</span>
                                    </button>
                                </>
                            ) : null}
                        </div>

                        {shotCount > 1 ? (
                            <div
                                className="flex items-center justify-between gap-2 rounded-xl px-2.5 py-1.5"
                                style={{ background: "var(--director-chip-bg)" }}
                            >
                                <div className="flex flex-col">
                                    <span className="text-[11px] font-medium">连贯多镜一起渲染</span>
                                    <span className="director-tabular text-[11px]" style={{ color: "var(--director-hud-muted)" }}>
                                        {exportSequence ? `${shotCount} 镜连贯 · 共 ${Math.round(totalDurationSec)}s` : "仅渲染当前选中单镜"}
                                    </span>
                                </div>
                                <button
                                    type="button"
                                    role="switch"
                                    aria-checked={exportSequence}
                                    aria-label="连贯多镜一起渲染"
                                    disabled={readOnly}
                                    onClick={() => onToggleExportSequence(!exportSequence)}
                                    className="director-switch disabled:opacity-40"
                                >
                                    <span className="director-switch-knob" />
                                </button>
                            </div>
                        ) : null}

                        <div
                            data-testid="director-cinema-cost-hint"
                            className="flex flex-col gap-0.5 rounded-xl border px-2.5 py-2 text-[11px]"
                            style={{
                                borderColor: "var(--director-glass-border)",
                                background: "var(--director-chip-bg)",
                                color: "var(--director-hud-muted)",
                            }}
                        >
                            <div className="flex items-center justify-between gap-2">
                                <span className="font-medium" style={{ color: "var(--director-hud-text)" }}>
                                    预估参考费用（默认两步法）
                                </span>
                                <span className="director-tabular font-semibold" style={{ color: "var(--director-hud-text)" }}>
                                    约 ¥5–¥16 · 1–3 分钟
                                </span>
                            </div>
                            <span>① 3D 白模 ¥0 免费 · ② 首帧图约 ¥0.3–¥0.8 · ③ 视频按默认模型实耗结算</span>
                        </div>

                        <button
                            type="button"
                            data-testid="director-start-cinema-render"
                            disabled={readOnly || exporting}
                            onClick={() =>
                                onStartInStageRender({
                                    stylePrompt: stylePrompt.trim() || CINEMA_STYLE_PRESETS[0].prompt,
                                    styleReferenceNodeId: styleRefNodeId || undefined,
                                    sequence: exportSequence && shotCount > 1,
                                })
                            }
                            className="director-btn-spring inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-full text-[12px] font-semibold disabled:opacity-45"
                            style={{ background: "var(--director-primary-bg)", color: "var(--director-primary-fg)" }}
                        >
                            <Video className="size-3.5" />
                            <span>立即原地出成片</span>
                        </button>
                    </>
                ) : (
                    /* Live 3-step In-Stage Progress / Result Player / Error Recovery */
                    <div
                        data-testid="director-in-stage-render-status"
                        className="flex flex-col gap-2.5 rounded-xl border p-3"
                        style={{
                            borderColor: "var(--director-glass-border)",
                            background: "var(--director-chip-bg)",
                        }}
                    >
                        <div className="grid grid-cols-3 gap-1.5 text-[11px]">
                            {(
                                [
                                    [1, "① ¥0 3D白模"],
                                    [2, "② 精修首帧"],
                                    [3, "③ 电影成片"],
                                ] as const
                            ).map(([idx, label]) => {
                                const st = stepStatus(idx);
                                return (
                                    <div
                                        key={idx}
                                        className={`flex items-center justify-center gap-1 rounded-lg px-1.5 py-1.5 font-medium ${
                                            st === "done"
                                                ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400"
                                                : st === "active"
                                                  ? "bg-sky-500/15 text-sky-700 dark:text-sky-300"
                                                  : "bg-black/5 dark:bg-white/5"
                                        }`}
                                        style={st === "pending" ? { color: "var(--director-hud-muted)" } : undefined}
                                    >
                                        {st === "active" ? (
                                            <Loader2 className="size-3 animate-spin" />
                                        ) : st === "done" ? (
                                            <CheckCircle2 className="size-3" />
                                        ) : null}
                                        <span>{label}</span>
                                    </div>
                                );
                            })}
                        </div>

                        {renderState.finalVideoUrl ? (
                            <video
                                src={renderState.finalVideoUrl}
                                controls
                                autoPlay
                                loop
                                playsInline
                                className="aspect-video w-full rounded-xl bg-black object-cover"
                            />
                        ) : renderState.heroImageUrl ? (
                            <div className="relative overflow-hidden rounded-xl">
                                <img
                                    src={renderState.heroImageUrl}
                                    alt="精修高清首帧"
                                    className="aspect-video w-full object-cover"
                                />
                                {renderState.stage === "generating_video" ? (
                                    <div className="absolute inset-x-0 bottom-0 flex items-center gap-1.5 bg-black/65 px-2.5 py-1.5 text-[11px] text-white">
                                        <Loader2 className="size-3 animate-spin text-sky-400" />
                                        <span>首帧已就绪，正在按 3D 运镜生成电影成片…</span>
                                    </div>
                                ) : null}
                            </div>
                        ) : isRunning ? (
                            <div className="flex items-center gap-2 py-2 text-[12px]" style={{ color: "var(--director-hud-muted)" }}>
                                <Loader2 className="size-4 animate-spin text-sky-400" />
                                <span>
                                    {renderState.stage === "exporting_clay"
                                        ? "正在本地渲染 3D 白模与首尾帧（¥0）…"
                                        : "正在用默认生图模型精修高清首帧…"}
                                </span>
                            </div>
                        ) : null}

                        {renderState.stage === "error" ? (
                            <div className="flex items-start gap-2 rounded-lg bg-rose-500/15 px-2.5 py-2 text-[11px] text-rose-700 dark:text-rose-200">
                                <AlertCircle className="mt-0.5 size-3.5 shrink-0" />
                                <span>{renderState.errorMessage || "生成未完成，白模草稿已保留在画布中，可展开查看。"}</span>
                            </div>
                        ) : null}

                        <div className="flex flex-wrap items-center gap-1.5">
                            {renderState.finalVideoUrl ? (
                                <a
                                    href={renderState.finalVideoUrl}
                                    download="beeftv-director-cinema.mp4"
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="director-btn-spring inline-flex h-7 flex-1 items-center justify-center gap-1 rounded-lg text-[11px] font-semibold"
                                    style={{ background: "var(--director-primary-bg)", color: "var(--director-primary-fg)" }}
                                >
                                    <Download className="size-3.5" />
                                    <span>下载成片</span>
                                </a>
                            ) : null}
                            <button
                                type="button"
                                onClick={onRevealCanvasDrafts}
                                className="director-btn-spring inline-flex h-7 flex-1 items-center justify-center gap-1 rounded-lg border px-2 text-[11px] font-medium"
                                style={{ borderColor: "var(--director-glass-border-strong)" }}
                            >
                                <ExternalLink className="size-3" />
                                <span>展开到画布细调</span>
                            </button>
                            {isRunning ? (
                                <button
                                    type="button"
                                    data-testid="director-cancel-in-stage-render"
                                    onClick={onResetInStageRender}
                                    className="director-btn-spring inline-flex h-7 items-center justify-center rounded-lg border px-2.5 text-[11px]"
                                    style={{ borderColor: "var(--director-glass-border)" }}
                                >
                                    取消等待
                                </button>
                            ) : (
                                <button
                                    type="button"
                                    onClick={onResetInStageRender}
                                    className="director-btn-spring inline-flex h-7 items-center justify-center rounded-lg border px-2.5 text-[11px]"
                                    style={{ borderColor: "var(--director-glass-border)" }}
                                >
                                    再出一条
                                </button>
                            )}
                        </div>
                    </div>
                )}
            </div>

            {/* Secondary Routes: Free Clay Export & Cloud WAND Previs (hidden while active cinema render is running) */}
            {!isRunning ? (
                <div className="flex flex-col gap-2 border-t pt-2.5" style={{ borderColor: "var(--director-glass-border)" }}>
                <div className="flex items-center justify-between gap-2">
                    <button
                        type="button"
                        disabled={readOnly || exporting || isRunning}
                        onClick={onExportLocalDrafts}
                        className="director-btn-spring inline-flex h-7 flex-1 items-center justify-center gap-1.5 rounded-lg border px-2.5 text-[11px] font-medium disabled:opacity-45"
                        style={{
                            borderColor: "var(--director-glass-border)",
                            background: "var(--director-chip-bg)",
                        }}
                    >
                        {exporting ? <Loader2 className="size-3 animate-spin" /> : <Layers className="size-3" />}
                        <span>仅导出免费白模到画布（¥0）</span>
                    </button>
                    {onCreateCloudPrevisDraft ? (
                        <button
                            type="button"
                            onClick={() => setShowAdvancedRoutes((v) => !v)}
                            className="director-btn-spring inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border px-2 text-[11px]"
                            style={{
                                borderColor: "var(--director-glass-border)",
                                color: "var(--director-hud-muted)",
                            }}
                        >
                            <Film className="size-3" />
                            <span>{showAdvancedRoutes ? "收起云端预演" : "云端 AI 预演"}</span>
                        </button>
                    ) : null}
                </div>

                {showAdvancedRoutes && onCreateCloudPrevisDraft ? (
                    <div
                        data-testid="director-v2-previs-panel"
                        className="flex flex-col gap-2 rounded-xl border p-2.5"
                        style={{ borderColor: "var(--director-glass-border)", background: "var(--director-chip-bg)" }}
                    >
                        <div className="flex items-center justify-between text-[11px]">
                            <span className="font-semibold">云端 AI 动态预演（WAND）</span>
                            <span style={{ color: "var(--director-hud-muted)" }}>付费 · 720p 大动态</span>
                        </div>
                        <div className="grid grid-cols-3 gap-1.5" role="group" aria-label="AI 动态预演档位">
                            {previsModels.map((m) => {
                                const active = previsModel === m.id;
                                const tier = formatPrevisTier(m);
                                return (
                                    <button
                                        key={m.id}
                                        type="button"
                                        aria-pressed={active}
                                        disabled={readOnly}
                                        onClick={() => onChangePrevisModel(m.id)}
                                        className="director-btn-spring flex flex-col items-center rounded-lg border px-1.5 py-1 text-[11px] disabled:opacity-45"
                                        style={{
                                            borderColor: active ? "var(--director-primary-bg)" : "var(--director-glass-border)",
                                            background: active ? "var(--director-chip-hover)" : "transparent",
                                        }}
                                    >
                                        <span className="font-semibold">{tier.title}</span>
                                        <span className="director-tabular" style={{ color: "var(--director-hud-muted)" }}>
                                            {tier.priceHint}
                                        </span>
                                    </button>
                                );
                            })}
                        </div>
                        <button
                            type="button"
                            disabled={readOnly}
                            onClick={() => onCreateCloudPrevisDraft(previsModel)}
                            className="director-btn-spring inline-flex h-7 w-full items-center justify-center gap-1 rounded-lg border text-[11px] font-medium disabled:opacity-45"
                            style={{ borderColor: "var(--director-glass-border-strong)" }}
                        >
                            <Film className="size-3" />
                            <span>在画布创建预演视频草稿（暂不扣费）</span>
                        </button>
                    </div>
                ) : null}
            </div>
            ) : null}
        </div>
    );
}
