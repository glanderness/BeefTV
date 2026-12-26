import { useEffect, useId, useState, type FormEvent } from "react";
import { Upload, type UploadFile } from "@/components/ui/base/upload";
import { Select } from "@/components/ui/base/select";
import { isReferenceHTTPSLink } from "@/services/api/reference-link-replacement";
import { AppModal } from "@/components/ui/product/app-modal";
import { ChevronDown, FileImage, FileText, Link2, Music2, UploadCloud, X } from "lucide-react";

import { isAudioFile } from "@/lib/canvas/canvas-project-generation";
import { isScriptDocumentFile } from "@/lib/canvas/script-document-import";

import { CANVAS_UPLOAD_ACCEPT, isTextUploadFile, uploadNodeType } from "@/lib/canvas/canvas-file-upload";
import { Button } from "@/components/ui/base/buttons";
import { Input } from "@/components/ui/base/input";
import { useFeedback } from "@/components/ui/product/feedback";

const mediaTypes = [
    { value: "image", label: "图片" },
    { value: "video", label: "视频" },
    { value: "audio", label: "音频" },
] as const;

type MediaType = (typeof mediaTypes)[number]["value"];

type CanvasUploadModalProps = {
    open: boolean;
    onClose: () => void;
    onUpload: (files: File[]) => Promise<boolean>;
    onImportUrl: (url: string, kind: MediaType) => Promise<boolean>;
};

