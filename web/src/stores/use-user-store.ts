import { create } from "zustand";

export type LocalUser = {
    id: string;
    username: string;
    email?: string;
    displayName: string;
    avatarUrl?: string;
    identityProvider?: string;
    identityId?: string;
    identityUsername?: string;
    role: "admin" | "user";
    status: "active" | "disabled";
    lastLoginAt?: string;
    createdAt?: string;
    updatedAt?: string;
};

export type RuntimeLimits = {
    activeTaskLimit: number;
    resourceUploadMB: number;
    recycleBinRetentionDays?: number;
};

export type WebMembershipSummary = {
    planCode: string;
    planName: string;
    planStatus: string;
    webAccessEnabled: boolean;
    monthlyExportMinutes: number;
};

export type WebSpaceSummary = {
    space_type: "personal" | "team" | string;
    team_id: string;
    name: string;
    role: string;
    plan_code: string;
    plan_name: string;
    plan_status: string;
    web_access_enabled: boolean;
    monthly_cloud_export_minutes: number;
    quota_bytes: number;
    used_bytes: number;
    monthly_download_limit_bytes: number;
    monthly_download_used_bytes: number;
    canvas_count: number;
    can_write: boolean;
    can_purge_trash: boolean;
};

export type FeatureAvailability = {
    shortDramaEnabled: boolean;
    taskCenterEnabled: boolean;
    customChannelsEnabled: boolean;
    frontendModelsEnabled: boolean;
    pluginCenterEnabled: boolean;
    systemPluginsVisibleToUsers: boolean;
    timelineTranscriptionEnabled?: boolean;
    cloudMediaEnabled?: boolean;
    configured?: boolean;
    updatedBy?: string;
    updatedAt?: string;
};

export const defaultFeatureAvailability: FeatureAvailability = {
    shortDramaEnabled: true,
    taskCenterEnabled: true,
    customChannelsEnabled: true,
    frontendModelsEnabled: false,
    pluginCenterEnabled: true,
    systemPluginsVisibleToUsers: true,
    timelineTranscriptionEnabled: true,
    cloudMediaEnabled: false,
};

type UserStore = {
    hydrated: boolean;
    profile: "local" | "web";
    webAuthenticated: boolean;
    webMembership: WebMembershipSummary | null;
    webSpaces: WebSpaceSummary[];
    activeTeamId: string;
    webWorkspaceId: string;
    user: LocalUser | null;
    storageMode: "local" | "remote" | "cloud";
    runtimeLimits: RuntimeLimits;
    features: FeatureAvailability;
    setUser: (user: LocalUser | null) => void;
    setStorageMode: (mode: "local" | "remote" | "cloud") => void;
    setRuntimeLimits: (limits?: RuntimeLimits) => void;
    setFeatures: (features?: FeatureAvailability) => void;
    setWebSessionMeta: (meta: {
        profile: "local" | "web";
        authenticated?: boolean;
        membership?: WebMembershipSummary | null;
        spaces?: WebSpaceSummary[];
        activeTeamId?: string;
        workspaceId?: string;
    }) => void;
    setHydrated: (hydrated: boolean) => void;
    clearSession: () => void;
};

export const useUserStore = create<UserStore>()((set) => ({
    hydrated: false,
    profile: "local",
    webAuthenticated: false,
    webMembership: null,
    webSpaces: [],
    activeTeamId: "",
    webWorkspaceId: "",
    user: null,
    storageMode: "remote",
    runtimeLimits: { activeTaskLimit: 5, resourceUploadMB: 50, recycleBinRetentionDays: 30 },
    features: defaultFeatureAvailability,
    setUser: (user) => set({ user }),
    setStorageMode: (storageMode) => set({ storageMode }),
    setRuntimeLimits: (runtimeLimits) => set({ runtimeLimits: runtimeLimits || { activeTaskLimit: 5, resourceUploadMB: 50, recycleBinRetentionDays: 30 } }),
    setFeatures: (features) => set({ features: features ? { ...defaultFeatureAvailability, ...features } : defaultFeatureAvailability }),
    setWebSessionMeta: (meta) =>
        set({
            profile: meta.profile,
            webAuthenticated: Boolean(meta.authenticated),
            webMembership: meta.membership ?? null,
            webSpaces: Array.isArray(meta.spaces) ? meta.spaces : [],
            activeTeamId: meta.activeTeamId || "",
            webWorkspaceId: meta.workspaceId || "",
        }),
    setHydrated: (hydrated) => set({ hydrated }),
    clearSession: () =>
        set({
            profile: "local",
            webAuthenticated: false,
            webMembership: null,
            webSpaces: [],
            activeTeamId: "",
            webWorkspaceId: "",
            user: null,
            storageMode: "remote",
            runtimeLimits: { activeTaskLimit: 5, resourceUploadMB: 50, recycleBinRetentionDays: 30 },
            features: defaultFeatureAvailability,
        }),
}));
