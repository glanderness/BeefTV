import {
    PREFLIGHT_COMPLIANCE_ITEMS,
    SHORT_DRAMA_SAMPLE_SCRIPT,
    SHORT_DRAMA_SAMPLE_TITLE,
    WECHAT_13_SUBMISSION_FIELDS,
    recommendModelForShot,
    type DramaModelRecommendation,
    type DramaModelRole,
    type PreflightComplianceItem,
    type ShotModelHintInput,
} from "./drama-model-catalog";
import {
    buildDramaAgentActionPrompt,
    computeEpisodeProgress,
    findStaleShots,
    getWorkflowStepTransitionPlan,
    type DramaAgentActionInput,
    type DramaAgentActionKind,
    type EpisodeProgressSummary,
    type EpisodeUnitProgress,
    type StaleShotBoundAsset,
    type StaleShotEntry,
    type StaleShotsReport,
    type WorkflowCompletionTargetStatus,
} from "./drama-progress";

export {
    PREFLIGHT_COMPLIANCE_ITEMS,
    SHORT_DRAMA_SAMPLE_SCRIPT,
    SHORT_DRAMA_SAMPLE_TITLE,
    WECHAT_13_SUBMISSION_FIELDS,
    buildDramaAgentActionPrompt,
    computeEpisodeProgress,
    findStaleShots,
    getWorkflowStepTransitionPlan,
    recommendModelForShot,
    type DramaAgentActionInput,
    type DramaAgentActionKind,
    type DramaModelRecommendation,
    type DramaModelRole,
    type EpisodeProgressSummary,
    type EpisodeUnitProgress,
    type PreflightComplianceItem,
    type ShotModelHintInput,
    type StaleShotBoundAsset,
    type StaleShotEntry,
    type StaleShotsReport,
    type WorkflowCompletionTargetStatus,
};

export type HookRewriteSuggestion = {
    id: string;
    label: string;
    preview: string;
    apply: (script: string) => string;
};

export type OpeningHookDiagnosis = {
    passed: boolean;
    score: number;
    openingExcerpt: string;
    headline: string;
    issues: string[];
    suggestions: HookRewriteSuggestion[];
};

const HOOK_CONFLICT_RE = /(反转|真假|身份|质问|摔|撕|扯下|拔枪|倒计时|秘密|当众|冷笑|背叛|威胁|偷换|曝光|打脸|突然|竟然|竟敢|哗然|拦住|抓|砸|真相|证据|谁才是|别动|滚出去|[！!？?])/;
const HOOK_VISUAL_RE = /(特写|近景|眼神|雨水|暴雨|碎片|手机|文件|合同|项链|屏幕|大屏|血|火光|灯|推门|转身|抬眼|跪|巴掌|掌掴|监控)/;

export function diagnoseOpeningHook(scriptText: string): OpeningHookDiagnosis {
    const trimmed = scriptText.trim();
    if (!trimmed) {
        return {
            passed: false,
            score: 0,
            openingExcerpt: "",
            headline: "尚未输入剧本内容",
            issues: ["请先粘贴小说段落、分场剧本或加载 0 元示例剧本。"],
            suggestions: [
                {
                    id: "insert-hook-template",
                    label: "插入反转开场钩子",
                    preview: "第1镜【开场钩子·特写】：暴雨砸窗，主角当众扯下信物摔在桌上，冷笑质问对方：“你偷换的证据，现在全网都看到了！”",
                    apply: () => "第1镜【开场钩子·特写】：暴雨砸窗，主角当众扯下信物摔在桌上，冷笑质问对方：“你偷换的证据，现在全网都看到了！”\n",
                },
            ],
        };
    }

    const lines = trimmed
        .split(/\r?\n+/)
        .map((line) => line.trim())
        .filter(Boolean);
    const openingExcerpt = (lines[0] || trimmed).slice(0, 110);
    const firstBeat = lines.slice(0, 2).join(" ");

    const hasConflict = HOOK_CONFLICT_RE.test(firstBeat);
    const hasVisual = HOOK_VISUAL_RE.test(firstBeat);
    const tooLongWithoutHook = openingExcerpt.length > 95 && !hasConflict;

    const issues: string[] = [];
    if (!hasConflict) issues.push("前 3 秒缺少强情绪冲突、身份反转或悬念质问，划走率偏高。");
    if (!hasVisual) issues.push("首镜缺少具体视觉抓手（如特写/近景动作、强对比道具或环境动势）。");
    if (tooLongWithoutHook) issues.push("开场铺垫偏长，建议把最刺激的结果画面或核心台词前置到第 1 句。");

    const score = Math.min(100, (hasConflict ? 55 : 20) + (hasVisual ? 35 : 10) + (tooLongWithoutHook ? 0 : 10));
    const passed = hasConflict && hasVisual;

    const suggestions: HookRewriteSuggestion[] = [];
    if (!passed) {
        suggestions.push({
            id: "prepend-reversal-hook",
            label: "一键前置强冲突钩子",
            preview: "第1镜【开场钩子·特写】：刺眼闪光灯下，证据摔在桌面瞬间炸开，主角冷笑开口：“你藏了三年的秘密，今晚当众清算！”",
            apply: (text) => {
                const hookLine = "第1镜【开场钩子·特写】：刺眼闪光灯下，证据摔在桌面瞬间炸开，主角冷笑开口：“你藏了三年的秘密，今晚当众清算！”";
                return text.trim() ? `${hookLine}\n${text.trim()}` : hookLine;
            },
        });
        suggestions.push({
            id: "inject-closeup-cue",
            label: "补齐近景动作与悬念首句",
            preview: "把首句改写为近景面部情绪 + 核心悬念问句，压缩前戏到 3 秒内。",
            apply: (text) => {
                const rest = text.trim();
                const firstLine = lines[0] ?? rest;
                const rewritten = `第1镜【黄金3秒·近景特写】：镜头猛推主角眼神，${firstLine.replace(/^(第?\d+[镜场幕][：:】\]]*\s*)/, "")}（画面戛然而止，留出悬念！）`;
                return lines.length > 1 ? [rewritten, ...lines.slice(1)].join("\n") : rewritten;
            },
        });
    }

    return {
        passed,
        score,
        openingExcerpt,
        headline: passed ? "前 3 秒钩子达标：兼具视觉锚点与冲突张力" : "建议强化前 3 秒开场钩子",
        issues,
        suggestions,
    };
}

