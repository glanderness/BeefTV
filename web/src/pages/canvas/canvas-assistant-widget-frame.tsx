import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Wrench } from "lucide-react";

import { Button } from "@/components/ui/base/buttons";
import { AppModal } from "@/components/ui/product/app-modal";
import { useI18n } from "@/i18n";
import { workspacePalette } from "@/lib/workspace-palette";
import { useThemeStore } from "@/stores/use-theme-store";

// Inner widget CSP blocks all network/subresource requests; outer sandbox CSP adds frame-src 'none' / child-src 'none'
// so self-navigation (location.href, meta refresh, anchor navigation) is blocked at the outer frame boundary.
const INNER_WIDGET_CSP = [
    "default-src 'none'",
    "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'",
    "img-src data:",
    "font-src data:",
    "connect-src 'none'",
    "frame-src 'none'",
    "child-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    "object-src 'none'",
    "media-src 'none'",
    "worker-src 'none'",
    "manifest-src 'none'",
].join("; ");

const OUTER_SANDBOX_CSP = [
    "default-src 'none'",
    "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'",
    "frame-src 'none'",
    "child-src 'none'",
    "connect-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    "object-src 'none'",
].join("; ");

const MIN_FRAME_HEIGHT = 160;
const MAX_FRAME_HEIGHT = 640;
// Keep serialized UTF-8 payload safely under Go's 16 KiB request body ceiling alongside card metadata & note.
const MAX_BRIDGE_PAYLOAD_UTF8_BYTES = 10 * 1024;
const ALLOWED_INNER_TYPES = new Set(["resize", "state", "error", "escape"]);

export type WidgetDraftValue = {
    data: unknown;
    summary?: string;
};

export type WidgetPalette = {
    bg: string;
    surface: string;
    surface2: string;
    hover: string;
    ink: string;
    inkMuted: string;
    border: string;
    borderStrong: string;
    focus: string;
    accent: string;
    accentFg: string;
};

type Props = {
    title: string;
    html: string;
    initialState?: unknown;
    initialHeight?: number;
    disabled?: boolean;
    busy?: boolean;
    feedback?: string;
    expanded: boolean;
    onExpandedChange: (expanded: boolean) => void;
    canConfirm?: boolean;
    confirmLabel?: string;
    note?: string;
    onNoteChange?: (note: string) => void;
    onDraftChange?: (draft: WidgetDraftValue | null) => void;
    onIntentConfirm?: () => void;
    onConfirmSubmit?: () => Promise<boolean> | void;
    onSkip?: () => void;
    onRequestRepair: (errorMessage: string) => void;
};

function readCssVar(styles: CSSStyleDeclaration | null, name: string, fallback: string): string {
    if (!styles) return fallback;
    const value = styles.getPropertyValue(name).trim();
    return value || fallback;
}

export function readHostWidgetPalette(isDark: boolean): WidgetPalette {
    const styles =
        typeof window !== "undefined" && typeof document !== "undefined" && typeof window.getComputedStyle === "function"
            ? window.getComputedStyle(document.documentElement)
            : null;
    const fallback = isDark ? workspacePalette.dark : workspacePalette.light;
    return {
        bg: readCssVar(styles, "--ui-panel", fallback.panel),
        surface: readCssVar(styles, "--ui-control", fallback.control),
        surface2: readCssVar(styles, "--ui-selected", fallback.selected),
        hover: readCssVar(styles, "--ui-hover", fallback.hover),
        ink: readCssVar(styles, "--ui-ink", fallback.ink),
        inkMuted: readCssVar(styles, "--ui-muted", fallback.muted),
        border: readCssVar(styles, "--ui-line", fallback.line),
        borderStrong: readCssVar(styles, "--ui-edge", fallback.edge),
        focus: readCssVar(styles, "--ui-focus", fallback.focus),
        accent: readCssVar(styles, "--ui-ink", fallback.ink),
        accentFg: readCssVar(styles, "--ui-inverse", fallback.inverse),
    };
}

