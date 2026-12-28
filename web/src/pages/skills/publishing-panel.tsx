import { Dropdown } from "@/components/ui/base/dropdown";
import { Form } from "@/components/ui/base/form";
import { Skeleton } from "@/components/ui/base/skeleton";
import { useCallback, useEffect, useState } from "react";
import { DirectorySearch, SkillLibraryNav, SkillViews } from "../extensions/discovery";
import { useSearchParams } from "react-router";
import { ChevronRight, CircleUserRound, FileText, Plus, Send } from "lucide-react";
import { AppModal } from "@/components/ui/product/app-modal";
import { resolveOfficialSiteOrigin } from "@/lib/official-site-urls";
import { getDesktopAppBinding } from "@/services/desktop-runtime";
import { getSkill, listSkills, type Skill } from "@/services/api/skills";
import { disconnectMarketAuthorization, preparePublication, refreshPublication, startMarketAuthorization, submitPublication, uploadPublication, type MarketAuthorization, type MarketSubmission, type PublishPlan } from "@/services/api/skill-market";
import { canSubmitPublication, needsPublicationTargetCorrection, publicationStatus, unsupportedRequirements } from "./market-copy";
import { SkillFileDetails } from "./skill-file-details";
import { skillFailureMessage } from "./skill-feedback";
import { loadPublicationHistory, mergePublications } from "./skill-publications";
import { PublicationDetailContent } from "./publication-detail-content";
import { SkillReleaseMarkdown } from "./market-file-preview";
import { PublicationForm, type PublicationFormValues } from "./publication-form";
import "./publishing-panel.css";
import { Callout } from "@/components/ui/product/callout";
import { Checkbox } from "@/components/ui/base/checkbox";
import { Button } from "@/components/ui/base/buttons";
import { useFeedback } from "@/components/ui/product/feedback";

type PublishingPanelProps = {
    planId?: string;
    hasDrafts: boolean;
    create: () => void;
    change: (tab: string) => void;
};

export async function openSkillWebsite(url: string) {
    const binding = getDesktopAppBinding()?.OpenSkillMarketURL;
    if (binding) await binding(url);
    else window.open(url, "_blank", "noopener,noreferrer");
}

