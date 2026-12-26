import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { ConfigProvider, theme } from "antd";
import { Select } from "@/components/ui/base/select";
import { AppDrawer } from "@/components/ui/product/app-drawer";
import { MemoryRouter } from "react-router";

import { WorkspaceCommandPalette } from "@/components/layout/workspace-command-palette";
import { AppModal } from "@/components/ui/product/app-modal/app-modal";
import { TimelineMediaProperties } from "@/components/canvas/canvas-timeline-inspector";
import { DirectorySearch, MarketCatalog } from "@/pages/extensions/discovery";
import type { Card } from "@/pages/extensions/skill-tile";
import { CanvasAssistantStatusNotice } from "@/pages/canvas/canvas-assistant-overlays";
import { fadeWorkspaceContent } from "@/hooks/use-workspace-switch-fade";
import { canvasThemes } from "@/lib/canvas-theme";
import { useCanvasStore } from "@/stores/canvas/use-canvas-store";
import type { TimelineClip, TimelineProject } from "@/types/timeline";

import "@/components/ui/product/app-modal/app-modal.css";
import "@/components/canvas/canvas-timeline.css";
import "@/pages/create/create-agent-home.css";
import "@/pages/extensions/discovery.css";
import "@/pages/extensions/skill-directory.css";
import { Button } from "@/components/ui/base/buttons";
import { FeedbackProvider } from "@/components/ui/product/feedback";

type FadeSpec = {
    opacity: string | number | undefined;
    transform: string | undefined;
    duration: number | CSSNumericValue | string | undefined;
    easing: string | undefined;
};

declare global {
    interface Window {
        __lastFadeSpec?: FadeSpec | null;
        __modelSettingsClicks?: number;
        __beeftvConnectClicks?: number;
    }
}

const initialParams = new URLSearchParams(location.search);
const section = initialParams.get("section") || "motion";

function seedCanvasStore() {
    const now = "2026-12-26T08:00:00.000Z";
    const earlier = "2026-12-25T08:00:00.000Z";
    const folders = [
        { id: "f1", name: "短片 A", createdAt: earlier, updatedAt: now },
    ];
    useCanvasStore.getState().replaceFolders(folders);
    useCanvasStore.setState({
        hydrated: true,
        folders,
        projects: [
            {
                id: "canvas-a",
                folderId: "f1",
                title: "未命名画布",
                createdAt: earlier,
                updatedAt: now,
                nodes: [],
                connections: [],
                chatSessions: [],
                activeChatId: null,
                backgroundMode: "dots",
                showImageInfo: false,
                viewport: { x: 0, y: 0, k: 1 },
                summaryOnly: true,
                summaryNodeCount: 3,
            },
            {
                id: "canvas-b",
                title: "未命名画布",
                createdAt: earlier,
                updatedAt: earlier,
                nodes: [],
                connections: [],
                chatSessions: [],
                activeChatId: null,
                backgroundMode: "dots",
                showImageInfo: false,
                viewport: { x: 0, y: 0, k: 1 },
                summaryOnly: true,
                summaryNodeCount: 0,
            },
        ],
    });
}

