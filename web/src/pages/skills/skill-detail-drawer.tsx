import { Skeleton } from "@/components/ui/base/skeleton";
import { AppModal } from "@/components/ui/product/app-modal";
import { Bot, ChevronRight, ArrowUpRight, Code2, ExternalLink, FileArchive, FileImage, FileText, Maximize2, Minimize2, Search, Share, Star } from "lucide-react";
import { useEffect, useState, type MouseEvent, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { skillMarkdownBody } from "./skill-document";
import { skillFailureMessage } from "./skill-feedback";
import { skillSummary } from "./skill-presentation";
import { getSkillFile, listSkillFiles, skillFileRawURL, type Skill, type SkillPackageFile, type SkillPackageFileContent } from "@/services/api/skills";
import { getMarketFile, type MarketRelease } from "@/services/api/skill-market";
import { builtinPrompt } from "../extensions/skill-stories";
import { Media, Byline, type Card } from "../extensions/skill-tile";
import { SkillReleaseMarkdown } from "./market-file-preview";
import { requirementLabel } from "./market-copy";
import "./skill-view.css";
import { Button } from "@/components/ui/base/buttons";
import { Input, SearchInput } from "@/components/ui/base/input";

type PreviewMode = "preview" | "source";
type DetailProps = {
    card: Card;
    skill?: Skill;
    release?: MarketRelease;
    busy: boolean;
    close: () => void;
    actionError?: string;
    install: ReactNode;
    warning: string;
    shareBuiltin?: boolean;
    prompt?: string;
    launch: (skill: Skill, prompt?: string) => void;
};

export function SkillDetailModal({ card, skill, release, shareBuiltin, busy, close, actionError, install, warning, prompt, launch }: DetailProps) {
    const [copyStatus, setCopyStatus] = useState("");
    const [full, setFull] = useState(false);
    const [docs, setDocs] = useState(false);
    const example = prompt || builtinPrompt(card.builtin);
    const [sharing, setSharing] = useState(false);
    const [link, setLink] = useState("");
    const [open, setOpen] = useState(true);
    const requirements = release?.requirements ?? [];
    const summary = skillSummary(card.description, card.builtin);
    return (
        <AppModal
            open={open}
            flush
            width={docs ? "min(1200px, calc(100vw - 32px))" : "min(960px, calc(100vw - 32px))"}
            footer={null}
            aria-label={card.name}
            className="sk-dialog"
            transitionName="skill-view"
            onCancel={() => (full ? setFull(false) : setOpen(false))}
            afterClose={close}
            styles={{ mask: { backdropFilter: "blur(7px)" } }}
        >
            <div className={full ? "sk-detail sk-full" : docs ? "sk-detail sk-docs" : "sk-detail sk-overview"}>
                <div className="sk-intro">
                    <Media card={card} detail={!full} />
                    <div className="sk-summary">
                        <div className="sk-title">
                            <h1>{card.name}</h1>
                            <Byline card={card} />
                        </div>
                        {summary && <p className="sk-description">{summary}</p>}
                        {requirements.length > 0 && (
                            <div className="sk-meta">
                                {requirements.map((req) => (
                                    <span key={req}>{requirementLabel(req)}</span>
                                ))}
                            </div>
                        )}
                        {warning && <p role="alert">{warning}</p>}
                        {release?.requirementNotes && <p>{release.requirementNotes}</p>}
                        <div className="sk-actions" role="group" aria-label="技能操作">
                            {skill && (
                                <button type="button" className="sk-primary" disabled={busy} onClick={() => launch(skill, prompt)}>
                                    <Bot size={15} />
                                    {skill.isAdded ? "使用技能" : "启用并使用"}
                                </button>
                            )}
                            {install}
                            {(release || shareBuiltin) && (
                                <button type="button" className="sk-icon-btn" aria-label="分享" title="分享" onClick={() => { setCopyStatus(""); setSharing(true); }}>
                                    <Share size={15} />
                                </button>
                            )}
                            {card.save && (
                                <button type="button" className="sk-icon-btn" disabled={busy} aria-label={card.favorite ? "取消收藏" : "收藏"} title={card.favorite ? "取消收藏" : "收藏"} aria-pressed={card.favorite} onClick={card.save}>
                                    <Star size={15} fill={card.favorite ? "currentColor" : "none"} />
                                </button>
                            )}
                        </div>
                        {actionError && <p role="alert">{actionError}</p>}
                    </div>
                </div>
                {!full && <div className="sk-extras">
                    {example && skill && <button type="button" className="sk-prompt" disabled={busy} onClick={() => launch(skill, example)}>
                        <strong>{skill.isAdded ? "使用示例" : "启用并试用"}</strong><span>{example}</span><ArrowUpRight size={16} />
                    </button>}
                    <button type="button" className="sk-doc-toggle" aria-expanded={docs} onClick={() => setDocs(!docs)}>
                        <ChevronRight size={15} />技能文档与参考文件
                    </button>
                </div>}
                {docs && <FilePanel {...{ skill, release, full, setFull }} />}
            </div>
            <AppModal variant="form" open={sharing} title="分享技能" onCancel={() => setSharing(false)} footer={null}>
                <p>{card.name}</p>
                {link ? (
                    <SearchInput
                        readOnly
                        value={link}
                        enterButton="复制链接"
                        onSearch={async () => {
                            try {
                                await navigator.clipboard.writeText(link);
                                setCopyStatus("已复制");
                            } catch {
                                setCopyStatus("请手动复制链接");
                            }
                        }}
                    />
                ) : (
                    <Button className="mt-4" onClick={() => setLink(window.location.href)}>
                        生成分享链接
                    </Button>
                )}
                {copyStatus && <p role="status">{copyStatus}</p>}
                <p className="mt-2 text-xs">此链接仅在有权访问当前 BeefTV 服务的环境中可用。</p>
            </AppModal>
        </AppModal>
    );
}

function FilePanel({ skill, release, full, setFull }: Pick<DetailProps, "skill" | "release"> & { full: boolean; setFull: (value: boolean) => void }) {
    const [localFiles, setLocalFiles] = useState<SkillPackageFile[]>([]);
    const [loading, setLoading] = useState(Boolean(skill && !release));
    const [error, setError] = useState("");
    const [retry, setRetry] = useState(0);
    const [active, select] = useState("SKILL.md");
    const [filter, setFilter] = useState("");
    useEffect(() => {
        if (release || !skill) return;
        let stale = false;
        setLoading(true);
        setError("");
        setLocalFiles([]);
        void listSkillFiles(skill.skillId)
            .then((res) => {
                if (!stale) setLocalFiles(res.files);
            })
            .catch((cause) => {
                if (!stale) setError(skillFailureMessage(cause, "无法读取文件列表", "请重试。"));
            })
            .finally(() => {
                if (!stale) setLoading(false);
            });
        return () => {
            stale = true;
        };
    }, [skill?.skillId, skill?.versionId, release, retry]);
    const files = release?.files ?? localFiles;
    const file = files.find((row) => row.path === active) || files[0];
    const query = filter.trim().toLowerCase();
    const visibleFiles = files.filter((row) => row.path.toLowerCase().includes(query));
    return (
        <div className={file ? "sk-files" : "sk-files sk-files-empty"}>
            {file && (
                <div className="sk-file-list">
                    {files.length > 8 && (
                        <Input
                            size="sm"
                            className="sk-file-search"
                            prefix={<Search size={14} aria-hidden="true" />}
                            allowClear
                            placeholder="搜索文件"
                            aria-label="搜索文件"
                            value={filter}
                            onChange={(e) => setFilter(e.target.value)}
                        />
                    )}
                    <nav aria-label="技能文件">
                        {visibleFiles.map((row) => (
                            <button type="button" key={row.path} data-main-file={row.path === "SKILL.md" || undefined} aria-pressed={row.path === file.path} onClick={() => select(row.path)}>
                                <b>{row.path === "SKILL.md" ? "Skill" : "参考文件"}</b>
                                <span title={row.path}>{row.path.split("/").pop()}</span>
                            </button>
                        ))}
                        {!!query && !visibleFiles.length && <p className="sk-file-empty" role="status">没有匹配的文件</p>}
                    </nav>
                </div>
            )}
            <section>
                <header>
                    <FileText size={13} />
                    <span>{file?.path ?? "技能文件"}</span>
                    {(file || full) && (
                        <button type="button" aria-label={full ? "收起内容" : "展开内容"} onClick={() => setFull(!full)}>
                            {full ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
                        </button>
                    )}
                </header>
                {file ? (
                    <Reader key={file.path} file={file} skill={skill} release={release} paths={new Set(files.map((row) => row.path))} select={select} />
                ) : (
                    <div className="sk-paper">
                        {loading ? (
                            <Skeleton active paragraph={{ rows: 3 }} />
                        ) : error ? (
                            <>
                                <p role="alert">{error}</p>
                                <Button size="sm" onClick={() => setRetry((value) => value + 1)}>重试</Button>
                            </>
                        ) : (
                            <p>暂无文件可预览。</p>
                        )}
                    </div>
                )}
            </section>
        </div>
    );
}

function Reader({ skill, release, file, paths, select }: { skill?: Skill; release?: MarketRelease; file: SkillPackageFile; paths: Set<string>; select: (v: string) => void }) {
    const [source, setSource] = useState(false);
    const [data, setData] = useState<SkillPackageFileContent>();
    const [error, setError] = useState("");
    const [offset, setOffset] = useState(0);
    const [next, setNext] = useState<number>();
    const [retry, setRetry] = useState(0);
    useEffect(() => {
        let stale = false;
        setError("");
        setNext(undefined);
        const load = async () => {
            if (release) {
                const result = await getMarketFile(release.skillId, release.releaseId, file.path, offset);
                if (stale) return;
                if (result.encoding !== "utf-8") throw new Error("此格式暂不支持在线预览");
                setData((old) => ({ file, content: (offset ? old?.content || "" : "") + result.content, binary: false }));
                if (!result.eof && result.nextOffset > offset) setNext(result.nextOffset);
            } else if (skill) {
                const result = await getSkillFile(skill.skillId, file.path);
                if (!stale) setData(result.file);
            }
        };
        void load().catch((e) => {
            if (!stale) setError(skillFailureMessage(e, "文件读取失败", "请重试"));
        });
        return () => {
            stale = true;
        };
    }, [offset, file, release, skill?.skillId, retry]);
    return (
        <div className="sk-paper">
            {data && !data.binary && (/\.md$/i.test(file.path) || file.kind === "markdown") && (
                <button type="button" className="sk-source" aria-label={source ? "预览" : "查看源码"} onClick={() => setSource(!source)}>
                    <Code2 size={15} />
                </button>
            )}
            {data ? (
                !release && skill ? (
                    <SkillFilePreview skill={skill} content={data} file={file} mode={source ? "source" : "preview"} filePaths={paths} onNavigate={select} />
                ) : (/\.md$/i.test(file.path) || file.kind === "markdown") && !source ? (
                    <SkillReleaseMarkdown content={data.content} />
                ) : (
                    <pre>{data.content}</pre>
                )
            ) : (
                !error && <Skeleton active />
            )}
            {error && (
                <p role="alert">
                    {error}
                    <Button onClick={() => setRetry((n) => n + 1)}>重试</Button>
                </p>
            )}
            {next && <Button onClick={() => setOffset(next)}>继续读取说明</Button>}
        </div>
    );
}
function SkillFilePreview({ skill, file, content, mode, filePaths, onNavigate }: { skill: Skill; file: SkillPackageFile; content: SkillPackageFileContent; mode: PreviewMode; filePaths: Set<string>; onNavigate: (path: string) => void }) {
    const rawURL = skillFileRawURL(skill.skillId, file.path);
    if (content.binary) {
        if (file.kind === "image")
            return (
                <div className="skill-package-media-stage">
                    <img src={rawURL} alt={file.path} />
                </div>
            );
        if (file.kind === "video")
            return (
                <div className="skill-package-media-stage">
                    <video src={rawURL} controls playsInline preload="metadata" />
                </div>
            );
        if (file.kind === "audio")
            return (
                <div className="skill-package-media-stage">
                    <audio src={rawURL} controls preload="metadata" />
                </div>
            );
        return (
            <div className="skill-package-empty">
                <FileArchive className="mb-3 size-9" />
                <div>该文件不支持在线预览</div>
                <a className="mt-3 inline-flex items-center gap-1 text-foreground underline" href={rawURL} target="_blank" rel="noreferrer">
                    打开原始文件
                    <ExternalLink className="size-3.5" />
                </a>
            </div>
        );
    }
    if ((/\.md$/i.test(file.path) || file.kind === "markdown") && mode === "preview") {
        return <SkillMarkdown source={content.content} currentPath={file.path} filePaths={filePaths} onNavigate={onNavigate} />;
    }
    return (
        <pre className="skill-package-source">
            <code>{content.content}</code>
        </pre>
    );
}

function SkillMarkdown({ source, currentPath, filePaths, onNavigate }: { source: string; currentPath: string; filePaths: Set<string>; onNavigate: (path: string) => void }) {
    const navigate = (event: MouseEvent<HTMLAnchorElement>, href?: string) => {
        const target = resolveSkillPath(currentPath, href || "");
        if (!target || !filePaths.has(target)) return;
        event.preventDefault();
        onNavigate(target);
    };
    return (
        <article className="skill-package-markdown">
            <ReactMarkdown
                remarkPlugins={[remarkGfm]}
                components={{
                    a: ({ children, href }) => (
                        <a href={href} target={isExternalURL(href) ? "_blank" : undefined} rel={isExternalURL(href) ? "noreferrer" : undefined} onClick={(event) => navigate(event, href)}>
                            {children}
                        </a>
                    ),
                    table: ({ children }) => (
                        <div className="skill-package-table-wrap">
                            <table>{children}</table>
                        </div>
                    ),
                    img: ({ src, alt }) => {
                        if (isExternalURL(src)) return <img src={src} alt={alt || ""} loading="lazy" />;
                        const target = resolveSkillPath(currentPath, src || "");
                        if (target && filePaths.has(target))
                            return (
                                <button type="button" className="skill-package-inline-file" onClick={() => onNavigate(target)}>
                                    <FileImage className="size-4" />
                                    {alt || target}
                                </button>
                            );
                        return <span className="skill-package-inline-missing">{alt || src || "图片"}</span>;
                    },
                }}
            >
                {skillMarkdownBody(source)}
            </ReactMarkdown>
        </article>
    );
}

function resolveSkillPath(currentPath: string, href: string) {
    const cleanHref = href.split("#", 1)[0]?.split("?", 1)[0] || "";
    if (!cleanHref || isExternalURL(cleanHref) || cleanHref.startsWith("/")) return "";
    const base = currentPath.split("/").slice(0, -1);
    let decoded = cleanHref;
    try {
        decoded = decodeURIComponent(cleanHref);
    } catch {
        return "";
    }
    for (const segment of decoded.replaceAll("\\", "/").split("/")) {
        if (!segment || segment === ".") continue;
        if (segment === "..") base.pop();
        else base.push(segment);
    }
    return base.join("/");
}

function isExternalURL(value?: string) {
    return Boolean(value && /^(https?:|mailto:|data:)/i.test(value));
}
