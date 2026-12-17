import { useCallback, useRef, useState } from "react";

import { assetLibraryQueryKey, assetPickerQueryKey } from "@/components/assets/asset-view-session";
import { createClientId } from "@/lib/client-id";
import { appQueryClient } from "@/lib/query-client";
import type { AssistantComposerQuote } from "@/lib/canvas/canvas-agent-quote";
import type { AssistantAttachment } from "@/services/api/agent-assistant";
import { uploadAssistantAttachment } from "@/services/assistant-attachments";
import type { PendingAssistantUpload } from "./canvas-assistant-attachments";
import { ASSISTANT_ATTACHMENT_LIMIT } from "./canvas-assistant-copy";

type Options = {
    inputReady: boolean;
    readOnly: boolean;
    inputGenerationRef: { current: number };
    attachmentCountRef: { current: number };
    setAttachments: React.Dispatch<React.SetStateAction<AssistantAttachment[]>>;
    setQuotes: React.Dispatch<React.SetStateAction<AssistantComposerQuote[]>>;
    setInputError: (msg: string) => void;
};

export function useCanvasAssistantUploads({
    inputReady,
    readOnly,
    inputGenerationRef,
    attachmentCountRef,
    setAttachments,
    setQuotes,
    setInputError,
}: Options) {
    const [uploads, setUploads] = useState<PendingAssistantUpload[]>([]);
    const pendingRef = useRef<((files: File[], opts?: { quoteId?: string; skipAssetLibrary?: boolean }) => void) | null>(null);

    const upload = useCallback(async (id: string, file: File, opts?: { quoteId?: string; skipAssetLibrary?: boolean }) => {
        const generation = inputGenerationRef.current;
        setUploads((items) => items.map((item) => (item.id === id ? { ...item, busy: true, error: undefined } : item)));
        try {
            const attachment = await uploadAssistantAttachment(file, id, { skipAssetLibrary: opts?.skipAssetLibrary, silent: true });
            if (generation !== inputGenerationRef.current) return;
            if (attachment.kind !== "file" && !opts?.skipAssetLibrary) {
                void appQueryClient.invalidateQueries({ queryKey: assetLibraryQueryKey() });
                void appQueryClient.invalidateQueries({ queryKey: assetPickerQueryKey() });
            }
            setAttachments((items) => [...items, attachment]);
            if (opts?.quoteId) {
                setQuotes((items) => items.map((q) => (q.id === opts.quoteId ? { ...q, attachmentResourceId: attachment.resourceId } : q)));
            }
            setUploads((items) => items.filter((item) => item.id !== id));
        } catch (error) {
            if (generation !== inputGenerationRef.current) return;
            setUploads((items) =>
                items.map((item) =>
                    item.id === id ? { ...item, busy: false, error: error instanceof Error ? error.message : "上传没有完成" } : item,
                ),
            );
        }
    }, [inputGenerationRef, setAttachments, setQuotes]);

    const addFiles = useCallback((files: File[], opts?: { quoteId?: string; skipAssetLibrary?: boolean }) => {
        if (readOnly || !inputReady) return;
        if (attachmentCountRef.current + files.length > ASSISTANT_ATTACHMENT_LIMIT) {
            setInputError(`一次最多添加 ${ASSISTANT_ATTACHMENT_LIMIT} 个文件或素材`);
            return;
        }
        setInputError("");
        attachmentCountRef.current += files.length;
        const entries: PendingAssistantUpload[] = files.map((file) => ({
            id: createClientId(),
            file,
            busy: true,
            quoteId: opts?.quoteId,
            skipAssetLibrary: opts?.skipAssetLibrary,
        }));
        setUploads((items) => [...items, ...entries]);
        entries.forEach((item) => void upload(item.id, item.file, opts));
    }, [attachmentCountRef, inputReady, readOnly, setInputError, upload]);

    pendingRef.current = addFiles;

    const removeUpload = useCallback((id: string) => {
        setUploads((items) => items.filter((value) => value.id !== id));
    }, []);

    const retryUpload = useCallback((item: PendingAssistantUpload) => {
        void upload(item.id, item.file, { quoteId: item.quoteId, skipAssetLibrary: item.skipAssetLibrary });
    }, [upload]);

    return { uploads, setUploads, addFiles, removeUpload, retryUpload, pendingRef };
}
