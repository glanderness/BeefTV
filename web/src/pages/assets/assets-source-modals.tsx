import { Input } from "antd";

import { AppModal } from "@/components/ui/product/app-modal";
import type { AssetsSourceModalState } from "./use-assets-sources";

export function AssetsSourceModals({ state }: { state: AssetsSourceModalState | null }) {
    if (!state) return null;
    const {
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
    } = state;

    return (
        <>
            <AppModal
                open={serverModalOpen}
                title="挂载服务端允许目录"
                okText="只读挂载"
                cancelText="取消"
                confirmLoading={serverSubmitting}
                okButtonProps={{ disabled: !serverPath.trim() }}
                onCancel={() => {
                    if (!serverSubmitting) setServerModalOpen(false);
                }}
                onOk={() => void handleCreateServerMount()}
            >
                <div className="space-y-3">
                    <p className="text-xs opacity-75">
                        输入位于服务端环境变量 <code>CANVAS_LOCAL_MOUNT_ROOTS</code> 允许范围内的目录绝对路径。BeefTV 仅以只读方式索引媒体文件。
                    </p>
                    <label className="block space-y-1">
                        <span className="text-xs font-medium">目录路径</span>
                        <Input
                            autoFocus
                            value={serverPath}
                            placeholder="例如 /mnt/nas/footage 或 \\\\nas\\media"
                            onChange={(event) => setServerPath(event.target.value)}
                            onPressEnter={() => void handleCreateServerMount()}
                        />
                    </label>
                    <label className="block space-y-1">
                        <span className="text-xs font-medium">显示名称（可选）</span>
                        <Input
                            value={serverName}
                            maxLength={80}
                            placeholder="默认使用文件夹名"
                            onChange={(event) => setServerName(event.target.value)}
                            onPressEnter={() => void handleCreateServerMount()}
                        />
                    </label>
                </div>
            </AppModal>

            <AppModal
                open={guideModalOpen}
                title="如何挂载本地目录或 NAS"
                footer={null}
                onCancel={() => setGuideModalOpen(false)}
            >
                <div className="space-y-2.5 text-sm leading-relaxed">
                    <p>本地目录与 NAS 直连挂载支持零拷贝浏览和按需去重入库，且绝不向源目录写入缓存。</p>
                    <p>
                        当前环境未检测到桌面端原生目录选择器，也未配置服务端挂载白名单。请在 BeefTV 桌面客户端中使用此功能，或在服务端启动时通过环境变量 <code>CANVAS_LOCAL_MOUNT_ROOTS</code> 显式配置允许挂载的目录前缀。
                    </p>
                </div>
            </AppModal>

            <AppModal
                open={Boolean(renamingMount)}
                title="重命名挂载目录"
                okText="保存"
                cancelText="取消"
                confirmLoading={renameSaving}
                onCancel={() => {
                    if (!renameSaving) setRenamingMount(null);
                }}
                onOk={() => void handleConfirmRename()}
            >
                <Input
                    autoFocus
                    value={renameDraft}
                    maxLength={80}
                    placeholder="输入目录显示名称"
                    onChange={(event) => setRenameDraft(event.target.value)}
                    onPressEnter={() => void handleConfirmRename()}
                />
            </AppModal>

            <AppModal
                open={Boolean(unmountingMount)}
                title="移除本地目录挂载"
                okText="移除挂载"
                cancelText="取消"
                confirmLoading={unmounting}
                okButtonProps={{ danger: true }}
                onCancel={() => {
                    if (!unmounting) setUnmountingMount(null);
                }}
                onOk={() => void handleConfirmUnmount()}
            >
                <p>
                    确定移除「{unmountingMount?.name}」的只读挂载吗？此操作仅清理 BeefTV 内部的索引与缩略图缓存，<strong>不会删除或修改原目录及 NAS 中的任何文件</strong>。
                </p>
            </AppModal>
        </>
    );
}
