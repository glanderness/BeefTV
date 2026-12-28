import { ArrowRight, Sparkles, X } from "lucide-react";
import { lazy, Suspense } from "react";
import { CreativeBibleDrawer } from "@/components/project/creative-bible-drawer";
import { AppModal } from "@/components/ui/product/app-modal";
import type { InsertAssetPayload } from "@/lib/canvas/asset-insert-payload";
import { useOptionalBeefTVConnection } from "@/components/layout/beeftv-connection-provider";
import { canManageCustomChannels, formatInlinePartnerLabel, isBeefTVAuthenticated, isBizEdition } from "@/services/api/beeftv-connection";
import { useUserStore } from "@/stores/use-user-store";
import { SkillInstallModal } from "@/pages/skills/skill-install-modal";
import type { AssistantSkillSelection } from "@/services/api/agent-assistant";
import type { Skill } from "@/services/api/skills";
import type { CanvasNodeData } from "@/types/canvas";
import { LaunchpadShowcaseTheaterModalBridge, type useLaunchpadShowcase } from "../create/use-launchpad-showcase";
import { Button } from "@/components/ui/base/buttons";
import { useI18n } from "@/i18n";

const AssetPickerModal = lazy(() => import("@/components/canvas/asset-picker-modal").then(({ AssetPickerModal }) => ({ default: AssetPickerModal })));
const AssistantSkillEditor = lazy(() => import("@/pages/skills/skill-editor-drawer").then(({ SkillEditorDrawer }) => ({ default: SkillEditorDrawer })));

export function useBizUnauthenticated(): boolean {
    const connection = useOptionalBeefTVConnection()?.connection ?? null;
    return isBizEdition(connection) && !isBeefTVAuthenticated(connection);
}

export function CanvasAssistantStatusNotice({
    notice,
    variant,
    statusBusy,
    onOpenModelSettings,
    onRestartHost,
}: {
    notice: { text: string; action?: "model-settings" | "retry"; actionLabel?: string } | null;
    variant: "sidebar" | "studio";
    statusBusy: boolean;
    onOpenModelSettings: () => void;
    onRestartHost: () => void;
}) {
    const { l } = useI18n();
    const beefConnection = useOptionalBeefTVConnection();
    const customChannelsEnabled = useUserStore((state) => state.features.customChannelsEnabled);
    const allowCustomChannels = canManageCustomChannels(customChannelsEnabled, beefConnection?.connection);
    const bizMode = isBizEdition(beefConnection?.connection);
    const authenticated = isBeefTVAuthenticated(beefConnection?.connection);
    const catalogSyncing = Boolean(beefConnection?.syncing || beefConnection?.connection?.catalogSyncing);
    const onSignIn = beefConnection ? () => void beefConnection.connect() : undefined;
    const partnerName = formatInlinePartnerLabel(beefConnection?.connection);
    const partnerLoginCopy = l(
        `请先在${partnerName}中登录账号，再从软件入口进入开始创作`,
        `Sign in via ${partnerName} first, then launch from the app to start creating`,
    );
    if (!notice) return null;
    if (catalogSyncing && notice.action === "model-settings") {
        const syncingText = l("正在同步模型配置…", "Syncing model catalog…");
        if (variant === "studio") {
            return (
                <div className="studio-composer-notice" role="status">
                    <span className="studio-composer-notice-copy">
                        <span className="studio-composer-notice-dot" aria-hidden="true" />
                        <span>{syncingText}</span>
                    </span>
                </div>
            );
        }
        return (
            <div className="canvas-assistant-notice" role="status">
                <span>{syncingText}</span>
            </div>
        );
    }
    if (variant === "studio") {
        const showPartnerNotice = notice.action === "model-settings" && !authenticated && bizMode;
        const showPrimarySignIn = notice.action === "model-settings" && !authenticated && !bizMode && Boolean(onSignIn);
        return (
            <div className="studio-composer-notice" role="status">
                <span className="studio-composer-notice-copy">
                    <span className="studio-composer-notice-dot" aria-hidden="true" />
                    <span>{showPartnerNotice ? partnerLoginCopy : showPrimarySignIn ? l("登录后即可直接使用官方算力开始创作", "Sign in to start creating with official models right away") : notice.text}</span>
                </span>
                {showPartnerNotice ? null : showPrimarySignIn ? (
                    <span className="studio-composer-notice-actions">
                        <button type="button" className="studio-composer-notice-action is-primary" onClick={onSignIn}>
                            <span>{l("立即登录 BeefTV", "Sign in to BeefTV")}</span>
                            <ArrowRight size={13} aria-hidden="true" />
                        </button>
                        {allowCustomChannels ? (
                            <button type="button" className="studio-composer-notice-secondary" onClick={onOpenModelSettings}>
                                {l("或配置自定义 API", "or configure custom API")}
                            </button>
                        ) : null}
                    </span>
                ) : notice.action === "model-settings" ? (
                    <button type="button" className="studio-composer-notice-action" onClick={onOpenModelSettings}>
                        <span>{notice.actionLabel}</span>
                        <ArrowRight size={13} aria-hidden="true" />
                    </button>
                ) : notice.action === "retry" ? (
                    <button type="button" className="studio-composer-notice-action" disabled={statusBusy} onClick={onRestartHost}>
                        <span>{notice.actionLabel}</span>
                        <ArrowRight size={13} aria-hidden="true" />
                    </button>
                ) : null}
            </div>
        );
    }
    const sidebarPartnerNotice = notice.action === "model-settings" && !authenticated && bizMode;
    return (
        <div className="canvas-assistant-notice" role="status">
            <span>{sidebarPartnerNotice ? partnerLoginCopy : notice.text}</span>
            {sidebarPartnerNotice ? null : notice.action === "model-settings" ? (
                <Button size="sm" onClick={onOpenModelSettings}>{notice.actionLabel}</Button>
            ) : notice.action === "retry" ? (
                <Button size="sm" loading={statusBusy} onClick={onRestartHost}>{notice.actionLabel}</Button>
            ) : null}
        </div>
    );
}

