import { AudioLines } from "lucide-react";

import { BrandLogo } from "@/components/brand/brand-logo";
import "./asset-audio-disc.css";

export function AssetAudioDisc() {
    return (
        <span className="asset-audio-disc" aria-hidden="true">
            <BrandLogo theme="dark" fallback={<AudioLines />} />
        </span>
    );
}
