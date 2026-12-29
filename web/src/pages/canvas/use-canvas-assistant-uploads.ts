import { useCallback, useRef, useState } from "react";

import { assetLibraryQueryKey, assetPickerQueryKey } from "@/components/assets/asset-view-session";
import { createClientId } from "@/lib/client-id";
import { appQueryClient } from "@/lib/query-client";
import { formatQuotesForAssistantPrompt, mergeAssistantComposerQuotes, type AssistantComposerQuote } from "@/lib/canvas/canvas-agent-quote";
import type { AssistantAttachment } from "@/services/api/agent-assistant";
import { uploadAssistantAttachment } from "@/services/assistant-attachments";
import type { PendingAssistantUpload } from "./canvas-assistant-attachments";
import { ASSISTANT_ATTACHMENT_LIMIT } from "./canvas-assistant-copy";

type Options = {
    inputReady: boolean;
    readOnly: boolean;
    inputGenerationRef: { current: number };
    attachmentCountRef: { current: number };
    quotesRef: { current: AssistantComposerQuote[] };
    setAttachments: React.Dispatch<React.SetStateAction<AssistantAttachment[]>>;
    setQuotes: React.Dispatch<React.SetStateAction<AssistantComposerQuote[]>>;
    setInputError: (msg: string) => void;
};

export function useCanvasAssistantUploads({
    inputReady,
    readOnly,
    inputGenerationRef,
    attachmentCountRef,
    quotesRef,
    setAttachments,
    setQuotes,
    setInputError,
}: Options) {
    const [uploads, setUploads] = useState<PendingAssistantUpload[]>([]);
    const uploadsRef = useRef<PendingAssistantUpload[]>(uploads);
    uploadsRef.current = uploads;
    const cancelledIdsRef = useRef<Set<string>>(new Set());
    const pendingRef = useRef<((files: File[], opts?: { quoteId?: string; skipAssetLibrary?: boolean }) => void) | null>(null);

    const upload = useCallback(async (id: string, file: File, opts?: { quoteId?: string; skipAssetLibrary?: boolean }) => {
        const generation = inputGenerationRef.current;
        cancelledIdsRef.current.delete(id);
        setUploads((items) => items.map((item) => (item.id === id ? { ...item, busy: true, error: undefined } : item)));
        try {
            const attachment = await uploadAssistantAttachment(file, id, { skipAssetLibrary: opts?.skipAssetLibrary, silent: true });
            if (generation !== inputGenerationRef.current || cancelledIdsRef.current.has(id)) {
                cancelledIdsRef.current.delete(id);
                return;
            }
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
            if (generation !== inputGenerationRef.current || cancelledIdsRef.current.has(id)) {
                cancelledIdsRef.current.delete(id);
                return;
            }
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
        cancelledIdsRef.current.add(id);
        setUploads((items) => items.filter((value) => value.id !== id));
    }, []);

    const cancelAllUploads = useCallback(() => {
        for (const item of uploadsRef.current) cancelledIdsRef.current.add(item.id);
        setUploads([]);
    }, []);

    const cancelQuoteUploads = useCallback((quoteIds: readonly string[]) => {
        if (!quoteIds.length) return;
        const idSet = new Set(quoteIds);
        for (const item of uploadsRef.current) {
            if (item.quoteId && idSet.has(item.quoteId)) cancelledIdsRef.current.add(item.id);
        }
        setUploads((items) => items.filter((item) => !item.quoteId || !idSet.has(item.quoteId)));
    }, []);

    const removeQuote = useCallback((quoteId: string) => {
        const target = quotesRef.current.find((item) => item.id === quoteId);
        cancelQuoteUploads([quoteId]);
        setQuotes((items) => items.filter((item) => item.id !== quoteId));
        if (target?.attachmentResourceId) {
            setAttachments((items) => items.filter((a) => a.resourceId !== target.attachmentResourceId));
        }
    }, [cancelQuoteUploads, quotesRef, setAttachments, setQuotes]);

    const enqueueQuotesWithUploads = useCallback((
        incomingQuotes?: readonly AssistantComposerQuote[],
        quoteUploads?: ReadonlyArray<{ quoteId: string; file: File }>,
    ) => {
        const current = quotesRef.current;
        const next = incomingQuotes?.length ? mergeAssistantComposerQuotes(current, incomingQuotes) : current;
        const survivingIds = new Set(next.map((q) => q.id));
        const evicted = current.filter((q) => !survivingIds.has(q.id));
        if (evicted.length) {
            cancelQuoteUploads(evicted.map((q) => q.id));
            const evictedResourceIds = new Set(evicted.flatMap((q) => (q.attachmentResourceId ? [q.attachmentResourceId] : [])));
            if (evictedResourceIds.size) {
                setAttachments((items) => items.filter((a) => !evictedResourceIds.has(a.resourceId)));
            }
        }
        if (incomingQuotes?.length) {
            quotesRef.current = next;
            setQuotes(next);
        }
        if (quoteUploads?.length) {
            for (const entry of quoteUploads) {
                if (survivingIds.has(entry.quoteId)) {
                    addFiles([entry.file], { quoteId: entry.quoteId, skipAssetLibrary: true });
                }
            }
        }
    }, [addFiles, cancelQuoteUploads, quotesRef, setAttachments, setQuotes]);

    const retryUpload = useCallback((item: PendingAssistantUpload) => {
        void upload(item.id, item.file, { quoteId: item.quoteId, skipAssetLibrary: item.skipAssetLibrary });
    }, [upload]);

    const prepareAutoSendQuotes = useCallback(async (
        text: string,
        incomingQuotes?: readonly AssistantComposerQuote[],
        quoteUploads?: ReadonlyArray<{ quoteId: string; file: File }>,
    ): Promise<{
        prompt: string;
        attachments: AssistantAttachment[];
        nodeIds: string[];
        resourceReferences: Array<{ kind: "resource"; id: string }>;
    }> => {
        const uploadedAttachments: AssistantAttachment[] = [];
        const resourceByQuote = new Map<string, string>();
        if (quoteUploads?.length) {
            for (const entry of quoteUploads) {
                const attachment = await uploadAssistantAttachment(entry.file, createClientId(), { skipAssetLibrary: true, silent: true });
                uploadedAttachments.push(attachment);
                resourceByQuote.set(entry.quoteId, attachment.resourceId);
            }
        }
        const resolvedQuotes = (incomingQuotes || []).map((q) => {
            const rid = resourceByQuote.get(q.id);
            return rid ? { ...q, attachmentResourceId: rid } : q;
        });
        const nodeIds = [...new Set(resolvedQuotes.flatMap((q) => [...(q.nodeId ? [q.nodeId] : []), ...(q.nodeIds || [])]))];
        const resourceReferences = [...new Set(
            uploadedAttachments.flatMap((item) => ((!item.assetId && !item.nodeId) || item.kind === "file") && item.resourceId ? [item.resourceId] : []),
        )].map((id) => ({ kind: "resource" as const, id }));
        return {
            prompt: resolvedQuotes.length ? formatQuotesForAssistantPrompt(resolvedQuotes, text) : text,
            attachments: uploadedAttachments,
            nodeIds,
            resourceReferences,
        };
    }, []);

    return {
        uploads,
        setUploads,
        addFiles,
        removeUpload,
        cancelAllUploads,
        removeQuote,
        enqueueQuotesWithUploads,
        prepareAutoSendQuotes,
        retryUpload,
        pendingRef,
    };
}
