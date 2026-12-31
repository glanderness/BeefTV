/** Compact stick-figure silhouettes for high-frequency 3D actor poses. */
export const QUICK_POSE_PRESETS = [
    { id: "stand", label: "站立" },
    { id: "walk", label: "行走" },
    { id: "run", label: "奔跑" },
    { id: "sit", label: "坐姿" },
    { id: "look_back", label: "回头" },
    { id: "talk", label: "交谈" },
    { id: "wave", label: "挥手" },
    { id: "fight_guard", label: "对峙" },
] as const;

export function DirectorPoseIcon({ poseId, className = "size-4" }: { poseId: string; className?: string }) {
    const common = {
        viewBox: "0 0 20 20",
        fill: "none",
        stroke: "currentColor",
        strokeWidth: 1.6,
        strokeLinecap: "round" as const,
        strokeLinejoin: "round" as const,
        className,
        "aria-hidden": true as const,
    };

    switch (poseId) {
        case "walk":
            return (
                <svg {...common}>
                    <circle cx="10.5" cy="4" r="1.7" />
                    <path d="M10 6.2L9.5 11.2M9.8 7.5L6.5 9.8M9.8 7.5L13.5 10.2M9.5 11.2L6.8 16.5M9.5 11.2L13 16.5" />
                </svg>
            );
        case "run":
            return (
                <svg {...common}>
                    <circle cx="12.5" cy="4" r="1.7" />
                    <path d="M11.6 6.2L9.6 10.6M10.8 7.4L7 8.4M10.8 7.4L14.8 9.2M9.6 10.6L13.4 13.4L11.8 16.8M9.6 10.6L6.2 13.4L4.2 15.8" />
                </svg>
            );
        case "sit":
            return (
                <svg {...common}>
                    <circle cx="8" cy="4.2" r="1.7" />
                    <path d="M8 6.4V11.4H13.2L13.8 16.4M8 8.2L12.2 9.4M5.2 12.2H11.5" />
                </svg>
            );
        case "look_back":
            return (
                <svg {...common}>
                    <circle cx="11.5" cy="4" r="1.7" />
                    <path d="M9.6 6.3V11.6M9.6 7.8L6.8 10.6M9.6 7.8L12.8 10.2M9.6 11.6L7.6 16.5M9.6 11.6L11.8 16.5" />
                    <path d="M14.2 4.5C15.5 4.8 16.2 5.6 16.2 6.6" strokeDasharray="1.5 1.5" />
                </svg>
            );
        case "talk":
            return (
                <svg {...common}>
                    <circle cx="8.5" cy="4.2" r="1.7" />
                    <path d="M8.5 6.4V11.6M8.5 8L6 10.6M8.5 8L12.4 8.8L13.8 7.4M8.5 11.6L7 16.5M8.5 11.6L10.4 16.5" />
                    <path d="M14.2 4.2H16.5M14.8 6.2H16.8" />
                </svg>
            );
        case "wave":
            return (
                <svg {...common}>
                    <circle cx="9.5" cy="4.2" r="1.7" />
                    <path d="M9.5 6.4V11.8M9.5 8L6.6 10.8M9.5 8L13.2 5.6L15.2 3.6M9.5 11.8L7.6 16.5M9.5 11.8L11.4 16.5" />
                </svg>
            );
        case "fight_guard":
        case "argue":
        case "punch":
            return (
                <svg {...common}>
                    <circle cx="10" cy="4.2" r="1.7" />
                    <path d="M9.6 6.4L9 11.4M9.4 7.8L13 8.2L14.5 6.4M9.4 7.8L6.6 9.8L8.4 10.8M9 11.4L6.2 16.4M9 11.4L12.8 16.4" />
                </svg>
            );
        case "stand":
        default:
            return (
                <svg {...common}>
                    <circle cx="10" cy="4" r="1.7" />
                    <path d="M10 6.2V11.8M10 7.8L7 11M10 7.8L13 11M10 11.8L8.2 16.6M10 11.8L11.8 16.6" />
                </svg>
            );
    }
}