function MotionSection() {
    const [paletteOpen, setPaletteOpen] = useState(false);
    const [modalOpen, setModalOpen] = useState(false);
    const [nestedModalOpen, setNestedModalOpen] = useState(false);
    const [drawerModalOpen, setDrawerModalOpen] = useState(false);
    const [drawerOpen, setDrawerOpen] = useState(false);
    const fadeRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        seedCanvasStore();
    }, []);

    const triggerFade = () => {
        const animation = fadeWorkspaceContent(fadeRef.current);
        if (!animation || !animation.effect) {
            window.__lastFadeSpec = null;
            return;
        }
        const effect = animation.effect as KeyframeEffect;
        const first = effect.getKeyframes()[0];
        const timing = effect.getTiming();
        window.__lastFadeSpec = {
            opacity: first?.opacity ?? undefined,
            transform: typeof first?.transform === "string" ? first.transform : undefined,
            duration: timing.duration,
            easing: timing.easing,
        };
    };

    return (
        <div className="app-user-workspace app-product-workspace" style={{ minHeight: "100vh" }}>
            <div className="app-workspace-shell" style={{ display: "flex", minHeight: "100vh" }}>
                <aside className="app-workspace-sidebar" style={{ padding: 16 }}>
                    <div className="app-workspace-sidebar-nav" style={{ display: "grid", gap: 8 }}>
                        <Button onClick={() => setPaletteOpen(true)}>打开命令面板</Button>
                        <Button onClick={() => setModalOpen(true)}>打开弹窗</Button>
                        <Button onClick={() => setDrawerOpen(true)}>打开抽屉</Button>
                        <Button onClick={triggerFade}>触发内容渐变</Button>
                        <Button data-testid="outside-focus">外部焦点</Button>
                        <output data-testid="palette-state">{paletteOpen ? "open" : "closed"}</output>
                        <output data-testid="modal-state">{modalOpen ? "open" : "closed"}</output>
                        <output data-testid="nested-modal-state">{nestedModalOpen ? "open" : "closed"}</output>
                    </div>
                </aside>
                <main className="app-workspace-stage" style={{ flex: 1, padding: 24 }}>
                    <div className="app-workspace-route-stage">
                        <div ref={fadeRef} data-testid="fade-panel" style={{ padding: 20 }}>
                            导演工作台舞台
                        </div>
                    </div>
                </main>
            </div>

            <WorkspaceCommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />

            <AppModal
                variant="form"
                title="主弹窗"
                open={modalOpen}
                onCancel={() => setModalOpen(false)}
                onOk={() => setModalOpen(false)}
            >
                <div style={{ display: "grid", gap: 12, paddingBlock: 8 }}>
                    <Select
                        aria-label="测试下拉"
                        placeholder="请选择"
                        options={[
                            { value: "a", label: "选项 A" },
                            { value: "b", label: "选项 B" },
                        ]}
                    />
                    <Button onClick={() => setNestedModalOpen(true)}>打开二层弹窗</Button>
                </div>
            </AppModal>

            <AppModal
                variant="confirm"
                title="二层弹窗"
                open={nestedModalOpen}
                zIndex={1100}
                onCancel={() => setNestedModalOpen(false)}
                onOk={() => setNestedModalOpen(false)}
            >
                <p>确认只关闭最上层弹窗</p>
            </AppModal>

            <AppDrawer title="云端素材库" open={drawerOpen} onClose={() => setDrawerOpen(false)}>
                <p>素材库配置抽屉内容</p>
                <Button onClick={() => setDrawerModalOpen(true)}>抽屉内打开弹窗</Button>
                <AppModal
                    variant="confirm"
                    title="抽屉上层弹窗"
                    open={drawerModalOpen}
                    onCancel={() => setDrawerModalOpen(false)}
                    onOk={() => setDrawerModalOpen(false)}
                >
                    <p>Escape 应先关闭此弹窗</p>
                </AppModal>
            </AppDrawer>
        </div>
    );
}

function TimelineSection({ dark }: { dark: boolean }) {
    const [width, setWidth] = useState(260);
    const [patch, setPatch] = useState<Partial<TimelineClip>>({});
    const [clip, setClip] = useState<TimelineClip>({
        id: "clip-img-1",
        kind: "image",
        nodeId: "node-1",
        trackId: "track-v1",
        startMs: 0,
        durationMs: 3000,
        title: "橘猫定妆图",
    });

    const draft: TimelineProject = {
        version: 2,
        tracks: [{ id: "track-v1", kind: "video", label: "视频轨", order: 0 }],
        clips: [clip],
        durationMs: 3000,
        output: { width: 1280, height: 720, fps: 30 },
    };

    const handleUpdate = (next: Partial<TimelineClip>) => {
        setPatch(next);
        setClip((prev) => ({ ...prev, ...next }));
    };

    return (
        <div style={{ padding: 24 }}>
            <div style={{ display: "flex", gap: 8, marginBottom: 16 }}>
                <Button onClick={() => setWidth(260)}>窄栏 260px</Button>
                <Button onClick={() => setWidth(380)}>标准 380px</Button>
                <output data-testid="fit-patch">{JSON.stringify(patch)}</output>
            </div>
            <div data-testid="inspector-frame" style={{ width, border: "1px solid var(--border)", borderRadius: 12, padding: 12 }}>
                <TimelineMediaProperties
                    draft={draft}
                    nodes={[]}
                    theme={canvasThemes[dark ? "dark" : "light"]}
                    selectedMediaClip={clip}
                    onUpdateSelectedMediaNumbers={handleUpdate}
                    onPreviewSelectedMediaNumbers={handleUpdate}
                    onCommitMediaNumberGesture={() => {}}
                    onSnapAndCrossfade={() => {}}
                />
            </div>
        </div>
    );
}

