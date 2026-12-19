import { useWorkspaceSwitchFade } from "@/hooks/use-workspace-switch-fade";
import { BookOpen, ChevronDown, Info, ShieldCheck } from "lucide-react";
import { useState, type ReactNode } from "react";

import { SegmentedControl } from "@/components/ui/base/segmented-control";
import { AppModal } from "@/components/ui/product/app-modal";
import type { RegisteredPlugin } from "@/lib/plugins/plugin-types";
import { retiredPluginNotice } from "@/lib/plugins/retired-plugin-notices";
import type { PluginManagement } from "@/services/api/plugins";

import pluginDevelopmentPage from "../../../../docs/content/docs/plugins/plugin-development.mdx?raw";
import pluginReferencePage from "../../../../docs/content/docs/plugins/plugin-reference.mdx?raw";
import { getPluginDocumentation, PLUGIN_PERMISSION_LABELS, PLUGIN_ORIGIN_LABELS, pluginOrigin } from "./plugin-documentation";
import { PluginArt } from "../extensions/plugin-cards";
import { PluginMarkdown } from "./plugin-markdown";
import "./plugins.css";

const stripFrontmatter = (source: string) => source.replace(/^---[\s\S]*?---\s*/, "");
const pluginDevelopmentGuideMarkdown = stripFrontmatter(pluginDevelopmentPage);
const pluginReferenceGuideMarkdown = stripFrontmatter(pluginReferencePage);

const PLUGIN_DOCS_GITHUB_BASE = "https://github.com/glanderness/BeefTV/blob/main/docs/content/docs/plugins/";

type PluginDevelopmentGuideModalProps = {
    open: boolean;
    onClose: () => void;
};

export function PluginDevelopmentGuideModal({ open, onClose }: PluginDevelopmentGuideModalProps) {
    const [tab, setTab] = useState<"guide" | "reference">("guide");
    const switchRef = useWorkspaceSwitchFade<HTMLElement>(tab);
    const handleNavigateRelativeDoc = (href: string) => {
        const cleanPath = href.split("#")[0];
        if (cleanPath === "./plugin-reference.mdx" || cleanPath === "plugin-reference.mdx") {
            setTab("reference");
            return true;
        }
        if (cleanPath === "./plugin-development.mdx" || cleanPath === "plugin-development.mdx") {
            setTab("guide");
            return true;
        }
        return false;
    };

    return (
        <AppModal
            flush
            scrollBody
            className="plugin-details-modal"
            wrapClassName="plugin-details-wrap"
            width="min(860px, calc(100vw - 32px))"
            title="插件开发指南"
            open={open}
            centered
            footer={null}
            destroyOnHidden
            onCancel={onClose}
        >
            <article ref={switchRef} className="plugin-details-content" tabIndex={0} aria-label="插件开发文档">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <SegmentedControl
                        size="sm"
                        value={tab}
                        onChange={(value) => setTab(value as "guide" | "reference")}
                        options={[
                            { value: "guide", label: "五分钟上手" },
                            { value: "reference", label: "接口与挂点参考" },
                        ]}
                    />
                    <span className="text-xs text-[var(--user-ink-muted)]">
                        命令行脚手架：<code>beeftv plugin init &lt;name&gt;</code>
                    </span>
                </div>
                <PluginMarkdown
                    className="plugin-details-document"
                    relativeDocBaseUrl={PLUGIN_DOCS_GITHUB_BASE}
                    onNavigateRelativeDoc={handleNavigateRelativeDoc}
                    source={tab === "guide" ? pluginDevelopmentGuideMarkdown : pluginReferenceGuideMarkdown}
                />
            </article>
        </AppModal>
    );
}

type PluginDetailsModalProps = {
    plugin?: RegisteredPlugin;
    management?: PluginManagement;
    restoreFocus: boolean;
    actions: ReactNode;
    onClose: () => void;
};

