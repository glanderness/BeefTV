import { Dropdown } from "@/components/ui/base/dropdown";
import { scopedLocalStorage } from "@/lib/user-scope";
import { drafts, writeDraft, readIds, skillType, type Draft } from "./skill-library";
import { Select } from "@/components/ui/base/select";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { Navigate, useNavigate, useSearchParams } from "react-router";
import { WorkspacePage } from "@/components/layout/workspace-page";
import { loadPluginsPage } from "@/lib/workspace-route-modules";
import { RequireFeature } from "@/components/workspace/require-feature";
import { ExtensionActions, ExtensionNavigation } from "../extensions/extension-header";
import { Catalog, CatalogLoading } from "../extensions/discovery";
import { discoveryArt, inferScene, marketBuiltins } from "../extensions/discovery-data";
import { type Card } from "../extensions/skill-tile";
import { featuredSkillExamples, findSkillExample, skillExamplePrompt, type SkillExample } from "../extensions/skill-stories";
import { rememberSkill, creationPath } from "../extensions/skill-launch";
import { AppModal } from "@/components/ui/product/app-modal";
import { addSkill, deleteSkill, getSkill, likeSkill, listSkills, removeSkill, syncSkill, unlikeSkill, type Skill } from "@/services/api/skills";
import { isWebWorkspaceMode } from "@/services/workspace-mode";
import { getAssistantSettings, isAssistantSettingsUnavailableError, updateAssistantSettings } from "@/services/api/assistant-settings";
import {
    forkSkill,
    getInstalledVersions,
    getMarketRelease,
    installMarketRelease,
    rollbackSkill,
    searchSkillMarket,
    type InstalledVersion,
    type MarketItem,
    type MarketRelease,
} from "@/services/api/skill-market";
import { SkillEditorDrawer } from "./skill-editor-drawer";
import { SkillInstallModal } from "./skill-install-modal";
import { SkillDetailModal } from "./skill-detail-drawer";
import { SkillMarketInstallConfirmModal, type SkillMarketInstallConfirmRequest } from "./skill-market-install-confirm-modal";
import { SkillPublishingPanel } from "./publishing-panel";
import { skillFailureMessage } from "./skill-feedback";
import { isOfficialMarketId, isOfficialMarketSkill, localMarketSkill, canInstallMarketRelease, marketInstallationState, releaseUnsupportedReasons, skillMatchesWebEnvironment } from "./market-copy";
import { useI18n } from "@/i18n";
import { builtinMarketStatusLabel, localSkillStatusLabel, marketSkillStatusLabel } from "./skill-card-status";
import { Trash2, MoreHorizontal } from "lucide-react";
import { Switch } from "@/components/ui/base/switch";
import { skillCategoryLabel } from "./skill-catalog";
import { skillDisplayAuthor, skillDisplayName, skillSummary } from "./skill-presentation";
import "./marketplace.css";
import { Callout } from "@/components/ui/product/callout";
import { Tooltip } from "@/components/ui/base/tooltip";
import { Button } from "@/components/ui/base/buttons";
import { useFeedback } from "@/components/ui/product/feedback";

const PluginDirectory = lazy(loadPluginsPage);

export default function SkillMarketplace() {
    const [params] = useSearchParams();
    const route = params.get("tab");
    const view = route === "library" ? "saved" : route === "created" ? "mine" : route || "market";
    const pluginView = view === "plugins" || view === "installed-plugins";
    const tab = view === "publish" ? "publish" : ["saved", "mine", "drafts"].includes(view) ? "mine" : "market";
    const content = (
        <WorkspacePage className="skill-market-page sk-page" fluid scroll={false}>
            <header className="sk-top">
                <ExtensionNavigation section={pluginView ? (view === "plugins" ? "plugins" : "mine") : tab === "market" ? "market" : "mine"} />
            </header>
            {pluginView ? (
                <Suspense fallback={<CatalogLoading />}>
                    <PluginDirectory key={view} discover={view === "plugins"} />
                </Suspense>
            ) : <SkillDirectory key={route || "discover"} view={view} tab={tab} />}
        </WorkspacePage>
    );
    return pluginView ? <RequireFeature feature="pluginCenterEnabled">{content}</RequireFeature> : content;
}