function MarketSection() {
    const [query, setQuery] = useState("");
    const [category, setCategory] = useState("全部");
    const noop = () => {};

    const hotCard: Card = {
        id: "14811816970252",
        name: "全流程短片制作",
        scene: "完整工作流",
        author: "BeefTV",
        description: "当用户希望在 BeefTV 中把一句创意或现有剧本从头制作成完整短片时使用。",
        kind: "Skill",
        builtin: "14811816970252",
        open: noop,
    };

    const allCards: Card[] = [
        hotCard,
        {
            id: "beeftv-timeline-deliver",
            name: "时间线剪辑交付",
            scene: "剪辑音频",
            author: "BeefTV",
            description: "当画布上已有就绪镜头时需要编排时间线并导出成片。",
            kind: "Skill",
            builtin: "beeftv-timeline-deliver",
            open: noop,
        },
        {
            id: "custom-1",
            name: "竖屏预览助手",
            scene: "完整工作流",
            author: "创作者",
            description: "一键导出带字幕竖屏预览",
            kind: "Skill",
            open: noop,
        },
    ];

    const filtered = allCards.filter((card) => {
        const matchCategory = category === "全部" || card.scene === category;
        const kw = query.trim().toLowerCase();
        const matchQuery = !kw
            || card.name.toLowerCase().includes(kw)
            || card.description.toLowerCase().includes(kw);
        return matchCategory && matchQuery;
    });

    return (
        <div className="skill-market-page" style={{ padding: 24 }}>
            <MarketCatalog
                noun="技能"
                categories={["全部", "完整工作流"]}
                category={category}
                onCategory={setCategory}
                hot={query.trim() ? [] : [hotCard]}
                cards={filtered}
                query={query}
                search={setQuery}
                searchControl={<DirectorySearch label="搜索技能" query={query} search={setQuery} />}
                busy={false}
                status={null}
            />
        </div>
    );
}

function LayoutsSection() {
    const projectItems = Array.from({ length: 5 }, (_, idx) => `项目 ${idx + 1}`);
    const assetItems = [
        "orange-cat-studio-reference-01.png",
        "cafe-wide-shot-storyboard-02.png",
        "night-street-lighting-pass-03.png",
    ];

    return (
        <div className="app-user-workspace app-product-workspace" style={{ minHeight: "100vh", padding: 24 }}>
            <section style={{ maxWidth: 880, marginBottom: 32 }}>
                <CanvasAssistantStatusNotice
                    variant="studio"
                    notice={{ text: "还没有可用的助手模型", action: "model-settings", actionLabel: "去模型配置" }}
                    statusBusy={false}
                    onOpenModelSettings={() => {
                        window.__modelSettingsClicks = (window.__modelSettingsClicks || 0) + 1;
                    }}
                    onRestartHost={() => {}}
                />
            </section>

            <section className="studio-collection-page lib-tv-project-page" style={{ marginBottom: 32 }}>
                <div className="canvas-collection-grid">
                    {projectItems.map((title) => (
                        <article key={title} className="canvas-collection-card">
                            <div className="canvas-collection-preview" />
                            <div className="libtv-library-card-body">
                                <div className="libtv-library-card-title">{title}</div>
                                <div className="libtv-library-card-date">0 张画布 · 2026-12-26</div>
                            </div>
                        </article>
                    ))}
                </div>
            </section>

            <section className="assets-library-page">
                <div className="assets-personal-grid">
                    {assetItems.map((name) => (
                        <article key={name} className="asset-library-card">
                            <div className="assets-cover" />
                            <div className="asset-collection-body is-compact">
                                <h2>{name}</h2>
                                <span className="asset-collection-date">2026-12-26</span>
                            </div>
                        </article>
                    ))}
                </div>
            </section>
        </div>
    );
}

function Harness() {
    const [dark, setDark] = useState(initialParams.get("theme") !== "light");

    useEffect(() => {
        document.documentElement.classList.toggle("dark", dark);
    }, [dark]);

    return (
        <MemoryRouter>
            <ConfigProvider theme={{ algorithm: dark ? theme.darkAlgorithm : theme.defaultAlgorithm }}>
                <FeedbackProvider>
                    <div style={{ position: "fixed", right: 12, bottom: 12, zIndex: 9999 }}>
                        <Button size="sm" onClick={() => setDark((prev) => !prev)}>
                            切换主题
                        </Button>
                    </div>
                    {section === "timeline" ? (
                        <TimelineSection dark={dark} />
                    ) : section === "market" ? (
                        <MarketSection />
                    ) : section === "layouts" ? (
                        <LayoutsSection />
                    ) : (
                        <MotionSection />
                    )}
                </FeedbackProvider>
            </ConfigProvider>
        </MemoryRouter>
    );
}

createRoot(document.getElementById("root")!).render(<Harness />);
