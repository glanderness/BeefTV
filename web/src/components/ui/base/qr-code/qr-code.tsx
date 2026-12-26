import { QRCodeSVG } from "qrcode.react";
import type { CSSProperties } from "react";
import { cn } from "@/lib/utils";

export interface QRCodeProps {
    value: string;
    size?: number;
    type?: "svg" | "canvas";
    bordered?: boolean;
    bgColor?: string;
    color?: string;
    errorLevel?: "L" | "M" | "Q" | "H";
    marginSize?: number;
    className?: string;
    style?: CSSProperties;
}

export function QRCode({
    value,
    size = 160,
    bordered = true,
    bgColor = "#ffffff",
    color = "#111111",
    errorLevel = "M",
    marginSize = 0,
    className,
    style,
}: QRCodeProps) {
    return (
        <div
            data-slot="qrcode"
            data-bordered={bordered ? "true" : "false"}
            className={cn(className)}
            style={{
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                width: size,
                height: size,
                padding: bordered ? 12 : 0,
                border: bordered ? "1px solid var(--ui-edge, var(--border))" : 0,
                borderRadius: bordered ? "var(--r-md, 8px)" : 0,
                backgroundColor: bgColor,
                boxSizing: bordered ? "content-box" : "border-box",
                ...style,
            }}
        >
            <QRCodeSVG
                value={value}
                size={size}
                level={errorLevel}
                bgColor={bgColor}
                fgColor={color}
                marginSize={marginSize}
            />
        </div>
    );
}
