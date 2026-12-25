import { App, ConfigProvider } from "antd";
import type { ReactNode } from "react";
import { appModalDefaults } from "@/components/ui/product/app-modal";
import { getWorkspaceAntThemeConfig } from "@/lib/app-theme";

const settingsTheme = getWorkspaceAntThemeConfig();
const modal = { ...appModalDefaults, className: "app-modal-host app-product-overlays" };
const drawer = { className: "app-product-overlays" };

// Inherit the active light/dark palette. Keep portal controls and App.useApp()
// confirmations under the same component theme, including on the canvas.
export function SettingsTheme({ children }: { children: ReactNode }) {
    return (
        <ConfigProvider theme={settingsTheme} button={{ autoInsertSpace: false }} modal={modal} drawer={drawer}>
            <App component="div" style={{ display: "contents" }}>{children}</App>
        </ConfigProvider>
    );
}
