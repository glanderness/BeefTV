import { useCallback, useEffect, useRef } from "react";
import { useNavigate } from "react-router";

import { collapseCanvasSidebarForNewCanvas } from "@/components/layout/workspace-sidebar-state";
import { restoreCanvasArchive, type CanvasArchiveRestoreHost, type CanvasArchiveRestoreResult } from "@/lib/canvas/canvas-archive-restore";
import { fetchShowcaseTemplateBundle } from "@/services/api/showcase";
import { useSyncProgressStore } from "@/stores/use-sync-progress-store";
import { createWorkspaceCanvasProject } from "@/services/workspace-project-repository";
import { buildShowcaseCanvasTitle, type CreateShowcaseCase } from "./create-showcase-cases";
import { buildShowcasePlaybookRegionCanvas } from "./showcase-canvas-seed";
import { useFeedback } from "@/components/ui/product/feedback";

const TEMPLATE_SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{1,79}$/;
const OFFICIAL_TEMPLATE_CDN_BASE = "https://cdn.beeftv.cn/static/showcase/templates";

export type TemplateBundleOpenRequest = {
    id: string;
    title: string;
    subtitle: string;
    nodesLabel?: string;
    sizeLabel?: string;
    templateBundleUrl: string;
};

const BUILTIN_TEMPLATE_BUNDLES: Readonly<Record<string, Omit<TemplateBundleOpenRequest, "id" | "templateBundleUrl">>> = {
    "director3d-titan-45s": {
        title: "3D 导演台样板 · 45 秒 9 切镜机甲大战深海巨兽",
        subtitle: "含 3D 导演台 9 镜调度、WAND 45 秒 24fps 白模、GPT Image 2.6 精修首帧与 HappyWan 1080p 有声成片及全部提示词。",
        nodesLabel: "6 个节点",
        sizeLabel: "22.5 MB",
    },
    "director3d-moto-8s": {
        title: "3D 导演台样板 · 雨夜旧巷复古机车对峙（8 秒）",
        subtitle: "适合新手练手：含可双击进入微调的 3D 导演片场、3D 首尾帧、8 秒 24fps 白模预演、精修首帧与 1080p 成片。",
        nodesLabel: "7 个节点",
        sizeLabel: "7.6 MB",
    },
};

export function resolveTemplateBundleOpenRequest(
    rawSlug: string | null | undefined,
    showcaseCases: readonly CreateShowcaseCase[] = [],
): TemplateBundleOpenRequest | null {
    const slug = rawSlug?.trim() || "";
    if (!TEMPLATE_SLUG_PATTERN.test(slug)) return null;
    const matchedCase = showcaseCases.find((item) => {
        if (item.id === slug && item.templateBundleUrl) return true;
        if (!item.templateBundleUrl) return false;
        try {
            const pathname = new URL(item.templateBundleUrl).pathname;
            return pathname.endsWith(`/${slug}.zip`);
        } catch {
            return false;
        }
    });
    const preset = Object.hasOwn(BUILTIN_TEMPLATE_BUNDLES, slug) ? BUILTIN_TEMPLATE_BUNDLES[slug] : undefined;
    return {
        id: slug,
        title: preset?.title || matchedCase?.title || `官方示例画布 · ${slug}`,
        subtitle: preset?.subtitle || matchedCase?.subtitle || "将完整示例画布导入本地工作区，直接查看全部节点、提示词与素材。",
        nodesLabel: preset?.nodesLabel,
        sizeLabel: preset?.sizeLabel,
        templateBundleUrl: matchedCase?.templateBundleUrl?.trim() || `${OFFICIAL_TEMPLATE_CDN_BASE}/${slug}.zip`,
    };
}

export type ShowcaseTemplateImportDeps = {
    fetchBundle?: (url: string, signal?: AbortSignal) => Promise<Blob>;
    restoreArchive?: (input: Blob, host?: Partial<CanvasArchiveRestoreHost>) => Promise<CanvasArchiveRestoreResult>;
};

export type ShowcaseTemplateImportResult = {
    projectId: string;
    result: CanvasArchiveRestoreResult;
};

/**
 * 通过服务端受控代理拉取官方精选案例的同款画布 `.zip`，
 * 并复用标准 `restoreCanvasArchive` 管道完整导入到本地工作区。
 */
