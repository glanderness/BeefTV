import type { SkillPackageFile } from "@/services/api/skills";

export function SkillFileDetails({ files, info, preview = false }: { preview?: boolean; files: SkillPackageFile[]; info: Array<{ label: string; value?: string | number }> }) {
    const list = <ul>{files.map(file => <li key={file.path}><span>{file.path}</span><span>{file.size} 字节</span></li>)}</ul>;
    const details = <details className="skill-file-details">
        <summary>{preview ? "高级信息" : "文件与高级信息"}</summary>
        {!preview && list}
        <dl>{info.filter(item => item.value !== undefined && item.value !== "").map(item => <div key={item.label}><dt>{item.label}</dt><dd>{item.value}</dd></div>)}</dl>
    </details>;
    return preview ? <div className="skill-file-details publication-files">
        <h3>投稿文件（{files.length}）</h3>
        {list}
        {details}
    </div> : details;
}
