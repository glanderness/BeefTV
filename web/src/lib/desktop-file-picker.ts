import { isSecondaryDesktopWindowRuntime } from "@/lib/desktop-shell";
import {
    getDesktopAppBinding,
    type DesktopFilePickerOptions,
    type DesktopPickedFilesResult,
    type DesktopRuntimeBinding,
} from "@/services/desktop-runtime";

type ListenerTarget = Pick<Document, "addEventListener" | "removeEventListener">;

export type DesktopFilePickerDependencies = {
    getBinding?: () => DesktopRuntimeBinding | undefined;
    isSecondaryWindow?: () => boolean;
    platform?: string;
    userAgent?: string;
    fetchFn?: typeof fetch;
    createDataTransfer?: () => DataTransfer;
};

type FileInputWithReactTracker = HTMLInputElement & {
    webkitdirectory?: boolean;
    _valueTracker?: { setValue?: (value: string) => void };
};

let installed: { target: ListenerTarget; listener: (event: MouseEvent) => void } | null = null;
let pickerInFlight = false;

export function isWindowsDesktopFilePickerEnvironment(deps?: DesktopFilePickerDependencies): boolean {
    const platform = deps && "platform" in deps
        ? (deps.platform ?? "")
        : typeof navigator !== "undefined" ? navigator.platform : "";
    const userAgent = deps && "userAgent" in deps
        ? (deps.userAgent ?? "")
        : typeof navigator !== "undefined" ? navigator.userAgent : "";
    if (!/win/i.test(`${platform} ${userAgent}`)) {
        return false;
    }
    const binding = deps?.getBinding ? deps.getBinding() : getDesktopAppBinding();
    if (typeof binding?.PickLocalFiles === "function") {
        return true;
    }
    const isSecondary = deps?.isSecondaryWindow ? deps.isSecondaryWindow() : isSecondaryDesktopWindowRuntime();
    return isSecondary;
}

export function isInterceptableFileInputTarget(target: unknown): target is FileInputWithReactTracker {
    if (!target || typeof target !== "object") return false;
    const input = target as Partial<FileInputWithReactTracker>;
    if (typeof input.tagName !== "string" || input.tagName.toUpperCase() !== "INPUT") return false;
    const rawType = typeof input.type === "string"
        ? input.type
        : typeof input.getAttribute === "function" ? input.getAttribute("type") : "";
    if ((rawType || "").toLowerCase() !== "file") return false;
    if (input.disabled) return false;
    if (input.webkitdirectory || (typeof input.hasAttribute === "function" && input.hasAttribute("webkitdirectory"))) {
        return false;
    }
    if (input.dataset?.nativeFilePicker === "bypass") return false;
    return true;
}

async function requestNativePickedFiles(
    options: DesktopFilePickerOptions,
    deps?: DesktopFilePickerDependencies,
): Promise<{ result: DesktopPickedFilesResult; streamPrefix: string }> {
    const binding = deps?.getBinding ? deps.getBinding() : getDesktopAppBinding();
    if (typeof binding?.PickLocalFiles === "function") {
        return {
            result: await binding.PickLocalFiles(options),
            streamPrefix: "/__desktop/picked-file/",
        };
    }

    const fetchFn = deps?.fetchFn ?? globalThis.fetch;
    const response = await fetchFn("/__window/pick-local-files", {
        method: "POST",
        credentials: "same-origin",
        headers: {
            "Content-Type": "application/json",
            "X-Beeftv-Window-Bridge": "1",
        },
        body: JSON.stringify(options),
    });
    const payload = (await response.json().catch(() => null)) as DesktopPickedFilesResult | { msg?: string } | null;
    if (!response.ok || !payload || typeof (payload as DesktopPickedFilesResult).cancelled !== "boolean") {
        const message = (payload && "msg" in payload && typeof payload.msg === "string" && payload.msg) || "打开文件选择器失败";
        throw new Error(message);
    }
    return {
        result: payload as DesktopPickedFilesResult,
        streamPrefix: "/__window/picked-file/",
    };
}

export async function triggerNativeDesktopFilePicker(
    input: FileInputWithReactTracker,
    deps?: DesktopFilePickerDependencies,
): Promise<void> {
    if (pickerInFlight) return;
    pickerInFlight = true;
    try {
        const title = (typeof input.getAttribute === "function" ? input.getAttribute("aria-label") : null)?.trim() || "";
        const { result, streamPrefix } = await requestNativePickedFiles(
            {
                title,
                accept: input.accept || "",
                multiple: Boolean(input.multiple),
            },
            deps,
        );

        if (result.cancelled || !result.files?.length) {
            if (input.isConnected !== false) {
                input.dispatchEvent(new Event("cancel", { bubbles: false }));
            }
            return;
        }

        const fetchFn = deps?.fetchFn ?? globalThis.fetch;
        const files: File[] = [];
        for (const entry of result.files) {
            const response = await fetchFn(`${streamPrefix}${encodeURIComponent(entry.token)}`, {
                credentials: "same-origin",
            });
            if (!response.ok) {
                throw new Error(`读取所选文件失败 (${response.status})`);
            }
            const blob = await response.blob();
            files.push(
                new File([blob], entry.name, {
                    type: entry.mimeType || blob.type || "application/octet-stream",
                    lastModified: entry.lastModified || Date.now(),
                }),
            );
        }

        if (input.isConnected === false) {
            return;
        }

        const dt = deps?.createDataTransfer ? deps.createDataTransfer() : new DataTransfer();
        for (const file of files) {
            dt.items.add(file);
        }
        input.files = dt.files;
        // Reset React's internal tracker so re-selecting the same file name still fires onChange.
        input._valueTracker?.setValue?.("");
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
    } finally {
        pickerInFlight = false;
    }
}

/**
 * Intercepts `<input type="file">` clicks in Windows desktop builds and routes
 * them through Wails' native OS file dialog so WebView2 never opens its in-proc
 * file modal (which crashes on some Windows 11 + WebView2 159 environments).
 */
export function installDesktopFilePickerGuard(
    target: ListenerTarget | undefined = typeof document === "undefined" ? undefined : document,
    deps?: DesktopFilePickerDependencies,
): () => void {
    if (!target) return () => undefined;
    if (installed) return uninstallDesktopFilePickerGuard;

    const listener = (event: MouseEvent) => {
        if (event.defaultPrevented) return;
        if (!isWindowsDesktopFilePickerEnvironment(deps)) return;
        if (!isInterceptableFileInputTarget(event.target)) return;

        event.preventDefault();
        const input = event.target;
        void triggerNativeDesktopFilePicker(input, deps).catch((error) => {
            console.error("打开系统文件选择框失败:", error);
        });
    };

    target.addEventListener("click", listener, true);
    installed = { target, listener };
    return uninstallDesktopFilePickerGuard;
}

export function uninstallDesktopFilePickerGuard() {
    if (!installed) return;
    installed.target.removeEventListener("click", installed.listener, true);
    installed = null;
}
