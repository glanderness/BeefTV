import { lazy, Suspense, useEffect, useRef, useState, type ComponentType } from "react";
import { Button, Skeleton } from "antd";
import { Bug, Code2, Database, FileText, HardDrive, Keyboard, Plug, SlidersHorizontal, UserRound } from "lucide-react";

import { useBeefTVConnection } from "@/components/layout/beeftv-connection-provider";
import { isWebWorkspaceMode } from "@/services/workspace-mode";
import { saveWebDefaultModelOverride } from "@/services/web-default-models";
import { Kbd } from "@/components/ui/base/kbd";
import { Switch } from "@/components/ui/base/switch";
import { AppModal } from "@/components/ui/product/app-modal";
import { getSettingsShortcutLabel } from "@/lib/settings-navigation";
import DiagnosticsPanel from "@/pages/settings/diagnostics-panel";
import { ModelDefaultGrid } from "@/pages/settings/model-default-grid";
import { useConfigStore, useEffectiveConfig } from "@/stores/use-config-store";
import { useCreatorModeStore } from "@/stores/use-creator-mode-store";
import { useCreationPreferencesStore } from "@/stores/use-creation-preferences-store";
import {
    useSettingsModalStore,
    type SettingsDiagnosticsContext,
    type SettingsModalSection,
} from "@/stores/use-settings-modal-store";
import { AccountBalancePane } from "./account-balance-pane";
import { GeneralSettingsPane } from "./general-settings-pane";
import { ShortcutsSettingsPane } from "./shortcuts-settings-pane";
import { WebCloudStoragePane } from "./web-cloud-storage-pane";
import { WebDiagnosticsPane } from "./web-diagnostics-pane";
import "./account-settings.css";

const ChannelSettingsPane = lazy(() => import("@/pages/settings/channel-settings-pane").then((module) => ({ default: module.ChannelSettingsPane })));
const PromptPreferencesPane = lazy(() => import("@/pages/settings/prompt-preferences-pane").then((module) => ({ default: module.PromptPreferencesPane })));
const StorageSettingsPane = lazy(() => import("@/pages/settings/storage-settings-pane").then((module) => ({ default: module.StorageSettingsPane })));
const AgentsIntegrationPane = lazy(() => import("@/pages/agents").then((module) => ({ default: module.AgentsIntegrationPane })));

type SettingsNavItem = {
    id: SettingsModalSection;
    label: string;
    icon: ComponentType<{ size?: number; strokeWidth?: number; "aria-hidden"?: boolean | "true" | "false" }>;
};

type SettingsNavGroup = {
    id: string;
    heading: string;
    items: readonly SettingsNavItem[];
};

export const SETTINGS_NAV_GROUPS: readonly SettingsNavGroup[] = [
    {
        id: "core",
        heading: "基础",
        items: [
            { id: "general", label: "通用设置", icon: SlidersHorizontal },
            { id: "account", label: "账号与余额", icon: UserRound },
            { id: "shortcuts", label: "快捷键", icon: Keyboard },
        ],
    },
    {
        id: "creation",
        heading: "创作与存储",
        items: [
            { id: "models", label: "模型与渠道", icon: Database },
            { id: "prompts", label: "提示词偏好", icon: FileText },
            { id: "storage", label: "存储与缓存", icon: HardDrive },
        ],
    },
    {
        id: "system",
        heading: "集成与排查",
        items: [
            { id: "mcp", label: "外部工具 (MCP)", icon: Plug },
            { id: "diagnostics", label: "问题诊断", icon: Bug },
        ],
    },
] as const;

export const WEB_SETTINGS_NAV_GROUPS: readonly SettingsNavGroup[] = [
    {
        id: "core",
        heading: "基础",
        items: [
            { id: "general", label: "通用设置", icon: SlidersHorizontal },
            { id: "account", label: "账号与额度", icon: UserRound },
            { id: "shortcuts", label: "快捷键", icon: Keyboard },
        ],
    },
    {
        id: "creation",
        heading: "创作与云空间",
        items: [
            { id: "models", label: "默认模型", icon: Database },
            { id: "prompts", label: "提示词偏好", icon: FileText },
            { id: "storage", label: "云空间与缓存", icon: HardDrive },
        ],
    },
    {
        id: "system",
        heading: "排查",
        items: [
            { id: "diagnostics", label: "环境与诊断", icon: Bug },
        ],
    },
] as const;

const ALL_SETTINGS_SECTIONS = SETTINGS_NAV_GROUPS.flatMap((group) => group.items);
const DEVELOPER_ONLY_SECTIONS = new Set<SettingsModalSection>(["models", "mcp", "diagnostics"]);

function SettingsPaneFallback() {
    return (
        <div className="account-settings-loading">
            <Skeleton active paragraph={{ rows: 4 }} />
        </div>
    );
}