export type ScriptPitfallKey =
    | "multi_speaker"
    | "tiny_text"
    | "mirror_reflection"
    | "multi_action"
    | "fine_hands"
    | "costume_drift"
    | "long_oner"
    | "alpha_layer"
    | "low_light";

export type ScriptPitfallFinding = {
    id: string;
    pitfallKey: ScriptPitfallKey;
    title: string;
    severity: "high" | "medium";
    lineIndex: number;
    excerpt: string;
    advice: string;
    autoFixLabel: string;
    applyFix: (script: string) => string;
};

type PitfallRule = {
    key: ScriptPitfallKey;
    title: string;
    severity: "high" | "medium";
    test: (line: string) => boolean;
    advice: string;
    autoFixLabel: string;
    rewriteLine: (line: string) => string;
};

function splitLineAtClause(line: string): string {
    const clean = line.trim();
    const parts = clean.split(/[，,；;。]/).map((item) => item.trim()).filter(Boolean);
    if (parts.length < 2) {
        return `${clean}\n[拆镜补充·反打特写] 切至对手反应特写，单人接下一句台词。`;
    }
    const mid = Math.ceil(parts.length / 2);
    return `${parts.slice(0, mid).join("，")}。\n[拆镜接续·反打镜头] ${parts.slice(mid).join("，")}。`;
}

