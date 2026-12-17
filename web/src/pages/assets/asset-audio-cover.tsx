import { useCallback, useEffect, useRef, useState } from "react";

import { AssetAudioDisc } from "@/components/assets/asset-audio-disc";
import { useRenderableAudioUrl } from "@/hooks/use-renderable-audio-url";
import type { AudioAsset } from "@/stores/use-asset-store";

export function AssetAudioCover({ asset }: { asset: AudioAsset }) {
    const [hovered, setHovered] = useState(false);
    const [playing, setPlaying] = useState(false);
    const stop = useCallback(() => {
        setHovered(false);
        setPlaying(false);
    }, []);

    return (
        <span
            className="asset-audio-cover"
            aria-hidden="true"
            data-playing={playing}
            onPointerEnter={(event) => {
                if (event.pointerType === "mouse" && !event.buttons && !document.hidden) setHovered(true);
            }}
            onPointerLeave={stop}
            onPointerCancel={stop}
        >
            <AssetAudioDisc />
            {hovered && <HoverAudio asset={asset} onStop={stop} onPlayingChange={setPlaying} />}
        </span>
    );
}

function HoverAudio({ asset, onStop, onPlayingChange }: {
    asset: AudioAsset;
    onStop: () => void;
    onPlayingChange: (playing: boolean) => void;
}) {
    const audio = useRef<HTMLAudioElement>(null);
    const [ready, setReady] = useState(false);
    const playback = useRenderableAudioUrl(asset.data.storageKey, asset.data.url, { enabled: ready });

    useEffect(() => {
        const timer = window.setTimeout(() => setReady(true), 250);
        const controller = new AbortController();
        const options = { capture: true, passive: true, signal: controller.signal };
        for (const type of ["pointerdown", "keydown", "blur", "scroll"] as const) {
            window.addEventListener(type, onStop, options);
        }
        document.addEventListener("visibilitychange", onStop, options);
        document.addEventListener("play", (event) => {
            if (event.target !== audio.current) onStop();
        }, options);
        return () => {
            window.clearTimeout(timer);
            controller.abort();
        };
    }, [onStop]);

    useEffect(() => {
        const player = audio.current;
        if (!player || !playback.url) return;
        // Leave explicitly started media in control of the sound.
        if (Array.from(document.querySelectorAll<HTMLMediaElement>("audio, video")).some(el => el !== player && !el.paused && !el.muted)) return;
        player.src = playback.url;
        void player.play().catch((error) => {
            // An autoplay restriction is not a broken media source. Click still opens the detail player.
            if (error.name === "NotAllowedError") onStop();
        });
        return () => {
            player.pause();
            player.removeAttribute("src");
            player.load();
        };
    }, [playback.url, onStop]);

    return <audio ref={audio} onPlaying={() => onPlayingChange(true)} onPause={() => onPlayingChange(false)}
        onEnded={onStop} onError={playback.handleMediaError} />;
}
