import type { ReactNode } from "react";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { FullScreenLoader } from "@/components/ui/aceternity/full-screen-loader";
import { WebAuthGate } from "@/components/workspace/web-auth-gate";
import { WorkspaceStartupError } from "@/components/workspace/workspace-startup-error";
import { appPathname } from "@/lib/app-routing";
import { isEmbeddedRuntime } from "@/lib/embedded-runtime";
import { preloadWorkspaceRoute } from "@/lib/workspace-route-modules";
import { applyUserSession } from "@/lib/user-session";
import { getWorkspaceBootstrap, type WorkspaceBootstrapPayload } from "@/services/api/workspace";
import { getCanvasHydrationHealth } from "@/services/canvas-hydration-health";
import { hydrateLocalModelConfig, isApplyingHydratedModelConfig, shouldPersistHydratedModelConfig } from "@/services/local-model-config-hydrator";
import { hydrateLocalCanvasProjectsFromBackend } from "@/services/local-workspace-repository";
import { commitModelConfig, flushModelConfig } from "@/services/model-config-repository";
import {
    clearWorkspaceStartupFailure,
    consumePrimedWorkspaceBootstrap,
    getDesktopBootSnapshot,
    normalizeWorkspaceStartupFailure,
    recordWorkspaceStartupFailure,
    subscribeDesktopBootSnapshot,
    type WorkspaceStartupFailure,
} from "@/services/workspace-startup-state";
import { getWebAuthMe } from "@/services/api/web-edition";
import { isWebWorkspaceMode } from "@/services/workspace-mode";
import { useConfigStore } from "@/stores/use-config-store";
import { useUserStore, type LocalUser, type WebMembershipSummary } from "@/stores/use-user-store";
import { useI18n } from "@/i18n";

export { hydrateLocalModelConfig, shouldPersistHydratedModelConfig };

function readUrlAuthError(): string {
    if (typeof window === "undefined") return "";
    return new URLSearchParams(window.location.search).get("auth_error")?.trim() || "";
}

export function isWebBootstrapBlocked(payload: WorkspaceBootstrapPayload): "login" | "upgrade" | null {
    if (payload.profile !== "web") return null;
    if (!payload.authenticated || !payload.user || !payload.workspace) return "login";
    if (payload.membership?.webAccessEnabled === false) return "upgrade";
    return null;
}

