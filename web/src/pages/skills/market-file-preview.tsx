import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { skillMarkdownBody } from "./skill-document";

export function SkillReleaseMarkdown({ content }: { content: string }) {
    return (
        <article className="skill-release-markdown">
            <ReactMarkdown
                remarkPlugins={[remarkGfm]}
                components={{
                    a: ({ children, href }) =>
                        href && /^https?:\/\//i.test(href) ? (
                            <a href={href} target="_blank" rel="noreferrer">
                                {children}
                            </a>
                        ) : (
                            <span>{children}</span>
                        ),
                    table: ({ children }) => (
                        <div className="skill-release-table">
                            <table>{children}</table>
                        </div>
                    ),
                    img: ({ alt }) => <span>{alt || "图片"}</span>,
                }}
            >
                {skillMarkdownBody(content)}
            </ReactMarkdown>
        </article>
    );
}