function safeInlineJSON(value: unknown): string {
    try {
        return JSON.stringify(value ?? null)
            .replace(/</g, "\\u003c")
            .replace(/>/g, "\\u003e")
            .replace(/&/g, "\\u0026")
            .replace(/\u2028/g, "\\u2028")
            .replace(/\u2029/g, "\\u2029");
    } catch {
        return "null";
    }
}

export function sanitizeAuthorWidgetHtml(rawHtml: string): string {
    const source = String(rawHtml || "").trim();
    if (!source) return "";
    if (typeof DOMParser !== "undefined") {
        try {
            const doc = new DOMParser().parseFromString(source, "text/html");
            doc.querySelectorAll("meta, base, link").forEach((el) => el.remove());
            const headParts: string[] = [];
            doc.head.querySelectorAll("style, script").forEach((el) => {
                headParts.push(el.outerHTML);
            });
            return `${headParts.join("\n")}${doc.body.innerHTML}`.trim();
        } catch {
            // Fall through to lightweight tag removal below in minimal test environments.
        }
    }
    return source
        .replace(/<!doctype\b[^>]*>/gi, "")
        .replace(/<\/?(?:html|head|body)\b[^>]*>/gi, "")
        .replace(/<(?:meta|base|link)\b[^>]*>/gi, "")
        .trim();
}