export function SkillPublishingPanel({ planId, change, hasDrafts, create }: PublishingPanelProps) {
    const { message } = useFeedback();
    const [params, setParams] = useSearchParams();
    const [plans, setPlans] = useState<PublishPlan[]>([]);
    const [submissions, setSubmissions] = useState<MarketSubmission[]>([]);
    const [revision, setRevision] = useState(0);
    const [remoteError, setRemoteError] = useState("");
    const [query, setQuery] = useState("");
    const [selected, setSelected] = useState("");
    const [skills, setSkills] = useState<Skill[]>([]);
    const [auth, setAuth] = useState<MarketAuthorization>({});
    const [busy, setBusy] = useState(false);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [confirmed, setConfirmed] = useState(false);
    const [creating, setCreating] = useState(false);
    const [preparingFrom, setPreparingFrom] = useState<PublishPlan | null>(null);
    const [form] = Form.useForm<PublicationFormValues>();
    const publications = mergePublications(plans, submissions);
    const selectedPlan = plans.find(item => item.planId === selected);
    const currentRow = publications.find(item => item.key === selected || item.plan?.planId === selected || (selectedPlan?.submissionId && item.submission?.submissionId === selectedPlan.submissionId));
    const current = currentRow?.plan;
    const currentSubmission = current ? undefined : currentRow?.submission;
    const keyword = query.trim().toLocaleLowerCase();
    const visiblePublications = publications.filter(item => `${item.metadata.name} ${item.metadata.description} ${publicationStatus(item.status)}`.toLocaleLowerCase().includes(keyword));
    const website = auth.websiteUrl || `${resolveOfficialSiteOrigin()}/skills`;
    const replace = (next: PublishPlan) => { setPlans(items => [next, ...items.filter(item => item.planId !== next.planId)]); setSelected(next.planId); setConfirmed(false); setParams({ tab: "publish", planId: next.planId }); };
    const reload = useCallback(() => setRevision(value => value + 1), []);
    useEffect(() => {
        let stale = false;
        setLoading(true); setError("");
        void Promise.allSettled([loadPublicationHistory(), listSkills({ scope: "created", pageSize: 100 })]).then(([history, installed]) => {
            if (stale) return;
            if (history.status === "fulfilled") {
                const value = history.value;
                if (!value.localError) setPlans(value.plans);
                else setError(skillFailureMessage(value.localError, "本机草稿读取失败", "请刷新后重试。"));
                if (value.authorization) {
                    const authorization = value.authorization;
                    setAuth(previous => ({ ...authorization, ...(authorization.pending ? { userCode: previous.userCode, verificationUrl: previous.verificationUrl } : {}) }));
                }
                if (!value.remoteError || value.authorization?.connected === false) setSubmissions(value.submissions);
                setRemoteError(value.remoteError ? skillFailureMessage(value.remoteError, "历史投稿同步失败", "请检查账号连接后刷新重试。") : "");
            } else setError(skillFailureMessage(history.reason, "投稿记录读取失败", "请刷新后重试。"));
            if (installed.status === "fulfilled") setSkills(installed.value.skills);
            else setError(skillFailureMessage(installed.reason, "本机技能读取失败", "新建投稿前请刷新重试。"));
            setLoading(false);
        });
        return () => { stale = true; };
    }, [revision]);
    useEffect(() => { setSelected(planId || ""); }, [planId]);
    useEffect(() => {
        if (creating || busy) return;
        window.addEventListener("focus", reload);
        return () => window.removeEventListener("focus", reload);
    }, [creating, busy, reload]);
    useEffect(() => {
        const localSkillId = params.get("skillId");
        if (localSkillId && !loading) {
            form.resetFields();
            setPreparingFrom(null);
            const skill = skills.find(item => item.skillId === localSkillId && item.sourceType !== "market");
            if (skill) form.setFieldsValue({ localSkillId, name: skill.skillName, description: skill.description, versionLabel: skill.version || "1.0.0", publicationTarget: skill.marketRelease || skill.originalSkillId ? undefined : "new" });
            else setError("所选技能不可用，请选择可投稿的本机技能。");
            setCreating(true);
        }
    }, [params, form, skills, loading]);
    useEffect(() => { setConfirmed(false); }, [selected, current?.preview?.previewDigest, current?.archiveSha256, current?.status]);
    const run = async (work: () => Promise<unknown>) => {
        setBusy(true); setError("");
        try { await work(); } catch (e) { setError(skillFailureMessage(e, "投稿操作未完成", "请保留草稿，检查连接或提示中的使用条件后重试。")); } finally { setBusy(false); }
    };
    const makePlan = async (values: PublicationFormValues) => {
        const skill = skills.find(item => item.skillId === values.localSkillId);
        if (!skill) { setError("找不到本机技能，请重新选择。"); return; }
        if (preparingFrom && skill.skillId === preparingFrom.skillId && skill.versionId !== preparingFrom.versionId) {
            setError("本机技能已更新，原稿仍保留。请在「我的技能 → 已安装」检查当前文件后重新准备投稿。");
            return;
        }
        await run(async () => {
            const { localSkillId, publicationTarget, marketSkillId, ...fields } = values;
            const metadata = { ...preparingFrom?.metadata, ...fields, name: fields.name || skill.skillName, description: fields.description || skill.description, requirements: fields.requirements || [], showcase: preparingFrom?.metadata.showcase || [] };
            // The selected publication target owns the cloud ID; never reuse a
            // legacy metadata ID as an implicit update destination.
            delete metadata.skillId;
            replace(await preparePublication(localSkillId, metadata, { publicationTarget, marketSkillId: publicationTarget === "existing" ? marketSkillId : undefined }, preparingFrom?.planId));
            setPreparingFrom(null);
            setCreating(false); message.success("已准备本机草稿，请检查文件后确认上传");
        });
    };
    const selectSkill = (id: string) => {
        const skill = skills.find(item => item.skillId === id);
        if (skill) form.setFieldsValue({ name: skill.skillName, description: skill.description, versionLabel: skill.version || "1.0.0", publicationTarget: skill.marketRelease || skill.originalSkillId ? undefined : "new", marketSkillId: undefined });
    };
    const reprepare = (plan: PublishPlan) => run(async () => {
        const { skill } = await getSkill(plan.skillId);
        if (skill.versionId !== plan.versionId) throw new Error("本机技能已更新，原稿仍保留。请在「我的技能 → 已安装」检查当前文件后重新准备投稿。");
        setSkills(items => [skill, ...items.filter(item => item.skillId !== skill.skillId)]);
        form.resetFields();
        form.setFieldsValue({ ...plan.metadata, requirements: [...plan.metadata.requirements], localSkillId: plan.skillId, publicationTarget: undefined, marketSkillId: plan.marketSkillId || plan.metadata.skillId });
        setPreparingFrom(plan); setConfirmed(false); setCreating(true);
    });
    const newDraft = () => { setPreparingFrom(null); setSelected(""); setError(""); setParams({ tab: "publish" }); setCreating(true); form.resetFields(); };
    const closeForm = () => { setError(""); setCreating(false); if (params.has("skillId")) setParams({ tab: "publish" }); };
    const connectAuthorization = () => run(async () => {
        const value = await startMarketAuthorization(); setAuth(value);
        if (value.verificationUrl) await openSkillWebsite(value.verificationUrl);
    });
    const needsUpload = current?.status === "awaiting_upload_confirmation" || current?.status === "uploading";
    const needsPublish = current?.status === "awaiting_submit_confirmation";
    const connect = !auth.connected && (auth.userCode ? (
        <div className="skill-publish-authorization">
            <span>在官网核对确认码 <strong>{auth.userCode}</strong></span>
            <Button size="sm" disabled={busy || loading} onClick={reload}>我已授权</Button>
        </div>
    ) : <Button variant="text" loading={busy} disabled={loading} onClick={() => void connectAuthorization()}>连接账号</Button>);
    const hasRecords = publications.length > 0;
    const showListError = !creating && !currentRow && Boolean(error);
    const newButton = <Button variant="primary" shape="round" icon={<Plus size={15} />} onClick={newDraft} disabled={busy || loading}>新建投稿</Button>;
    return <>
        <div className="sk-tools sk-submission">
            <SkillLibraryNav view="publish" change={change} />
            {(hasRecords || query) && <DirectorySearch label="搜索投稿" query={query} search={setQuery} />}
            {(hasRecords || showListError || remoteError) && newButton}
        </div>
        <div className="sk-line">
            <h2 className="sk-subheading">投稿管理</h2>
            <div className="publication-actions">
                {hasRecords && !auth.userCode && connect}
                <Dropdown trigger={["click"]} menu={{ items: [
                    { key: "status", label: auth.connected ? "账号已连接" : "账号未连接", disabled: true },
                    { key: "refresh", label: "刷新投稿与连接状态", onClick: reload, disabled: loading },
                    { key: "website", label: "在官网查看投稿", onClick: () => void run(() => openSkillWebsite(`${website}/mine`)) },
                    ...(auth.connected ? [{ type: "divider" as const }, { key: "disconnect", label: "断开账号", onClick: () => void run(async () => { await disconnectMarketAuthorization(); setAuth({ connected: false }); setSubmissions([]); }) }] : []),
                ] }}><button type="button" className="assets-header-compact-button" aria-label="投稿账号与更多操作" title="投稿账号与更多操作" disabled={busy}><CircleUserRound size={17} /></button></Dropdown>
                <SkillViews view="publish" change={change} hasDrafts={hasDrafts} />
            </div>
        </div>
        <section className="skill-market-content" aria-label="技能投稿">
            {!loading && remoteError && <Callout tone="warning" title={remoteError} className="mb-4" action={<Button size="sm" onClick={reload}>重试</Button>} />}
            {showListError && <Callout tone="error" title={error} className="mb-4" action={<Button size="sm" onClick={reload}>重试</Button>} />}
            {!currentRow && (auth.userCode || (!hasRecords && (showListError || remoteError))) && connect}
            {loading && !hasRecords ? <Skeleton active paragraph={{ rows: 4 }} /> : visiblePublications.length ? (
                <div className="publication-list">
                    {visiblePublications.map(item => (
                        <button className="publication-row" type="button" key={item.key} onClick={() => {
                            setError("");
                            setSelected(item.plan?.planId || item.key);
                        }}>
                            <FileText size={18} aria-hidden="true" />
                            <span className="publication-name">{item.metadata.name}</span>
                            <span className="publication-version">{item.metadata.versionLabel}</span>
                            <span className="publication-status">{publicationStatus(item.status)}</span>
                            <ChevronRight size={15} aria-hidden="true" />
                        </button>
                    ))}
                </div>
            ) : keyword ? (
                <div className="publication-empty"><p>没有匹配的投稿</p><Button onClick={() => setQuery("")}>清空搜索</Button></div>
            ) : !showListError && !remoteError && (
                <div className="publication-empty">
                    <Send size={36} strokeWidth={1.4} aria-hidden="true" />
                    <h2>{auth.connected ? "还没有投稿" : "本机暂无投稿"}</h2>
                    <p>{auth.connected ? "选择自己创建的技能，预览后再发布" : "先准备草稿，或连接账号同步历史投稿"}</p>
                    <div className="publication-actions">{newButton}{!auth.userCode && connect}</div>
                </div>
            )}
            <PublicationForm form={form} open={creating} editing={Boolean(preparingFrom)} busy={busy}
                error={error} skills={skills} selectSkill={selectSkill} submit={makePlan} close={closeForm}
                create={() => { closeForm(); create(); }} />
        <AppModal flush scrollBody className="skill-release-dialog" wrapClassName="skill-release-wrap" open={Boolean(currentSubmission) && !creating} title={currentSubmission?.metadata.name || "投稿详情"} onCancel={() => { setError(""); setSelected(""); setParams({ tab: "publish" }); }} footer={currentSubmission ? <div className="skill-publish-footer">{error ? <Callout tone="error" title={error} /> : null}<Button onClick={() => void run(() => openSkillWebsite(`${website}/submissions/${encodeURIComponent(currentSubmission.submissionId)}`))}>在官网查看稿件</Button></div> : null} width="min(760px, calc(100vw - 32px))">
            {currentSubmission ? <PublicationDetailContent key={currentSubmission.submissionId} metadata={currentSubmission.metadata} status={currentSubmission.status} notices={currentSubmission.reviewReason ? <Callout tone="info" title="历史说明" >{currentSubmission.reviewReason}</Callout> : null}>
                <section className="skill-release-section"><SkillFileDetails files={currentSubmission.files || []} info={[{ label: "投稿编号", value: currentSubmission.submissionId }]} /></section>
            </PublicationDetailContent> : null}
        </AppModal>
        <AppModal flush scrollBody className="skill-release-dialog" wrapClassName="skill-release-wrap" open={Boolean(current) && !creating} title={current?.metadata.name || "投稿详情"} onCancel={() => { setError(""); setSelected(""); setParams({ tab: "publish" }); }} width="min(760px, calc(100vw - 32px))" footer={current ? <div className="skill-publish-footer">
                {!auth.connected && (needsUpload || needsPublish) && <div className="publication-actions"><span>连接账号后可上传或发布</span>{connect}</div>}
                {needsUpload ? <Checkbox checked={confirmed} onChange={e => setConfirmed(e.target.checked)}>已试用技能并核对分享权限，文件不含密钥或私人素材。</Checkbox> : null}
                {needsPublish ? <Checkbox checked={confirmed} onChange={e => setConfirmed(e.target.checked)}>我已核对以上内容，确认公开发布这份技能。</Checkbox> : null}
                <div className="skill-market-actions">
                    {!current.submissionId && current.status === "awaiting_upload_confirmation" ? <Button disabled={busy} onClick={() => void reprepare(current)}>修改信息</Button> : null}
                    {current.submissionId ? <><Button loading={busy} onClick={() => void run(async () => replace(await refreshPublication(current.planId)))}>刷新状态</Button><Button onClick={() => void run(() => openSkillWebsite(`${website}/submissions/${encodeURIComponent(current.submissionId!)}`))}>官网编辑</Button></> : null}
                    {needsUpload ? <Button variant="primary" disabled={!confirmed || !auth.connected || needsPublicationTargetCorrection(current) || unsupportedRequirements(current.metadata.requirements).length > 0} aria-label="上传私有草稿" loading={busy && auth.connected} onClick={() => void run(async () => { replace(await uploadPublication(current)); message.success("私有草稿已上传，请核对预览后确认发布"); })}>上传私有草稿</Button> : null}
                    {needsPublish ? <Button variant="primary" disabled={!auth.connected || !canSubmitPublication(current, confirmed)} aria-label="确认发布" loading={busy && auth.connected} onClick={() => {
                        void run(async () => { replace(await submitPublication(current)); message.success("已发布到技能市场"); });
                    }}>确认发布</Button> : null}
                </div>
            </div> : null}>
            {current ? <PublicationDetailContent key={current.planId} metadata={current.metadata} status={current.status} author={current.preview?.author} notices={<>
                {error ? <Callout tone="error" title={error} /> : null}
                {needsPublicationTargetCorrection(current) ? <Callout tone="warning" title="请修改信息并明确选择投稿目标，再重新准备。原稿和文件会继续保留。" /> : null}
                {unsupportedRequirements(current.metadata.requirements).length ? <Callout tone="warning" title="这份草稿包含未确认的使用条件，请修改信息后重新准备。纯文字技能无需额外理解能力。" /> : null}
                {current.preview?.warnings?.map(value => <Callout key={value} tone="warning" title={value} />)}
                {current.reviewReason ? <Callout tone="info" title="历史说明" >{current.reviewReason}</Callout> : null}
            </>}>
                <section className="skill-release-section"><SkillFileDetails preview={needsUpload || needsPublish} files={current.files} info={[{ label: "压缩包 SHA-256", value: current.archiveSha256 }, { label: "本机草稿编号", value: current.planId }, { label: "本机技能编号", value: current.skillId }, { label: "本机版本编号", value: current.versionId }, { label: "市场技能编号", value: current.marketSkillId }, { label: "投稿编号", value: current.submissionId }, { label: "预览摘要", value: current.preview?.previewDigest }]} /></section>
                <section className="skill-release-section"><details><summary>投稿信息</summary>
                    <p>投稿目标为{current.publicationTarget === "existing" ? "已有市场技能的新版本" : needsPublicationTargetCorrection(current) ? "需要确认" : "发布新技能"}</p>
                    {current.metadata.sourceUrl ? <p>来源链接 {current.metadata.sourceUrl}</p> : null}
                </details></section>
                {current.instruction ? <section className="skill-release-section"><details className="skill-release-instructions"><summary>使用说明</summary><SkillReleaseMarkdown content={current.instruction} /></details></section> : null}
            </PublicationDetailContent> : null}
        </AppModal>
        </section>
    </>;
}
