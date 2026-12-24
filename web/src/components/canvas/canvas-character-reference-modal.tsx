
import { AudioLines, BadgeCheck, Image as ImageIcon, MapPin, Package, UserRound, Volume2 } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { EntityCardModal } from "@/components/assets/entity-card-modal";
import { CachedResourceImage } from "@/components/cached-resource-image";
import { AppModal } from "@/components/ui/product/app-modal";
import {
    compileEntityVoiceStyle,
    entityCategoryLabel,
    mergeEntityVisualAnchorParts,
    normalizeEntityCategory,
} from "@/lib/entity-card";
import { normalizeWorkspaceAssetPayload } from "@/lib/workspace-asset-normalize";
import { getWorkspaceAsset } from "@/services/api/workspace-data";
import { runAssetStoreProjection, useAssetStore, type EntityAsset } from "@/stores/use-asset-store";
import type { CanvasNodeData } from "@/types/canvas";

export function CanvasEntityReferenceDialog({
    node,
    open,
    readOnly = false,
    canvasId,
    canvasNodes = [],
    onClose,
    onSaved,
}: {
    node: CanvasNodeData | null;
    open: boolean;
    readOnly?: boolean;
    canvasId?: string;
    canvasNodes?: CanvasNodeData[];
    onClose: () => void;
    onSaved?: (asset: EntityAsset) => void;
}) {
    const assetId = node?.metadata?.characterAssetId?.trim() || "";
    const storeAsset = useAssetStore((state) =>
        assetId ? state.assets.find((item): item is EntityAsset => item.id === assetId && item.kind === "entity") : undefined,
    );
    const [fetchedAsset, setFetchedAsset] = useState<EntityAsset | null>(null);
    const [fetchDone, setFetchDone] = useState(false);

    useEffect(() => {
        if (!open || !assetId || readOnly) {
            setFetchedAsset(null);
            setFetchDone(Boolean(!assetId || readOnly));
            return;
        }
        const controller = new AbortController();
        setFetchedAsset(null);
        setFetchDone(false);
        void getWorkspaceAsset(assetId, controller.signal)
            .then((res) => {
                if (controller.signal.aborted) return;
                const parsed = normalizeWorkspaceAssetPayload(res.asset);
                if (parsed.kind === "entity") {
                    setFetchedAsset(parsed);
                    runAssetStoreProjection(() => {
                        useAssetStore.setState((state) => {
                            const exists = state.assets.some((item) => item.id === parsed.id);
                            return {
                                assets: exists ? state.assets.map((item) => (item.id === parsed.id ? parsed : item)) : [parsed, ...state.assets],
                            };
                        });
                    });
                }
            })
            .catch(() => {
                // Fall back to cached store asset or read-only reference modal if not found.
            })
            .finally(() => {
                if (!controller.signal.aborted) setFetchDone(true);
            });
        return () => controller.abort();
    }, [open, assetId, readOnly]);

    if (!node || !open) return null;
    const matchedFetched = fetchedAsset?.id === assetId ? fetchedAsset : null;
    const candidateAsset = !readOnly ? (matchedFetched || storeAsset) : null;
    // 历史版本化项目角色快照（primaryVersionId 非空）只读展示，避免覆盖旧表数据；统一主体卡直接进入编辑弹窗。
    const editableAsset = candidateAsset && !candidateAsset.primaryVersionId ? candidateAsset : null;
    if (editableAsset) {
        return (
            <EntityCardModal
                open={open}
                mode="edit"
                asset={editableAsset}
                defaultCanvasId={canvasId}
                canvasNodes={canvasNodes}
                onClose={onClose}
                onSaved={onSaved}
            />
        );
    }
    if (!readOnly && !fetchDone) return null;
    return <CanvasCharacterReferenceModal node={node} open={open} onClose={onClose} />;
}

