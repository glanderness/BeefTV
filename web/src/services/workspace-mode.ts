let capabilitySnapshot: WorkspaceCapabilityContract | null = null;

export type WorkspaceCapabilityContract = {
    contractVersion: number;
    profile: "local" | "web";
    capabilities: {
        localAssets: boolean;
        providerCalls: boolean;
    };
};

/** Central runtime boundary shared by local workspace UI and hosted sync. */
export function isLocalWorkspaceMode() {
    return true;
}

/** True when the app booted against ProfileWeb (multi-user Cloud-Space + MPS). */
export function isWebWorkspaceMode() {
    return capabilitySnapshot?.profile === "web";
}

/**
 * Single capability projection for UI boundaries. Keep the hosted profile
 * available, but make the local-first contract explicit instead of repeating
 * storageMode/username checks throughout pages.
 */
export type WorkspaceCapabilities = {
    local: boolean;
    web: boolean;
    localAssets: boolean;
    providerCalls: boolean;
};

export function workspaceCapabilities(): WorkspaceCapabilities {
    const web = isWebWorkspaceMode();
    return {
        local: !web,
        web,
        localAssets: capabilitySnapshot?.capabilities.localAssets ?? !web,
        providerCalls: capabilitySnapshot?.capabilities.providerCalls ?? true,
    };
}

export function setWorkspaceCapabilitySnapshot(snapshot: WorkspaceCapabilityContract | null) {
    capabilitySnapshot = snapshot;
}

export function resetWorkspaceMode() {
    capabilitySnapshot = null;
}