export function buildInnerWidgetSrcDoc({
    html,
    initialState,
    isDark,
    palette,
    locale = "zh-CN",
}: {
    html: string;
    initialState?: unknown;
    isDark: boolean;
    palette?: WidgetPalette;
    locale?: string;
}): string {
    const cleanBody = sanitizeAuthorWidgetHtml(html);
    const resolvedPalette = palette || readHostWidgetPalette(isDark);
    const stateJson = safeInlineJSON(initialState);
    const themeNameJson = safeInlineJSON(isDark ? "dark" : "light");
    const langAttr = locale === "en" ? "en" : "zh-CN";

    return `<!doctype html>
<html lang="${langAttr}">
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="${INNER_WIDGET_CSP}" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<style>
:root {
  color-scheme: ${isDark ? "dark" : "light"};
  --bg: ${resolvedPalette.bg};
  --surface: ${resolvedPalette.surface};
  --surface-2: ${resolvedPalette.surface2};
  --hover: ${resolvedPalette.hover};
  --ink: ${resolvedPalette.ink};
  --ink-muted: ${resolvedPalette.inkMuted};
  --border: ${resolvedPalette.border};
  --border-strong: ${resolvedPalette.borderStrong};
  --focus: ${resolvedPalette.focus};
  --accent: ${resolvedPalette.accent};
  --accent-fg: ${resolvedPalette.accentFg};
  --radius: 8px;
  --font-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
  --font-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
}
*, *::before, *::after { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  background: var(--bg);
  color: var(--ink);
  font-family: var(--font-sans);
  font-size: 13px;
  line-height: 1.5;
  overflow-x: hidden;
}
#beeftv-widget-root { padding: 12px; }
button, input, select, textarea { font: inherit; color: inherit; }
</style>
<script>
(function () {
  var cs = document.currentScript;
  if (cs && cs.parentNode) cs.parentNode.removeChild(cs);
  ["RTCPeerConnection", "webkitRTCPeerConnection", "mozRTCPeerConnection"].forEach(function (name) {
    try { Object.defineProperty(window, name, { value: undefined, writable: false, configurable: false }); } catch (_) {}
  });
  var port = null;
  var pending = [];
  var themeListeners = [];
  var currentTheme = ${themeNameJson};
  var stateTimer = null;
  var queuedState = null;
  var resizeRaf = 0;

  function emit(msg) {
    if (port) {
      try { port.postMessage(msg); } catch (_) {}
      return;
    }
    if (pending.length < 16) pending.push(msg);
  }

  function applyPalette(theme, pal) {
    currentTheme = theme === "dark" ? "dark" : "light";
    var root = document.documentElement;
    root.style.colorScheme = currentTheme;
    if (pal && typeof pal === "object") {
      if (pal.bg) root.style.setProperty("--bg", pal.bg);
      if (pal.surface) root.style.setProperty("--surface", pal.surface);
      if (pal.surface2) root.style.setProperty("--surface-2", pal.surface2);
      if (pal.hover) root.style.setProperty("--hover", pal.hover);
      if (pal.ink) root.style.setProperty("--ink", pal.ink);
      if (pal.inkMuted) root.style.setProperty("--ink-muted", pal.inkMuted);
      if (pal.border) root.style.setProperty("--border", pal.border);
      if (pal.borderStrong) root.style.setProperty("--border-strong", pal.borderStrong);
      if (pal.focus) root.style.setProperty("--focus", pal.focus);
      if (pal.accent) root.style.setProperty("--accent", pal.accent);
      if (pal.accentFg) root.style.setProperty("--accent-fg", pal.accentFg);
    }
    for (var i = 0; i < themeListeners.length; i++) {
      try { themeListeners[i](currentTheme); } catch (_) {}
    }
  }

  function onInit(ev) {
    var d = ev && ev.data;
    if (!d || typeof d !== "object" || d.type !== "beeftv-widget:init") return;
    if (!ev.ports || !ev.ports[0] || ev.source !== window.parent) return;
    window.removeEventListener("message", onInit);
    port = ev.ports[0];
    port.onmessage = function (pe) {
      var pd = pe && pe.data;
      if (pd && pd.type === "theme") applyPalette(pd.theme, pd.palette);
    };
    applyPalette(d.theme, d.palette);
    var queued = pending.splice(0, pending.length);
    for (var i = 0; i < queued.length; i++) {
      try { port.postMessage(queued[i]); } catch (_) {}
    }
  }
  window.addEventListener("message", onInit);

  document.addEventListener("click", function (ev) {
    var t = ev.target && ev.target.closest ? ev.target.closest("a[href]") : null;
    if (t) {
      ev.preventDefault();
      emit({ type: "error", message: "已拦截外部链接跳转（小工具仅离线运行）" });
    }
  }, true);

  window.addEventListener("keydown", function (ev) {
    if (ev.key === "Escape" && !ev.defaultPrevented && !ev.isComposing) {
      emit({ type: "escape" });
    }
  });

  window.addEventListener("error", function (ev) {
    var msg = (ev && (ev.message || (ev.error && ev.error.message))) || "Script error";
    emit({ type: "error", message: String(msg).slice(0, 240) });
  });
  window.addEventListener("unhandledrejection", function (ev) {
    var reason = ev && ev.reason;
    var msg = (reason && reason.message) ? reason.message : String(reason || "Unhandled rejection");
    emit({ type: "error", message: String(msg).slice(0, 240) });
  });
  window.addEventListener("securitypolicyviolation", function (ev) {
    var directive = (ev && ev.violatedDirective) || "csp";
    emit({ type: "error", message: "已拦截联网或越权操作 (" + directive + ")" });
  });

  var lastHeight = 0;
  function measureAndPost() {
    var wrap = document.getElementById("beeftv-widget-root");
    var h = wrap ? Math.ceil(wrap.getBoundingClientRect().height) : 0;
    if (h > 0 && Math.abs(h - lastHeight) >= 4) {
      lastHeight = h;
      emit({ type: "resize", height: h });
    }
  }
  function scheduleMeasure() {
    if (resizeRaf) return;
    resizeRaf = (typeof requestAnimationFrame === "function" ? requestAnimationFrame : setTimeout)(function () {
      resizeRaf = 0;
      measureAndPost();
    }, 16);
  }

  function flushState() {
    stateTimer = null;
    if (!queuedState) return;
    var payload = queuedState;
    queuedState = null;
    emit(payload);
  }

  window.beeftvWidget = Object.freeze({
    initialState: ${stateJson},
    get theme() { return currentTheme; },
    onThemeChange: function (cb) { if (typeof cb === "function") themeListeners.push(cb); },
    setState: function (data, summary) {
      queuedState = {
        type: "state",
        data: data,
        summary: typeof summary === "string" ? summary.slice(0, 240) : "",
        intentConfirm: false
      };
      if (!stateTimer) stateTimer = setTimeout(flushState, 40);
    },
    submit: function (data, summary) {
      if (stateTimer) { clearTimeout(stateTimer); stateTimer = null; }
      queuedState = null;
      emit({
        type: "state",
        data: data,
        summary: typeof summary === "string" ? summary.slice(0, 240) : "",
        intentConfirm: true
      });
    },
    resize: function (height) {
      var n = Number(height);
      if (Number.isFinite(n) && n > 0) emit({ type: "resize", height: Math.ceil(n) });
    }
  });

  window.addEventListener("DOMContentLoaded", function () {
    measureAndPost();
    var wrap = document.getElementById("beeftv-widget-root");
    if (typeof ResizeObserver === "function" && wrap) {
      var ro = new ResizeObserver(scheduleMeasure);
      ro.observe(wrap);
    }
    setTimeout(measureAndPost, 120);
  });
})();
</script>
</head>
<body>
<div id="beeftv-widget-root">${cleanBody}</div>
</body>
</html>`;
}