export function CanvasCharacterReferenceModal({ node, open, onClose }: { node: CanvasNodeData | null; open: boolean; onClose: () => void }) {
    if (!node) return null;
    const metadata = node.metadata;
    const category = normalizeEntityCategory(metadata?.entityCategory);
    const categoryLabel = entityCategoryLabel(category);
    const CategoryIcon = category === "environment" ? MapPin : category === "prop" ? Package : UserRound;
    const definition = metadata?.characterDefinition || {};
    const name = metadata?.characterName || node.title || `未命名${categoryLabel}`;
    const aliases = metadata?.characterAliases || stringList(definition.aliases);
    const visualReady = metadata?.characterVisualStatus === "ready";
    const voiceReady = metadata?.characterVoiceStatus === "ready";
    const voiceProfile = metadata?.characterVoiceProfile;
    const speakingStyle = compileEntityVoiceStyle(
        {
            language: voiceProfile?.language,
            timbre: voiceProfile?.timbre,
            instructions: metadata?.characterVoiceInstructions,
        },
        definition,
    );
    const voiceRows: DetailRowItem[] = category === "character"
        ? [
              { label: "绑定声音", value: metadata?.characterVoiceName, emphasis: voiceReady },
              { label: "说话风格", value: speakingStyle },
          ]
        : [];
    const visualAnchor = category === "environment"
        ? mergeEntityVisualAnchorParts([
              stringValue(definition.description),
              stringValue(definition.lighting),
              stringValue(definition.atmosphere),
              stringValue(definition.architecture),
              stringValue(definition.consistencyPrompt),
          ]).join("；")
        : category === "prop"
          ? mergeEntityVisualAnchorParts([
                stringValue(definition.description),
                stringValue(definition.material),
                stringValue(definition.sizeScale),
                stringValue(definition.usage),
                stringValue(definition.consistencyPrompt),
            ]).join("；")
          : mergeEntityVisualAnchorParts([
                stringValue(definition.appearance),
                stringValue(definition.consistencyPrompt),
            ]).join("；");
    const visualRows: DetailRowItem[] = [
        { label: "视觉锚点", value: visualAnchor },
        ...(category === "character"
            ? [
                  { label: "别名", value: aliases.join("、") },
                  { label: "剧情身份", value: stringValue(definition.role) },
                  { label: "体型姿态", value: stringValue(definition.physique) },
                  { label: "历史服装", value: stringValue(definition.clothing) },
                  { label: "历史道具", value: stringValue(definition.props) },
              ]
            : []),
    ];
    const hasAnyDetail = [...voiceRows, ...visualRows].some((row) => Boolean(row.value?.trim()));

    return (
        <AppModal
            open={open}
            title={null}
            footer={null}
            destroyOnHidden
            stageDocked
            width="min(1180px, calc(100vw - 32px))"
            onCancel={onClose}
            flush
        >
            <div
                data-agent-quote-source={`${categoryLabel}「${name}」`}
                data-agent-quote-kind="entity"
                data-agent-quote-node-id={node.id}
                data-agent-quote-entity-id={metadata?.characterAssetId}
                className="grid h-[min(720px,calc(100dvh-48px))] min-h-0 grid-rows-[minmax(240px,42vh)_minmax(0,1fr)] overflow-hidden bg-background text-foreground md:grid-cols-[minmax(0,1.55fr)_minmax(360px,.85fr)] md:grid-rows-1"
            >
                <section className="relative min-h-0 overflow-hidden border-b border-border bg-foreground/[.035] md:border-b-0 md:border-r" aria-label={`${categoryLabel}参考图`}>
                    <div className="absolute inset-x-0 top-0 z-10 flex h-14 items-center justify-between px-5 pr-14">
                        <span className="inline-flex h-7 items-center gap-1.5 rounded-md border border-border/80 bg-background/80 px-2.5 text-[var(--fs-label)] font-medium shadow-sm backdrop-blur-xl">
                            <ImageIcon className="size-3.5" />
                            {category === "character" ? "人物参考图" : `${categoryLabel}参考图`}
                        </span>
                        <StatusDot icon={<ImageIcon />} ready={visualReady} readyLabel="形象已绑定" emptyLabel="形象待完善" />
                    </div>
                    {metadata?.characterCoverUrl ? (
                        <div className="flex h-full w-full items-center justify-center p-5 pt-16 md:p-8 md:pt-20">
                            <CachedResourceImage
                                eager
                                storageKey={metadata.storageKey}
                                src={metadata.characterCoverUrl}
                                alt={`${name}${categoryLabel}参考图`}
                                className="max-h-full max-w-full select-none object-contain drop-shadow-[0_22px_42px_rgba(0,0,0,.14)]"
                                draggable={false}
                                fallback={<CategoryIcon className="mx-auto size-14 stroke-[1.25] text-foreground/35" />}
                            />
                        </div>
                    ) : (
                        <div className="grid h-full place-items-center px-8 text-center text-foreground/35">
                            <div>
                                <CategoryIcon className="mx-auto size-14 stroke-[1.25]" />
                                <p className="mt-3 text-xs">尚未绑定参考图</p>
                            </div>
                        </div>
                    )}
                </section>

                <aside className="thin-scrollbar min-h-0 overflow-y-auto">
                    <header className="border-b border-border px-6 pb-5 pt-7 pr-14">
                        <div className="flex items-start gap-3">
                            <span className="mt-0.5 grid size-9 shrink-0 place-items-center rounded-md bg-foreground/[.07]">
                                <CategoryIcon className="size-4.5" />
                            </span>
                            <div className="min-w-0">
                                <h2 className="truncate text-xl font-semibold leading-7">{name}</h2>
                                <p className="mt-1 text-[var(--fs-label)] text-foreground/45">{categoryLabel}引用 · 只读快照</p>
                            </div>
                        </div>
                        <div className="mt-4 flex flex-wrap gap-1.5">
                            <StatusDot icon={<ImageIcon />} ready={visualReady} readyLabel="图片已绑定" emptyLabel="图片未绑定" />
                            {category === "character" ? (
                                <StatusDot icon={<Volume2 />} ready={voiceReady} readyLabel="声音已绑定" emptyLabel="声音未绑定" />
                            ) : null}
                        </div>
                    </header>

                    <div className="space-y-6 px-6 py-6">
                        {hasAnyDetail ? (
                            <>
                                <DetailSection icon={<AudioLines />} title="声音与说话风格" rows={voiceRows} />
                                <DetailSection
                                    icon={<BadgeCheck />}
                                    title={category === "environment" ? "场景空间与光影画风" : category === "prop" ? "道具外观与材质" : "外貌细节与画风"}
                                    rows={visualRows}
                                />
                            </>
                        ) : (
                            <p className="text-xs leading-5 text-foreground/45">暂无文字补充，生成时将直接参考左侧参考图。</p>
                        )}
                    </div>
                </aside>
            </div>
        </AppModal>
    );
}

