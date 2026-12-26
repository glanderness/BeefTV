import type { ReactNode } from "react";
import { OverlayClassContext } from "@/components/ui/product/app-modal/overlay-scroll-lock";

// Mark portal overlays rendered inside Settings so workspace overlay styles apply,
// including when opened on top of the canvas.
export function SettingsTheme({ children }: { children: ReactNode }) {
    return (
        <OverlayClassContext.Provider value="app-product-overlays">
            {children}
        </OverlayClassContext.Provider>
    );
}