export function CanvasUploadModal({ open, onClose, onUpload, onImportUrl }: CanvasUploadModalProps) {
    const { message } = useFeedback();
    const linkPanelId = useId();
    const hintId = `${linkPanelId}-hint`;
    const [fileList, setFileList] = useState<UploadFile[]>([]);
    const [fileError, setFileError] = useState("");
    const [showLink, setShowLink] = useState(false);
    const [addingLink, setAddingLink] = useState(false);
    const [url, setUrl] = useState("");
    const [kind, setKind] = useState<MediaType>("image");
    const [linkError, setLinkError] = useState("");
    const [linkAdded, setLinkAdded] = useState(false);
    const validUrl = isReferenceHTTPSLink(url);
    const linkIssue = linkError || (url.trim() && !validUrl ? "请填写不含账号密码的 HTTPS 素材链接。" : "");

    useEffect(() => {
        if (!open) {
            setFileList([]);
            setFileError("");
            setShowLink(false);
            setAddingLink(false);
            setUrl("");
            setKind("image");
            setLinkError("");
            setLinkAdded(false);
        }
    }, [open]);

    const submitUrl = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        if (!validUrl || addingLink) return;
        setAddingLink(true);
        setLinkError("");
        setLinkAdded(false);
        try {
            if (await onImportUrl(url.trim(), kind)) {
                if (fileList.length) {
                    setUrl("");
                    setLinkAdded(true);
                } else {
                    onClose();
                }
            } else {
                setLinkError("未能添加链接，请检查链接后重试。");
            }
        } catch (error) {
            setLinkError(error instanceof Error ? error.message : "链接添加失败，请重试。");
        } finally {
            setAddingLink(false);
        }
    };

    const reportUnsupportedFiles = (files: File[]) => {
        const rejected = files.find((file) => !isCanvasUploadFile(file));
        setFileError(rejected ? `不支持「${rejected.name}」，请换一种文件格式。` : "");
    };

    const submitFiles = async () => {
        const files = fileList.flatMap((item) => item.originFileObj ? [item.originFileObj] : []);
        if (!files.length || addingLink) return;
        try {
            const pendingUpload = onUpload(files);
            onClose();
            await pendingUpload;
        } catch (error) {
            message.error(error instanceof Error ? error.message : "文件上传失败，请稍后重试");
        }
    };

    return (
        <AppModal
            variant="form"
            open={open}
            title="添加素材"
            width="min(520px, calc(100vw - 24px))"
            zIndex={1100}
            closable={!addingLink}
            keyboard={!addingLink}
            mask={{ closable: !addingLink }}
            onCancel={onClose}
            footer={<>
                <Button variant="text" disabled={addingLink} onClick={onClose}>取消</Button>
                <Button variant="primary" disabled={!fileList.length || addingLink} onClick={() => void submitFiles()}>
                    添加到画布{fileList.length ? `（${fileList.length}）` : ""}
                </Button>
            </>}
        >
            <div className="flex flex-col gap-3">
                <div>
                    <Upload.Dragger
                        accept={CANVAS_UPLOAD_ACCEPT}
                        multiple
                        disabled={addingLink}
                        fileList={fileList}
                        beforeUpload={(file, batch) => {
                            if (file === batch[0]) reportUnsupportedFiles(batch);
                            return isCanvasUploadFile(file) ? false : Upload.LIST_IGNORE;
                        }}
                        onDrop={(event) => reportUnsupportedFiles(Array.from(event.dataTransfer.files))}
                        onChange={({ fileList: nextFileList }) => setFileList(nextFileList)}
                        showUploadList={false}
                        styles={{
                            root: { display: "block", width: "100%" },
                            trigger: { borderColor: "var(--ui-edge)", borderRadius: "var(--r-lg)", background: "var(--ui-page)" },
                        }}
                    >
                        <div className="flex items-center gap-3 px-1 py-2 text-left">
                            <UploadCloud className="size-5 shrink-0 text-[var(--ui-body)]" aria-hidden="true" />
                            <div className="min-w-0">
                                <div className="font-medium text-foreground">选择文件或拖到这里</div>
                                <div className="mt-1 text-xs leading-5 text-[var(--ui-muted)]">图片、视频、音频、TXT、Markdown、Word</div>
                            </div>
                        </div>
                    </Upload.Dragger>
                    {fileError && <p role="alert" className="mt-2 text-xs text-destructive">{fileError}</p>}
                </div>

                {!!fileList.length && (
                    <div className="thin-scrollbar grid max-h-48 grid-cols-4 gap-2 overflow-y-auto min-[480px]:grid-cols-5" aria-label="已选文件">
                        {fileList.map((file) => (
                            <article key={file.uid} className="min-w-0 overflow-hidden rounded-md bg-muted">
                                <div className="relative aspect-square overflow-hidden">
                                    <CanvasUploadFilePreview file={file} />
                                    <button
                                        type="button"
                                        title={`移除 ${file.name}`}
                                        aria-label={`移除 ${file.name}`}
                                        disabled={addingLink}
                                        className="absolute right-1 top-1 grid size-6 place-items-center rounded-md bg-black/65 text-white hover:bg-black/80 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                                        onClick={() => setFileList((current) => current.filter((item) => item.uid !== file.uid))}
                                    >
                                        <X className="size-3.5" aria-hidden="true" />
                                    </button>
                                </div>
                                <div className="truncate px-2 py-1 text-xs text-[var(--ui-body)]" title={file.name}>{file.name}</div>
                            </article>
                        ))}
                    </div>
                )}

                <div data-canvas-no-zoom>
                    <button
                        type="button"
                        aria-expanded={showLink}
                        aria-controls={linkPanelId}
                        disabled={addingLink}
                        onClick={() => setShowLink((value) => !value)}
                        className="flex min-h-9 w-full items-center gap-2 rounded-md px-2 text-left text-sm text-[var(--ui-body)] hover:bg-[var(--ui-hover)] focus-visible:ring-2 focus-visible:ring-ring"
                    >
                        <Link2 className="size-4" aria-hidden="true" />
                        通过链接添加
                        <ChevronDown className={`ml-auto size-4 transition-transform motion-reduce:transition-none${showLink ? " rotate-180" : ""}`} aria-hidden="true" />
                    </button>
                    <div id={linkPanelId} hidden={!showLink}>
                        <form onSubmit={submitUrl} className="mt-2 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 min-[480px]:grid-cols-[minmax(0,1fr)_88px_auto]">
                            <Input
                                aria-label="在线素材地址"
                                aria-describedby={hintId}
                                className="col-span-full min-w-0 min-[480px]:col-span-1"
                                value={url}
                                onChange={(event) => {
                                    setUrl(event.target.value);
                                    setLinkError("");
                                    setLinkAdded(false);
                                }}
                                placeholder="https://…"
                                disabled={addingLink}
                                status={linkIssue ? "error" : undefined}
                                autoComplete="off"
                                inputMode="url"
                            />
                            <Select<MediaType>
                                aria-label="素材类型"
                                value={kind}
                                options={[...mediaTypes]}
                                disabled={addingLink}
                                onChange={(value) => {
                                    setKind(value);
                                    setLinkError("");
                                    setLinkAdded(false);
                                }}
                            />
                            <Button htmlType="submit" disabled={!validUrl || addingLink} loading={addingLink} style={{ height: 38 }}>添加链接</Button>
                            <p id={hintId} aria-live="polite" className={`col-span-full text-xs leading-5 ${linkIssue ? "text-destructive" : "text-[var(--ui-muted)]"}`}>
                                {linkIssue || (linkAdded ? "链接已添加，已选文件可继续添加。" : "使用可直接读取的 HTTPS 素材链接。")}
                            </p>
                        </form>
                    </div>
                </div>
            </div>
        </AppModal>
    );
}

function CanvasUploadFilePreview({ file }: { file: UploadFile }) {
    const source = file.originFileObj;
    const [previewUrl, setPreviewUrl] = useState("");

    useEffect(() => {
        if (!source || (!source.type.startsWith("image/") && !source.type.startsWith("video/"))) return;
        const objectUrl = URL.createObjectURL(source);
        setPreviewUrl(objectUrl);
        return () => URL.revokeObjectURL(objectUrl);
    }, [source]);

    if (source?.type.startsWith("image/") && previewUrl) {
        return <img src={previewUrl} alt={`预览：${file.name}`} className="size-full object-cover" />;
    }
    if (source?.type.startsWith("video/") && previewUrl) {
        return <video src={previewUrl} aria-label={`预览：${file.name}`} muted playsInline preload="metadata" className="size-full object-cover" />;
    }
    return (
        <div className="grid size-full place-items-center text-foreground/45">
            {source && (isTextUploadFile(source) || isScriptDocumentFile(source)) ? <FileText className="size-7" aria-hidden="true" /> : source && (source.type.startsWith("audio/") || isAudioFile(source)) ? <Music2 className="size-7" aria-hidden="true" /> : <FileImage className="size-7" aria-hidden="true" />}
        </div>
    );
}

function isCanvasUploadFile(file: File) {
    return Boolean(uploadNodeType(file)) || isScriptDocumentFile(file);
}