export function WorkspaceBootstrapHydrator({ children }: { children: ReactNode }) {
    const { t } = useI18n();
    const hydrated = useUserStore((state) => state.hydrated);
    const bootSnapshot = useSyncExternalStore(subscribeDesktopBootSnapshot, getDesktopBootSnapshot, getDesktopBootSnapshot);
    const modelConfigReady = useRef(false);
    const [restoreStatus, setRestoreStatus] = useState<"loading" | "ready" | "error" | "web-gate">("loading");
    const [webGate, setWebGate] = useState<{
        mode: "login" | "upgrade";
        authError?: string;
        membership?: WebMembershipSummary | null;
        user?: LocalUser | null;
    } | null>(null);
    const [startupFailure, setStartupFailure] = useState<WorkspaceStartupFailure | null>(null);
    const [retrying, setRetrying] = useState(false);

    const runHydration = useCallback(async (isRetry: boolean, isCancelled: () => boolean) => {
        if (isRetry) {
            setRetrying(true);
            clearWorkspaceStartupFailure();
        }
        let bootstrapLoaded = false;
        const loadWorkspace = async (): Promise<WorkspaceBootstrapPayload> => {
            if (!isRetry) {
                const primed = consumePrimedWorkspaceBootstrap();
                if (primed) {
                    bootstrapLoaded = true;
                    return primed;
                }
            }
            const payload = await getWorkspaceBootstrap();
            bootstrapLoaded = true;
            return payload;
        };

        try {
            let blockedMode: "login" | "upgrade" | null = null;
            const captured: { payload: WorkspaceBootstrapPayload | null } = { payload: null };
            await initializeWorkspaceState({
                loadWorkspace: async () => {
                    const payload = await loadWorkspace();
                    captured.payload = payload;
                    blockedMode = isWebBootstrapBlocked(payload);
                    return payload;
                },
                applySession: async (payload) => {
                    await applyUserSession(payload);
                    if (!blockedMode && shouldHydrateCanvasProjects({ embedded: isEmbeddedRuntime(), isRetry })) {
                        await hydrateLocalCanvasProjectsFromBackend();
                    }
                },
                restoreModelConfig: hydrateLocalModelConfig,
            });
            if (isCancelled()) return;
            if (blockedMode && captured.payload) {
                modelConfigReady.current = false;
                setWebGate({
                    mode: blockedMode,
                    authError: readUrlAuthError(),
                    membership: captured.payload.membership,
                    user: captured.payload.user,
                });
                setStartupFailure(null);
                setRestoreStatus("web-gate");
                return;
            }
            modelConfigReady.current = true;
            setWebGate(null);
            setStartupFailure(null);
            setRestoreStatus("ready");
            preloadWorkspaceRoute(appPathname());
        } catch (error) {
            if (isCancelled()) return;
            // The browser cache deliberately has no credentials. If the
            // canonical file could not be read, never autosave that cache
            // over the existing workspace when the backend comes back.
            modelConfigReady.current = false;
            useUserStore.getState().setHydrated(true);
            const stage = bootstrapLoaded ? "session_hydration" : undefined;
            const recorded = recordWorkspaceStartupFailure(error, stage);
            setStartupFailure(recorded);
            setRestoreStatus("error");
        } finally {
            if (!isCancelled()) setRetrying(false);
        }
    }, []);

    useEffect(() => {
        let cancelled = false;
        void runHydration(false, () => cancelled);
        return () => {
            cancelled = true;
        };
    }, [runHydration]);

    useEffect(() => {
        let ready = false;
        const unsubscribe = useConfigStore.subscribe((state) => {
            if (
                isWebWorkspaceMode()
                || isApplyingHydratedModelConfig()
                || !shouldSaveLocalModelConfig({ subscriptionReady: ready, modelConfigReady: modelConfigReady.current, channelCount: state.config.channels.length })
            ) {
                return;
            }
            void commitModelConfig(state.config);
        });
        const flush = () => {
            if (!isWebWorkspaceMode()) void flushModelConfig();
        };
        window.addEventListener("pagehide", flush);
        const markReady = () => { ready = true; };
        if (modelConfigReady.current) markReady();
        else window.setTimeout(markReady, 0);
        return () => {
            unsubscribe();
            window.removeEventListener("pagehide", flush);
            if (!isWebWorkspaceMode()) void flushModelConfig();
        };
    }, []);

    if (restoreStatus === "web-gate" && webGate) {
        return (
            <WebAuthGate
                mode={webGate.mode}
                authError={webGate.authError}
                membership={webGate.membership}
                user={webGate.user}
                onAuthenticated={async () => {
                    await runHydration(true, () => false);
                }}
                onRefreshMembership={async () => {
                    await getWebAuthMe({ refresh: true });
                    await runHydration(true, () => false);
                }}
            />
        );
    }

    if (restoreStatus === "error") {
        const activeFailure = startupFailure || bootSnapshot.failure || normalizeWorkspaceStartupFailure(null);
        return (
            <WorkspaceStartupError
                failure={activeFailure}
                retrying={retrying}
                onRetry={() => {
                    void runHydration(true, () => false);
                }}
            />
        );
    }

    return hydrated && restoreStatus === "ready" ? (
        children
    ) : (
        <FullScreenLoader
            label={isWebWorkspaceMode() ? t("common.connectingCloudWorkspace") : t("common.preparingLocalWorkspace")}
            detail={bootSnapshot.detail || t("common.loadingProjectsAndModels")}
        />
    );
}

export async function initializeWorkspaceState<T>({
    loadWorkspace,
    applySession,
    restoreModelConfig,
}: {
    loadWorkspace: () => Promise<T>;
    applySession: (payload: T) => Promise<void>;
    restoreModelConfig: () => Promise<void>;
}) {
    let primaryError: unknown;
    let loadedPayload: T | undefined;
    try {
        loadedPayload = await loadWorkspace();
        await applySession(loadedPayload);
    } catch (error) {
        primaryError = error;
        throw error;
    } finally {
        // The provider snapshot is an independent, canonical desktop file.
        // Browser persistence may be corrupt or unavailable; that must never
        // prevent configured channels and credentials from being restored.
        const loadedProfile = loadedPayload && typeof loadedPayload === "object" && "profile" in loadedPayload
            ? (loadedPayload as { profile?: unknown }).profile
            : undefined;
        if (primaryError !== undefined) {
            if (loadedProfile !== "web") {
                await restoreModelConfig().catch(() => undefined);
            }
        } else {
            await restoreModelConfig();
        }
    }
}

export function shouldHydrateCanvasProjects({ embedded, isRetry }: { embedded: boolean; isRetry: boolean }) {
    if (!isRetry) return embedded;
    const health = getCanvasHydrationHealth();
    return health.loading || Boolean(health.error);
}

export function shouldSaveLocalModelConfig({ subscriptionReady, modelConfigReady, channelCount }: { subscriptionReady: boolean; modelConfigReady: boolean; channelCount: number }) {
    return subscriptionReady && modelConfigReady && channelCount > 0;
}