function SkillDirectory({ view, tab }: { view: string; tab: "market" | "mine" | "publish" }) {
    const { l, locale } = useI18n();
    const navigate = useNavigate();
    const { message, modal } = useFeedback();
    const [params, setParams] = useSearchParams();
    const pageSize = 80;
    const [items, setItems] = useState<MarketItem[]>([]);
    const [actionError, setActionError] = useState("");
    const [bookmarks, setBookmarks] = useState<string[]>(() => readIds("skills.bookmarks.v1"));
    const [marketNotice, setMarketNotice] = useState("");
    const [installed, setInstalled] = useState<Skill[]>([]);
    const [installedLoading, setInstalledLoading] = useState(true);
    const [installedError, setInstalledError] = useState("");
    const [installingRelease, setInstallingRelease] = useState("");
    const installing = useRef(false);
    const [local, setLocal] = useState<Skill[]>([]);
    const [query, setQuery] = useState(params.get("q") ?? "");
    const [page, setPage] = useState(1);
    const [total, setTotal] = useState(0);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [revision, setRevision] = useState(0);
    const [busy, setBusy] = useState(false);
    const [release, setRelease] = useState<MarketRelease | null>(null);
    const [detail, setDetail] = useState<Skill | null>(null);
    const [edit, setEdit] = useState<Skill | null>(null);
    const [editorOpen, setEditorOpen] = useState(false);
    const [installOpen, setInstallOpen] = useState(false);
    const [pendingInstall, setPendingInstall] = useState<{ request: SkillMarketInstallConfirmRequest; onRun: () => void } | null>(null);
    const [versions, setVersions] = useState<{ skill: Skill; items: InstalledVersion[] } | null>(null);
    const [versionId, setVersionId] = useState("");
    const [scriptAutoRun, setScriptAutoRun] = useState(false);
    const [scriptLoadState, setScriptLoadState] = useState<"loading" | "ready" | "error" | "unavailable">("loading");
    const [scriptLoadError, setScriptLoadError] = useState("");
    const [scriptReloadKey, setScriptReloadKey] = useState(0);
    const [scriptSaving, setScriptSaving] = useState(false);
    const reload = useCallback(() => setRevision((n) => n + 1), []);
    const changeTab = (next: string) => {
        setParams({ tab: next });
        setPage(1);
        setQuery("");
    };
    useEffect(() => {
        if (view !== "mine" || isWebWorkspaceMode()) {
            setScriptLoadState("unavailable");
            return;
        }
        let cancelled = false;
        setScriptLoadState("loading");
        setScriptLoadError("");
        getAssistantSettings()
            .then((settings) => {
                if (cancelled) return;
                setScriptAutoRun(settings.skillScriptAutoRun);
                setScriptLoadState("ready");
            })
            .catch((err) => {
                if (cancelled) return;
                if (isAssistantSettingsUnavailableError(err)) {
                    setScriptLoadState("unavailable");
                    return;
                }
                // 读取失败时不能沿用默认 OFF，否则会把实际已开启的设置显示成需要确认。
                setScriptLoadState("error");
                setScriptLoadError(err instanceof Error ? err.message : "读取技能脚本设置失败");
            });
        return () => {
            cancelled = true;
        };
    }, [scriptReloadKey, view]);
    const toggleScriptAutoRun = async (checked: boolean) => {
        setScriptSaving(true);
        setActionError("");
        try {
            const settings = await updateAssistantSettings({ skillScriptAutoRun: checked });
            setScriptAutoRun(settings.skillScriptAutoRun);
            message.success(settings.skillScriptAutoRun ? "已开启自动运行技能脚本" : "已关闭自动运行技能脚本");
        } catch (err) {
            setActionError(err instanceof Error ? err.message : "保存技能脚本设置失败");
        } finally {
            setScriptSaving(false);
        }
    };
    useEffect(() => {
        if (tab === "publish") return;
        let stale = false;
        setLoading(true);
        setError("");
        const timer = setTimeout(() => {
            const clampPage = (nextTotal: number) => {
                setTotal(nextTotal);
                const maxPage = Math.max(1, Math.ceil(nextTotal / pageSize));
                if (page > maxPage) {
                    setPage(maxPage);
                    return false;
                }
                return true;
            };
            const market = async () => {
                try {
                    // SkillHub paginates all publishers together, so page one can contain only submissions.
                    const official = new Map<string, MarketItem>();
                    for (let index = 1; ; index++) {
                        const { items, total } = await searchSkillMarket(query, index, pageSize);
                        if (stale) return;
                        for (const item of items || []) {
                            if (isOfficialMarketSkill(item)) official.set(item.skillId, item);
                        }
                        if (!items?.length || index * pageSize >= total) break;
                    }
                    setItems([...official.values()]);
                    setMarketNotice("");
                } catch {
                    if (stale) return;
                    setItems([]);
                    setMarketNotice("暂时无法加载在线技能，请稍后重试。");
                }
            };
            const work =
                tab === "market"
                    ? market()
                    : view === "drafts"
                      ? Promise.resolve()
                      : Promise.all([
                            view === "saved" && bookmarks.some(id => id.startsWith("release:") && isOfficialMarketId(id.slice(8))) ? market() : null,
                            listSkills({ scope: view === "saved" ? "favorites" : "mine", page, pageSize, search: query }).then((value) => {
                                if (!stale && clampPage(value.totalCount)) setLocal(value.skills);
                            }),
                        ]);
            void work
                .catch((e) => {
                    if (!stale) setError(e.message || "暂时无法读取技能");
                })
                .finally(() => {
                    if (!stale) setLoading(false);
                });
        }, 200);
        return () => {
            stale = true;
            clearTimeout(timer);
        };
    }, [tab, page, query, revision]);
    useEffect(() => {
        if (tab !== "market" && view !== "saved") return;
        let stale = false;
        setInstalledLoading(true);
        setInstalledError("");
        void (async () => {
            const skills: Skill[] = [];
            for (let page = 1; ; page++) {
                const result = await listSkills({ scope: "mine", page, pageSize });
                if (stale) return;
                skills.push(...result.skills);
                if (!result.hasMore) break;
            }
            if (!stale) setInstalled(skills);
        })()
            .catch((error) => {
                if (!stale) setInstalledError(skillFailureMessage(error, "无法读取安装状态", "请刷新技能市场后重试。"));
            })
            .finally(() => {
                if (!stale) setInstalledLoading(false);
            });
        return () => {
            stale = true;
        };
    }, [tab, revision]);
    useEffect(() => {
        const skillId = params.get("skillId"),
            releaseId = params.get("releaseId");
        if (!skillId || !releaseId || !isOfficialMarketId(skillId)) {
            setRelease(null);
            setBusy(false);
            return;
        }
        let stale = false;
        setBusy(true);
        setRelease(null);
        void getMarketRelease(skillId, releaseId)
            .then((value) => {
                if (!stale && isOfficialMarketSkill(value)) setRelease(value);
            })
            .catch((e) => {
                if (!stale) setActionError(skillFailureMessage(e, "无法打开技能版本", "请刷新技能市场后重新打开。"));
            })
            .finally(() => {
                if (!stale) setBusy(false);
            });
        return () => {
            stale = true;
        };
    }, [params]);
    const action = async (
        work: () => Promise<unknown>,
        done?: string,
        failure = "操作未完成",
        nextStep = "请保留当前内容，稍后重试。",
        reportFailure: (description: string) => void = setActionError,
    ) => {
        setBusy(true);
        setActionError("");
        try {
            await work();
            if (done) {
                message.success(done);
                reload();
            }
        } catch (e) {
            reportFailure(skillFailureMessage(e, failure, nextStep));
        } finally {
            setBusy(false);
        }
    };
    const openLocal = async (skill: Skill) => {
        return action(
            async () => {
                setDetail((await getSkill(skill.skillId)).skill);
            },
            undefined,
            "无法打开技能详情",
            "请刷新技能列表后重新打开。",
        );
    };
    const openEditor = (skill?: Skill) => {
        setDetail(null);
        if (release) closeRelease();
        setDraft(undefined);
        setEdit(skill || null);
        setEditorOpen(true);
    };
    const openRelease = (skillId: string, releaseId: string) => {
        setActionError("");
        const next = new URLSearchParams(params);
        next.set("skillId", skillId);
        next.set("releaseId", releaseId);
        next.delete("example");
        setParams(next);
    };
    const closeRelease = () => {
        const next = new URLSearchParams(params);
        next.delete("builtin");
        next.delete("skillId");
        next.delete("releaseId");
        next.delete("example");
        setParams(next, { replace: true });
        setRelease(null);
    };
    const launch = (skill: Skill, prompt?: string, canvasId?: string) => {
        if (busy) return;
        void action(
            async () => {
                const current = skill.isAdded ? skill : (await addSkill(skill.skillId)).skill;
                if (!current.isAdded || !current.versionId || !current.contentHash) throw new Error("技能尚未就绪，请刷新后重试。");
                rememberSkill(current.skillId);
                navigate(creationPath(current, prompt, canvasId));
            },
            undefined,
            "无法使用技能",
        );
    };
    const save = (skill: Skill) => {
        void action(
            async () => {
                const updated = (await (skill.isLike ? unlikeSkill : likeSkill)(skill.skillId)).skill;
                setInstalled((all) => all.map((row) => (row.skillId === updated.skillId ? updated : row)));
                setLocal((all) => all.map((row) => (row.skillId === updated.skillId ? updated : row)));
                setDetail((prev) => (prev?.skillId === updated.skillId ? updated : prev));
                if (view === "saved") reload();
            },
            undefined,
            "更新收藏失败",
            "请再次点击收藏按钮重试。",
            () => setActionError("更新收藏失败，请再次点击收藏按钮重试。"),
        );
    };
    const deleteLocal = (skill: Skill) =>
        modal.confirm({
            title: `删除本机的“${skill.skillName}”？`,
            content: "本机技能文件和历史版本会被删除。公开市场中的版本不会改变。",
            okText: "删除本机技能",
            cancelText: "取消",
            okButtonProps: { danger: true },
            onOk: () => action(async () => {
                await deleteSkill(skill.skillId);
                setDetail(null);
                if (release) closeRelease();
            }, "已删除本机技能", "删除技能失败", "请刷新列表后重试。"),
        });
    const showVersions = async (skill: Skill) =>
        action(
            async () => {
                const value = await getInstalledVersions(skill.skillId);
                setVersions({ skill, items: value.versions });
                setVersionId(skill.versionId);
            },
            undefined,
            "无法读取历史版本",
            "请关闭版本窗口后重试。",
        );
    const install = (target: Pick<MarketRelease, "skillId" | "releaseId">, showMine: boolean) => {
        if (installing.current) return;
        installing.current = true;
        setInstallingRelease(target.releaseId);
        void action(
            async () => {
                const { skill } = await installMarketRelease(target.skillId, target.releaseId);
                setInstalled((previous) => [skill, ...previous.filter((item) => item.skillId !== skill.skillId)]);
                if (showMine) {
                    setRelease(null);
                    changeTab("mine");
                }
            },
            "已安装，可在画布助手中选择使用",
            "安装未完成",
            "请查看失败原因后重试，或打开技能详情检查使用条件。",
        ).finally(() => {
            installing.current = false;
            setInstallingRelease("");
        });
    };
    const requestInstall = (target: Pick<MarketItem, "skillId" | "releaseId" | "name" | "versionLabel" | "author" | "description">, showMine: boolean) => {
        setPendingInstall({
            onRun: () => install(target, showMine),
            request: {
                skillId: target.skillId,
                releaseId: target.releaseId,
                name: target.name,
                versionLabel: target.versionLabel,
                author: target.author,
                description: target.description,
                isUpdate: marketInstallationState(target, installed) === "update",
            },
        });
    };
    const webMode = isWebWorkspaceMode();
    const releaseSkill = release && localMarketSkill(release.skillId, installed);
    const releaseInstallation = release ? marketInstallationState(release, installed) : "install";
    const releaseItem = release ? items.find((item) => item.skillId === release.skillId && item.releaseId === release.releaseId) : undefined;
    const releaseUnsupported = release ? releaseUnsupportedReasons(release, releaseItem?.compatibility) : [];
    const [draft, setDraft] = useState<Draft>();

    const bookmark = (id: string) => {
        setActionError("");
        const next = bookmarks.includes(id) ? bookmarks.filter((value) => value !== id) : [...bookmarks, id];
        scopedLocalStorage.setItem("skills.bookmarks.v1", JSON.stringify(next));
        if (readIds("skills.bookmarks.v1").includes(id) === bookmarks.includes(id)) {
            setActionError("收藏未保存，请检查本机存储空间");
            return;
        }
        setBookmarks(next);
    };
    const collection = (id: string, skill?: Skill) => {
        const localBookmark = bookmarks.includes(id);
        return {
            localId: skill?.skillId,
            favorite: !!skill?.isLike || localBookmark,
            save: () => {
                if (localBookmark) bookmark(id);
                if (skill && (!localBookmark || skill.isLike)) save(skill);
                if (!skill && !localBookmark) bookmark(id);
            },
        };
    };
    const [pending, setPending] = useState(() => drafts());
    const create = () => {
        setDraft(undefined);
        openEditor();
    };
    const toggle = (skill: Skill) =>
        void action(
            async () => {
                const result = await (skill.isAdded ? removeSkill : addSkill)(skill.skillId);
                setLocal(rows => rows.map(row => row.skillId === skill.skillId ? result.skill : row));
                setDetail((old) => (old?.skillId === skill.skillId ? result.skill : old));
                setInstalled((rows) => rows.map((row) => (row.skillId === skill.skillId ? result.skill : row)));
                message.success(result.skill.isAdded ? "已启用" : "已停用");
            },
        );
    const manage = (skill: Skill) => (
        <Dropdown
            trigger={["click"]}
            menu={{
                items: [
                    view === "mine"
                        ? { key: "favorite", label: skill.isLike ? l("取消收藏", "Remove from favorites") : l("收藏", "Add to favorites"), onClick: () => save(skill) }
                        : { key: "enable", label: skill.isAdded ? l("停用技能", "Disable") : l("启用技能", "Enable"), onClick: () => toggle(skill) },
                    ...(skill.sourceType === "github" && !webMode
                        ? [
                              {
                                  key: "sync",
                                  label: l("同步更新", "Sync updates"),
                                  onClick: () =>
                                      void action(
                                          async () => {
                                              const res = await syncSkill(skill.skillId);
                                              setDetail((old) => (old?.skillId === skill.skillId ? res.skill : old));
                                          },
                                          l("已同步最新 GitHub 提交", "Synced latest GitHub commit"),
                                          l("GitHub 技能同步失败", "Failed to sync GitHub skill"),
                                      ),
                              },
                          ]
                        : []),
                    ...(skill.sourceType === "market"
                        ? [
                              isOfficialMarketId(skill.sourceRef) ? {
                                  key: "updates",
                                  label: l("检查更新", "Check for updates"),
                                  onClick: () => {
                                      setParams({ tab: "market", q: skill.skillName });
                                      setQuery(skill.skillName);
                                      setPage(1);
                                  },
                              } : null,
                              { key: "versions", label: l("历史版本", "Version history"), onClick: () => void showVersions(skill) },
                              { key: "fork", label: l("创建私人副本", "Duplicate"), onClick: () => void action(async () => openEditor((await forkSkill(skill.skillId)).skill), l("已创建私人副本", "Private copy created")) },
                          ]
                        : skill.sourceType === "builtin" && !skill.isOwner
                          ? [{ key: "fork", label: l("创建私人副本", "Duplicate"), onClick: () => void action(async () => openEditor((await forkSkill(skill.skillId)).skill), l("已创建私人副本", "Private copy created")) }]
                          : [
                                { key: "edit", label: l("编辑技能", "Edit"), onClick: () => void action(async () => openEditor((await getSkill(skill.skillId)).skill), undefined, l("无法打开技能编辑", "Unable to open skill editor"), l("请刷新技能列表后重新打开。", "Refresh the skills list and try again.")) },
                                { key: "publish", label: l("分享投稿", "Submit"), onClick: () => setParams({ tab: "publish", skillId: skill.skillId }) },
                            ]),
                    ...(skill.isOwner ? [{ type: "divider" as const }, { key: "delete", label: l("删除技能", "Delete"), danger: true, onClick: () => deleteLocal(skill) }] : []),
                ],
            }}
        >
            <button type="button" aria-label={l(`管理${skill.skillName}`, `Manage ${skillDisplayName(skill.skillName, skill.sourceType === "builtin" ? skill.skillId : undefined)}`)} disabled={busy}>
                <MoreHorizontal size={16} />
            </button>
        </Dropdown>
    );
    const localCard = (skill: Skill): Card => {
        const builtin = skill.sourceType === "builtin" ? skill.skillId : undefined;
        const published = skill.sourceType === "market" && isOfficialMarketId(skill.sourceRef)
            && (!skill.marketRelease || isOfficialMarketSkill(skill.marketRelease));
        const art = builtin ? discoveryArt(builtin) : published ? discoveryArt(skill.sourceRef) : undefined;
        const media = art ? undefined : skill.showcaseMedia?.[0];
        const status = localSkillStatusLabel(skill);
        const originLabel = skill.sourceType === "builtin"
            ? l("内置", "Built-in")
            : skill.sourceType === "market"
                ? l("市场", "Market")
                : l("本地", "Local");
        return {
            id: skill.skillId,
            name: skill.skillName,
            scene: builtin && art ? art.scene : skillCategoryLabel(skill.tag),
            statusLabel: view === "mine" ? originLabel : status.label,
            statusTone: view === "mine" ? "muted" : status.tone,
            enabled: skill.isAdded,
            kind: skillType(skill.extraInfo).kind,
            description: skill.description,
            builtin,
            author: skillDisplayAuthor(skill.marketRelease?.author) || skillDisplayAuthor(skill.effectiveUser?.name) || (builtin ? "BeefTV" : ""),
            brandFallback: Boolean(art),
            cover: art?.cover || (media?.type === "image" ? media.showcaseUrl : undefined),
            video: art?.example?.previewVideoUrl || (media?.type === "video" ? media.showcaseUrl : undefined),
            open: () => void openLocal(skill),
            favorite: skill.isLike,
            save: () => save(skill),
            managed: view === "mine",
            menu: view === "mine" ? <>
                <Switch size="sm" checked={skill.isAdded} disabled={busy} aria-label={l(`${skill.skillName}${skill.isAdded ? "，已启用" : "，已停用"}`, `${skillDisplayName(skill.skillName, builtin)}, ${skill.isAdded ? "enabled" : "disabled"}`)} onChange={() => toggle(skill)} />
                {manage(skill)}
            </> : manage(skill),
        };
    };
    const quickAction = (skill: Skill) => skill.isAdded
        ? { label: l("使用", "Use"), run: () => launch(skill) }
        : { label: l("启用", "Enable"), run: () => toggle(skill) };
    const marketCard = (item: MarketItem | MarketRelease, example?: SkillExample): Card => {
        const current = localMarketSkill(item.skillId, installed);
        const art = discoveryArt(item.skillId);
        const id = "release:" + item.skillId;
        const status = marketSkillStatusLabel(item, installed);
        const canInstall = !webMode && canInstallMarketRelease({
            installedLoading, installedError, installation: "install", unsupportedReasons: releaseUnsupportedReasons(item),
        });
        return {
            id,
            name: item.name,
            kind: current ? skillType(current.extraInfo).kind : "Skill",
            scene: inferScene(item.name),
            statusLabel: status?.label,
            statusTone: status?.tone,
            enabled: current?.isAdded,
            author: skillDisplayAuthor(item.author),
            description: item.description,
            brandFallback: true,
            cover: example?.posterUrl || art.cover,
            video: example?.previewVideoUrl || art.example?.previewVideoUrl,
            open: () => openRelease(item.skillId, item.releaseId),
            quick: current ? quickAction(current) : { label: canInstall ? l("安装", "Install") : l("详情", "Details"), run: () => openRelease(item.skillId, item.releaseId) },
            ...collection(id, current),
        };
    };
    const builtins = marketBuiltins(installed);
    const builtinCard = (skill: Skill, sample?: SkillExample): Card => {
        const card = localCard(skill);
        const status = builtinMarketStatusLabel(skill);
        return {
            ...card,
            statusLabel: status.label,
            statusTone: status.tone,
            menu: undefined,
            quick: quickAction(skill),
            cover: sample?.posterUrl || card.cover,
            video: sample?.previewVideoUrl || card.video,
            open: () => {
                setActionError("");
                const next = new URLSearchParams(params);
                next.set("builtin", skill.skillId);
                if (sample) next.set("example", sample.id);
                else next.delete("example");
                setParams(next);
            },
        };
    };
    const official = tab === "market" ? Array.from(builtins.values())
        .filter((skill) => skillMatchesWebEnvironment(skill, webMode, locale))
        .map((skill) => builtinCard(skill)) : [];
    const marketCards = items
        .filter((item) => skillMatchesWebEnvironment(item, webMode, locale))
        .map((item) => marketCard(item));
    const all = [...official, ...marketCards].filter((row) => !query.trim() || [row.name, skillDisplayName(row.name, row.builtin), row.description, skillSummary(row.description, row.builtin), row.author].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
    const hot = tab === "market" ? featuredSkillExamples.flatMap(sample => {
        const skill = builtins.get(sample.skillId);
        return skill && skillMatchesWebEnvironment(skill, webMode, locale) ? [builtinCard(skill, sample)] : [];
    }) : [];
    const draftCards: Card[] = pending
        .filter((d) => (d.values.skillName || l("未命名技能", "Untitled Skill")).toLowerCase().includes(query.trim().toLowerCase()))
        .map((d) => ({
            id: d.id,
            name: d.values.skillName || l("未命名技能", "Untitled Skill"),
            kind: skillType(d.values.extraInfo).kind,
            description: d.values.description || d.idea,
            author: l("我", "Me"),
            scene: l("草稿", "Draft"),
            statusLabel: l("草稿", "Draft"),
            open: () => {
                openEditor();
                setDraft(d);
            },
            menu: (
                <button type="button" aria-label={l("删除草稿", "Delete draft")} onClick={() => modal.confirm({ title: l("删除这份草稿？", "Delete this draft?"), okText: l("删除", "Delete"), cancelText: l("取消", "Cancel"), okButtonProps: { danger: true }, onOk: () => setPending(writeDraft(d.id)) })}>
                    <Trash2 size={14} />
                </button>
            ),
        }));
    const cards =
        tab === "market"
            ? all
            : view === "drafts"
              ? draftCards
              : [...local.filter((skill) => skillMatchesWebEnvironment(skill, webMode, locale)).map(localCard), ...(view === "saved" ? all.filter((row) => bookmarks.includes(row.id) && row.favorite && !local.some((skill) => skill.skillId === row.localId && skill.isLike)) : [])];
    const builtin = tab === "market" && !params.has("releaseId") ? builtins.get(params.get("builtin") || "") : undefined;
    const example = findSkillExample(builtin?.skillId || release?.skillId || "", params.get("example"));
    const current = builtin || detail || releaseSkill;
    const chosen = builtin ? builtinCard(builtin, example) : detail
        ? localCard(detail)
        : release
          ? marketCard(release, example)
          : null;
    const pagination =
        !loading && !error && (total > pageSize || page > 1) ? (
            <nav className="skill-market-pagination" aria-label={l("技能分页", "Skills pagination")}>
                <Button disabled={page <= 1} onClick={() => setPage((n) => n - 1)}>
                    {l("上一页", "Previous")}
                </Button>
                <span>
                    {l(`第 ${page} / ${Math.max(1, Math.ceil(total / pageSize))} 页`, `Page ${page} / ${Math.max(1, Math.ceil(total / pageSize))}`)}
                </span>
                <Button disabled={page * pageSize >= total} onClick={() => setPage((n) => n + 1)}>
                    {l("下一页", "Next")}
                </Button>
            </nav>
        ) : null;
    const scriptAutoRunControl =
        scriptLoadState === "unavailable" ? undefined : (
            <div className="skill-script-autorun" role="group" aria-label="技能脚本设置">
                {scriptLoadState === "error" ? (
                    <Tooltip title={scriptLoadError || "读取技能脚本设置失败，暂时无法修改。"} placement="bottomRight">
                        <span id="skill-script-autorun-error" role="status" className="skill-script-autorun-error">
                            读取失败
                            <button type="button" className="skill-script-autorun-retry" onClick={() => setScriptReloadKey((key) => key + 1)}>
                                重试
                            </button>
                        </span>
                    </Tooltip>
                ) : null}
                <Tooltip title="打开后，助手运行技能里的脚本前不再询问。脚本在技能副本里运行，拿不到你的 API Key。" placement="bottomRight">
                    <label className="skill-script-autorun-toggle">
                        <span>自动运行技能脚本</span>
                        <Switch
                            size="sm"
                            checked={scriptAutoRun}
                            loading={scriptLoadState === "loading" || scriptSaving}
                            disabled={scriptLoadState !== "ready" || scriptSaving}
                            aria-label="自动运行技能脚本"
                            aria-describedby={scriptLoadState === "error" ? "skill-script-autorun-error" : undefined}
                            onChange={(checked) => void toggleScriptAutoRun(checked)}
                        />
                    </label>
                </Tooltip>
            </div>
        );
    const close = () => {
        setActionError("");
        setDetail(null);
        if (release || builtin) closeRelease();
    };
    if (view === "drafts" && !pending.length) return <Navigate to="?tab=mine" replace />;
    const mine = tab !== "market";
    return (
        <>
            <ExtensionActions
                noun="技能"
                primary={create}
                onImport={webMode ? undefined : () => setInstallOpen(true)}
                showTooltips={!installOpen && !editorOpen}
            />
            {tab === "publish" ? (
                <SkillPublishingPanel
                    create={create}
                    hasDrafts={pending.length > 0}
                    planId={params.get("planId") || undefined}
                    change={changeTab}
                />
            ) : (
                <>
                    {!chosen && actionError && <Callout tone="warning" title={actionError} onClose={() => setActionError("")} />}
                    {!error && installedError && <Callout tone="warning" title={installedError} action={<Button onClick={reload}>重试</Button>} />}
                    {!loading && !error && marketNotice && <Callout tone="warning" title={marketNotice} action={<Button onClick={reload}>重试</Button>} />}
                    <Catalog
                        mine={mine}
                        hasDrafts={pending.length > 0}
                        view={view}
                        cards={cards}
                        query={query}
                        hot={hot}
                        busy={busy}
                        create={create}
                        settings={view === "mine" && !webMode ? scriptAutoRunControl : null}
                        change={changeTab}
                        search={(value) => {
                            setPage(1);
                            setQuery(value);
                        }}
                        status={loading || (tab === "market" && installedLoading) ? <CatalogLoading /> : error ? <Callout tone="warning" title={error} action={<Button onClick={reload}>重试</Button>} /> : null}
                        pagination={pagination}
                    />
                </>
            )}
            {chosen && (
                <SkillDetailModal
                    key={release ? `${chosen.id}:${release.releaseId}` : chosen.id}
                    card={chosen}
                    skill={current || undefined}
                    release={release || undefined}
                    shareBuiltin={!!builtin}
                    busy={busy}
                    close={close}
                    actionError={actionError}
                    launch={launch}
                    prompt={skillExamplePrompt(example)}
                    install={
                        release && (!releaseSkill || releaseInstallation === "update") ? (
                            <Button
                                variant="primary"
                                loading={!!installingRelease}
                                disabled={webMode || !canInstallMarketRelease({ busy, installedLoading, installedError, installation: releaseInstallation, unsupportedReasons: releaseUnsupported })}
                                onClick={() => requestInstall(release, true)}
                            >
                                {webMode ? l("请在桌面端安装", "Install on Desktop") : releaseInstallation === "update" ? l("更新此版本", "Update Version") : l("安装此版本", "Install Version")}
                            </Button>
                        ) : null
                    }
                    warning={releaseUnsupported.join("、")}
                />
            )}
            <AppModal
                variant="form"
                scrollBody
                open={Boolean(versions)}
                title="恢复本机历史版本"
                onCancel={() => setVersions(null)}
                onOk={() => {
                    if (versions)
                        void action(async () => {
                            await rollbackSkill(versions.skill.skillId, versionId);
                            setVersions(null);
                        }, "已恢复指定版本");
                }}
                okText="恢复此版本"
                okButtonProps={{ disabled: !versions || versionId === versions.skill.versionId, loading: busy }}
            >
                <p>恢复后新对话可选择此版本。已有对话保留原先选定的版本。</p>
                <Select
                    className="mt-3 w-full"
                    value={versionId}
                    onChange={setVersionId}
                    options={versions?.items.map((v) => ({ value: v.id, label: `${v.versionLabel} · ${v.createdAt.slice(0, 10)}${v.id === versions.skill.versionId ? "（当前）" : ""}` }))}
                />
            </AppModal>
            <SkillEditorDrawer
                open={editorOpen}
                skill={edit}
                draft={draft}
                onDraft={(value) => {
                    setPending(writeDraft(value.id, value));
                    setEditorOpen(false);
                    changeTab("drafts");
                }}
                onClose={() => setEditorOpen(false)}
                onSaved={() => {
                    if (draft) {
                        try {
                            setPending(writeDraft(draft.id));
                        } catch {
                            setActionError("技能已创建，但原草稿未能移除");
                        }
                    }
                    setEditorOpen(false);
                    changeTab("mine");
                    reload();
                }}
            />
            <SkillInstallModal
                open={installOpen}
                onClose={() => setInstallOpen(false)}
                onManualCreate={() => {
                    setInstallOpen(false);
                    create();
                }}
                onInstalled={() => {
                    setInstallOpen(false);
                    changeTab("mine");
                    reload();
                }}
            />
            <SkillMarketInstallConfirmModal
                open={Boolean(pendingInstall)}
                request={pendingInstall?.request ?? null}
                loading={busy || Boolean(installingRelease)}
                onCancel={() => setPendingInstall(null)}
                onConfirm={() => {
                    if (!pendingInstall) return;
                    const { onRun } = pendingInstall;
                    setPendingInstall(null);
                    onRun();
                }}
            />
        </>
    );
}