function overview(plugin: RegisteredPlugin) {
    const { id, description } = plugin.manifest;
    if (pluginOrigin(plugin) === "official") {
        if (id === "beeftv-plugin-infistar") return "在设置中填入无限星河的 API Key，即可同步文本、图像和视频模型。";
        if (id === "beeftv-plugin-ysdui") return "在设置中填入云枢壹算的 API Key，即可同步文本、图像和视频模型。";
        if (id === "beeftv-plugin-market") return "浏览官方推荐，搜索并安装社区插件，在「我的」中管理已安装的插件。";
    }
    return description;
}

export function PluginDetailsModal({ plugin, management, restoreFocus, actions, onClose }: PluginDetailsModalProps) {
    const manifest = plugin?.manifest;
    const description = plugin && overview(plugin);
    const retiredNotice = retiredPluginNotice(manifest?.id);
    const contributions = manifest?.contributes;
    const capabilities = [
        contributions?.providers?.length ? "模型渠道" : "",
        contributions?.canvasNodes?.length ? "画布节点" : "",
        contributions?.workflows?.length ? "工作流" : "",
    ].filter(Boolean);
    return (
        <AppModal
            variant="form"
            scrollBody
            className="plugin-profile"
            width="min(560px, calc(100vw - 32px))"
            title={plugin && manifest && (
                <div className="plugin-profile-heading">
                    <PluginArt id={manifest.id} />
                    <div>
                        <strong>{manifest.name}</strong>
                        <div>{PLUGIN_ORIGIN_LABELS[pluginOrigin(plugin)]}插件 · 版本 {manifest.version}</div>
                    </div>
                </div>
            )}
            open={Boolean(plugin)}
            centered
            footer={actions}
            destroyOnHidden
            focusable={{ focusTriggerAfterClose: restoreFocus }}
            onCancel={onClose}
        >
            {manifest ? (
                <article key={manifest.id} aria-label="插件详情内容">
                    {description && <p className="plugin-profile-description">{description}</p>}
                    {retiredNotice ? (
                        <p className="plugin-profile-retired" role="note">
                            <strong>{retiredNotice.label}</strong>：{retiredNotice.guidance}
                        </p>
                    ) : null}
                    <div className="plugin-details-sections">
                        <details>
                            <summary><BookOpen size={16} aria-hidden="true" />使用说明<ChevronDown size={15} aria-hidden="true" /></summary>
                            <PluginMarkdown className="plugin-details-document" source={getPluginDocumentation(manifest)} />
                        </details>
                        <details>
                            <summary><ShieldCheck size={16} aria-hidden="true" />权限与能力<ChevronDown size={15} aria-hidden="true" /></summary>
                            <ul className="plugin-details-permissions">
                                {manifest.permissions.length ? manifest.permissions.map(permission => (
                                    <li key={permission}>{PLUGIN_PERMISSION_LABELS[permission] || permission}</li>
                                )) : <li>未声明额外权限</li>}
                            </ul>
                        </details>
                        <details>
                            <summary><Info size={16} aria-hidden="true" />高级信息<ChevronDown size={15} aria-hidden="true" /></summary>
                            <dl>
                                {manifest.author && <div><dt>作者</dt><dd>{manifest.author}</dd></div>}
                                <div><dt>插件 ID</dt><dd>{manifest.id}</dd></div>
                                <div><dt>功能类型</dt><dd>{capabilities.join("、") || "应用扩展"}</dd></div>
                                {management ? <div><dt>启停范围</dt><dd>{management.activationScope === "user" ? "当前用户" : "整个工作区"}</dd></div> : null}
                                <div><dt>信任依据</dt><dd>{manifest.trusted
                                    ? "运行时授予内置信任，依据随应用发布的来源配置。"
                                    : "由用户自行确认安装来源与所需权限。"}</dd></div>
                            </dl>
                        </details>
                    </div>
                </article>
            ) : null}
        </AppModal>
    );
}
