import type { AppChangelogEntry } from "@/components/layout/app-changelog.zh";
import { appChangelogZh } from "@/components/layout/app-changelog.zh";
import { getActiveLocale, type AppLocale } from "@/i18n";

/** English release summaries for the in-app What's New & Changelog modal. */
export const appChangelogEn: AppChangelogEntry[] = [
    {
        version: "v3.2.0",
        featured: true,
        highlights: [
            {
                title: "Sharper video reverse-prompting in two clicks",
                summary: "Upgraded default review & reverse-prompting to Coze 2.2 Turbo with much stronger camera-motion accuracy. Skip the setup modal, pick a target video model for AI rewrite, and spawn a video node directly.",
                badge: "Reverse Prompt",
                icon: "studio",
            },
            {
                title: "Video-only mute toggle & automatic 24fps normalization",
                summary: "Mute reference videos with one click to stop voice bleed when swapping dialogue; common 23.976fps clips now auto-normalize to 24fps for HappyWan and Seedance 2.5 without failing.",
                badge: "Reliability",
                icon: "assets",
            },
            {
                title: "Inline assistant comments, interactive widgets & hot reload",
                summary: "Highlight any assistant reply to comment in place, use interactive decision widgets, and apply newly edited skills or installed plugins immediately without restarting.",
                badge: "Assistant",
                icon: "assistant",
            },
            {
                title: "3D cinema camera presets, in-place audio trim & cleaner toolbars",
                summary: "Added cinema camera presets and keyframe paths in 3D Director, in-place audio trimming on canvas, silent timeline autosave, and a streamlined node toolbar with a pinned download button.",
                badge: "Polish",
                icon: "studio",
            },
        ],
        changes: [
            "Streamlined video reverse-prompting: upgraded default vision model to Coze 2.2 Turbo (configurable in Settings); removed the pre-run modal and simplified results into a 3-part card with model-native AI rewrite for Seedance 2.5, HappyWan, MiniMax H3, Kling 4.5, and Wan 3.0.",
            "Higher reliability for video remakes: added a video-only mute toggle on reference videos to prevent audio bleed; fixed analysis failures on clips slightly over 15s, automatic 24fps normalization for sub-24fps references, and multi-shot rewrite truncation.",
            "Assistant upgrades: highlight text in assistant messages to comment in place, interactive offline decision widgets styled in classic monochrome, live skill/plugin reload without restart, and crash-resilient resume for local scripts and timeline renders.",
            "3D Director & editing improvements: added cinema camera presets, keyframe paths, actor arcs, and cleaner matte clay exports; added in-place canvas audio trimming, silent timeline autosave, and a persistent export result bar.",
            "Workspace polish & compatibility: added MiniMax H3 video local edit support (0–3 reference images), cleaner video/image floating toolbars with pinned downloads, inline trash actions, one-click feedback, cloud refund checks for canceled tasks, cloud-synced model/language preferences, and Volcengine TOS / Qiniu Kodo S3 support.",
        ],
    },
    {
        version: "v3.1.0",
        featured: true,
        highlights: [
            {
                title: "More intuitive 3D Director Stage with local model import",
                summary: "Generate 3D props with Doubao, import local .glb/.gltf props for free and drag them directly on stage, keep a live camera PiP window in the corner, launch interactive tutorials, and send shots back to the canvas at $0.",
                badge: "Stage Upgrade",
                icon: "studio",
            },
            {
                title: "Mureka v9.5 music creation & streamlined mode bar",
                summary: "Create songs from an idea or lyrics, instrumentals, lyric-swap covers, and video soundtracks. Connect audio to switch straight to cover mode with inline lyrics, or connect video to score it directly.",
                badge: "New Model",
                icon: "assistant",
            },
            {
                title: "Interactive decision cards & live canvas takeover",
                summary: "The Assistant now surfaces clickable cards when you need to decide or pick images. Click \"Take Over\" anytime to edit nodes yourself — when you hand control back, the Assistant preserves your edits.",
                badge: "Smoother Flow",
                icon: "assistant",
            },
            {
                title: "Multi-track overlays, PiP & box-select comments",
                summary: "Edit with transparent cards and circular or rounded picture-in-picture layers you can drag and resize. Drag a box on the canvas, viewer, or timeline to attach the crop and timestamp to an Assistant note.",
                badge: "Editing Upgrade",
                icon: "assets",
            },
        ],
        changes: [
            "3D Director Stage overhaul: separated 3D Props from the single \"Export to Canvas\" action ($0 free export inside the dialog); added manual character anchor binding, free local .glb/.gltf prop import with direct viewport dragging, a corner camera PiP preview, multi-shot playback, one-sentence auto blocking, and 5 interactive walkthroughs. Previs videos now export as 30fps MP4 by default.",
            "Added Mureka Music v9.5: simplified disconnected mode controls to Idea / Lyrics plus an Instrumental toggle; connecting reference audio or video automatically switches to Cover / Soundtrack mode. Inline lyrics and text-node bindings catch empty lyrics before submitting, and duration presets match model limits (120–300s default).",
            "Assistant upgrades: 5 interactive decision card types (Q&A, missing assets, image picks, version compare, and plan approval), live canvas takeover that preserves your edits on handback, cleaner auto-run popovers and chat cards, and an upgraded core runtime.",
            "Editing & review improvements: multiple overlay tracks plus circular, rounded, and rectangular PiP layers (supported in rendered MP4 exports and CapCut/Jianying draft exports with position, scale, and opacity); unified box-select commenting across canvas, viewer, and timeline; fixed black half-frame timeline previews and hidden error details on short failed cards.",
            "Canvas & Assets polish: @ references in prompts automatically place and wire nodes onto the canvas; Cmd/Ctrl-clicking a chip jumps to the source node with a one-click \"Back to previous view\" action; personal library and generation history are cleanly separated with Select All / Select All Loaded batch actions.",
            "Pricing, balance & ecosystem updates: unified balance card in the bottom-left and collapsed canvas toolbar; real-time server-side quotes (shows \"Quote unavailable\" when temporarily unreachable); local HTTP mode for external tools; clearer upstream error attribution; and expanded English Web Edition UI with USD billing.",
        ],
    },
    {
        version: "v3.0.6",
        changes: [
            "Major performance boost on large canvases: dragging and panning 30+ shot boards stays smooth with lightweight rendering for static edges, large tables, and group frames; faster progressive thumbnails and automatic hardware acceleration on very large boards.",
            "One-click Viral Remake loop: streamlined two-row controls to swap Subject/Product and Scene/Style separately, plus a $0 \"Build Remake Group\" action that creates draft anchors, video drafts (480p preview when supported), and wiring automatically. Right-click a ready group to send all videos straight to the timeline.",
            "Added 3 official fillable remake group templates (via Asset Tray -> Templates or Video Remake -> Apply Remake Template) that avoid overlapping group title bars, plus Assistant entry, pre-submit prompt reminders, and long-video timeout and loudness fixes.",
            "Added English and Chinese UI switching under Settings -> General -> Language. The signed-out Web Edition home now matches the desktop creation launchpad and live showcase wall, preserving drafts across sign-in.",
            "Simplified the Assistant auto-run control to a compact icon button (hover for cap, click to adjust), unified official model names across pickers and billing logs, and fixed brief \"No assistant model\" flashes after sign-in.",
        ],
    },
    {
        version: "v3.0.5",
        changes: [
            "Added 3 one-click Viral Remake helpers: auto-split videos into <=15s or <=30s segments, reverse-prompt alignment for MiniMax H3 and Kling 4.5 (locking aspect ratio and clip duration), and timeline Beat-Snap trimming with 0.1s audio crossfades (undo supported).",
            "Upgraded fast-cut shot breakdowns, up to 180s full-video review, cross-shot character consistency, and MiniMax H3 prompting guides.",
            "Reference shelf now separates Entity Cards from ordinary reference images so they do not overwrite each other; 3D previs models moved to their own dedicated category and picker.",
            "Account balance refreshes automatically after tasks finish; Settings -> Account & Quotas now shows usage, billing details, top-ups, and credit expiration in place.",
            "Refreshed UI polish and motion fluidity across the workspace, adding auto-pan at canvas edges, safe spacebar-hand release on blur, smoother loading states, live Assistant tool progress, and layout fixes for overlapping group frames.",
            "Video upscaling now auto-selects compatible models by duration limit with clear failure reasons and long-task progress; fixed missing macOS transition/speed filters and external tool reconnection edge cases.",
        ],
    },
    {
        version: "v3.0.4",
        changes: [
            "Desktop timeline now supports one-click export to CapCut and Jianying drafts, either standalone from the Export dropdown or alongside MP4 rendering.",
            "Simplified Entity Cards: edit and save directly without unlocking first; replaced lock state with an opt-in \"Allow AI edits\" toggle (off by default); merged Appearance fields; typing @Name auto-wires references.",
            "Smarter canvas ergonomics: new nodes auto-wire references in a fan layout to avoid overlap, warn early about missing references, and support replaceable slots in saved group templates.",
            "Windows installer now prefers a non-system drive for data initialization and offers a disk-space migration hint in Settings; fixed empty-file upload errors on certain Windows environments.",
            "Fixed false unsaved warnings right after canvas edits, stuck approval cards, false billing-risk notices on unsent requests, and redundant video probe requests.",
        ],
    },
    {
        version: "v3.0.3",
        changes: [
            "Quieter light and dark canvas themes, thumbnail filmstrips on timeline video/image tracks, and grouped editing toolbars.",
            "Unified in-progress task cards and redesigned Task Details dialog with 4-step progress and clear no-double-charge / auto-refund reassurance.",
            "Fixed scroll-zoom flicker, accidental Ask Assistant popovers, and multi-select toolbar overlap; prompt box remembers manual resize height (double-click to reset).",
            "Upgraded the built-in Assistant runtime for better prompt-cache hit rates, multi-turn stability, and faster cloud asset reuse.",
        ],
    },
    {
        version: "v3.0.2",
        changes: [
            "Connected the built-in Assistant to the unified provider model picker with custom text channels, batch model toggles, and multi-asset side-by-side review.",
            "Fixed crashes when batch-downloading generation history (now picks one destination folder once) and batch generation errors on older systems.",
            "Fixed macOS fullscreen top-bar linger, light-mode contrast, and popover collision issues; task status now clearly distinguishes Queued vs Processing.",
        ],
    },
    {
        version: "v3.0.1",
        changes: [
            "Fixed generation errors caused by stale parameters left over when switching models on image and video nodes, with clearer parameter hints on failure.",
            "Fixed Kling Long Image failing when generated with default mode settings.",
            "Fixed MiniMax H3 prompt-enhancement mode resetting after switching away and back.",
        ],
    },
    {
        version: "v3.0.0",
        featured: true,
        highlights: [
            {
                title: "Canvas groups are now workflows",
                summary: "Box-select nodes into a collapsible group to save space, then hit Run to execute wired batches in dependency order — or Run Selected on loose nodes directly.",
                badge: "3.0 Core",
                icon: "studio",
            },
            {
                title: "Cross-project group templates & drag-to-share",
                summary: "Right-click any group to save it as a reusable template (strips finished outputs, keeps prompts & wiring), insert it into new canvases, or drag shared files straight onto the board.",
                badge: "Reuse",
                icon: "assets",
            },
            {
                title: "Dual-entry showcase cases & live import progress",
                summary: "Open featured showcase cases either with the Assistant or as an editable canvas group; full-package canvas imports now display live download and extraction progress.",
                badge: "Ready to Use",
                icon: "assistant",
            },
        ],
        changes: [
            "Unified collapsible Canvas Groups with smooth expand/collapse animation, right-click rename, and ungroup.",
            "Connected Run Group and multi-select Run Selected: parallel for independent nodes, ordered upstream-to-downstream for wired chains, auto-skipping downstream nodes if upstream fails.",
            "Added cross-project Group Template Library accessible from Assets -> Templates or canvas right-click -> Insert Group Template, with drag-and-drop import.",
            "Fixed Windows complex timeline export failures caused by command-line length limits.",
        ],
    },
];

export function getAppChangelog(locale: AppLocale = getActiveLocale()): AppChangelogEntry[] {
    return locale === "en" ? appChangelogEn : appChangelogZh;
}
