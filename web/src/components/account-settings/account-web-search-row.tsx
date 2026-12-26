import { Select } from "@/components/ui/base/select";
import { ChevronDown } from "lucide-react";
import { useEffect, useState } from "react";

import { useWebSearchSetting } from "@/hooks/use-web-search-setting";
import {
    defaultWebSearchBaseUrl,
    WEB_SEARCH_MODE_OPTIONS,
    WEB_SEARCH_PROVIDER_OPTIONS,
    webSearchStatusDescription,
    type WebSearchMode,
    type WebSearchProvider,
} from "@/services/api/web-search";
import { SegmentedControl } from "@/components/ui/base/segmented-control";
import { Button } from "@/components/ui/base/buttons";
import { Input, PasswordInput } from "@/components/ui/base/input";
import { useFeedback } from "@/components/ui/product/feedback";

export function AccountWebSearchRow({ enabled }: { enabled: boolean }) {
    const { message } = useFeedback();
    const { config, loading, saving, testing, error, refresh, save, test } = useWebSearchSetting(enabled);

    const [draftMode, setDraftMode] = useState<WebSearchMode | null>(null);
    const [provider, setProvider] = useState<WebSearchProvider>("deepseek");
    const [baseUrl, setBaseUrl] = useState("");
    const [apiKey, setApiKey] = useState("");
    const [testNote, setTestNote] = useState("");
    const [autoExpanded, setAutoExpanded] = useState(false);

    useEffect(() => {
        if (!config) return;
        setDraftMode(null);
        setProvider(config.provider);
        setBaseUrl(config.baseUrl);
        setApiKey("");
    }, [config]);

    useEffect(() => {
        setAutoExpanded(false);
        setTestNote("");
    }, [enabled, config?.mode]);

    const effectiveMode: WebSearchMode = draftMode ?? config?.mode ?? "auto";

    const handleModeChange = async (nextMode: WebSearchMode) => {
        if (!config || effectiveMode === nextMode || saving) return;
        setTestNote("");
        if (nextMode === "custom" && provider === "custom" && !baseUrl.trim()) {
            setDraftMode("custom");
            return;
        }
        setDraftMode(null);
        const saved = await save({ mode: nextMode });
        if (saved) {
            message.success(
                nextMode === "off"
                    ? "已关闭联网搜索"
                    : nextMode === "custom"
                      ? "已切换为自定义联网搜索"
                      : "已切换为自动联网搜索"
            );
        }
    };

    const handleSaveCustom = async () => {
        if (saving) return;
        setTestNote("");
        const saved = await save({
            mode: effectiveMode,
            provider,
            baseUrl: baseUrl.trim(),
            ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        });
        if (saved) {
            setDraftMode(null);
            setApiKey("");
            message.success("联网搜索配置已保存，立即生效");
        }
    };

    const handleClearKey = async () => {
        if (saving) return;
        setTestNote("");
        const saved = await save({ clearApiKey: true });
        if (saved) {
            setApiKey("");
            message.success("已清除联网搜索 API Key");
        }
    };

    const handleTest = async (preferCustom: boolean) => {
        if (testing) return;
        setTestNote("");
        const result = await test(
            preferCustom
                ? {
                      mode: "custom",
                      provider,
                      baseUrl: baseUrl.trim(),
                      ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
                  }
                : { mode: "auto" }
        );
        if (result?.ok) {
            const providerLabel =
                WEB_SEARCH_PROVIDER_OPTIONS.find((item) => item.value === result.provider)?.label ?? result.provider;
            const sourceLabel = result.source === "managed" ? "BeefTV 官方算力" : providerLabel;
            const summary = `连通正常（${sourceLabel}，返回 ${result.resultCount} 条结果，耗时 ${result.latencyMs}ms）`;
            setTestNote(summary);
        }
    };

    const defaultPlaceholder = defaultWebSearchBaseUrl(provider);
    const providerSwitched = Boolean(config && provider !== config.provider);
    const automatic = effectiveMode === "auto";
    const showForm = effectiveMode === "custom" || (automatic && autoExpanded);
    const busy = saving || testing || loading;
    const toggleLabel = config?.effectiveSource === "unconfigured" ? "去配置" : "配置";

    return (
        <div className="account-web-search-block">
            <div className="account-setting-row">
                <div>
                    <div className="account-web-search-heading">
                        <h3 aria-description={webSearchStatusDescription(config, loading, Boolean(error))}>联网搜索</h3>
                        {config && automatic ? (
                            <Button
                                variant="text"
                                className="account-web-search-toggle"
                                aria-expanded={autoExpanded}
                                onClick={() => setAutoExpanded((expanded) => !expanded)}
                            >
                                {autoExpanded ? "收起" : toggleLabel}
                                <ChevronDown size={14} aria-hidden />
                            </Button>
                        ) : null}
                    </div>
                    {error ? <p role="alert" className="account-setting-error">{error}</p> : null}
                    {testing || testNote ? <p role="status">{testing ? "正在测试…" : testNote}</p> : null}
                </div>
                {!config && error ? (
                    <Button loading={loading} onClick={() => void refresh()}>重试</Button>
                ) : (
                    <SegmentedControl
                        className="account-proxy-control"
                        aria-label="联网搜索模式"
                        value={effectiveMode}
                        disabled={busy || !config}
                        options={WEB_SEARCH_MODE_OPTIONS}
                        onChange={(value) => void handleModeChange(value as WebSearchMode)}
                    />
                )}
            </div>
            {config && showForm ? (
                <div className="account-web-search-panel">
                    <div className="account-web-search-grid">
                        <label className="account-web-search-field">
                            <span>搜索服务</span>
                            <Select
                                aria-label="搜索服务"
                                disabled={busy}
                                value={provider}
                                options={WEB_SEARCH_PROVIDER_OPTIONS.map(({ label, value }) => ({ label, value }))}
                                onChange={(val) => {
                                    setProvider(val);
                                    setBaseUrl("");
                                    setApiKey("");
                                    setTestNote("");
                                }}
                            />
                        </label>
                        <label className="account-web-search-field">
                            <span>接口地址</span>
                            <Input
                                disabled={busy}
                                value={baseUrl}
                                placeholder={defaultPlaceholder ? `默认 ${defaultPlaceholder}` : "例如 https://search.example.com/v1"}
                                onChange={(e) => setBaseUrl(e.target.value)}
                            />
                        </label>
                        <label className="account-web-search-field">
                            <span>API Key</span>
                            <PasswordInput
                                disabled={busy}
                                value={apiKey}
                                autoComplete="off"
                                placeholder={
                                    config.hasApiKey && !providerSwitched
                                        ? "密钥已保存，留空不变"
                                        : "输入密钥，加密保存"
                                }
                                onChange={(e) => setApiKey(e.target.value)}
                            />
                        </label>
                    </div>
                    <div className="account-web-search-actions">
                        {config.hasApiKey ? (
                            <Button variant="text" disabled={busy} onClick={() => void handleClearKey()}>
                                清除密钥
                            </Button>
                        ) : null}
                        {automatic && config.managedReady ? (
                            <Button variant="text" disabled={busy} onClick={() => void handleTest(false)}>
                                测试自动搜索
                            </Button>
                        ) : null}
                        <Button disabled={busy} onClick={() => void handleTest(true)}>
                            {automatic && config.managedReady ? "测试备用接口" : "测试搜索"}
                        </Button>
                        <Button variant="primary" loading={saving} disabled={testing || loading} onClick={() => void handleSaveCustom()}>
                            保存
                        </Button>
                    </div>
                </div>
            ) : null}
        </div>
    );
}
