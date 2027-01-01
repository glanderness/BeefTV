import { l } from "@/i18n";
import { Dropdown, type MenuProps } from "@/components/ui/base/dropdown";
import { Check, ChevronRight, CloudDownload, CloudUpload, Folder, History, MoreHorizontal, Trash2, TriangleAlert } from "lucide-react";
import { useId, useRef, useState, type CSSProperties, type ReactNode } from "react";

import { cloudSyncStateMeta, type CloudSyncCanvasItem } from "@/services/api/cloud-sync";

import type { CloudSyncProjectGroup } from "./cloud-sync-project-groups";
import { Button } from "@/components/ui/base/buttons";

export function formatSyncTime(raw?: string): string {
    if (!raw) return "—";
    const parsed = new Date(raw);
    if (Number.isNaN(parsed.getTime())) return raw;
    return parsed.toLocaleString("zh-CN", {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
    });
}

export function stateBadgeStyle(tone: "success" | "info" | "warning" | "neutral"): CSSProperties {
    if (tone === "warning") return { color: "var(--status-warning)" };
    if (tone === "success") return { color: "var(--status-success)" };
    return { color: tone === "info" ? "var(--user-ink)" : "var(--user-ink-muted)" };
}

type CloudSyncCanvasRowProps = {
    item: Partial<CloudSyncCanvasItem> & Pick<CloudSyncCanvasItem, "canvasId" | "localExists">;
    children?: ReactNode;
    isCurrent?: boolean;
    canWrite?: boolean;
    busyKey: string | null;
    activeRevisionCanvasId: string | null;
    confirmDeleteCanvasId: string | null;
    onPushCanvas: (canvasId: string) => void;
    onPullCanvas: (canvasId: string) => void;
    onToggleRevisions: (canvasId: string) => void;
    onRequestDeleteCanvas: (canvasId: string) => void;
    onCancelDeleteCanvas: () => void;
    onConfirmDeleteCanvas: (canvasId: string) => void;
};

