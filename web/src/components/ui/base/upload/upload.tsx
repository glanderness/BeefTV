import { X } from "lucide-react";
import { useRef, useState, type CSSProperties, type DragEvent, type KeyboardEvent, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import "./upload.css";

export const UPLOAD_LIST_IGNORE = "__CELADON_UPLOAD_LIST_IGNORE__";

export interface UploadFile {
    uid: string;
    name: string;
    size?: number;
    type?: string;
    lastModified?: number;
    originFileObj?: File;
    status?: "done" | "uploading" | "error" | "removed";
}

export interface UploadChangeParam {
    file: UploadFile;
    fileList: UploadFile[];
}

export interface UploadProps {
    id?: string;
    accept?: string;
    multiple?: boolean;
    disabled?: boolean;
    fileList?: UploadFile[];
    defaultFileList?: UploadFile[];
    maxCount?: number;
    showUploadList?: boolean;
    beforeUpload?: (file: File, fileList: File[]) => boolean | string | Promise<boolean | string>;
    onChange?: (info: UploadChangeParam) => void;
    onDrop?: (event: DragEvent<HTMLDivElement>) => void;
    styles?: { root?: CSSProperties; trigger?: CSSProperties };
    className?: string;
    style?: CSSProperties;
    "aria-required"?: boolean | "true" | "false";
    "aria-invalid"?: boolean | "true" | "false";
    "aria-describedby"?: string;
    children?: ReactNode;
}

let uidCounter = 0;

function toUploadFile(file: File): UploadFile {
    uidCounter += 1;
    return {
        uid: `celadon-upload-${Date.now()}-${uidCounter}`,
        name: file.name,
        size: file.size,
        type: file.type,
        lastModified: file.lastModified,
        originFileObj: file,
        status: "done",
    };
}

function UploadDragger(rawProps: UploadProps) {
    const {
        id,
        accept,
        multiple = false,
        disabled = false,
        fileList: controlledFileList,
        defaultFileList = [],
        maxCount,
        showUploadList = true,
        beforeUpload,
        onChange,
        onDrop,
        styles,
        className,
        style,
        "aria-required": ariaRequired,
        "aria-invalid": ariaInvalid,
        "aria-describedby": ariaDescribedBy,
        children,
    } = rawProps;

    const isControlled = Object.prototype.hasOwnProperty.call(rawProps, "fileList");
    const [uncontrolledList, setUncontrolledList] = useState<UploadFile[]>(defaultFileList);
    const currentList = isControlled ? (controlledFileList ?? []) : uncontrolledList;
    const currentListRef = useRef<UploadFile[]>(currentList);
    currentListRef.current = currentList;
    const [dragging, setDragging] = useState(false);
    const inputRef = useRef<HTMLInputElement | null>(null);

    const commitList = (nextList: UploadFile[], lastFile: UploadFile) => {
        currentListRef.current = nextList;
        if (!isControlled) setUncontrolledList(nextList);
        onChange?.({ file: lastFile, fileList: nextList });
    };

    const processFiles = async (batch: File[]) => {
        if (disabled || batch.length === 0) return;
        const accepted: UploadFile[] = [];
        for (const file of batch) {
            if (beforeUpload) {
                try {
                    const verdict = await beforeUpload(file, batch);
                    if (verdict === UPLOAD_LIST_IGNORE) continue;
                } catch {
                    continue;
                }
            }
            accepted.push(toUploadFile(file));
        }
        if (accepted.length === 0) return;
        let nextList = [...currentListRef.current, ...accepted];
        if (maxCount !== undefined && maxCount > 0) {
            nextList = nextList.slice(-maxCount);
        }
        commitList(nextList, accepted[accepted.length - 1]!);
    };

    const openPicker = () => {
        if (disabled) return;
        inputRef.current?.click();
    };

    const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        if (disabled) return;
        if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            openPicker();
        }
    };

    const handleDrop = (event: DragEvent<HTMLDivElement>) => {
        event.preventDefault();
        setDragging(false);
        if (disabled) return;
        onDrop?.(event);
        const batch = Array.from(event.dataTransfer?.files ?? []);
        void processFiles(batch);
    };

    const removeFile = (target: UploadFile) => {
        if (disabled) return;
        const nextList = currentList.filter((item) => item.uid !== target.uid);
        commitList(nextList, { ...target, status: "removed" });
    };

    return (
        <div data-slot="upload" className={cn(className)} style={{ ...styles?.root, ...style }}>
            <div
                role="button"
                tabIndex={disabled ? -1 : 0}
                aria-disabled={disabled || undefined}
                data-slot="upload-dragger"
                data-disabled={disabled ? "true" : undefined}
                data-dragging={dragging ? "true" : undefined}
                style={styles?.trigger}
                onClick={openPicker}
                onKeyDown={handleKeyDown}
                onDragEnter={(event) => {
                    event.preventDefault();
                    if (!disabled) setDragging(true);
                }}
                onDragOver={(event) => {
                    event.preventDefault();
                    if (!disabled) setDragging(true);
                }}
                onDragLeave={(event) => {
                    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
                    setDragging(false);
                }}
                onDrop={handleDrop}
            >
                <input
                    ref={inputRef}
                    id={id}
                    type="file"
                    data-slot="upload-input"
                    accept={accept}
                    multiple={multiple}
                    disabled={disabled}
                    aria-required={ariaRequired}
                    aria-invalid={ariaInvalid}
                    aria-describedby={ariaDescribedBy}
                    onClick={(event) => event.stopPropagation()}
                    onChange={(event) => {
                        const batch = Array.from(event.target.files ?? []);
                        event.target.value = "";
                        void processFiles(batch);
                    }}
                />
                {children}
            </div>
            {showUploadList && currentList.length > 0 ? (
                <ul data-slot="upload-list" aria-label="已选文件列表">
                    {currentList.map((item) => (
                        <li key={item.uid} data-slot="upload-list-item">
                            <span data-slot="upload-list-name" title={item.name}>{item.name}</span>
                            <button
                                type="button"
                                data-slot="upload-list-remove"
                                aria-label={`移除 ${item.name}`}
                                disabled={disabled}
                                onClick={() => removeFile(item)}
                            >
                                <X size={13} aria-hidden="true" />
                            </button>
                        </li>
                    ))}
                </ul>
            ) : null}
        </div>
    );
}

export const Upload = Object.assign(UploadDragger, {
    Dragger: UploadDragger,
    LIST_IGNORE: UPLOAD_LIST_IGNORE,
});
