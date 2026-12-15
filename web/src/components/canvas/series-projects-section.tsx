import { App, Button, Input, Select } from "antd";
import { ArrowUpRight, Clapperboard, Plus, Sparkles, Wand2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router";

import { AppModal } from "@/components/ui/product/app-modal";
import { listProjects, type ProjectSummary } from "@/services/api/projects";
import {
    DRAMA_TEMPLATE_PRESETS,
    createSeededDramaProject,
    type DramaTemplatePreset,
} from "@/pages/studio/short-drama/drama-project-actions";

type SeriesProjectsSectionProps = {
    keyword: string;
};

export function SeriesProjectsSection({ keyword }: SeriesProjectsSectionProps) {
    const { message } = App.useApp();
    const navigate = useNavigate();

    const [projects, setProjects] = useState<ProjectSummary[]>([]);
    const [loading, setLoading] = useState(true);
    const [createModalOpen, setCreateModalOpen] = useState(false);
    const [newTitle, setNewTitle] = useState("");
    const [newRatio, setNewRatio] = useState<"9:16" | "16:9">("9:16");
    const [creating, setCreating] = useState(false);

    const refresh = useCallback(async () => {
        setLoading(true);
        try {
            const res = await listProjects();
            setProjects(res.projects || []);
        } catch {
            // Keep silent in project library if domain project endpoint is unavailable.
            setProjects([]);
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        void refresh();
    }, [refresh]);

    const seriesProjects = useMemo(
        () => projects.filter((item) => item.project.type === "short-drama" || item.project.type === "drama"),
        [projects],
    );

    const filteredProjects = useMemo(() => {
        const q = keyword.trim().toLowerCase();
        if (!q) return seriesProjects;
        return seriesProjects.filter((item) => {
            const name = item.project.name.toLowerCase();
            const desc = (item.project.description || "").toLowerCase();
            return name.includes(q) || desc.includes(q);
        });
    }, [keyword, seriesProjects]);

    const handleCreateBlank = async () => {
        const cleanTitle = newTitle.trim();
        if (!cleanTitle) {
            message.warning("请输入剧集名称");
            return;
        }
        setCreating(true);
        try {
            const { project } = await createSeededDramaProject({
                title: cleanTitle,
                aspectRatio: newRatio,
                script: "",
                durationSec: 30,
            });
            setCreateModalOpen(false);
            setNewTitle("");
            navigate(`/project/series/${encodeURIComponent(project.id)}`);
        } catch (err) {
            message.error(err instanceof Error ? err.message : "新建剧集失败");
        } finally {
            setCreating(false);
        }
    };

    const handleLoadPreset = async (preset: DramaTemplatePreset) => {
        setCreating(true);
        try {
            const { project } = await createSeededDramaProject({
                title: preset.title,
                aspectRatio: preset.aspectRatio,
                script: preset.script,
                durationSec: preset.targetDurationSec,
                unitTitle: "第 1 集 · 开篇钩子",
                description: preset.subtitle,
            });
            setCreateModalOpen(false);
            message.success(`已创建「${preset.title}」并打开分镜视图`);
            navigate(`/project/series/${encodeURIComponent(project.id)}`);
        } catch (err) {
            message.error(err instanceof Error ? err.message : "载入示例剧集失败");
        } finally {
            setCreating(false);
        }
    };

    if (loading && seriesProjects.length === 0) {
        return null;
    }

    if (keyword.trim() && filteredProjects.length === 0) {
        return null;
    }

    return (
        <section className="mb-7" aria-label="连载剧集">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                    <Clapperboard className="size-4 text-foreground/80" aria-hidden="true" />
                    <h2 className="m-0 text-sm font-semibold tracking-tight text-foreground">连载剧集</h2>
                    {filteredProjects.length > 0 ? (
                        <span className="rounded-full border border-border px-2 py-0.5 text-[11px] font-medium tabular-nums text-foreground/70">
                            {filteredProjects.length}
                        </span>
                    ) : null}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    <Button
                        size="small"
                        icon={<Sparkles className="size-3.5" />}
                        onClick={() => navigate("/?skill=14811816970252")}
                    >
                        去 Agent 聊剧本
                    </Button>
                    <Button
                        size="small"
                        icon={<Plus className="size-3.5" />}
                        onClick={() => setCreateModalOpen(true)}
                    >
                        新建剧集
                    </Button>
                </div>
            </div>

            {filteredProjects.length > 0 ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-5">
                    {filteredProjects.map((item) => (
                        <button
                            key={item.project.id}
                            type="button"
                            className="group flex flex-col gap-2 rounded-xl border border-border bg-card p-3.5 text-left transition-[border-color,background-color,transform] duration-150 hover:-translate-y-0.5 hover:border-foreground/30 hover:bg-accent/35"
                            onClick={() => navigate(`/project/series/${encodeURIComponent(item.project.id)}`)}
                        >
                            <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                                <span className="inline-flex items-center gap-1 rounded-full border border-border px-2 py-0.5 tabular-nums">
                                    {item.project.aspectRatio || "9:16"} · {item.unitCount} 集
                                </span>
                                <ArrowUpRight
                                    className="size-3.5 opacity-55 transition-transform duration-150 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:opacity-100"
                                    aria-hidden="true"
                                />
                            </div>
                            <strong className="line-clamp-1 text-sm font-semibold text-foreground">
                                {item.project.name}
                            </strong>
                            {item.project.description ? (
                                <span className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                                    {item.project.description}
                                </span>
                            ) : (
                                <span className="text-xs text-muted-foreground">点击打开分镜视图与角色设定</span>
                            )}
                            <div className="mt-auto flex items-center gap-3 pt-1 text-[11px] tabular-nums text-muted-foreground">
                                <span>{item.assetCount} 资产</span>
                                <span>{item.canvasCount} 画布</span>
                                <span className="ml-auto font-medium text-foreground/80">分镜视图</span>
                            </div>
                        </button>
                    ))}
                </div>
            ) : (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-border bg-card/60 px-4 py-3 text-xs text-muted-foreground">
                    <span>
                        多集短剧与角色锁定工程会统一收纳在这里——可从首页「开始创作」让 Agent 建剧，或一键载入 0 元示例体验分镜视图。
                    </span>
                    <Button
                        size="small"
                        icon={<Wand2 className="size-3.5" />}
                        loading={creating}
                        onClick={() => void handleLoadPreset(DRAMA_TEMPLATE_PRESETS[0])}
                    >
                        0 元载入「雨夜假面反杀」示例
                    </Button>
                </div>
            )}

            <AppModal
                open={createModalOpen}
                onCancel={() => setCreateModalOpen(false)}
                title="新建连载剧集"
                footer={null}
                width={440}
            >
                <div className="flex flex-col gap-3.5 pt-1">
                    <label className="flex flex-col gap-1.5 text-xs text-muted-foreground">
                        <span>剧集名称</span>
                        <Input
                            placeholder={DRAMA_TEMPLATE_PRESETS[0].title}
                            value={newTitle}
                            onChange={(e) => setNewTitle(e.target.value)}
                            onPressEnter={() => void handleCreateBlank()}
                        />
                    </label>
                    <label className="flex flex-col gap-1.5 text-xs text-muted-foreground">
                        <span>默认画幅</span>
                        <Select
                            value={newRatio}
                            onChange={setNewRatio}
                            options={[
                                { value: "9:16", label: "9:16 竖屏（抖音 / 红果 / 视频号）" },
                                { value: "16:9", label: "16:9 横屏" },
                            ]}
                        />
                    </label>
                    <div className="rounded-lg border border-border bg-muted/35 p-2.5">
                        <div className="mb-1.5 text-[11px] text-muted-foreground">或 0 元一键载入分镜示例：</div>
                        <div className="flex flex-wrap gap-1.5">
                            {DRAMA_TEMPLATE_PRESETS.map((preset) => (
                                <Button
                                    key={preset.id}
                                    size="small"
                                    disabled={creating}
                                    onClick={() => void handleLoadPreset(preset)}
                                >
                                    {preset.title}
                                </Button>
                            ))}
                        </div>
                    </div>
                    <div className="flex justify-end gap-2 pt-1">
                        <Button onClick={() => setCreateModalOpen(false)}>取消</Button>
                        <Button type="primary" loading={creating} onClick={() => void handleCreateBlank()}>
                            创建并进入分镜视图
                        </Button>
                    </div>
                </div>
            </AppModal>
        </section>
    );
}