export function buildSandboxedWidgetSrcDoc({
    html,
    initialState,
    isDark,
    palette,
    locale = "zh-CN",
}: {
    html: string;
    initialState?: unknown;
    isDark: boolean;
    palette?: WidgetPalette;
    locale?: string;
}): string {
    const innerSrcDoc = buildInnerWidgetSrcDoc({ html, initialState, isDark, palette, locale });
    const innerJson = safeInlineJSON(innerSrcDoc);
    const resolvedPalette = palette || readHostWidgetPalette(isDark);

    return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="${OUTER_SANDBOX_CSP}" />
<style>
html, body, iframe {
  margin: 0;
  padding: 0;
  width: 100%;
  height: 100%;
  border: 0;
  display: block;
  overflow: hidden;
  background: ${resolvedPalette.bg};
}
</style>
</head>
<body>
<iframe id="beeftv-inner" sandbox="allow-scripts" referrerpolicy="no-referrer"></iframe>
<script>
(function () {
  var cs = document.currentScript;
  if (cs && cs.parentNode) cs.parentNode.removeChild(cs);
  var ALLOWED = { resize: 1, state: 1, error: 1, escape: 1 };
  var inner = document.getElementById("beeftv-inner");
  var hostPort = null;
  var innerPort = null;
  var innerLoads = 0;
  var lastTheme = { theme: ${safeInlineJSON(isDark ? "dark" : "light")}, palette: ${safeInlineJSON(resolvedPalette)} };

  function attachInnerPort() {
    if (!inner || !inner.contentWindow) return;
    if (innerPort) { try { innerPort.close(); } catch (_) {} innerPort = null; }
    var ch = new MessageChannel();
    innerPort = ch.port1;
    innerPort.onmessage = function (ev) {
      var d = ev && ev.data;
      if (!d || typeof d !== "object" || !ALLOWED[d.type]) return;
      if (hostPort) {
        try { hostPort.postMessage(d); } catch (_) {}
      }
    };
    try {
      inner.contentWindow.postMessage({
        type: "beeftv-widget:init",
        theme: lastTheme.theme,
        palette: lastTheme.palette
      }, "*", [ch.port2]);
    } catch (_) {}
  }

  window.addEventListener("securitypolicyviolation", function (ev) {
    var directive = (ev && ev.violatedDirective) || "frame-src";
    if (hostPort) {
      try { hostPort.postMessage({ type: "error", message: "已拦截小工具跳转外部页面 (" + directive + ")" }); } catch (_) {}
    }
  });

  inner.addEventListener("load", function () {
    innerLoads += 1;
    if (innerLoads === 1) {
      attachInnerPort();
      return;
    }
    if (innerPort) { try { innerPort.close(); } catch (_) {} innerPort = null; }
    if (inner && inner.parentNode) inner.parentNode.removeChild(inner);
    if (hostPort) {
      try { hostPort.postMessage({ type: "error", message: "已拦截小工具跳转外部页面，连接已自动断开。" }); } catch (_) {}
    }
  });

  function onHostInit(ev) {
    var d = ev && ev.data;
    if (!d || typeof d !== "object" || d.type !== "beeftv-widget:init") return;
    if (!ev.ports || !ev.ports[0] || ev.source !== window.parent) return;
    window.removeEventListener("message", onHostInit);
    hostPort = ev.ports[0];
    lastTheme = { theme: d.theme, palette: d.palette };
    hostPort.onmessage = function (pe) {
      var pd = pe && pe.data;
      if (!pd || pd.type !== "theme") return;
      lastTheme = { theme: pd.theme, palette: pd.palette };
      if (pd.palette && pd.palette.bg) {
        document.documentElement.style.background = pd.palette.bg;
        document.body.style.background = pd.palette.bg;
      }
      if (innerPort) {
        try { innerPort.postMessage({ type: "theme", theme: pd.theme, palette: pd.palette }); } catch (_) {}
      }
    };
    inner.srcdoc = ${innerJson};
  }
  window.addEventListener("message", onHostInit);
})();
</script>
</body>
</html>`;
}

function clampHeight(value: number | undefined): number {
    if (!Number.isFinite(value)) return 320;
    return Math.max(MIN_FRAME_HEIGHT, Math.min(MAX_FRAME_HEIGHT, Math.round(value as number)));
}

export function utf8ByteLength(text: string): number {
    if (typeof TextEncoder !== "undefined") {
        return new TextEncoder().encode(text).length;
    }
    return unescape(encodeURIComponent(text)).length;
}

export function safeBridgePayload(raw: unknown): unknown {
    try {
        const encoded = JSON.stringify(raw ?? null);
        if (utf8ByteLength(encoded) <= MAX_BRIDGE_PAYLOAD_UTF8_BYTES) return JSON.parse(encoded);
        return { _truncated: true, preview: encoded.slice(0, 400) };
    } catch {
        return null;
    }
}

export function CanvasAssistantWidgetFrame({
    title,
    html,
    initialState,
    initialHeight,
    disabled = false,
    busy = false,
    feedback,
    expanded,
    onExpandedChange,
    canConfirm = false,
    confirmLabel,
    note = "",
    onNoteChange,
    onDraftChange,
    onIntentConfirm,
    onConfirmSubmit,
    onSkip,
    onRequestRepair,
}: Props) {
    const { l, locale } = useI18n();
    const theme = useThemeStore((s) => s.theme);
    const isDark = theme === "dark";
    const isDarkRef = useRef(isDark);
    isDarkRef.current = isDark;

    const inlineIframeRef = useRef<HTMLIFrameElement>(null);
    const modalIframeRef = useRef<HTMLIFrameElement>(null);
    const activePortRef = useRef<MessagePort | null>(null);
    const loadCountRef = useRef(0);
    const latestDraftRef = useRef<WidgetDraftValue | null>(null);

    const disabledRef = useRef(disabled || busy);
    disabledRef.current = disabled || busy;
    const onDraftChangeRef = useRef(onDraftChange);
    onDraftChangeRef.current = onDraftChange;
    const onIntentConfirmRef = useRef(onIntentConfirm);
    onIntentConfirmRef.current = onIntentConfirm;
    const onExpandedChangeRef = useRef(onExpandedChange);
    onExpandedChangeRef.current = onExpandedChange;

    const [frameHeight, setFrameHeight] = useState(() => clampHeight(initialHeight));
    const [runtimeError, setRuntimeError] = useState<string | null>(null);
    const [modalSubmitting, setModalSubmitting] = useState(false);

    // Stabilize initialState across 15s SSE heartbeats so unchanged JSON never reloads the iframe.
    const initialStateKey = useMemo(() => safeInlineJSON(initialState), [initialState]);
    const hydratedStateRef = useRef<unknown>(initialState);
    const prevKeyRef = useRef<string>(`${html}::${initialStateKey}`);
    const currentCardKey = `${html}::${initialStateKey}`;
    if (prevKeyRef.current !== currentCardKey) {
        prevKeyRef.current = currentCardKey;
        latestDraftRef.current = null;
        hydratedStateRef.current = initialState;
    }

    // Re-seed from latest user draft only when switching between inline and expanded modal.
    const srcDoc = useMemo(() => {
        const seed = latestDraftRef.current !== null ? latestDraftRef.current.data : hydratedStateRef.current;
        const dark = isDarkRef.current;
        return buildSandboxedWidgetSrcDoc({
            html,
            initialState: seed,
            isDark: dark,
            palette: readHostWidgetPalette(dark),
            locale,
        });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [html, initialStateKey, expanded, locale]);

    // Close active MessagePort whenever switching between inline and modal or unmounting.
    useEffect(() => {
        loadCountRef.current = 0;
        if (activePortRef.current) {
            try { activePortRef.current.close(); } catch { /* ignore */ }
            activePortRef.current = null;
        }
        return () => {
            if (activePortRef.current) {
                try { activePortRef.current.close(); } catch { /* ignore */ }
                activePortRef.current = null;
            }
        };
    }, [srcDoc, expanded]);

    // Sync live theme changes to the active mounted iframe via private MessagePort.
    useEffect(() => {
        const port = activePortRef.current;
        if (!port) return;
        try {
            port.postMessage({
                type: "theme",
                theme: isDark ? "dark" : "light",
                palette: readHostWidgetPalette(isDark),
            });
        } catch {
            // ignore closed port
        }
    }, [isDark]);

    const handleFrameLoad = (mode: "inline" | "modal") => {
        if ((mode === "modal") !== expanded) return;
        const iframe = mode === "modal" ? modalIframeRef.current : inlineIframeRef.current;
        const win = iframe?.contentWindow;
        if (!win) return;

        loadCountRef.current += 1;
        if (loadCountRef.current > 1) {
            if (activePortRef.current) {
                try { activePortRef.current.close(); } catch { /* ignore */ }
                activePortRef.current = null;
            }
            setRuntimeError(l("检测到小工具异常跳转，已自动断开连接。", "Blocked unexpected navigation inside widget."));
            return;
        }

        if (activePortRef.current) {
            try { activePortRef.current.close(); } catch { /* ignore */ }
        }
        const channel = new MessageChannel();
        const hostPort = channel.port1;
        activePortRef.current = hostPort;
        hostPort.onmessage = (event: MessageEvent) => {
            if (activePortRef.current !== hostPort) return;
            const msg = event.data;
            if (!msg || typeof msg !== "object" || !ALLOWED_INNER_TYPES.has(String(msg.type))) return;
            if (msg.type === "resize") {
                if (mode === "inline") {
                    setFrameHeight(clampHeight(Number(msg.height)));
                }
                return;
            }
            if (msg.type === "escape") {
                if (mode === "modal") onExpandedChangeRef.current(false);
                return;
            }
            if (msg.type === "error") {
                const detail = String(msg.message || "").trim().slice(0, 240);
                if (detail) setRuntimeError(detail);
                return;
            }
            if (disabledRef.current) return;
            if (msg.type === "state") {
                const nextDraft: WidgetDraftValue = {
                    data: safeBridgePayload(msg.data),
                    summary: typeof msg.summary === "string" ? msg.summary.trim().slice(0, 240) : undefined,
                };
                latestDraftRef.current = nextDraft;
                onDraftChangeRef.current?.(nextDraft);
                if (msg.intentConfirm) {
                    onIntentConfirmRef.current?.();
                }
            }
        };

        const dark = isDarkRef.current;
        try {
            win.postMessage(
                {
                    type: "beeftv-widget:init",
                    theme: dark ? "dark" : "light",
                    palette: readHostWidgetPalette(dark),
                },
                "*",
                [channel.port2],
            );
        } catch {
            hostPort.close();
            if (activePortRef.current === hostPort) activePortRef.current = null;
        }
    };

    const handleModalConfirm = async () => {
        if (!onConfirmSubmit || modalSubmitting || disabled || busy || !canConfirm) return;
        setModalSubmitting(true);
        try {
            const ok = await onConfirmSubmit();
            if (ok !== false) {
                onExpandedChange(false);
            }
        } finally {
            setModalSubmitting(false);
        }
    };

    const errorBanner = runtimeError ? (
        <div className="dc-widget-error" role="alert">
            <div className="dc-widget-error-row">
                <AlertTriangle size={13} />
                <span className="dc-widget-error-text">{runtimeError}</span>
            </div>
            <button
                type="button"
                className="dc-mini-btn"
                disabled={disabled || busy}
                onClick={() => {
                    onExpandedChange(false);
                    onRequestRepair(runtimeError);
                }}
            >
                <Wrench size={12} />
                <span>{l("让助手修复这个小工具", "Ask assistant to fix")}</span>
            </button>
        </div>
    ) : null;

    return (
        <div className="dc-widget-shell">
            {!expanded ? (
                <div className={disabled || busy ? "dc-widget-iframe-wrap dc-widget-iframe-disabled" : "dc-widget-iframe-wrap"}>
                    <iframe
                        ref={inlineIframeRef}
                        title={title}
                        className="dc-widget-iframe"
                        style={{ height: `${frameHeight}px` }}
                        sandbox="allow-scripts"
                        referrerPolicy="no-referrer"
                        srcDoc={srcDoc}
                        onLoad={() => handleFrameLoad("inline")}
                    />
                </div>
            ) : (
                <div className="dc-widget-expanded-placeholder">
                    {l("正在大图窗口中操作，关闭后保留当前参数…", "Editing in expanded view; values stay synced when closed…")}
                </div>
            )}

            {!expanded ? errorBanner : null}

            <AppModal
                open={expanded}
                onCancel={() => onExpandedChange(false)}
                footer={null}
                width={820}
                title={title}
                destroyOnHidden
            >
                <div className="dc-widget-modal-body">
                    <div className={disabled || busy ? "dc-widget-iframe-wrap dc-widget-iframe-disabled" : "dc-widget-iframe-wrap"}>
                        <iframe
                            ref={modalIframeRef}
                            title={`${title} (expanded)`}
                            className="dc-widget-iframe dc-widget-iframe-modal"
                            sandbox="allow-scripts"
                            referrerPolicy="no-referrer"
                            srcDoc={srcDoc}
                            onLoad={() => handleFrameLoad("modal")}
                        />
                    </div>
                    {errorBanner}
                    {onNoteChange ? (
                        <input
                            type="text"
                            className="dc-input"
                            maxLength={1000}
                            disabled={disabled || busy}
                            placeholder={l("补充一句说明（可选）…", "Add a short note (optional)…")}
                            value={note}
                            onChange={(e) => onNoteChange(e.target.value)}
                        />
                    ) : null}
                    <div className="dc-widget-modal-footer">
                        {feedback ? <div className="canvas-assistant-meta canvas-assistant-failed" role="alert">{feedback}</div> : null}
                        <span className="dc-disclaimer dc-disclaimer-widget">
                            {l(
                                "本地离线运行，不读取账号、不直接扣费；实际生成前会再次向你确认费用。",
                                "Runs offline without account access or direct billing; paid steps still ask you first.",
                            )}
                        </span>
                        <div className="dc-footer">
                            {onConfirmSubmit ? (
                                <Button
                                    size="sm"
                                    variant="primary"
                                    loading={busy || modalSubmitting}
                                    disabled={!canConfirm || disabled}
                                    onClick={() => void handleModalConfirm()}
                                >
                                    {busy || modalSubmitting
                                        ? l("提交中…", "Submitting…")
                                        : (confirmLabel || l("采用此方案并继续", "Use this plan"))}
                                </Button>
                            ) : null}
                            {onSkip ? (
                                <Button
                                    size="sm"
                                    disabled={disabled || busy || modalSubmitting}
                                    onClick={() => {
                                        onExpandedChange(false);
                                        onSkip();
                                    }}
                                >
                                    {l("跳过，我直接打字说", "Skip and reply in chat")}
                                </Button>
                            ) : null}
                        </div>
                    </div>
                </div>
            </AppModal>
        </div>
    );
}
