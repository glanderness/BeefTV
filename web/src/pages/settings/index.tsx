import { ArrowLeft } from "lucide-react";
import { useEffect, useLayoutEffect, useState } from "react";
import { Navigate, useNavigate, useSearchParams } from "react-router";

import { SettingsTheme } from "@/components/account-settings/settings-theme";
import { AccountSettingsModal, SettingsWorkspaceContent } from "@/components/account-settings/account-settings-modal";
import "@/components/account-settings/account-settings.css";
import { isWebWorkspaceMode } from "@/services/workspace-mode";
import { useConfigStore, useEffectiveConfig } from "@/stores/use-config-store";
import type { SettingsModalSection } from "@/stores/use-settings-modal-store";
import { useUserStore } from "@/stores/use-user-store";
import { channelValidationError, focusInvalidChannelField, isChannelReady } from "./channel-settings-pane";
import { Button } from "@/components/ui/base/buttons";
import { useFeedback } from "@/components/ui/product/feedback";
import { useI18n } from "@/i18n";

type ConfigSectionKey = "general" | "shortcuts" | "channels" | "prompts" | "storage" | "diagnostics" | "account" | "mcp";

export function isConfigSection(value: string | null): value is ConfigSectionKey {
    return (
        value === "general" ||
        value === "shortcuts" ||
        value === "channels" ||
        value === "prompts" ||
        value === "storage" ||
        value === "diagnostics" ||
        value === "account" ||
        value === "mcp"
    );
}

function resolveModalSection(value: string | null): SettingsModalSection {
    if (value === "channels" || value === "models") return "models";
    if (value === "preferences" || value === "prompts") return "prompts";
    if (value === "general" || value === "account" || value === "shortcuts" || value === "storage" || value === "diagnostics") {
        return value;
    }
    if (value === "mcp") {
        return isWebWorkspaceMode() ? "models" : "mcp";
    }
    return isWebWorkspaceMode() ? "account" : "models";
}

function toUrlSection(section: SettingsModalSection): ConfigSectionKey {
    return section === "models" ? "channels" : section;
}

export default function SettingsPage() {
    return <SettingsTheme><SettingsPageContent /></SettingsTheme>;
}

function SettingsPageContent() {
    const { l } = useI18n();
    const { message } = useFeedback();
    const navigate = useNavigate();
    const [searchParams, setSearchParams] = useSearchParams();
    const requestedSection = searchParams.get("section");
    const customChannelsEnabled = useUserStore((state) => state.features.customChannelsEnabled);
    const [activeSection, setActiveSection] = useState<SettingsModalSection>(() => resolveModalSection(requestedSection));
    const config = useConfigStore((state) => state.config);
    const effectiveConfig = useEffectiveConfig();
    const shouldPromptContinue = searchParams.get("continue") === "1";
    const userChannels = config.channels.filter((channel) => channel.scope !== "system");

    useLayoutEffect(() => {
        document.body.classList.add("app-user-overlays");
        return () => document.body.classList.remove("app-user-overlays");
    }, []);

    useEffect(() => {
        setActiveSection(resolveModalSection(requestedSection));
    }, [requestedSection]);

    const selectSection = (section: SettingsModalSection) => {
        setActiveSection(section);
        const next = new URLSearchParams(searchParams);
        next.set("section", toUrlSection(section));
        setSearchParams(next, { replace: true });
    };

    const finishConfig = () => {
        const invalidChannel = customChannelsEnabled ? userChannels.find((channel) => channelValidationError(channel)) : undefined;
        if (invalidChannel) {
            selectSection("models");
            message.warning(`${invalidChannel.name || l("未命名渠道", "Untitled provider")}: ${channelValidationError(invalidChannel)}`);
            focusInvalidChannelField(invalidChannel);
            return;
        }
        if (!effectiveConfig.channels.some(isChannelReady)) {
            selectSection("models");
            message.error(customChannelsEnabled
                ? (shouldPromptContinue
                    ? l("请先完成至少一个渠道的 Base URL、API Key 和模型配置", "Configure Base URL, API Key, and models for at least one provider first.")
                    : l("当前没有可用渠道，请先完成连接信息和模型配置", "No active provider configured. Please complete connection and model setup."))
                : l("当前没有可用的系统模型，请联系管理员配置系统渠道", "No system models available. Contact your administrator."));
            return;
        }
        message.success(l("配置已保存，正在返回创作页面", "Settings saved. Returning to studio."));
        navigate(-1);
    };

    if (requestedSection === "assistant") {
        return <Navigate to="/skills" replace />;
    }

    const taskId = searchParams.get("taskId") || undefined;
    const projectId = searchParams.get("projectId") || undefined;

    if (isWebWorkspaceMode()) {
        return (
            <main className="settings-page app-workspace-page app-user-workspace app-section-page flex h-full min-h-0 flex-col items-center justify-center text-foreground">
                <AccountSettingsModal
                    open
                    section={activeSection}
                    onSectionChange={selectSection}
                    diagnosticsContext={taskId || projectId ? { taskId, projectId } : null}
                    onClose={() => navigate("/", { replace: true })}
                />
            </main>
        );
    }

    return (
        <main className="settings-page app-workspace-page app-user-workspace app-section-page flex h-full min-h-0 flex-col text-foreground">
            {shouldPromptContinue ? (
                <div className="settings-topbar shrink-0">
                    <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
                        <Button icon={<ArrowLeft className="size-4" />} onClick={() => navigate(-1)}>{l("返回创作", "Back to Studio")}</Button>
                        <Button variant="primary" onClick={finishConfig}>{l("保存并返回", "Save & Return")}</Button>
                    </div>
                </div>
            ) : null}
            <div className="settings-library-frame flex min-h-0 flex-1 overflow-hidden">
                <SettingsWorkspaceContent
                    active={activeSection}
                    onSelect={selectSection}
                    showShortcut={false}
                    diagnosticsContext={taskId || projectId ? { taskId, projectId } : null}
                />
            </div>
        </main>
    );
}
