import { hasBuiltinChannelProfileUpgrade } from "@/lib/builtin-service-presets";
import { localWorkspaceConfig } from "@/lib/user-session";
import { getWebModelConfig } from "@/services/api/web-edition";
import { applyWebDefaultModelOverrides } from "@/services/web-default-models";
import { acceptExternalModelConfig, commitModelConfig, hydrateModelConfig, withoutModelConfigAutosave } from "@/services/model-config-repository";
import { isWebWorkspaceMode } from "@/services/workspace-mode";
import { normalizeConfigSnapshot, useConfigStore } from "@/stores/use-config-store";
import { useUserStore } from "@/stores/use-user-store";

let applyingHydratedModelConfig = false;

export function isApplyingHydratedModelConfig() {
    return applyingHydratedModelConfig;
}

export function shouldPersistHydratedModelConfig(health: string) {
    return health === "migrated" || health === "recovered";
}

export async function hydrateLocalModelConfig() {
    if (isWebWorkspaceMode()) {
        const userState = useUserStore.getState();
        if (!userState.webAuthenticated || userState.webMembership?.webAccessEnabled === false) {
            return;
        }
        const result = await getWebModelConfig();
        const serverConfig = localWorkspaceConfig(normalizeConfigSnapshot({ config: result.config }).config);
        const hasServerPins = Boolean(result.config && typeof result.config === "object" && "userModelPreferences" in result.config);
        const currentPins = useConfigStore.getState().config.userModelPreferences;
        // Trust server-resolved cloud defaults on hydrate; only fill keys that
        // the server left unset so stale localStorage never beats newer cloud state.
        const normalizedConfig = applyWebDefaultModelOverrides({
            ...serverConfig,
            ...(hasServerPins ? {} : currentPins ? { userModelPreferences: currentPins } : {}),
        }, undefined, { onlyMissing: true });
        applyingHydratedModelConfig = true;
        try {
            withoutModelConfigAutosave(() => {
                useConfigStore.getState().replaceConfig(normalizedConfig);
            });
            acceptExternalModelConfig(normalizedConfig, result.revision || 1);
        } finally {
            applyingHydratedModelConfig = false;
        }
        return;
    }
    const result = await hydrateModelConfig();
    // 还有没保存的设置修改：界面保留它，等它保存，不用读回的旧快照覆盖。
    if (result.supersededByLocalEdit) return;
    const profilesMigrated = hasBuiltinChannelProfileUpgrade(result.config?.channels);
    const normalizedConfig = localWorkspaceConfig(normalizeConfigSnapshot({ config: result.config }).config);
    applyingHydratedModelConfig = true;
    try {
        useConfigStore.getState().replaceConfig(normalizedConfig);
    } finally {
        applyingHydratedModelConfig = false;
    }
    if (shouldPersistHydratedModelConfig(result.health) || profilesMigrated) await commitModelConfig(normalizedConfig);
}
