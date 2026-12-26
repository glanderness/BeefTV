import { ConfigProvider } from "antd";
import type { ReactNode } from "react";
import { OverlayClassContext } from "@/components/ui/product/app-modal/overlay-scroll-lock";
import { getWorkspaceAntThemeConfig } from "@/lib/app-theme";

const settingsTheme = getWorkspaceAntThemeConfig();

// Inherit the active light/dark palette. Keep remaining AntD portal controls
// (Select/Popover/Dropdown) under the same component theme, including on the canvas.
export function SettingsTheme({ children }: { children: ReactNode }) {
    return (
        <ConfigProvider theme={settingsTheme} button={{ autoInsertSpace: false }}>
            <OverlayClassContext.Provider value="app-product-overlays">
                {children}
            </OverlayClassContext.Provider>
        </ConfigProvider>
    );
}
