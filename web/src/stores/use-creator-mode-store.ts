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
    allowPluginSidebarByDefault: boolean;
    setAllowPluginSidebarByDefault: (enabled: boolean) => void;
};

/** Keeps the existing plugin sidebar preference when loading older settings. */
export const useCreatorModeStore = create<CreatorModeState>()(
    persist(
        (set) => ({
            allowPluginSidebarByDefault: false,
            setAllowPluginSidebarByDefault: (allowPluginSidebarByDefault) =>
                set({ allowPluginSidebarByDefault }),
        }),
        {
            name: CREATOR_MODE_STORAGE_KEY,
            storage: createJSONStorage(() => safeStorage),
            merge: (persisted, current) => ({
                ...current,
                allowPluginSidebarByDefault: (persisted as Partial<CreatorModeState> | undefined)?.allowPluginSidebarByDefault === true,
            }),
            partialize: (state) => ({
                allowPluginSidebarByDefault: state.allowPluginSidebarByDefault,
            }),
        },
    ),
);
