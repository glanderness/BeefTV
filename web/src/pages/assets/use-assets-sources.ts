import { useMemo, useState } from "react";
import { useQuery, type QueryClient } from "@tanstack/react-query";

import { scopedExternalAssetSourceId } from "@/hooks/use-external-asset-sources";
import { filterVisiblePluginSlotEntries } from "@/lib/plugins/plugin-surface-visibility";
import { usePluginSlot } from "@/lib/plugins/slot-registry";
import {
    createLocalMount,
    deleteLocalMount,
    listLocalMounts,
    LOCAL_MOUNTS_QUERY_KEY,
    renameLocalMount,
    rescanLocalMount,
    type LocalMountView,
} from "@/services/api/local-mounts";
import { chooseLocalMountDirectory, hasLocalMountDirectoryPicker } from "@/services/desktop-runtime";
import { workspaceCapabilities } from "@/services/workspace-mode";
import { useCreatorModeStore } from "@/stores/use-creator-mode-store";
import { usePluginStore } from "@/stores/use-plugin-store";
import { useUserStore } from "@/stores/use-user-store";
import { useFeedback } from "@/components/ui/product/feedback";

export type AssetsSourceTab = "history" | "personal" | "mount" | "external";

export type ExternalAssetSourceEntry = {
    id: string;
    name: string;
    description?: string;
};

export type AddLocalMountActionDeps = {
    desktopPickerAvailable: boolean;
    serverAllowlistEnabled: boolean;
    hasDesktopPicker?: () => boolean;
    chooseDirectory?: () => Promise<string>;
    createMount?: (payload: { dirToken?: string; path?: string; name?: string }) => Promise<LocalMountView>;
    invalidateMounts: () => Promise<unknown>;
    onSelectMount: (mountId: string) => void;
    onOpenServerModal: () => void;
    onOpenGuideModal: () => void;
    onSuccess: (text: string) => void;
    onError: (text: string) => void;
};

export async function triggerAddLocalMountAction({
    desktopPickerAvailable,
    serverAllowlistEnabled,
    hasDesktopPicker = hasLocalMountDirectoryPicker,
    chooseDirectory = chooseLocalMountDirectory,
    createMount = createLocalMount,
    invalidateMounts,
    onSelectMount,
    onOpenServerModal,
    onOpenGuideModal,
    onSuccess,
    onError,
}: AddLocalMountActionDeps): Promise<"desktop_mounted" | "cancelled" | "server_modal" | "guide_modal" | "error"> {
    if (desktopPickerAvailable && hasDesktopPicker()) {
        try {
            const dirToken = await chooseDirectory();
            if (!dirToken) return "cancelled";
            const created = await createMount({ dirToken });
            await invalidateMounts();
            onSuccess(`已只读挂载「${created.name}」`);
            onSelectMount(created.id);
            return "desktop_mounted";
        } catch (error) {
            onError(error instanceof Error ? error.message : "挂载目录失败，请重试");
            return "error";
        }
    }
    if (serverAllowlistEnabled) {
        onOpenServerModal();
        return "server_modal";
    }
    onOpenGuideModal();
    return "guide_modal";
}

export type AssetsSourceModalState = {
    serverModalOpen: boolean;
    serverPath: string;
    serverName: string;
    serverSubmitting: boolean;
    guideModalOpen: boolean;
    renamingMount: LocalMountView | null;
    renameDraft: string;
    renameSaving: boolean;
    unmountingMount: LocalMountView | null;
    unmounting: boolean;
    setServerModalOpen: (open: boolean) => void;
    setServerPath: (value: string) => void;
    setServerName: (value: string) => void;
    setGuideModalOpen: (open: boolean) => void;
    setRenamingMount: (mount: LocalMountView | null) => void;
    setRenameDraft: (value: string) => void;
    setUnmountingMount: (mount: LocalMountView | null) => void;
    handleCreateServerMount: () => Promise<void>;
    handleConfirmRename: () => Promise<void>;
    handleConfirmUnmount: () => Promise<void>;
};

