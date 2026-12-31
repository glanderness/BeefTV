import type { RefObject } from "react";
import { Select } from "@/components/ui/base/select";
import { AppModal, AppNameModal } from "@/components/ui/product/app-modal";

import { AssetDrawer } from "@/components/assets/asset-detail-drawer";
import { EntityCardModal } from "@/components/assets/entity-card-modal";
import type { AssetFolder } from "@/services/api/workspace-data";
import type { EntityAsset, EntityCategory } from "@/stores/use-asset-store";
import type { LibraryAsset } from "./assets-shared";

export function AssetsLibraryModals({
    previewAsset,
    onClosePreview,
    onDownloadAsset,
    onCreateWithAsset,
    entityModal,
    initialFolderId,
    onCloseEntityModal,
    folderEditor,
    folderSaving,
    folderName,
    folderParentId,
    rootFolders,
    onFolderNameChange,
    onFolderParentIdChange,
    onCancelFolder,
    onSaveFolder,
    batchDeleteOpen,
    deletePending,
    deleteInFlight,
    selectedAssetsCount,
    includesHistory,
    onCancelBatchDelete,
    onConfirmBatchDelete,
    singleDeleteAsset,
    onCancelSingleDelete,
    onConfirmSingleDelete,
}: {
    previewAsset: LibraryAsset | null;
    onClosePreview: () => void;
    onDownloadAsset: (asset: LibraryAsset) => void;
    onCreateWithAsset: (asset: LibraryAsset) => void;
    entityModal: { mode: "create"; category: EntityCategory } | { mode: "edit"; asset: EntityAsset } | null;
    initialFolderId?: string;
    onCloseEntityModal: () => void;
    folderEditor: AssetFolder | "new" | null;
    folderSaving: boolean;
    folderName: string;
    folderParentId: string;
    rootFolders: AssetFolder[];
    onFolderNameChange: (value: string) => void;
    onFolderParentIdChange: (value: string) => void;
    onCancelFolder: () => void;
    onSaveFolder: () => Promise<void>;
    batchDeleteOpen: boolean;
    deletePending: boolean;
    deleteInFlight: RefObject<boolean>;
    selectedAssetsCount: number;
    includesHistory: boolean;
    onCancelBatchDelete: () => void;
    onConfirmBatchDelete: () => Promise<void>;
    singleDeleteAsset?: LibraryAsset | null;
    onCancelSingleDelete?: () => void;
    onConfirmSingleDelete?: () => Promise<void>;
}) {
    return (
        <>
            <AssetDrawer asset={previewAsset} onClose={onClosePreview} onDownload={onDownloadAsset} onCreate={onCreateWithAsset} />

            <EntityCardModal
                open={Boolean(entityModal)}
                mode={entityModal?.mode || "create"}
                asset={entityModal?.mode === "edit" ? entityModal.asset : null}
                initialCategory={entityModal?.mode === "create" ? entityModal.category : "character"}
                initialFolderId={initialFolderId}
                onClose={onCloseEntityModal}
            />

            <AppNameModal
                title={folderParentId ? "新建子分类" : "新建分类"}
                open={folderEditor === "new"}
                label="分类名称"
                value={folderName}
                maxLength={40}
                saving={folderSaving}
                okText="创建"
                onCancel={onCancelFolder}
                onSave={onSaveFolder}
                onChange={onFolderNameChange}
            >
                {rootFolders.length > 0 ? (
                    <label className="grid min-w-0 gap-1">
                        <span className="text-xs text-muted-foreground">上级分类（最多支持两级目录）</span>
                        <Select
                            aria-label="上级分类"
                            disabled={folderSaving}
                            value={folderParentId}
                            options={[
                                { label: "作为一级分类", value: "" },
                                ...rootFolders.map((folder) => ({ label: folder.name, value: folder.id })),
                            ]}
                            onChange={(val) => onFolderParentIdChange(val || "")}
                        />
                    </label>
                ) : null}
            </AppNameModal>

            <AppModal
                variant="confirm"
                title="彻底删除素材"
                open={Boolean(singleDeleteAsset)}
                onCancel={() => { if (!deleteInFlight.current) onCancelSingleDelete?.(); }}
                onOk={() => void onConfirmSingleDelete?.()}
                confirmLoading={deletePending}
                closable={!deletePending}
                okText="彻底删除"
                okButtonProps={{ danger: true }}
                cancelButtonProps={{ disabled: deletePending }}
                cancelText="取消"
            >
                确定彻底删除「{singleDeleteAsset?.title}」吗？对应的生成历史也会一并删除，无法恢复。如果只是不想在个人资产库看到它，请点卡片上的「移出资产库」。
            </AppModal>

            <AppModal
                variant="confirm"
                title="永久删除素材"
                open={batchDeleteOpen}
                onCancel={() => { if (!deleteInFlight.current) onCancelBatchDelete(); }}
                onOk={() => void onConfirmBatchDelete()}
                confirmLoading={deletePending}
                okText="永久删除"
                okButtonProps={{ danger: true, disabled: !selectedAssetsCount }}
                cancelButtonProps={{ disabled: deletePending }}
                cancelText="取消"
            >
                删除已选择的 {selectedAssetsCount} 个素材后将无法恢复。{includesHistory && "对应的生成历史也会被删除。"}仍被画布或任务引用的文件会保留，其余文件将同步清理。
            </AppModal>
        </>
    );
}