export type AccountSettingsModalProps = {
    open: boolean;
    onClose: () => void;
    initialSection?: SettingsModalSection;
    section?: SettingsModalSection;
    onSectionChange?: (section: SettingsModalSection) => void;
    diagnosticsContext?: SettingsDiagnosticsContext | null;
};

export type SettingsWorkspaceContentProps = {
    active: SettingsModalSection;
    onSelect: (section: SettingsModalSection) => void;
    activeModalOpen?: boolean;
    showShortcut?: boolean;
    diagnosticsContext?: SettingsDiagnosticsContext | null;
    onOpenDiagnostics?: () => void;
};

export function SettingsWorkspaceContent({
    active,
    onSelect,
    activeModalOpen = true,
    showShortcut = true,
    diagnosticsContext = null,
    onOpenDiagnostics,
}: SettingsWorkspaceContentProps) {
    const contentRef = useRef<HTMLElement>(null);
    const webMode = isWebWorkspaceMode();
    const visibleGroups = webMode ? WEB_SETTINGS_NAV_GROUPS : SETTINGS_NAV_GROUPS;
    const visibleSections = visibleGroups.flatMap((group) => group.items);
    const resolvedActive: SettingsModalSection = visibleSections.some((item) => item.id === active)
        ? active
        : visibleSections[0]?.id ?? "general";
    const config = useEffectiveConfig();
    const updateConfig = useConfigStore((state) => state.updateConfig);
    const { connection, syncing, catalogSyncFailed, retryCatalog, busy } = useBeefTVConnection();

    useEffect(() => {
        contentRef.current?.scrollTo({ top: 0 });
    }, [resolvedActive]);

    const currentSection = visibleSections.find((item) => item.id === resolvedActive) ?? ALL_SETTINGS_SECTIONS[0];
    const shortcutLabel = getSettingsShortcutLabel();
    const developerMode = useCreatorModeStore((state) => state.developerMode);
    const setDeveloperMode = useCreatorModeStore((state) => state.setDeveloperMode);
    const visibleNavGroups = webMode
        ? visibleGroups
        : visibleGroups
            .map((group) => ({
                ...group,
                items: group.items.filter(
                    (item) => developerMode || !DEVELOPER_ONLY_SECTIONS.has(item.id) || active === item.id,
                ),
            }))
            .filter((group) => group.items.length > 0);

    return (
        <div className="account-settings-layout">
            <aside className="account-settings-sidebar">
                <div className="account-settings-sidebar-header">
                    <span className="account-settings-sidebar-title">设置</span>
                    {showShortcut ? <Kbd className="account-settings-shortcut-kbd">{shortcutLabel}</Kbd> : null}
                </div>
                <nav className="account-settings-nav" aria-label="设置分类">
                    {visibleNavGroups.map((group) => (
                        <div key={group.id} className="account-settings-nav-group">
                            <span className="account-settings-nav-group-label">{group.heading}</span>
                            <div className="account-settings-nav-items">
                                {group.items.map(({ id, label, icon: Icon }) => (
                                    <button
                                        key={id}
                                        type="button"
                                        aria-current={resolvedActive === id ? "page" : undefined}
                                        onClick={() => onSelect(id)}
                                    >
                                        <Icon size={16} strokeWidth={1.8} aria-hidden="true" />
                                        <span>{label}</span>
                                    </button>
                                ))}
                            </div>
                        </div>
                    ))}
                </nav>
                {!webMode ? (
                    <div className="mt-auto border-t border-foreground/10 pt-3">
                        <label className="flex cursor-pointer items-center justify-between gap-2 rounded-[var(--r-md)] px-2.5 py-2 text-xs text-[var(--user-ink-muted)] hover:bg-foreground/5 hover:text-foreground">
                            <span className="flex min-w-0 items-center gap-2">
                                <Code2 size={15} strokeWidth={1.8} aria-hidden="true" />
                                <span className="truncate">开发者与高级配置</span>
                            </span>
                            <Switch
                                size="sm"
                                checked={developerMode}
                                aria-label="开发者与高级配置"
                                onChange={(checked) => {
                                    setDeveloperMode(checked);
                                    if (!checked && DEVELOPER_ONLY_SECTIONS.has(active)) {
                                        onSelect("general");
                                    }
                                }}
                            />
                        </label>
                    </div>
                ) : null}
            </aside>

            <section
                ref={contentRef}
                className="account-settings-content"
                aria-label={currentSection.label}
                tabIndex={0}
            >
                <header className="account-settings-content-header">
                    <h2>{currentSection.label}</h2>
                </header>

                <div hidden={resolvedActive !== "general"}>
                    <GeneralSettingsPane active={activeModalOpen && resolvedActive === "general"} />
                </div>

                {resolvedActive === "account" ? <AccountBalancePane /> : null}

                {resolvedActive === "shortcuts" ? <ShortcutsSettingsPane /> : null}

                {resolvedActive === "models" ? (
                    <div className="account-settings-models-pane">
                        {webMode ? (
                            <div className="account-setting-row account-model-connection">
                                <div>
                                    <h3>BeefTV 官方模型目录</h3>
                                    <p role="status">已接入云端模型目录，跟随版本自动同步可用生图、视频与创作助手模型</p>
                                </div>
                            </div>
                        ) : (
                            <>
                                {syncing || catalogSyncFailed || connection?.state === "connected" ? (
                                    <div className="account-setting-row account-model-connection">
                                        <div>
                                            <h3>BeefTV 官方渠道</h3>
                                            <p role="status">
                                                {syncing
                                                    ? "正在同步模型…"
                                                    : catalogSyncFailed
                                                        ? "模型同步失败"
                                                        : "已连接，模型已同步到本地"}
                                            </p>
                                        </div>
                                        {catalogSyncFailed ? (
                                            <Button loading={busy} onClick={() => void retryCatalog()}>重试同步</Button>
                                        ) : null}
                                    </div>
                                ) : null}
                                <Suspense fallback={<SettingsPaneFallback />}>
                                    <ChannelSettingsPane embedded onOpenDiagnostics={onOpenDiagnostics ?? (() => onSelect("diagnostics"))} />
                                </Suspense>
                            </>
                        )}
                        <div className="account-settings-subsection">
                            <h3>默认模型</h3>
                            <ModelDefaultGrid
                                config={config}
                                onChange={(key, value) => {
                                    updateConfig(key, value);
                                    if (webMode) {
                                        saveWebDefaultModelOverride(key, value);
                                    }
                                    if (key === "imageModel") {
                                        useCreationPreferencesStore.getState().clearRememberedModel("image");
                                    } else if (key === "videoModel") {
                                        useCreationPreferencesStore.getState().clearRememberedModel("video");
                                    }
                                }}
                            />
                        </div>
                    </div>
                ) : null}

                {resolvedActive === "prompts" ? (
                    <Suspense fallback={<SettingsPaneFallback />}>
                        <div className="account-settings-embedded-pane">
                            <PromptPreferencesPane />
                        </div>
                    </Suspense>
                ) : null}

                {resolvedActive === "storage" ? (
                    webMode ? (
                        <WebCloudStoragePane />
                    ) : (
                        <Suspense fallback={<SettingsPaneFallback />}>
                            <div className="account-settings-embedded-pane">
                                <StorageSettingsPane />
                            </div>
                        </Suspense>
                    )
                ) : null}

                {!webMode && resolvedActive === "mcp" ? (
                    <Suspense fallback={<SettingsPaneFallback />}>
                        <div className="agents-page account-settings-embedded-pane account-settings-embedded-agents">
                            <AgentsIntegrationPane embedded />
                        </div>
                    </Suspense>
                ) : null}

                {resolvedActive === "diagnostics" ? (
                    webMode ? (
                        <WebDiagnosticsPane />
                    ) : (
                        <DiagnosticsPanel
                            embedded
                            taskId={diagnosticsContext?.taskId}
                            projectId={diagnosticsContext?.projectId}
                        />
                    )
                ) : null}
            </section>
        </div>
    );
}