export function useConnectedAssetsSources({
    activeTab,
    activeMountId = "",
    onSelectPersonal,
    onSelectMount,
    queryClient,
}: {
    activeTab: AssetsSourceTab;
    activeMountId?: string;
    onSelectPersonal: () => void;
    onSelectMount: (mountId: string) => void;
    queryClient: QueryClient;
}) {
    const { message } = useFeedback();
    const pluginCenterEnabled = useUserStore((state) => state.features.pluginCenterEnabled);
    const rawExternalEntries = usePluginSlot("assets.source");
    const pluginSurfaceVisibility = usePluginStore((state) => state.surfaceVisibility);
    const allowPluginSidebarByDefault = useCreatorModeStore((state) => state.allowPluginSidebarByDefault);
    const externalEntries = useMemo(
        () =>
            filterVisiblePluginSlotEntries(
                rawExternalEntries,
                "assets.source",
                pluginSurfaceVisibility,
                allowPluginSidebarByDefault,
            ),
        [rawExternalEntries, pluginSurfaceVisibility, allowPluginSidebarByDefault],
    );
    const externalSources = useMemo<ExternalAssetSourceEntry[]>(
        () =>
            externalEntries.map((entry) => ({
                id: scopedExternalAssetSourceId(entry.pluginId, entry.payload.id),
                name: (entry.payload.name || entry.payload.label || entry.payload.id || "外部素材库").trim(),
                description: entry.payload.description,
            })),
        [externalEntries],
    );

    const { localAssets } = workspaceCapabilities();
    const mountsQuery = useQuery(
        {
            queryKey: LOCAL_MOUNTS_QUERY_KEY,
            queryFn: ({ signal }) => listLocalMounts(signal),
            enabled: localAssets,
            staleTime: 15_000,
        },
        queryClient,
    );
    const mounts = localAssets ? (mountsQuery.data?.mounts ?? []) : [];
    const desktopPickerAvailable = Boolean(mountsQuery.data?.desktopPickerAvailable);
    const serverAllowlistEnabled = Boolean(mountsQuery.data?.serverAllowlistEnabled);

    const [pickingMount, setPickingMount] = useState(false);
    const [serverModalOpen, setServerModalOpen] = useState(false);
    const [serverPath, setServerPath] = useState("");
    const [serverName, setServerName] = useState("");
    const [serverSubmitting, setServerSubmitting] = useState(false);
    const [guideModalOpen, setGuideModalOpen] = useState(false);
    const [renamingMount, setRenamingMount] = useState<LocalMountView | null>(null);
    const [renameDraft, setRenameDraft] = useState("");
    const [renameSaving, setRenameSaving] = useState(false);
    const [unmountingMount, setUnmountingMount] = useState<LocalMountView | null>(null);
    const [unmounting, setUnmounting] = useState(false);

    const invalidateMounts = () => queryClient.invalidateQueries({ queryKey: LOCAL_MOUNTS_QUERY_KEY });

    const handleAddMountClick = async () => {
        if (pickingMount) return;
        setPickingMount(true);
        try {
            await triggerAddLocalMountAction({
                desktopPickerAvailable,
                serverAllowlistEnabled,
                invalidateMounts,
                onSelectMount,
                onOpenServerModal: () => {
                    setServerPath("");
                    setServerName("");
                    setServerModalOpen(true);
                },
                onOpenGuideModal: () => setGuideModalOpen(true),
                onSuccess: (text) => message.success(text),
                onError: (text) => message.error(text),
            });
        } finally {
            setPickingMount(false);
        }
    };

    const handleCreateServerMount = async () => {
        const trimmedPath = serverPath.trim();
        if (!trimmedPath || serverSubmitting) return;
        setServerSubmitting(true);
        try {
            const created = await createLocalMount({
                path: trimmedPath,
                name: serverName.trim() || undefined,
            });
            await invalidateMounts();
            setServerModalOpen(false);
            setServerPath("");
            setServerName("");
            message.success(`已只读挂载「${created.name}」`);
            onSelectMount(created.id);
        } catch (error) {
            message.error(error instanceof Error ? error.message : "挂载目录失败，请检查路径是否在允许范围内");
        } finally {
            setServerSubmitting(false);
        }
    };

    const handleRescanMount = async (mount: LocalMountView) => {
        try {
            await rescanLocalMount(mount.id);
            await invalidateMounts();
            await queryClient.invalidateQueries({ queryKey: ["local-mounts", "folders", mount.id] });
            await queryClient.invalidateQueries({ queryKey: ["local-mounts", "items", mount.id] });
            message.success(`已开始重新扫描「${mount.name}」`);
        } catch (error) {
            message.error(error instanceof Error ? error.message : "重新扫描失败");
        }
    };

    const handleConfirmRename = async () => {
        if (!renamingMount || renameSaving) return;
        const trimmed = renameDraft.trim();
        if (!trimmed) {
            message.warning("请输入目录显示名称");
            return;
        }
        setRenameSaving(true);
        try {
            await renameLocalMount(renamingMount.id, trimmed);
            await invalidateMounts();
            setRenamingMount(null);
            setRenameDraft("");
            message.success("挂载名称已更新");
        } catch (error) {
            message.error(error instanceof Error ? error.message : "重命名失败");
        } finally {
            setRenameSaving(false);
        }
    };

    const handleConfirmUnmount = async () => {
        if (!unmountingMount || unmounting) return;
        const target = unmountingMount;
        setUnmounting(true);
        try {
            await deleteLocalMount(target.id);
            await invalidateMounts();
            queryClient.removeQueries({ queryKey: ["local-mounts", "folders", target.id] });
            queryClient.removeQueries({ queryKey: ["local-mounts", "items", target.id] });
            setUnmountingMount(null);
            message.success(`已移除挂载「${target.name}」`);
            if (activeTab === "mount" && activeMountId === target.id) {
                onSelectPersonal();
            }
        } catch (error) {
            message.error(error instanceof Error ? error.message : "移除挂载失败");
        } finally {
            setUnmounting(false);
        }
    };

    return {
        connected: true as const,
        localAssets,
        pluginCenterEnabled,
        externalSources,
        mounts,
        pickingMount,
        handleAddMountClick,
        handleRescanMount,
        modals: {
            serverModalOpen,
            serverPath,
            serverName,
            serverSubmitting,
            guideModalOpen,
            renamingMount,
            renameDraft,
            renameSaving,
            unmountingMount,
            unmounting,
            setServerModalOpen,
            setServerPath,
            setServerName,
            setGuideModalOpen,
            setRenamingMount,
            setRenameDraft,
            setUnmountingMount,
            handleCreateServerMount,
            handleConfirmRename,
            handleConfirmUnmount,
        } satisfies AssetsSourceModalState,
    };
}
