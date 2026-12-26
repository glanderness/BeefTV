import { Pause, Play } from "lucide-react";
import { useEffect, useState, type RefObject } from "react";
import { Button } from "@/components/ui/base/buttons";

type Props = {
    audioRef: RefObject<HTMLAudioElement | null>;
    url: string;
    onPlay: () => void;
    onError: () => void;
};

// Limit the extra decode to short samples. Longer or unsupported clips keep a normal seek bar.
async function readPeaks(url: string, signal: AbortSignal) {
    const response = await fetch(url, { signal, credentials: "same-origin" });
    if (!response.ok || Number(response.headers.get("content-length")) > 10_000_000) {
        await response.body?.cancel();
        return [];
    }
    const bytes = await response.arrayBuffer();
    if (signal.aborted || bytes.byteLength > 10_000_000) return [];
    const context = new OfflineAudioContext(1, 1, 16000);
    const samples = (await context.decodeAudioData(bytes)).getChannelData(0);
    const size = Math.ceil(samples.length / 48);
    const peaks = Array.from({ length: 48 }, (_, index) => {
        let peak = 0;
        const end = Math.min(samples.length, (index + 1) * size);
        for (let i = index * size; i < end; i++) peak = Math.max(peak, Math.abs(samples[i]));
        return peak;
    });
    const max = Math.max(0.01, ...peaks);
    return peaks.map(peak => Math.max(2, Math.round(peak / max * 30)));
}

function timeLabel(seconds: number) {
    return Math.floor(seconds / 60) + ":" + String(Math.floor(seconds % 60)).padStart(2, "0");
}

export function EntitySamplePlayer({ audioRef, url, onPlay, onError }: Props) {
    const [playing, setPlaying] = useState(false);
    const [duration, setDuration] = useState(0);
    const [time, setTime] = useState(0);
    const [peaks, setPeaks] = useState<number[]>([]);
    useEffect(() => {
        if (!duration || duration > 60) return;
        const controller = new AbortController();
        void readPeaks(url, controller.signal).then(values => {
            if (!controller.signal.aborted) setPeaks(values);
        }).catch(() => { /* The media element can still play without a waveform. */ });
        return () => controller.abort();
    }, [duration, url]);

    return (
        <>
            <audio ref={audioRef} src={url} preload="metadata" onError={onError}
                onPlay={() => { onPlay(); setPlaying(true); }} onPause={() => setPlaying(false)}
                onTimeUpdate={event => setTime(event.currentTarget.currentTime)}
                onDurationChange={({ currentTarget }) => setDuration(Number.isFinite(currentTarget.duration) ? currentTarget.duration : 0)}
            />
            <Button variant="text" shape="circle" aria-label={playing ? "暂停参考音频" : "播放参考音频"}
                icon={playing ? <Pause size={16} /> : <Play size={16} />}
                onClick={() => {
                    const el = audioRef.current;
                    if (!el) return;
                    if (playing) el.pause();
                    else void el.play().catch(error => { if (error.name !== "AbortError") onError(); });
                }}
            />
            <div className="entity-wave">
                {peaks.map((height, i) => (
                    <span key={i} style={{ height, opacity: i < (time / duration) * peaks.length ? 1 : 0.38 }} />
                ))}
                <input type="range" aria-label="参考音频进度" min={0} max={duration} step={0.01} value={time}
                    disabled={!duration} onChange={event => {
                        if (audioRef.current) audioRef.current.currentTime = event.target.valueAsNumber;
                    }} />
            </div>
            <span className="tabular-nums">{timeLabel(playing || time > 0 ? time : duration)}</span>
        </>
    );
}
