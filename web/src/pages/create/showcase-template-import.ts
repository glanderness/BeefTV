import { App } from "antd";
import { useCallback, useEffect, useRef } from "react";
import { useNavigate } from "react-router";

import { collapseCanvasSidebarForNewCanvas } from "@/components/layout/workspace-sidebar-state";
import { restoreCanvasArchive, type CanvasArchiveRestoreHost, type CanvasArchiveRestoreResult } from "@/lib/canvas/canvas-archive-restore";
import { fetchShowcaseTemplateBundle } from "@/services/api/showcase";
import { useSyncProgressStore } from "@/stores/use-sync-progress-store";
import type { CreateShowcaseCase } from "./create-showcase-cases";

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
    item: CreateShowcaseCase,
    options: {
        signal?: AbortSignal;
        deps?: ShowcaseTemplateImportDeps;
    } = {},
): Promise<ShowcaseTemplateImportResult> {
    const bundleUrl = item.templateBundleUrl?.trim();
    if (!bundleUrl) {
        throw new Error("该案例暂未提供可导入的同款画布包");
    }
    const fetchBundle = options.deps?.fetchBundle ?? fetchShowcaseTemplateBundle;
    const restoreArchive = options.deps?.restoreArchive ?? restoreCanvasArchive;

    const zipBlob = await fetchBundle(bundleUrl, options.signal);
    if (options.signal?.aborted) {
        throw new DOMException("已取消导入同款画布", "AbortError");
    }
    const result = await restoreArchive(zipBlob, {
        onProjectProgress: (projectId, progress) => {
            useSyncProgressStore.getState().setProjectProgress(projectId, progress);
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
    const { message } = App.useApp();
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

    return useCallback(async (item: CreateShowcaseCase, externalSignal?: AbortSignal): Promise<boolean> => {
        const controller = new AbortController();
        activeAbortRef.current?.abort();
        activeAbortRef.current = controller;
        const onExternalAbort = () => controller.abort();
        if (externalSignal?.aborted) {
            controller.abort();
        } else {
            externalSignal?.addEventListener("abort", onExternalAbort, { once: true });
        }
        const hideLoading = message.loading({ content: "正在下载并导入同款画布…", duration: 0 });
        try {
            const { projectId, result } = await importShowcaseTemplateBundle(item, { signal: controller.signal });
            hideLoading();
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
            hideLoading();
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
