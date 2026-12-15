import { create } from "zustand";
import { createJSONStorage, persist, type StateStorage } from "zustand/middleware";

export const CREATOR_MODE_STORAGE_KEY = "beeftv:creator-mode-v1";

const memoryStorage = new Map<string, string>();

const safeStorage: StateStorage = {
    getItem(name) {
        try {
            if (typeof window !== "undefined" && window.localStorage) {
                return window.localStorage.getItem(name);
            }
        } catch {
            // ignore storage errors
        }
        return memoryStorage.get(name) ?? null;
    },
    setItem(name, value) {
        try {
            if (typeof window !== "undefined" && window.localStorage) {
                window.localStorage.setItem(name, value);
                return;
            }
        } catch {
            // ignore storage errors
        }
        memoryStorage.set(name, value);
    },
    removeItem(name) {
        try {
            if (typeof window !== "undefined" && window.localStorage) {
                window.localStorage.removeItem(name);
                return;
            }
        } catch {
            // ignore storage errors
        }
        memoryStorage.delete(name);
    },
};

export type CreatorModeState = {
    developerMode: boolean;
    allowPluginSidebarByDefault: boolean;
    setDeveloperMode: (enabled: boolean) => void;
    setAllowPluginSidebarByDefault: (enabled: boolean) => void;
};

/**
 * Controls progressive disclosure between the default creator UX and advanced
 * developer/self-hosted controls across settings, plugins, and skills.
 */
export const useCreatorModeStore = create<CreatorModeState>()(
    persist(
        (set) => ({
            developerMode: false,
            allowPluginSidebarByDefault: false,
            setDeveloperMode: (developerMode) => set({ developerMode }),
            setAllowPluginSidebarByDefault: (allowPluginSidebarByDefault) =>
                set({ allowPluginSidebarByDefault }),
        }),
        {
            name: CREATOR_MODE_STORAGE_KEY,
            storage: createJSONStorage(() => safeStorage),
            partialize: (state) => ({
                developerMode: state.developerMode,
                allowPluginSidebarByDefault: state.allowPluginSidebarByDefault,
            }),
        },
    ),
);