export function AccountSettingsModal({
    open,
    onClose,
    initialSection = "general",
    section,
    onSectionChange,
    diagnosticsContext = null,
}: AccountSettingsModalProps) {
    const [uncontrolledActive, setUncontrolledActive] = useState<SettingsModalSection>(initialSection);
    const active = section ?? uncontrolledActive;
    const setActive = (next: SettingsModalSection) => {
        if (onSectionChange) onSectionChange(next);
        else setUncontrolledActive(next);
    };
    const prevOpenRef = useRef(false);

    useEffect(() => {
        if (open && !prevOpenRef.current && !section) {
            setUncontrolledActive(initialSection);
        }
        prevOpenRef.current = open;
    }, [open, initialSection, section]);

    return (
        <AppModal
            flush
            open={open}
            aria-label="设置"
            width="min(1040px, calc(100vw - 32px))"
            className="account-settings-modal"
            footer={null}
            onCancel={onClose}
        >
            <SettingsWorkspaceContent
                active={active}
                onSelect={setActive}
                activeModalOpen={open}
                diagnosticsContext={diagnosticsContext}
            />
        </AppModal>
    );
}

export function WorkspaceSettingsModalHost() {
    const open = useSettingsModalStore((state) => state.open);
    const section = useSettingsModalStore((state) => state.section);
    const diagnosticsContext = useSettingsModalStore((state) => state.diagnosticsContext);
    const setSection = useSettingsModalStore((state) => state.setSection);
    const closeSettings = useSettingsModalStore((state) => state.closeSettings);
    const setHostMounted = useSettingsModalStore((state) => state.setHostMounted);

    useEffect(() => {
        setHostMounted(true);
        return () => setHostMounted(false);
    }, [setHostMounted]);

    return (
        <AccountSettingsModal
            open={open}
            section={section}
            onSectionChange={setSection}
            diagnosticsContext={diagnosticsContext}
            onClose={closeSettings}
        />
    );
}