export async function importShowcaseTemplateBundle(
    item: Pick<CreateShowcaseCase, "templateBundleUrl">,
    options: {
        signal?: AbortSignal;
        onStageText?: (text: string) => void;
        deps?: ShowcaseTemplateImportDeps;
    } = {},
): Promise<ShowcaseTemplateImportResult> {
    const bundleUrl = item.templateBundleUrl?.trim();
    if (!bundleUrl) {
        throw new Error("该案例暂未提供可导入的同款画布包");
    }
    const fetchBundle = options.deps?.fetchBundle ?? fetchShowcaseTemplateBundle;
    const restoreArchive = options.deps?.restoreArchive ?? restoreCanvasArchive;

    options.onStageText?.("正在下载同款画布包…");
    const zipBlob = await fetchBundle(bundleUrl, options.signal);
    if (options.signal?.aborted) {
        throw new DOMException("已取消导入同款画布", "AbortError");
    }
    options.onStageText?.("下载完成，正在解压并写入画布与素材…");
    const result = await restoreArchive(zipBlob, {
        onProjectProgress: (projectId, progress) => {
            useSyncProgressStore.getState().setProjectProgress(projectId, progress);
            if (progress && progress.total > 0) {
                const pct = Math.min(100, Math.round((progress.completed / progress.total) * 100));
                options.onStageText?.(`正在导入同款画布素材（${progress.completed}/${progress.total}，${pct}%）…`);
            }
        },
    });
    const projectId = result.projectIds[0];
    if (!projectId) {
        throw new Error("同款画布包中未找到可打开的画布");
    }
    return { projectId, result };
}

export function useImportShowcaseTemplateBundle() {
    const navigate = useNavigate();
    const { message } = useFeedback();
    const mountedRef = useRef(true);
    const activeAbortRef = useRef<AbortController | null>(null);

    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            activeAbortRef.current?.abort();
            activeAbortRef.current = null;
        };
    }, []);

    return useCallback(async (item: CreateShowcaseCase | Pick<CreateShowcaseCase, "templateBundleUrl">, externalSignal?: AbortSignal): Promise<boolean> => {
        if (!item.templateBundleUrl?.trim()) {
            if (!("promptTemplate" in item)) {
                message.error("该模板暂未提供可导入的画布包");
                return false;
            }
            try {
                const seeded = buildShowcasePlaybookRegionCanvas(item);
                const title = buildShowcaseCanvasTitle(item);
                const project = await createWorkspaceCanvasProject(title, undefined, {
                    nodes: seeded.nodes,
                    connections: seeded.connections,
                });
                if (!mountedRef.current || externalSignal?.aborted) return false;
                message.success("已在画布打开可编辑玩法分组，可修改提示词/模型，选中分组即可点「运行」");
                collapseCanvasSidebarForNewCanvas();
                void navigate(`/canvas/${encodeURIComponent(project.id)}`);
                return true;
            } catch (error) {
                if (!mountedRef.current) return false;
                message.error(error instanceof Error ? `打开玩法画布失败：${error.message}` : "打开玩法画布失败，请稍后重试");
                return false;
            }
        }
        const controller = new AbortController();
        activeAbortRef.current?.abort();
        activeAbortRef.current = controller;
        const onExternalAbort = () => controller.abort();
        if (externalSignal?.aborted) {
            controller.abort();
        } else {
            externalSignal?.addEventListener("abort", onExternalAbort, { once: true });
        }
        const toastKey = "showcase-template-import-progress";
        message.loading({ key: toastKey, content: "正在下载同款画布包…", duration: 0 });
        try {
            const { projectId, result } = await importShowcaseTemplateBundle(item, {
                signal: controller.signal,
                onStageText: (text) => {
                    if (!mountedRef.current || controller.signal.aborted) return;
                    message.loading({ key: toastKey, content: text, duration: 0 });
                },
            });
            message.destroy(toastKey);
            if (!mountedRef.current) {
                return false;
            }
            if (controller.signal.aborted) {
                message.success("同款画布已完成导入，可在「项目」列表中打开查看");
                return false;
            }
            if (result.skippedFiles?.length) {
                message.warning(`已导入同款画布，跳过 ${result.skippedFiles.length} 项缺失内容`);
            } else {
                message.success("已导入同款画布，可直接查看节点、提示词与素材");
            }
            collapseCanvasSidebarForNewCanvas();
            void navigate(`/canvas/${encodeURIComponent(projectId)}`, {
                state: { openAssistant: true },
            });
            return true;
        } catch (error) {
            message.destroy(toastKey);
            if (controller.signal.aborted || !mountedRef.current || (error instanceof DOMException && error.name === "AbortError")) {
                return false;
            }
            message.error(error instanceof Error ? `导入失败：${error.message}` : "导入同款画布失败，请稍后重试");
            return false;
        } finally {
            externalSignal?.removeEventListener("abort", onExternalAbort);
            if (activeAbortRef.current === controller) {
                activeAbortRef.current = null;
            }
        }
    }, [message, navigate]);
}
