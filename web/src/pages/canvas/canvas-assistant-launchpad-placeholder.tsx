import { useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/i18n";

const WELCOME_ZH = "今天想创作什么？";
const WELCOME_EN = "What would you like to direct today?";
const EXAMPLES_ZH = [
    [WELCOME_ZH, ""],
    ["用 Wan 3.0", " 做一支咖啡品牌广告"],
    ["用 MiniMax H3", " 拍一集悬疑短剧"],
    ["把这段剧本", "拆成 6 个分镜"],
    ["把这段口播", "剪成 30 秒竖屏视频"],
    ["给短剧预告", "写一版旁白和字幕"],
] as const;
const EXAMPLES_EN = [
    [WELCOME_EN, ""],
    ["Use Wan 3.0", " to direct a coffee commercial"],
    ["Use MiniMax H3", " to shoot a suspense short"],
    ["Break this script", " into a 6-shot storyboard"],
    ["Edit this talking head", " into a 30s vertical reel"],
    ["Write narration & captions", " for a teaser trailer"],
] as const;
const TYPING_RHYTHM_MS = [72, 54, 94, 59, 112, 65, 82];
const PHRASE_PAUSE_MS = 260;
const READING_PAUSE_MS = 2650;
const ERASE_INTERVAL_MS = 35;
const BETWEEN_EXAMPLES_MS = 530;

function buildFrames(welcome: string, examples: readonly (readonly [string, string])[]) {
    return examples.flatMap(([lead, detail]) => {
        const characters = Array.from(lead + detail);
        const leadLength = Array.from(lead).length;
        const typing = lead === welcome ? [] : characters.map((_, index) => ({
            text: characters.slice(0, index).join(""),
            duration: index === leadLength ? PHRASE_PAUSE_MS : TYPING_RHYTHM_MS[index % TYPING_RHYTHM_MS.length],
        }));
        const erasing = characters.slice(1).map((_, index) => ({
            text: characters.slice(0, characters.length - 1 - index).join(""),
            duration: ERASE_INTERVAL_MS,
        }));
        return [
            ...typing,
            { text: lead + detail, duration: READING_PAUSE_MS },
            ...erasing,
            { text: "", duration: BETWEEN_EXAMPLES_MS },
        ];
    });
}

const FRAMES_ZH = buildFrames(WELCOME_ZH, EXAMPLES_ZH);
const FRAMES_EN = buildFrames(WELCOME_EN, EXAMPLES_EN);

export function CanvasAssistantLaunchpadPlaceholder({ active, fallback }: { active: boolean; fallback: string }) {
    const { isEn } = useI18n();
    const welcome = isEn ? WELCOME_EN : WELCOME_ZH;
    const frames = useMemo(() => (isEn ? FRAMES_EN : FRAMES_ZH), [isEn]);
    const [motionAllowed, setMotionAllowed] = useState(false);
    const [frame, setFrame] = useState(frames[0]);
    const frameIndex = useRef(0);

    useEffect(() => {
        frameIndex.current = 0;
        setFrame(frames[0]);
        const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
        let timer: number;

        function scheduleFrame() {
            timer = window.setTimeout(() => {
                frameIndex.current = (frameIndex.current + 1) % frames.length;
                setFrame(frames[frameIndex.current]);
                scheduleFrame();
            }, frames[frameIndex.current].duration);
        }

        function sync() {
            window.clearTimeout(timer);
            setMotionAllowed(!reducedMotion.matches);
            if (active && !reducedMotion.matches && !document.hidden) scheduleFrame();
        }

        sync();
        reducedMotion.addEventListener("change", sync);
        document.addEventListener("visibilitychange", sync);
        return () => {
            window.clearTimeout(timer);
            reducedMotion.removeEventListener("change", sync);
            document.removeEventListener("visibilitychange", sync);
        };
    }, [active, frames]);

    if (!active) return fallback;
    if (!motionAllowed) return welcome;

    return <span className="canvas-assistant-launchpad-example" data-hold={frame.duration === READING_PAUSE_MS || undefined}>{frame.text}</span>;
}