export function CloudSyncCanvasRow({
    children,
    item,
    isCurrent = false,
    canWrite = true,
    busyKey,
    activeRevisionCanvasId,
    confirmDeleteCanvasId,
    onPushCanvas,
    onPullCanvas,
    onToggleRevisions,
    onRequestDeleteCanvas,
    onCancelDeleteCanvas,
    onConfirmDeleteCanvas,
}: CloudSyncCanvasRowProps) {
    const { canvasId, localExists, cloudExists, syncState } = item;
    const title = !item.title || item.title === "未命名画布" ? l("未命名画布", "Untitled Canvas") : item.title;
    const rowRef = useRef<HTMLDivElement>(null);
    const returnToMenu = () => requestAnimationFrame(() => rowRef.current?.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')?.focus());
    const expanded = activeRevisionCanvasId === canvasId && cloudExists;
    const deleting = busyKey === `delete:${canvasId}`;
    const confirming = confirmDeleteCanvasId === canvasId && cloudExists && canWrite;
    const cancelDelete = () => {
        onCancelDeleteCanvas();
        returnToMenu();
    };
    const toggleHistory = () => {
        onToggleRevisions(canvasId);
        if (expanded) returnToMenu();
    };
    const synced = localExists && cloudExists && syncState === "synced" && !item.lastError;
    const conflict = syncState === "diverged";
    // 会员到期后禁止把「本地较新」静默改成一键覆盖拉取，避免误丢本地修改；需从菜单确认后拉取。
    const preferPull = cloudExists && (!localExists || syncState === "behind" || (!canWrite && syncState !== "ahead"));
    const status = cloudSyncStateMeta(syncState ?? "local_only").label;
    const otherSpace = item.syncedElsewhere && syncState === "local_only";
    const timestamp = isCurrent ? item.lastSyncedAt : item.cloudUpdatedAt;
    const detail = [
        title, status, otherSpace && "已在其他空间同步", item.folderName,
        localExists && item.localRevision && `本地 v${item.localRevision}`,
        cloudExists && `云端 v${item.cloudRevision}`, timestamp && formatSyncTime(timestamp), item.lastDeviceName,
    ].filter(Boolean).join(" · ");
    const upload = () => onPushCanvas(canvasId);
    const pull = () => onPullCanvas(canvasId);
    const menu: MenuProps["items"] = [
        localExists && canWrite ? { key: "upload", icon: <CloudUpload size={15} />, label: "上传", onClick: upload } : null,
        { key: "pull", icon: <CloudDownload size={15} />, label: "拉取", onClick: pull },
        { key: "history", icon: <History size={15} />, label: expanded ? "收起历史" : "版本历史", onClick: toggleHistory },
        canWrite ? { type: "divider" } : null,
        canWrite ? { key: "remove", danger: true, icon: <Trash2 size={15} />, label: "移除云端副本", onClick: () => onRequestDeleteCanvas(canvasId) } : null,
    ];
    const working = busyKey === `push:${canvasId}` || busyKey === `pull:${canvasId}`;
    const action = preferPull ? "拉取" : "上传";
    const moreLabel = synced || conflict ? `${status}，更多操作` : "更多操作";

    return (
        <div className={isCurrent ? "sync-current" : "sync-entry"}>
            <div className="sync-row" ref={rowRef}>
                <div className="sync-info">
                    <span className="sync-title truncate" title={detail}>{title}</span>
                    {otherSpace && <span className="sync-note">已在其他空间同步</span>}
                    {conflict && <span className="sync-error">{status}</span>}
                    {item.lastError && <span className="sync-error" role="alert">{item.lastError}</span>}
                </div>
                {confirming ? (
                    <div className="sync-actions sync-confirm">
                        <Button size="sm" danger loading={deleting} disabled={!canWrite || Boolean(busyKey)}
                            onClick={() => onConfirmDeleteCanvas(canvasId)}>确认移除云端</Button>
                        <Button autoFocus size="sm" disabled={deleting} onClick={cancelDelete}>取消</Button>
                    </div>
                ) : (
                    <div className="sync-actions">
                        {expanded && cloudExists && (
                            <Button autoFocus size="sm" variant="text" aria-label="收起历史" title="收起历史" disabled={Boolean(busyKey)}
                                icon={<History size={16} />} onClick={toggleHistory} />
                        )}
                        {cloudExists && (
                            <Dropdown trigger={["click"]} placement="bottomRight" disabled={Boolean(busyKey)}
                                menu={{
                                    items: menu,
                                    // Enter 选中菜单项后焦点会移到新按钮，避免同一次按键再次点击它。
                                    onClick: ({ domEvent }) => domEvent.preventDefault(),
                                }} autoFocus>
                                <Button size="sm" variant="text" disabled={Boolean(busyKey)} aria-haspopup="menu" aria-label={`${title}，${moreLabel}`}
                                    className={synced || conflict ? "sync-status-button" : "sync-more"}
                                    title={moreLabel} loading={Boolean((synced || conflict) && working)}
                                    icon={synced ? <Check size={18} /> : conflict ? <TriangleAlert size={16} style={{ color: "var(--status-warning)" }} /> : <MoreHorizontal size={16} />} />
                            </Dropdown>
                        )}
                        {!synced && !conflict && (localExists || cloudExists) && (
                            <Button size="sm" variant="text" aria-label={`${action}「${title}」`}
                                title={!canWrite && syncState === "ahead" ? "会员已到期，本地有未上传改动；请在菜单中确认后拉取" : `${status} · ${action}`} loading={working}
                                disabled={Boolean(busyKey) || (!canWrite && !preferPull)}
                                icon={preferPull ? <CloudDownload size={17} /> : <CloudUpload size={17} />}
                                onClick={preferPull ? pull : upload} />
                        )}
                    </div>
                )}
            </div>
            {expanded && children}
        </div>
    );
}

type CloudSyncCanvasListProps = {
    projectGroups: CloudSyncProjectGroup[];
    ungrouped: CloudSyncCanvasItem[];
    currentCanvasId?: string;
    canWrite: boolean;
    busyKey: string | null;
    renderRow: (item: CloudSyncCanvasItem) => ReactNode;
    onCollapse?: (rows: CloudSyncCanvasItem[]) => void;
    onPushProject: (group: CloudSyncProjectGroup) => void;
    onPullProject: (group: CloudSyncProjectGroup) => void;
};

export function CloudSyncCanvasList({
    projectGroups,
    ungrouped,
    currentCanvasId,
    canWrite,
    busyKey,
    renderRow,
    onCollapse,
    onPushProject,
    onPullProject,
}: CloudSyncCanvasListProps) {
    if (projectGroups.length === 0 && ungrouped.length === 0) {
        return (
            <p
                className="rounded-lg border p-4 text-center text-xs"
                style={{ borderColor: "var(--user-border)", color: "var(--user-ink-muted)" }}
            >
                暂无画布可同步。
            </p>
        );
    }

    return (
        <div className="sync-directory">
            {projectGroups.length > 0 && (
                <section>
                    <h3>项目</h3>
                    {projectGroups.map(group => (
                        <SyncProject key={group.folderId} group={group} currentCanvasId={currentCanvasId}
                            busyKey={busyKey} canWrite={canWrite} renderRow={renderRow}
                            onCollapse={onCollapse} onPushProject={onPushProject} onPullProject={onPullProject} />
                    ))}
                </section>
            )}
            {ungrouped.length > 0 && (
                <section>
                    <h3>{projectGroups.length ? "未分组" : "画布"}</h3>
                    {ungrouped.map(renderRow)}
                </section>
            )}
        </div>
    );
}

function SyncProject({
    group, currentCanvasId, busyKey, canWrite, renderRow, onCollapse, onPushProject, onPullProject,
}: Omit<CloudSyncCanvasListProps, "projectGroups" | "ungrouped"> & { group: CloudSyncProjectGroup }) {
    const [expanded, setExpanded] = useState(true);
    const listId = useId();
    const rows = group.canvases.filter(item => item.canvasId !== currentCanvasId);
    const scope = (ids: string[]) => `${ids.length} 个画布${currentCanvasId && ids.includes(currentCanvasId) ? "，含当前" : ""}`;
    const uploadLabel = `批量上传项目（${scope(group.pushableCanvasIds)}）`;
    const pullLabel = `批量拉取项目（${scope(group.pullableCanvasIds)}）`;
    const name = (
        <>
            <Folder size={16} aria-hidden="true" />
            <span className="sync-title truncate" title={group.folderName}>{group.folderName}</span>
            <span className="shrink-0 text-xs tabular-nums" style={{ color: "var(--user-ink-muted)" }}>{group.canvases.length}</span>
        </>
    );

    return (
        <div className="sync-group">
            <div className="sync-row sync-folder">
                {rows.length ? (
                    <button type="button" className="sync-folder-name" aria-expanded={expanded}
                        aria-controls={listId} onClick={() => {
                            if (expanded) onCollapse?.(rows);
                            setExpanded(!expanded);
                        }}>
                        {name}
                        <ChevronRight className="sync-folder-chevron" size={14} aria-hidden="true" />
                    </button>
                ) : (
                    <div className="sync-folder-name">{name}</div>
                )}
                <div className="sync-actions">
                    {group.pushableCanvasIds.length > 0 && (
                        <Button size="sm" variant="text" icon={<CloudUpload size={17} />}
                            title={uploadLabel} aria-label={uploadLabel}
                            disabled={!canWrite || Boolean(busyKey)}
                            loading={busyKey === `push-project:${group.folderId}`}
                            onClick={() => onPushProject(group)} />
                    )}
                    {group.pullableCanvasIds.length > 0 && (
                        <Button size="sm" variant="text" icon={<CloudDownload size={17} />}
                            title={pullLabel} aria-label={pullLabel}
                            disabled={Boolean(busyKey)}
                            loading={busyKey === `pull-project:${group.folderId}`}
                            onClick={() => onPullProject(group)} />
                    )}
                </div>
            </div>
            <div id={listId} hidden={!expanded}>
                {expanded && rows.map(renderRow)}
            </div>
        </div>
    );
}
