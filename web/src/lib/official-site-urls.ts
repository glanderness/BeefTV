const DEFAULT_CN_ORIGIN = "https://beeftv.cn";
const DEFAULT_GLOBAL_ORIGIN = "https://beeftv.ai";
const DEFAULT_CN_DOCS_ORIGIN = "https://docs.beeftv.cn";
const GLOBAL_DISCORD_INVITE_URL = "https://discord.gg/5cz4yjWY3C";

function normalizeOrigin(raw?: string | null): string {
    const trimmed = (raw || "").trim().replace(/\/+$/u, "");
    if (!trimmed) return "";
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return "";
        return `${parsed.protocol}//${parsed.host}`;
    } catch {
        return "";
    }
}

export function isGlobalDomainHost(hostname?: string | null): boolean {
    const host = (hostname || "").trim().toLowerCase().replace(/\.+$/u, "");
    return host === "beeftv.ai" || host.endsWith(".beeftv.ai");
}

declare const __BEEFTV_OFFICIAL_SITE_ORIGIN__: string | undefined;

export function resolveOfficialSiteOrigin(connectionOrigin?: string | null): string {
    const buildOrigin = typeof __BEEFTV_OFFICIAL_SITE_ORIGIN__ !== "undefined" ? __BEEFTV_OFFICIAL_SITE_ORIGIN__ : undefined;
    const envOrigin = normalizeOrigin(buildOrigin);
    if (envOrigin) return envOrigin;

    if (typeof window !== "undefined" && isGlobalDomainHost(window.location?.hostname)) {
        return DEFAULT_GLOBAL_ORIGIN;
    }

    const fromConn = normalizeOrigin(connectionOrigin);
    if (fromConn) {
        try {
            const host = new URL(fromConn).hostname.toLowerCase();
            if (host === "beeftv.app" || host === "www.beeftv.app") return DEFAULT_CN_ORIGIN;
            if (isGlobalDomainHost(host)) return DEFAULT_GLOBAL_ORIGIN;
            return fromConn;
        } catch {
            // fall through
        }
    }

    return DEFAULT_CN_ORIGIN;
}

export function officialTopupUrl(connectionOrigin?: string | null): string {
    return `${resolveOfficialSiteOrigin(connectionOrigin)}/console/topup`;
}

export function officialBillingUrl(connectionOrigin?: string | null): string {
    return `${resolveOfficialSiteOrigin(connectionOrigin)}/console/billing`;
}

export function officialMembershipUrl(connectionOrigin?: string | null): string {
    return `${resolveOfficialSiteOrigin(connectionOrigin)}/console/membership`;
}

export function officialCloudSpaceUrl(connectionOrigin?: string | null): string {
    return `${resolveOfficialSiteOrigin(connectionOrigin)}/console/cloud-space`;
}

export function officialTeamUrl(connectionOrigin?: string | null): string {
    return `${resolveOfficialSiteOrigin(connectionOrigin)}/console/team`;
}

export function officialRegisterUrl(connectionOrigin?: string | null): string {
    return `${resolveOfficialSiteOrigin(connectionOrigin)}/register`;
}

export function officialResetPasswordUrl(connectionOrigin?: string | null): string {
    return `${resolveOfficialSiteOrigin(connectionOrigin)}/reset`;
}

export function officialDownloadUrl(connectionOrigin?: string | null): string {
    return `${resolveOfficialSiteOrigin(connectionOrigin)}/#download`;
}

export function officialDocsUrl(connectionOrigin?: string | null): string {
    const origin = resolveOfficialSiteOrigin(connectionOrigin);
    if (origin === DEFAULT_GLOBAL_ORIGIN) {
        return "https://github.com/glanderness/BeefTV#readme";
    }
    return `${DEFAULT_CN_DOCS_ORIGIN}/`;
}

export function officialHelpVideosUrl(connectionOrigin?: string | null): string {
    const origin = resolveOfficialSiteOrigin(connectionOrigin);
    if (origin === DEFAULT_GLOBAL_ORIGIN) {
        return `${DEFAULT_GLOBAL_ORIGIN}/#agent`;
    }
    return `${origin}/help/videos/`;
}

export function officialDiscordUrl(): string {
    return GLOBAL_DISCORD_INVITE_URL;
}
