import { Link } from "react-router";

import { BrandLockup, BrandLogoFrame } from "@/components/brand/brand-logo";
import { useI18n } from "@/i18n";
import { isEmbeddedRuntime } from "@/lib/embedded-runtime";
import { DEFAULT_PUBLIC_APPEARANCE, useAppearanceStore } from "@/stores/use-appearance-store";

export function WorkspaceBrandLink({ className, showWordmark, onNavigate }: {
    className: string;
    showWordmark?: boolean;
    onNavigate?: () => void;
}) {
    const { l } = useI18n();
    const brandName = useAppearanceStore((state) => state.appearance.brandName);
    const homePath = isEmbeddedRuntime() ? "/project" : "/";
    const content = (
        <span className="flex min-w-0 items-center gap-2">
            <BrandLogoFrame
                className="app-workspace-brand-mark grid size-7 shrink-0 place-items-center rounded-[var(--r-sm)]"
                logoClassName="size-5 object-contain"
                fallback={<span className="app-workspace-brand-placeholder" aria-hidden>B</span>}
            />
            {showWordmark ? (
                <span className="flex min-w-0">
                    <span
                        className="app-workspace-brand-wordmark leading-none font-semibold"
                        data-default-brand={brandName === DEFAULT_PUBLIC_APPEARANCE.brandName || undefined}
                    >
                        {brandName}
                    </span>
                </span>
            ) : null}
        </span>
    );
    return (
        <Link to={homePath} onClick={onNavigate} className={className} aria-label={l(`${brandName}首页`, `${brandName} Home`)}>
            {showWordmark ? (
                <BrandLockup className="app-workspace-brand-wordmark" width={108}>{content}</BrandLockup>
            ) : content}
        </Link>
    );
}