const PITFALL_RULES: PitfallRule[] = [
    {
        key: "multi_speaker",
        title: "多人同秒抢话 / 群口对白",
        severity: "high",
        test: (line) => {
            const speakerColons = line.match(/[\u4e00-\u9fa5A-Za-z0-9]{1,8}[：:]/g) ?? [];
            const nonSceneColons = speakerColons.filter((item) => !/^第?\d+/.test(item) && !/【/.test(item));
            return nonSceneColons.length >= 2 || /(齐声|同时喊|七嘴八舌|一起大喊|众人争吵|众人纷纷说)/.test(line);
        },
        advice: "AI 视频单镜多人同时开口易出现口型错乱与声画串位，建议拆成正反打单人口型镜。",
        autoFixLabel: "拆为正反打双镜",
        rewriteLine: (line) => splitLineAtClause(line.replace(/(齐声|同时喊|七嘴八舌|一起大喊)/g, "率先开口")),
    },
    {
        key: "tiny_text",
        title: "密集小字 / 屏幕公告 / 长文牌匾",
        severity: "high",
        test: (line) => /(小字|密密麻麻|聊天记录|一整页合同|条款全文|密密麻麻弹幕|长串字幕|手机屏保小字|说明书全文)/.test(line),
        advice: "AI 生图与视频极易把小字生成乱码；建议改为 2–4 个大字视觉聚焦 + 画外音念白，后期在时间线加真字幕。",
        autoFixLabel: "改为大字特写 + 后期字幕",
        rewriteLine: (line) => `${line.replace(/(密密麻麻|一整页合同|条款全文|聊天记录|小字)/g, "大字醒目标题特写")}（正文信息交由后期台词与时间线字幕呈现）`,
    },
    {
        key: "mirror_reflection",
        title: "镜面 / 玻璃强反射 / 水面多重倒影",
        severity: "medium",
        test: (line) => /(镜子|镜中倒影|玻璃倒影|落地窗倒影|水面倒映人脸|多重反射)/.test(line),
        advice: "镜面反射容易导致人物双脸或穿帮鬼影，建议改为过肩正拍或实景侧拍。",
        autoFixLabel: "改写为过肩正拍",
        rewriteLine: (line) => line.replace(/(镜子|镜中倒影|玻璃倒影|落地窗倒影|水面倒映人脸|多重反射)/g, "过肩侧拍实景人物"),
    },
    {
        key: "multi_action",
        title: "单镜多动作过载（连贯崩坏高发）",
        severity: "high",
        test: (line) => (line.match(/(推门|冲进|踢翻|拔枪|转身|跑出|摔倒|捡起|撕碎|砸向|跳下|躲避|扑过去|甩开)/g) ?? []).length >= 3,
        advice: "单镜塞入 3 个以上大幅位移动作极易肢体扭曲；拆成起势、动作峰值两个 3–4 秒短镜。",
        autoFixLabel: "拆分为两段短动作镜",
        rewriteLine: splitLineAtClause,
    },
    {
        key: "fine_hands",
        title: "复杂手指特写 / 精细器物操作",
        severity: "medium",
        test: (line) => /(十指|手指特写|穿针|弹钢琴手指|复杂手势|结印|数钞票特写|雕刻微距)/.test(line),
        advice: "多指高速细节易出六指/糊指，建议退到中景或用道具局部遮挡。",
        autoFixLabel: "切换中景保手型",
        rewriteLine: (line) => line.replace(/(十指|手指特写|穿针|弹钢琴手指|复杂手势|结印|数钞票特写|雕刻微距)/g, "中景肩部以上含蓄动作"),
    },
    {
        key: "costume_drift",
        title: "无锚点频繁换装",
        severity: "medium",
        test: (line) => /(瞬间换装|连换三套衣服|每句话换一套|随机服装)/.test(line),
        advice: "跨镜无锚点换装容易丢角色脸，建议先在 Step 2 资产圣经锁定固定服装关键词后再切场。",
        autoFixLabel: "标注锁定 Step 2 服装卡",
        rewriteLine: (line) => `${line}（沿用 Step 2 角色主卡固定服装关键词）`,
    },
    {
        key: "long_oner",
        title: "超长一镜到底（>15s）",
        severity: "high",
        test: (line) => /(一镜到底|连续拍摄20秒|30秒不切镜|长镜头不切)/.test(line),
        advice: "单段生成超过 10–15 秒一致性下降明显，建议拆分为 4–5 秒连续切镜。",
        autoFixLabel: "拆分为 5s 切镜",
        rewriteLine: splitLineAtClause,
    },
    {
        key: "alpha_layer",
        title: "复杂纱网 / 半透明多层重叠",
        severity: "medium",
        test: (line) => /(多层薄纱|镂空蕾丝叠加|半透明全息贴片|透明底贴片)/.test(line),
        advice: "多层半透明材质在常规视频模型中易糊化；若需透明贴片请走 seedream-5.5 单独拆层后进时间线合成。",
        autoFixLabel: "标记拆层贴片处理",
        rewriteLine: (line) => `${line}（透明贴片层单独走 seedream-5.5 出图后在时间线叠加）`,
    },
    {
        key: "low_light",
        title: "全黑弱光场景（面部易成糊团）",
        severity: "medium",
        test: (line) => /(伸手不见五指|全黑无光|漆黑一片|纯黑剪影对白)/.test(line),
        advice: "极暗画面在 480p 试样阶段会丢失五官锚点，建议补一条轮廓光或冷暖霓虹主光。",
        autoFixLabel: "补齐轮廓光锚点",
        rewriteLine: (line) => `${line.replace(/(伸手不见五指|全黑无光|漆黑一片|纯黑剪影对白)/g, "暗调夜景")}，加冷色侧逆轮廓光提亮面部`,
    },
];

export function detectScriptPitfalls(scriptText: string): ScriptPitfallFinding[] {
    const lines = scriptText.split(/\r?\n/);
    const findings: ScriptPitfallFinding[] = [];
    lines.forEach((rawLine, lineIndex) => {
        const line = rawLine.trim();
        if (!line) return;
        for (const rule of PITFALL_RULES) {
            if (!rule.test(line)) continue;
            findings.push({
                id: `${rule.key}-${lineIndex}`,
                pitfallKey: rule.key,
                title: rule.title,
                severity: rule.severity,
                lineIndex,
                excerpt: line.slice(0, 72),
                advice: rule.advice,
                autoFixLabel: rule.autoFixLabel,
                applyFix: (currentText) => {
                    const currentLines = currentText.split(/\r?\n/);
                    if (lineIndex >= 0 && lineIndex < currentLines.length) {
                        currentLines[lineIndex] = rule.rewriteLine(currentLines[lineIndex]);
                    }
                    return currentLines.join("\n");
                },
            });
        }
    });
    return findings;
}