export function CanvasAssistantErrorCard({
    error,
    canRetry,
    historyError,
    historyLoading,
    onRetry,
    onReloadHistory,
    onDismiss,
}: {
    error?: string | null;
    canRetry: boolean;
    historyError?: string | null;
    historyLoading: boolean;
    onRetry: () => void;
    onReloadHistory: () => void;
    onDismiss: () => void;
}) {
    const { l } = useI18n();
    if (!error) return null;
    return (
        <div className="canvas-assistant-card">
            <span>{error}</span>
            <div className="canvas-assistant-card-actions">
                {canRetry ? <Button size="sm" onClick={onRetry}>{l("重试", "Retry")}</Button> : null}
                {!canRetry && !historyError ? <Button size="sm" loading={historyLoading} onClick={onReloadHistory}>{l("重新读取", "Reload")}</Button> : null}
                <Button size="sm" variant="text" onClick={onDismiss}>{l("知道了", "Dismiss")}</Button>
            </div>
        </div>
    );
}

export function CanvasAssistantSkillChips({
    skills,
    isPage,
    isLaunchpad,
    onRemove,
}: {
    skills: readonly AssistantSkillSelection[];
    isPage: boolean;
    isLaunchpad: boolean;
    onRemove: (skillId: string) => void;
}) {
    const { l } = useI18n();
    if (!skills.length) return null;
    return (
        <div className="canvas-assistant-chips">
            {skills.map((skill) => (
                <span className="canvas-assistant-chip" key={skill.skillId}>
                    {!isPage && l("技能：", "Skill: ")}
                    {isPage && !isLaunchpad && <Sparkles size={12} aria-hidden="true" />}
                    <span>{skill.skillName || skill.skillId}</span>
                    {!isPage ? ` · ${skill.version || skill.versionId}` : null}
                    <button type="button" aria-label={l(`移除技能 ${skill.skillName || skill.skillId}`, `Remove skill ${skill.skillName || skill.skillId}`)} onClick={() => onRemove(skill.skillId)}>
                        <X size={12} />
                    </button>
                </span>
            ))}
        </div>
    );
}

type AssistantOverlayModalsProps = {
    pendingTemplate: boolean;
    onCancelTemplate: () => void;
    onConfirmTemplate: (mode: "replace" | "append") => void;
    assetPickerOpen: boolean;
    onCloseAssetPicker: () => void;
    onConfirmAssetReferences: (payloads: InsertAssetPayload[]) => void;
    skillCreateOpen: boolean;
    onCloseSkillCreate: () => void;
    onSavedCreatedSkill: () => void;
    skillInstallOpen: boolean;
    onCloseSkillInstall: () => void;
    onInstalledSkill: (skill: Skill) => void;
    canvasId?: string | null;
    bibleOpen: boolean;
    onCloseBible: () => void;
    nodes?: CanvasNodeData[];
    showcase: ReturnType<typeof useLaunchpadShowcase>;
};

export function CanvasAssistantOverlays({
    pendingTemplate,
    onCancelTemplate,
    onConfirmTemplate,
    assetPickerOpen,
    onCloseAssetPicker,
    onConfirmAssetReferences,
    skillCreateOpen,
    onCloseSkillCreate,
    onSavedCreatedSkill,
    skillInstallOpen,
    onCloseSkillInstall,
    onInstalledSkill,
    canvasId,
    bibleOpen,
    onCloseBible,
    nodes,
    showcase,
}: AssistantOverlayModalsProps) {
    const { l } = useI18n();
    return (
        <>
            {pendingTemplate ? (
                <AppModal
                    open={pendingTemplate}
                    variant="confirm"
                    title={l("应用创作模板", "Apply Template")}
                    width={420}
                    onCancel={onCancelTemplate}
                    footer={[
                        <Button key="cancel" variant="text" onClick={onCancelTemplate}>{l("取消", "Cancel")}</Button>,
                        <Button key="replace" onClick={() => onConfirmTemplate("replace")}>{l("替换草稿", "Replace Draft")}</Button>,
                        <Button key="append" variant="primary" onClick={() => onConfirmTemplate("append")}>{l("保留原文并追加", "Keep & Append")}</Button>,
                    ]}
                >
                    {l("输入框已有内容。请选择追加模板，或替换当前草稿。", "Your draft already has text. Append the template or replace your current draft?")}
                </AppModal>
            ) : null}
            {assetPickerOpen ? <Suspense fallback={null}>
                <AssetPickerModal open purpose="reference" onClose={onCloseAssetPicker} onInsert={onConfirmAssetReferences} />
            </Suspense> : null}
            {skillCreateOpen ? <Suspense fallback={null}>
                <AssistantSkillEditor open skill={null} onClose={onCloseSkillCreate} onSaved={onSavedCreatedSkill} />
            </Suspense> : null}
            <SkillInstallModal open={skillInstallOpen} onClose={onCloseSkillInstall} onInstalled={onInstalledSkill} />
            {canvasId ? <CreativeBibleDrawer open={bibleOpen} onClose={onCloseBible} canvasId={canvasId} nodes={nodes} /> : null}
            <LaunchpadShowcaseTheaterModalBridge showcase={showcase} />
        </>
    );
}
