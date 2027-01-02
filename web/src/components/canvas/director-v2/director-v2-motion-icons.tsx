import type { SVGProps } from "react";

type IconProps = SVGProps<SVGSVGElement>;

/** Compact vector trajectory glyphs for 3D camera moves so novices recognize camera motion at a glance. */
export function CameraMoveGlyph({ moveId, className = "size-3.5 shrink-0" }: { moveId: string; className?: string }) {
    const common: IconProps = {
        viewBox: "0 0 20 20",
        fill: "none",
        stroke: "currentColor",
        strokeWidth: 1.75,
        strokeLinecap: "round",
        strokeLinejoin: "round",
        className,
        "aria-hidden": true,
    };

    switch (moveId) {
        case "static":
            return (
                <svg {...common}>
                    <rect x="4" y="6" width="12" height="8" rx="1.5" />
                    <circle cx="10" cy="10" r="1.5" fill="currentColor" stroke="none" />
                </svg>
            );
        case "dolly_in":
            return (
                <svg {...common}>
                    <circle cx="10" cy="5.5" r="2" />
                    <path d="M10 16V9.5" />
                    <path d="M7.5 11.8L10 9.3l2.5 2.5" />
                </svg>
            );
        case "dolly_out":
            return (
                <svg {...common}>
                    <circle cx="10" cy="5.5" r="2" />
                    <path d="M10 9.5V16" />
                    <path d="M7.5 13.7L10 16.2l2.5-2.5" />
                </svg>
            );
        case "push_to_closeup":
            return (
                <svg {...common}>
                    <rect x="5" y="4" width="10" height="7" rx="1.5" />
                    <path d="M10 17v-4.5" />
                    <path d="M7.8 14.5L10 12.2l2.2 2.3" />
                </svg>
            );
        case "truck_left":
            return (
                <svg {...common}>
                    <circle cx="10" cy="5.5" r="1.75" />
                    <path d="M15.5 14H4.5" />
                    <path d="M7 11.5L4.5 14 7 16.5" />
                </svg>
            );
        case "truck_right":
            return (
                <svg {...common}>
                    <circle cx="10" cy="5.5" r="1.75" />
                    <path d="M4.5 14h11" />
                    <path d="M13 11.5L15.5 14 13 16.5" />
                </svg>
            );
        case "orbit_left":
            return (
                <svg {...common}>
                    <circle cx="10" cy="10" r="1.8" />
                    <path d="M15.5 12.5A6 6 0 0 1 5 12" />
                    <path d="M4.5 9.2L4.9 12.2l3-.5" />
                </svg>
            );
        case "orbit_right":
            return (
                <svg {...common}>
                    <circle cx="10" cy="10" r="1.8" />
                    <path d="M4.5 12.5A6 6 0 0 0 15 12" />
                    <path d="M15.5 9.2L15.1 12.2l-3-.5" />
                </svg>
            );
        case "orbit_180":
            return (
                <svg {...common}>
                    <circle cx="10" cy="10" r="1.8" />
                    <path d="M3.8 10a6.2 6.2 0 1 1 12.4 0" />
                    <path d="M14.2 8.2L16.3 10.3l1.7-2.4" />
                </svg>
            );
        case "orbit_360":
            return (
                <svg {...common}>
                    <circle cx="10" cy="10" r="1.8" />
                    <path d="M16.2 10a6.2 6.2 0 1 1-1.8-4.4" />
                    <path d="M14.5 3.3v2.5H12" />
                </svg>
            );
        case "dolly_zoom":
            return (
                <svg {...common}>
                    <rect x="7" y="7" width="6" height="6" rx="1" />
                    <path d="M3.5 10H6M14 10h2.5" />
                    <path d="M4.8 8.3L3.2 10l1.6 1.7M15.2 8.3L16.8 10l-1.6 1.7" />
                </svg>
            );
        case "whip_pan":
            return (
                <svg {...common}>
                    <path d="M3 7h7M4.5 10h11M6 13h6" />
                    <path d="M13.5 7.8L16.2 10l-2.7 2.2" />
                </svg>
            );
        case "fpv_dive":
            return (
                <svg {...common}>
                    <path d="M4 4.5C9.5 5 11.5 11.5 16 14.5" />
                    <path d="M13.3 15.2l3-.5-.6-3" />
                </svg>
            );
        case "crane_up":
            return (
                <svg {...common}>
                    <path d="M5 15.5C9 15 12.5 11.5 14.5 5" />
                    <path d="M11.5 5.8L14.6 4.7l1.2 3.1" />
                </svg>
            );
        case "crane_down":
            return (
                <svg {...common}>
                    <path d="M5 4.8C9 5.5 12.5 9 14.5 15.2" />
                    <path d="M11.6 14.2l3 1.2 1.2-3.1" />
                </svg>
            );
        case "handheld":
            return (
                <svg {...common}>
                    <path d="M3 11c1.8-3 3.2 3 5 0s3.2-3 5 0 2.5 2 4-1" />
                </svg>
            );
        case "rear_chase":
            return (
                <svg {...common}>
                    <circle cx="10" cy="5.5" r="1.8" />
                    <path d="M10 16.5v-6" />
                    <path d="M7.5 12.8L10 10.3l2.5 2.5" />
                    <path d="M6.5 16.5h7" strokeDasharray="2 2" />
                </svg>
            );
        case "low_side_track":
            return (
                <svg {...common}>
                    <circle cx="14.5" cy="7.5" r="1.8" />
                    <path d="M4 14.5h11.5" />
                    <path d="M13 12l2.5 2.5L13 17" />
                    <path d="M4 11l3 3.5" opacity="0.55" />
                </svg>
            );
        default:
            return (
                <svg {...common}>
                    <circle cx="10" cy="10" r="2" />
                </svg>
            );
    }
}

export function MultiCutGlyph({ presetId, className = "size-4 shrink-0" }: { presetId: string; className?: string }) {
    const common: IconProps = {
        viewBox: "0 0 24 16",
        fill: "none",
        stroke: "currentColor",
        strokeWidth: 1.5,
        strokeLinecap: "round",
        strokeLinejoin: "round",
        className,
        "aria-hidden": true,
    };

    if (presetId === "ots_shot_reverse") {
        return (
            <svg {...common}>
                <circle cx="5.5" cy="8" r="2.2" />
                <circle cx="18.5" cy="8" r="2.2" />
                <path d="M8.5 6.5L15.5 6.5" />
                <path d="M13.5 4.8L15.5 6.5 13.5 8.2" />
                <path d="M15.5 10.5L8.5 10.5" />
                <path d="M10.5 8.8L8.5 10.5 10.5 12.2" />
            </svg>
        );
    }
    if (presetId === "overhead_to_closeup") {
        return (
            <svg {...common}>
                <rect x="2" y="3" width="6" height="10" rx="1.2" />
                <circle cx="5" cy="8" r="1.2" />
                <path d="M10 8h3.5" />
                <path d="M12 6.2L13.8 8 12 9.8" />
                <rect x="15.5" y="4.5" width="6.5" height="7" rx="1.2" />
            </svg>
        );
    }
    return (
        <svg {...common}>
            <rect x="1.5" y="3.5" width="5.5" height="9" rx="1.2" />
            <rect x="9.25" y="3.5" width="5.5" height="9" rx="1.2" />
            <rect x="17" y="3.5" width="5.5" height="9" rx="1.2" />
        </svg>
    );
}
