import { useWorkspaceSwitchFade } from "@/hooks/use-workspace-switch-fade";
import { lazy, Suspense, useEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import { Skeleton } from "@/components/ui/base/skeleton";
import { Bug, Keyboard, Database, FileText, HardDrive, Plug, SlidersHorizontal, UserRound } from "lucide-react";

import { getDesktopAppBinding } from "@/services/desktop-runtime";
import { storagePreviewMode } from "@/pages/settings/storage-desktop-preview";
import { isWebWorkspaceMode } from "@/services/workspace-mode";
import { saveWebDefaultModelOverride } from "@/services/web-default-models";
import { Kbd } from "@/components/ui/base/kbd";
import { AppModal } from "@/components/ui/product/app-modal";
import { isEnglishLocale, useI18n, type AppLocale } from "@/i18n";
import { getSettingsShortcutLabel } from "@/lib/settings-navigation";
import DiagnosticsPanel from "@/pages/settings/diagnostics-panel";
import { ModelDefaultGrid } from "@/pages/settings/model-default-grid";
import { useConfigStore, useEffectiveConfig } from "@/stores/use-config-store";
import { useCreationPreferencesStore } from "@/stores/use-creation-preferences-store";
import {
    useSettingsModalStore,
    type SettingsDiagnosticsContext,
    type SettingsModalSection,
} from "@/stores/use-settings-modal-store";
import { SettingsTheme } from "./settings-theme";
import { AccountBalancePane } from "./account-balance-pane";
import { GeneralSettingsPane } from "./general-settings-pane";
import { ShortcutsSettingsPane } from "./shortcuts-settings-pane";
import { WebCloudStoragePane } from "./web-cloud-storage-pane";
import { WebDiagnosticsPane } from "./web-diagnostics-pane";
import "./account-settings.css";

const localPreview = import.meta.env.DEV && typeof window !== "undefined"
    ? storagePreviewMode(new URL(window.location.href)) : null;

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
            { id: "mcp", label: "MCP", icon: Plug },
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
            { id: "storage", label: "云空间", icon: HardDrive },
        ],
    },
    {
        id: "system",
        heading: "反馈与排查",
        items: [
            { id: "diagnostics", label: "反馈与诊断", icon: Bug },
        ],
    },
] as const;

export const WEB_SETTINGS_NAV_GROUPS_EN: readonly SettingsNavGroup[] = [
    {
        id: "core",
        heading: "General",
        items: [
            { id: "general", label: "General", icon: SlidersHorizontal },
            { id: "account", label: "Account & Quotas", icon: UserRound },
            { id: "shortcuts", label: "Shortcuts", icon: Keyboard },
        ],
    },
    {
        id: "creation",
        heading: "Creation & Cloud",
        items: [
            { id: "models", label: "Default Models", icon: Database },
            { id: "prompts", label: "Prompt Preferences", icon: FileText },
            { id: "storage", label: "Cloud Space", icon: HardDrive },
        ],
    },
    {
        id: "system",
        heading: "Support",
        items: [
            { id: "diagnostics", label: "Feedback & Diagnostics", icon: Bug },
        ],
    },
] as const;

export const SETTINGS_NAV_GROUPS_EN: readonly SettingsNavGroup[] = [
    {
        id: "core",
        heading: "General",
        items: [
            { id: "general", label: "General", icon: SlidersHorizontal },
            { id: "account", label: "Account & Billing", icon: UserRound },
            { id: "shortcuts", label: "Shortcuts", icon: Keyboard },
        ],
    },
    {
        id: "creation",
        heading: "Creation & Storage",
        items: [
            { id: "models", label: "Models & Providers", icon: Database },
            { id: "prompts", label: "Prompt Preferences", icon: FileText },
            { id: "storage", label: "Storage & Cache", icon: HardDrive },
        ],
    },
    {
        id: "system",
        heading: "Integrations",
        items: [
            { id: "mcp", label: "MCP", icon: Plug },
            { id: "diagnostics", label: "Diagnostics", icon: Bug },
        ],
    },
] as const;

function getSettingsNavGroups(webMode: boolean, locale: AppLocale): readonly SettingsNavGroup[] {
    if (isEnglishLocale(locale)) return webMode ? WEB_SETTINGS_NAV_GROUPS_EN : SETTINGS_NAV_GROUPS_EN;
    return webMode ? WEB_SETTINGS_NAV_GROUPS : SETTINGS_NAV_GROUPS;
}

const ALL_SETTINGS_SECTIONS = SETTINGS_NAV_GROUPS.flatMap((group) => group.items);

// Mount on first visit, then keep drafts and in-flight saves local to this dialog.
function DraftPane({ active, children }: { active: boolean; children: ReactNode }) {
    const [visited, setVisited] = useState(active);
    useEffect(() => {
        if (active) setVisited(true);
    }, [active]);
    return active || visited ? <div hidden={!active}>{children}</div> : null;
}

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
};