export type StudioShotDraft = {
    title: string;
    plotDescription: string;
    action: string;
    dialogue: string;
    shotSize: string;
    cameraAngle: string;
    cameraMovement: string;
    durationMs: number;
    imagePrompt: string;
    videoPrompt: string;
    recommendedRole: DramaModelRole;
};

function inferShotSize(line: string): string {
    if (/(特写|眼神|指尖|项链|手机)/.test(line)) return "特写";
    if (/(近景|质问|冷笑|脸|对白)/.test(line)) return "近景";
    if (/(全景|大屏|全场|大厅|街道|暴雨)/.test(line)) return "全景";
    return "中景";
}

function inferCameraMovement(line: string): string {
    if (/(冲|跑|推门|追|扬起)/.test(line)) return "跟拍推进";
    if (/(哗然|全场|扫过|环视)/.test(line)) return "缓慢横摇";
    if (/(抬眼|直视|冷笑|特写)/.test(line)) return "微推静止";
    return "固定机位";
}

function stripShotPrefix(line: string, index: number): { title: string; body: string } {
    const prefixMatch = line.match(/^(第?\s*\d+\s*[镜场幕])(?:【([^】]+)】)?[：:\s]*(.*)$/);
    if (prefixMatch) {
        const tag = prefixMatch[2]?.trim();
        return { title: tag ? `镜${index + 1} · ${tag}` : `第 ${index + 1} 镜`, body: (prefixMatch[3] || line).trim() };
    }
    return { title: `第 ${index + 1} 镜`, body: line.trim() };
}

export function splitScriptToShots(scriptText: string, targetDurationSec = 30): StudioShotDraft[] {
    const clampedSec = Math.max(5, Math.min(300, Math.round(targetDurationSec || 30)));
    const targetMs = clampedSec * 1000;
    let rawBeats = scriptText.split(/\r?\n+/).map((line) => line.trim()).filter(Boolean);
    if (rawBeats.length === 1) {
        const sentenceBeats = (rawBeats[0].match(/[^。！？!?]+[。！？!?]*/g) ?? []).map((p) => p.trim()).filter(Boolean);
        if (sentenceBeats.length > 1) rawBeats = sentenceBeats;
    }
    if (rawBeats.length === 0) return [];

    const desiredCount = Math.max(1, Math.min(rawBeats.length, Math.max(1, Math.round(clampedSec / 4))));
    const mergedBeats: string[] = [];
    if (rawBeats.length <= desiredCount || rawBeats.length <= 12) {
        mergedBeats.push(...rawBeats);
    } else {
        const step = rawBeats.length / desiredCount;
        for (let i = 0; i < desiredCount; i++) {
            const start = Math.floor(i * step);
            const end = Math.floor((i + 1) * step);
            mergedBeats.push(rawBeats.slice(start, Math.max(start + 1, end)).join(" "));
        }
    }

    const baseDuration = Math.max(2500, Math.min(8000, Math.round(targetMs / mergedBeats.length / 500) * 500));
    let remainingMs = targetMs;

    return mergedBeats.map((beat, index) => {
        const { title, body } = stripShotPrefix(beat, index);
        const isLast = index === mergedBeats.length - 1;
        const durationMs = isLast
            ? Math.max(2000, Math.min(10000, remainingMs))
            : Math.min(baseDuration, Math.max(2000, remainingMs - (mergedBeats.length - 1 - index) * 2000));
        remainingMs = Math.max(0, remainingMs - durationMs);
        const shotSize = inferShotSize(body);
        const cameraMovement = inferCameraMovement(body);
        const dialogueMatch = body.match(/[“"「『]([^”"」』]+)[”"」』]/);
        const dialogue = dialogueMatch ? dialogueMatch[1].trim() : "";
        const rec = recommendModelForShot({ title, action: body, dialogue, plotDescription: body });
        const cleanBody = body.replace(/\s+/g, " ").trim();
        return {
            title,
            plotDescription: cleanBody,
            action: cleanBody,
            dialogue,
            shotSize,
            cameraAngle: shotSize === "特写" ? "平视微仰" : "平视",
            cameraMovement,
            durationMs,
            imagePrompt: `${shotSize}电影质感首帧，${cleanBody}，人物服装与面部保持主卡一致，戏剧布光`,
            videoPrompt: `${cameraMovement}，${cleanBody}${dialogue ? `，角色清晰口型念出台词：“${dialogue}”` : ""}，动作自然流畅`,
            recommendedRole: rec.role,
        };
    });
}
