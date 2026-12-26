import { useState, type CSSProperties, type ReactNode } from "react";

import { resolveEmbeddedAssetUrl } from "@/lib/embedded-runtime";
import { cn } from "@/lib/utils";
import { appearanceLogoURL, DEFAULT_PUBLIC_APPEARANCE, useAppearanceStore } from "@/stores/use-appearance-store";
import type { ThemeName } from "@/stores/use-theme-store";
import { useActiveTheme } from "@/stores/canvas/use-canvas-theme-store";

type BrandLogoProps = {
    className?: string;
    fallback: ReactNode;
    alt?: string;
    theme?: ThemeName | "auto";
};

export function BrandLogo({ className, fallback, alt = "", theme = "auto" }: BrandLogoProps) {
    const appearance = useAppearanceStore((state) => state.appearance);
    const currentTheme = useActiveTheme();
    const source = appearanceLogoURL(appearance, theme === "auto" ? currentTheme : theme);
    const [failedSource, setFailedSource] = useState<string | null>(null);
    // A configured custom logo must never fall through to the built-in brand
    // when its file becomes unavailable. Keep its footprint neutral instead.
    if (failedSource === source) return appearance.logoConfigured ? <span className={cn("block", className)} aria-hidden="true" /> : <>{fallback}</>;
    return (
        <img
            src={source}
            alt={alt}
            className={cn("block object-contain", className)}
            style={!appearance.logoConfigured && (theme === "auto" ? currentTheme : theme) === "light" ? { filter: "invert(1)" } : undefined}
            draggable={false}
            onError={(event) => {
                event.currentTarget.style.visibility = "hidden";
                setFailedSource(source);
            }}
        />
    );
}

// The supplied lettering belongs to the built-in BeefTV identity only.
export function BrandLockup({ children, theme = "auto", className, width }: {
    width: number;
    children: ReactNode;
    theme?: BrandLogoProps["theme"];
    className?: string;
}) {
    const appearance = useAppearanceStore((state) => state.appearance);
    const currentTheme = useActiveTheme();
    const [failed, setFailed] = useState(false);
    if (failed || appearance.logoConfigured || appearance.darkLogoConfigured || appearance.brandName !== DEFAULT_PUBLIC_APPEARANCE.brandName) {
        return <>{children}</>;
    }
    return (
        <img
            className={cn("block h-auto max-w-full", className)}
            src={resolveEmbeddedAssetUrl("/logo.svg")}
            width={width}
            alt={appearance.brandName}
            style={(theme === "auto" ? currentTheme : theme) === "light" ? { filter: "invert(1)" } : undefined}
            draggable={false}
            onError={() => setFailed(true)}
        />
    );
}

export function BrandLogoFrame({ className, logoClassName, fallback, alt = "", theme = "auto" }: BrandLogoProps & { logoClassName?: string }) {
    const frameEnabled = useAppearanceStore((state) => state.appearance.logoFrameEnabled);
    const unframedStyle: CSSProperties | undefined = frameEnabled
        ? undefined
        : {
              background: "transparent",
              borderColor: "transparent",
              borderRadius: 0,
              boxShadow: "none",
              color: "inherit",
          };
    return (
        <span className={cn("brand-logo-frame", className)} data-logo-frame-enabled={frameEnabled} style={unframedStyle}>
            <BrandLogo className={logoClassName} fallback={fallback} alt={alt} theme={theme} />
        </span>
    );
}