export function SettingsWorkspaceContent({
    active,
    onSelect,
    activeModalOpen = true,
    showShortcut = true,
    diagnosticsContext = null,
}: SettingsWorkspaceContentProps) {
    const { locale, l } = useI18n();
    const activeNavRef = useRef<HTMLButtonElement>(null);
    const contentRef = useRef<HTMLElement>(null);
    const [channelHeaderActions, setChannelHeaderActions] = useState<HTMLDivElement | null>(null);
    const webMode = isWebWorkspaceMode();
    const previewMode = !webMode && localPreview && !getDesktopAppBinding() ? localPreview : null;
    const visibleGroups = getSettingsNavGroups(webMode, locale);
    const visibleSections = visibleGroups.flatMap((group) => group.items);
    const resolvedActive: SettingsModalSection = visibleSections.some((item) => item.id === active)
        ? active
        : visibleSections[0]?.id ?? "general";
    useWorkspaceSwitchFade<HTMLElement>(resolvedActive, { ref: contentRef });
    const config = useEffectiveConfig();
    const updateConfig = useConfigStore((state) => state.updateConfig);

    useEffect(() => {
        contentRef.current?.scrollTo({ top: 0 });
        const entry = activeNavRef.current;
        const nav = entry?.closest("nav");
        if (!entry || !nav) return;
        const reveal = () => entry.scrollIntoView?.({ block: "nearest", inline: "nearest" });
        reveal();
        if (typeof ResizeObserver === "undefined") return;
        const observer = new ResizeObserver(reveal);
        observer.observe(nav);
        return () => observer.disconnect();
    }, [resolvedActive]);

    const currentSection = visibleSections.find((item) => item.id === resolvedActive) ?? ALL_SETTINGS_SECTIONS[0];
    const shortcutLabel = getSettingsShortcutLabel();
    return (
        <div className="account-settings-layout">
            <aside className="account-settings-sidebar">
                <div className="account-settings-sidebar-header">
                    <span className="account-settings-sidebar-title">{l("设置", "Settings")}</span>
                    {showShortcut ? <Kbd className="account-settings-shortcut-kbd">{shortcutLabel}</Kbd> : null}
                </div>
                <nav className="account-settings-nav" aria-label={l("设置分类", "Settings sections")}>
                    {visibleGroups.map((group) => (
                        <div key={group.id} className="account-settings-nav-group">
                            <span className="account-settings-nav-group-label">{group.heading}</span>
                            <div className="account-settings-nav-items">
                                {group.items.map(({ id, label, icon: Icon }) => (
                                    <button
                                        key={id}
                                        ref={resolvedActive === id ? activeNavRef : undefined}
                                        type="button"
                                        className="account-settings-nav-entry"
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
            </aside>

            <section
                ref={contentRef}
                className="account-settings-content"
                aria-label={currentSection.label}
                tabIndex={0}
            >
                <header className="account-settings-content-header">
                    <h2>{currentSection.label}</h2>
                    {resolvedActive === "storage" && previewMode && (
                        <small role="note" className="text-foreground/70" title="仅模拟存储设置，刷新后重置">桌面模拟 · 不写入</small>
                    )}
                    {resolvedActive === "models" && !webMode ? (
                        <div className="account-settings-header-actions" ref={setChannelHeaderActions} />
                    ) : null}
                </header>

                <div hidden={resolvedActive !== "general"}>
                    <GeneralSettingsPane active={activeModalOpen && resolvedActive === "general"} />
                </div>

                {resolvedActive === "account" ? <AccountBalancePane /> : null}

                {resolvedActive === "shortcuts" ? <ShortcutsSettingsPane /> : null}

                {resolvedActive === "models" ? (
                    <div className="account-settings-models-pane">
                        {!webMode && (
                            <Suspense fallback={<SettingsPaneFallback />}>
                                <ChannelSettingsPane embedded headerActionsTarget={channelHeaderActions} />
                            </Suspense>
                        )}
                        <div className="account-settings-subsection">
                            <h3>{webMode ? l("BeefTV 官方模型目录", "BeefTV Managed Models") : l("默认模型", "Default Models")}</h3>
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

                <DraftPane active={resolvedActive === "prompts"}>
                    <Suspense fallback={<SettingsPaneFallback />}>
                        <div className="account-settings-embedded-pane">
                            <PromptPreferencesPane />
                        </div>
                    </Suspense>
                </DraftPane>

                {resolvedActive === "storage" ? (
                    webMode ? (
                        <WebCloudStoragePane />
                    ) : (
                        <Suspense fallback={<SettingsPaneFallback />}>
                            <div className="account-settings-embedded-pane">
                                <StorageSettingsPane previewMode={previewMode} />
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

                {webMode ? (resolvedActive === "diagnostics" && <WebDiagnosticsPane />) : (
                    <DraftPane active={resolvedActive === "diagnostics"}>
                        <DiagnosticsPanel
                            embedded
                            taskId={diagnosticsContext?.taskId}
                            projectId={diagnosticsContext?.projectId}
                        />
                    </DraftPane>
                )}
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
    const { l } = useI18n();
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
        <SettingsTheme>
            <AppModal
                flush
                open={open}
                aria-label={l("设置", "Settings")}
                closable={{ "aria-label": l("关闭", "Close") }}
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
        </SettingsTheme>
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
