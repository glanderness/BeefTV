import { useEffect, useState, type ComponentProps } from "react";
import { Segmented } from "antd";
import { AppModal } from "@/components/ui/product/app-modal/app-modal";
import { resolveMediaUrl } from "@/services/file-storage";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";
import { VideoDubbingPanel } from "./canvas-video-dubbing-dialog";
import { VideoTranslationPanel } from "./canvas-video-translation-dialog";
import { StemSeparationPanel } from "./canvas-audio-stem-separation-dialog";

export type SoundMode = "dubbing" | "translation" | "separation";

const modes = [
    { value: "dubbing", label: "视频配音" },
    { value: "translation", label: "视频翻译" },
    { value: "separation", label: "人声分离" },
];

function VideoPreview({ node }: { node: CanvasNodeData }) {
    const storageKey = node.metadata?.storageKey || "";
    const content = node.metadata?.content || "";
    const [url, setUrl] = useState<string | null>(null);
    const [aspect, setAspect] = useState(() => {
        const { naturalWidth, naturalHeight } = node.metadata ?? {};
        return naturalWidth && naturalHeight ? naturalWidth / naturalHeight : 16 / 9;
    });
    useEffect(() => {
        let cancelled = false;
        setUrl(null);
        void resolveMediaUrl(storageKey, content, { renderable: true }).then(
            (src) => { if (!cancelled) setUrl(src || ""); },
            () => { if (!cancelled) setUrl(""); },
        );
        return () => { cancelled = true; };
    }, [storageKey, content]);

    return (
        <div
            className="grid grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)] place-items-center [container-type:size]"
            style={{ flexBasis: `min(480px, 50dvh, ${100 / aspect}cqw)`, minHeight: `min(144px, ${100 / aspect}cqw)` }}
        >
            {url ? (
                <video
                    className="min-h-0 rounded-[var(--r-lg)] object-contain"
                    style={{ width: `min(100%, ${100 * aspect}cqh)`, aspectRatio: aspect }}
                    src={url}
                    preload="metadata"
                    playsInline
                    controls
                    aria-label="视频预览"
                    onLoadedMetadata={({ currentTarget: video }) => {
                        if (video.videoWidth && video.videoHeight) setAspect(video.videoWidth / video.videoHeight);
                    }}
                    onError={() => setUrl("")}
                />
            ) : (
                <span role="status" className="opacity-70">{url === null ? "正在载入预览…" : "视频暂时无法预览"}</span>
            )}
        </div>
    );
}

type Props = {
    node: CanvasNodeData;
    allNodes: CanvasNodeData[];
    initialMode: SoundMode;
    onClose: () => void;
    onDub: ComponentProps<typeof VideoDubbingPanel>["onConfirm"];
    onTranslate: ComponentProps<typeof VideoTranslationPanel>["onConfirm"];
    onSeparate: ComponentProps<typeof StemSeparationPanel>["onConfirm"];
};

export function CanvasSoundDialog({ node, allNodes, initialMode, onClose, onDub, onTranslate, onSeparate }: Props) {
    const video = node.type === CanvasNodeType.Video;
    const [mode, setMode] = useState<SoundMode>(initialMode);
    const [submitting, setSubmitting] = useState(false);
    const shared = { node, onClose, submitting, setSubmitting };
    return (
        <AppModal stageDocked open title={video ? "音频智能处理" : "人声分离"} width={video ? 700 : 520} footer={null}
            closable={!submitting} onCancel={() => { if (!submitting) onClose(); }}>
            <div className="thin-scrollbar flex max-h-[calc(100dvh-116px)] flex-col gap-3 overflow-y-auto text-xs @container max-sm:gap-2">
                {video && (
                    <>
                        <VideoPreview key={node.id} node={node} />
                        <Segmented block className="shrink-0" aria-label="声音处理方式" options={modes} disabled={submitting} value={mode} onChange={(value) => setMode(value as SoundMode)} />
                    </>
                )}
                {/* Keep separate drafts mounted. Only the active panel renders controls and requests a quote. */}
                {video && <VideoDubbingPanel {...shared} active={mode === "dubbing"} allNodes={allNodes} onConfirm={onDub} />}
                {video && <VideoTranslationPanel {...shared} active={mode === "translation"} onConfirm={onTranslate} />}
                <StemSeparationPanel {...shared} active={mode === "separation"} onConfirm={onSeparate} />
            </div>
        </AppModal>
    );
}
