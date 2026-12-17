import { http } from "./request";

export type WebSearchMode = "auto" | "custom" | "off";
export type WebSearchProvider = "deepseek" | "tavily" | "exa" | "custom";
export type WebSearchEffectiveSource = "managed" | "custom" | "disabled" | "unconfigured";

export type WebSearchConfig = {
    mode: WebSearchMode;
    provider: WebSearchProvider;
    baseUrl: string;
    hasApiKey: boolean;
    defaultBaseUrl: string;
    managedReady: boolean;
    effectiveSource: WebSearchEffectiveSource;
};

export type UpdateWebSearchConfigInput = {
    mode?: WebSearchMode;
    provider?: WebSearchProvider;
    baseUrl?: string;
    apiKey?: string;
    clearApiKey?: boolean;
};

export type TestWebSearchInput = UpdateWebSearchConfigInput & {
    query?: string;
};

export type TestWebSearchResult = {
    ok: boolean;
    source: string;
    provider: WebSearchProvider;
    latencyMs: number;
    resultCount: number;
    sample?: Array<{ title: string; url: string; snippet?: string }>;
};

export const WEB_SEARCH_MODE_OPTIONS: Array<{ label: string; value: WebSearchMode }> = [
    { label: "自动", value: "auto" },
    { label: "自定义", value: "custom" },
    { label: "关闭", value: "off" },
];

export const WEB_SEARCH_PROVIDER_OPTIONS: Array<{ label: string; value: WebSearchProvider; defaultUrl: string }> = [
    { label: "DeepSeek 官方搜索", value: "deepseek", defaultUrl: "https://api.deepseek.com/v1" },
    { label: "Tavily", value: "tavily", defaultUrl: "https://api.tavily.com" },
    { label: "Exa", value: "exa", defaultUrl: "https://api.exa.ai" },
    { label: "自定义兼容接口", value: "custom", defaultUrl: "" },
];

export function defaultWebSearchBaseUrl(provider: WebSearchProvider): string {
    return WEB_SEARCH_PROVIDER_OPTIONS.find((item) => item.value === provider)?.defaultUrl ?? "";
}

function normalizeWebSearchConfig(raw: unknown): WebSearchConfig {
    if (!raw || typeof raw !== "object") {
        throw new Error("联网搜索配置格式无效");
    }
    const r = raw as Record<string, unknown>;
    const mode: WebSearchMode = r.mode === "custom" || r.mode === "off" ? r.mode : "auto";
    const provider: WebSearchProvider =
        r.provider === "tavily" || r.provider === "exa" || r.provider === "custom" ? r.provider : "deepseek";
    const effectiveSource: WebSearchEffectiveSource =
        r.effectiveSource === "managed" ||
        r.effectiveSource === "custom" ||
        r.effectiveSource === "disabled" ||
        r.effectiveSource === "unconfigured"
            ? r.effectiveSource
            : "unconfigured";
    return {
        mode,
        provider,
        baseUrl: typeof r.baseUrl === "string" ? r.baseUrl : "",
        hasApiKey: Boolean(r.hasApiKey),
        defaultBaseUrl: typeof r.defaultBaseUrl === "string" ? r.defaultBaseUrl : defaultWebSearchBaseUrl(provider),
        managedReady: Boolean(r.managedReady),
        effectiveSource,
    };
}

export async function getWebSearchConfig(signal?: AbortSignal): Promise<WebSearchConfig> {
    const raw = await http.get<WebSearchConfig>("/workspace/web-search-config", { signal });
    return normalizeWebSearchConfig(raw);
}

export async function updateWebSearchConfig(input: UpdateWebSearchConfigInput): Promise<WebSearchConfig> {
    const raw = await http.put<WebSearchConfig>("/workspace/web-search-config", input);
    return normalizeWebSearchConfig(raw);
}

export async function testWebSearchConfig(input: TestWebSearchInput = {}): Promise<TestWebSearchResult> {
    return http.post<TestWebSearchResult>("/workspace/web-search-config/test", input);
}

export function webSearchStatusDescription(config: WebSearchConfig | null, loading: boolean, failed: boolean): string {
    if (!config) {
        if (failed) return "暂时无法读取搜索设置";
        return loading ? "正在读取搜索设置…" : "设置助手的搜索来源";
    }
    if (config.mode === "off") return "搜索已关闭，仍可读取公开链接";
    if (config.effectiveSource === "managed") return "优先使用 BeefTV 官方算力";
    if (config.effectiveSource === "custom") {
        const providerLabel = WEB_SEARCH_PROVIDER_OPTIONS.find((item) => item.value === config.provider)?.label ?? config.provider;
        return `正在使用${providerLabel}`;
    }
    return "尚未配置搜索，仍可读取公开链接";
}
