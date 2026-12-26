import { useEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type MouseEvent } from "react";

import type { CanvasNodeData } from "@/types/canvas";

export function useCanvasTitleInput(editing: boolean, onCommit: (value: string) => void, onCancel: () => void) {
    const titleInputRef = useRef<HTMLInputElement>(null);
    const canceledRef = useRef(false);
    useEffect(() => {
        if (!editing) return;
        canceledRef.current = false;
        const commitOutsideInput = (event: PointerEvent) => {
            const input = titleInputRef.current;
            if (!input || !(event.target instanceof Node) || input.contains(event.target)) return;
            // 画布手势可能阻止鼠标默认失焦，主动触发同一条 onBlur 保存路径。
            input.blur();
        };
        window.addEventListener("pointerdown", commitOutsideInput, true);
        return () => window.removeEventListener("pointerdown", commitOutsideInput, true);
    }, [editing]);
    return {
        ref: titleInputRef,
        autoFocus: true,
        "data-canvas-no-zoom": "",
        onFocus: (event: FocusEvent<HTMLInputElement>) => {
            canceledRef.current = false;
            event.currentTarget.select();
        },
        onBlur: (event: FocusEvent<HTMLInputElement>) => { if (!canceledRef.current) onCommit(event.currentTarget.value); },
        onDoubleClick: (event: MouseEvent<HTMLInputElement>) => event.stopPropagation(),
        onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => {
            if (event.nativeEvent.isComposing || (event.key !== "Enter" && event.key !== "Escape")) return;
            event.preventDefault();
            event.stopPropagation();
            if (event.key === "Escape") {
                canceledRef.current = true;
                onCancel();
            } else {
                event.currentTarget.blur();
            }
        },
    };
}

export function useGroupTitleEditor(
    data: CanvasNodeData,
    renameSeq: number,
    disabled: boolean,
    onTitleChange: (nodeId: string, title: string) => void,
) {
    const [editing, setEditing] = useState(false);
    // A menu request is a one-time action. Saving, expanding or remounting
    // a group must not replay the last request.
    const previousSeq = useRef(renameSeq);
    useEffect(() => {
        if (disabled) setEditing(false);
        else if (renameSeq > 0 && renameSeq !== previousSeq.current) setEditing(true);
        previousSeq.current = renameSeq;
    }, [disabled, renameSeq]);

    const close = () => setEditing(false);
    const input = useCanvasTitleInput(editing, value => {
        close();
        const next = value.trim() || (data.metadata?.folder?.assetFolderId ? "未命名文件夹" : "未命名分组");
        if (!disabled && next !== data.title) onTitleChange(data.id, next);
    }, close);
    return {
        editing,
        startEditing: () => { if (!disabled) setEditing(true); },
        editorProps: {
            ...input,
            defaultValue: data.title,
            "aria-label": "分组名称",
            onMouseDown: (event: MouseEvent<HTMLInputElement>) => event.stopPropagation(),
        },
    };
}
