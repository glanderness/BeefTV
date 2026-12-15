import { Button, Input } from "antd";
import { ArrowUpRight, Film, Sparkles, Wand2 } from "lucide-react";
import { useState, type KeyboardEvent } from "react";

import { SHORT_DRAMA_SAMPLE_SCRIPT, SHORT_DRAMA_SAMPLE_TITLE } from "./drama-diagnostics";

const { TextArea } = Input;

export type DramaHeroPrepareInput = {
    ideaOrScript: string;
    aspectRatio: "9:16" | "16:9";
    targetDurationSec: 15 | 30 | 60 | 90;
    qualityMode: "trial" | "upscale";
};

export type DramaTemplatePreset = {
    id: string;
    title: string;
    badge: string;
    subtitle: string;
    aspectRatio: "9:16" | "16:9";
    targetDurationSec: 15 | 30 | 60;
    script: string;
};

export const DRAMA_TEMPLATE_PRESETS: DramaTemplatePreset[] = [
    {
        id: "rainy-revenge",
        title: SHORT_DRAMA_SAMPLE_TITLE,
        badge: "豪门反转 · 30s",
        subtitle: "暴雨订婚宴当众揭穿假体检报告，前 3 秒冲突拉满（0 元立即可跑）",
        aspectRatio: "9:16",
        targetDurationSec: 30,
        script: SHORT_DRAMA_SAMPLE_SCRIPT,
    },
    {
        id: "cyber-chase",
        title: "霓虹追踪 48 小时（示例）",
        badge: "赛博悬疑 · 30s",
        subtitle: "雨夜霓虹天台记忆芯片争夺战，双线交叉剪切试样模板",
        aspectRatio: "9:16",
        targetDurationSec: 30,
        script: `第1镜【开场钩子·特写】：霓虹雨夜天台，林屿把碎裂的数据芯片按在栏杆上，警笛声由远及近：“谁先删掉这段备份，谁今晚都下不了楼。”
第2镜【身份反转·近景】：对面黑衣人摘下兜帽露出一模一样的面孔，抬起手腕亮出同款倒计时。
第3镜【冲突升级·中景】：闪电劈亮整片广告牌，林屿反手甩出加密手机，屏幕炸出全城监控画面。
第4镜【悬念收尾·特写】：特写瞳孔倒映倒数第三秒，林屿嘴角一扬跃向天台边缘。`,
    },
    {
        id: "plot-commerce",
        title: "闺蜜局反向种草（示例）",
        badge: "剧情带货 · 15s",
        subtitle: "3 秒痛点打脸 + 实物细节特写 + 悬念引导下单模板",
        aspectRatio: "9:16",
        targetDurationSec: 15,
        script: `第1镜【开场钩子·特写】：化妆间灯下，女主当众把对方递来的暗沉粉底推开：“这瓶带不出门，试试真持妆的。”
第2镜【产品实测·近景】：玻璃瓶身旋转特写，一抹轻薄水润推开在手背，水珠滑落不留痕。
第3镜【反转种草·特写】：八小时后聚光灯直拍特写，妆面透亮依旧，闺蜜愣住追问同款链接。`,
    },
];

type DramaEmptyHeroProps = {
    busy: boolean;
    onLoadPreset: (preset: DramaTemplatePreset) => Promise<void>;
    onPrepareWithAgent: (input: DramaHeroPrepareInput) => Promise<void>;
};

export function DramaEmptyHero({ busy, onLoadPreset, onPrepareWithAgent }: DramaEmptyHeroProps) {
    const [draft, setDraft] = useState("");
    const [aspectRatio, setAspectRatio] = useState<"9:16" | "16:9">("9:16");
    const [targetDurationSec, setTargetDurationSec] = useState<15 | 30 | 60 | 90>(30);
    const [qualityMode, setQualityMode] = useState<"trial" | "upscale">("trial");

    const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
        if (event.key === "Tab" && !draft.trim()) {
            event.preventDefault();
            setDraft(SHORT_DRAMA_SAMPLE_SCRIPT);
        }
    };

    const submitToAgent = () => {
        void onPrepareWithAgent({
            ideaOrScript: draft.trim(),
            aspectRatio,
            targetDurationSec,
            qualityMode,
        });
    };

    return (
        <div className="sds-hero-wrap">
            <div className="sds-hero-head">
                <span className="sds-hero-eyebrow">
                    <Film className="size-3.5" aria-hidden="true" />
                    短剧导演工作室
                </span>
                <h1 className="sds-hero-title">和导演 Agent 聊聊你的短剧想法</h1>
                <p className="sds-hero-subtitle">
                    输入一句话梗概或粘贴小说正文，按 Tab 可快速填入示例——Agent 自动拆集、定角色、出分镜，先低成本试样再精剪。
                </p>
            </div>

            <div className="sds-hero-composer">
                <TextArea
                    value={draft}
                    onChange={(event) => setDraft(event.target.value)}
                    onKeyDown={handleKeyDown}
                    autoSize={{ minRows: 4, maxRows: 8 }}
                    variant="borderless"
                    placeholder="例如：写一部豪门反转短剧，女主婚礼现场拆穿渣男，30 秒 4 个镜头，前 3 秒特写强冲突开场…（空框按 Tab 填入示例剧本）"
                    className="sds-hero-textarea"
                />

                <div className="sds-hero-bar">
                    <div className="sds-hero-pills">
                        <button
                            type="button"
                            className="sds-pill-toggle"
                            onClick={() => setAspectRatio((prev) => (prev === "9:16" ? "16:9" : "9:16"))}
                        >
                            {aspectRatio === "9:16" ? "9:16 竖屏" : "16:9 横屏"}
                        </button>
                        <button
                            type="button"
                            className="sds-pill-toggle sds-tabular"
                            onClick={() =>
                                setTargetDurationSec((prev) =>
                                    prev === 15 ? 30 : prev === 30 ? 60 : prev === 60 ? 90 : 15,
                                )
                            }
                        >
                            {targetDurationSec} 秒单集
                        </button>
                        <button
                            type="button"
                            className="sds-pill-toggle"
                            onClick={() => setQualityMode((prev) => (prev === "trial" ? "upscale" : "trial"))}
                        >
                            {qualityMode === "trial" ? "省钱试样（默认）" : "高清精修"}
                        </button>
                    </div>

                    <div className="sds-inline-actions">
                        <Button
                            disabled={busy}
                            onClick={() => void onLoadPreset(DRAMA_TEMPLATE_PRESETS[0])}
                        >
                            0 元试玩示例
                        </Button>
                        <Button
                            type="primary"
                            icon={<Sparkles className="size-4" />}
                            loading={busy}
                            onClick={submitToAgent}
                        >
                            让 Agent 开始筹备
                        </Button>
                    </div>
                </div>
            </div>

            <div className="sds-template-grid" aria-label="快捷剧本模板">
                {DRAMA_TEMPLATE_PRESETS.map((preset) => (
                    <button
                        key={preset.id}
                        type="button"
                        disabled={busy}
                        className="sds-template-card"
                        onClick={() => void onLoadPreset(preset)}
                    >
                        <div className="sds-template-top">
                            <span className="sds-template-badge">{preset.badge}</span>
                            <ArrowUpRight className="size-3.5 sds-template-arrow" aria-hidden="true" />
                        </div>
                        <strong className="sds-template-title">{preset.title}</strong>
                        <span className="sds-template-desc">{preset.subtitle}</span>
                        <span className="sds-template-cta">
                            <Wand2 className="size-3" aria-hidden="true" />
                            0 元一键载入工作台
                        </span>
                    </button>
                ))}
            </div>
        </div>
    );
}