type DetailRowItem = { label: string; value?: string; emphasis?: boolean };

function DetailSection({ icon, title, rows }: { icon: ReactNode; title: string; rows: DetailRowItem[] }) {
    const visible = rows.filter((row) => Boolean(row.value?.trim()));
    if (!visible.length) return null;
    return (
        <section>
            <div className="mb-3 flex items-center gap-2 text-xs font-semibold">
                <span className="grid size-6 place-items-center rounded bg-foreground/[.06] [&_svg]:size-3.5">{icon}</span>
                {title}
            </div>
            <dl className="divide-y divide-border/65 border-y border-border/65">
                {visible.map((row) => (
                    <div key={row.label} className="grid grid-cols-[76px_minmax(0,1fr)] gap-3 py-3 text-[var(--fs-caption)] leading-5">
                        <dt className="text-foreground/42">{row.label}</dt>
                        <dd className={row.emphasis ? "font-medium text-emerald-600 dark:text-emerald-300" : "text-foreground/78"}>{row.value}</dd>
                    </div>
                ))}
            </dl>
        </section>
    );
}

function StatusDot({ icon, ready, readyLabel, emptyLabel }: { icon: ReactNode; ready: boolean; readyLabel: string; emptyLabel: string }) {
    return (
        <span className={`inline-flex h-7 items-center gap-1.5 rounded-md border px-2 text-[var(--fs-tiny)] font-medium ${ready ? "border-emerald-500/20 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" : "border-border bg-background/65 text-foreground/42"}`}>
            <span className="[&_svg]:size-3">{icon}</span>
            {ready ? readyLabel : emptyLabel}
        </span>
    );
}

function stringValue(value: unknown) {
    return typeof value === "string" ? value.trim() : "";
}

function stringList(value: unknown) {
    return Array.isArray(value) ? value.map(stringValue).filter(Boolean) : [];
}
