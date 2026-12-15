import {
    createProject,
    createProjectUnit,
    createUnitWorkflow,
    getProject,
    replaceUnitShots,
    updateWorkflowStep,
} from "@/services/api/projects";
import { openOrCreateCanvasForUnit } from "./drama-canvas-sync";
import {
    SHORT_DRAMA_SAMPLE_SCRIPT,
    SHORT_DRAMA_SAMPLE_TITLE,
    getWorkflowStepTransitionPlan,
    splitScriptToShots,
} from "./drama-diagnostics";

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

export type CreateSeededDramaInput = {
    title: string;
    aspectRatio: "9:16" | "16:9";
    script: string;
    durationSec: number;
    unitTitle?: string;
    description?: string;
};

/** 创建连载剧集项目、第 1 集剧本、结构化分镜及关联画布（全链路 0 元写入 SQLite）。 */
export async function createSeededDramaProject(opts: CreateSeededDramaInput) {
    const { project } = await createProject({
        name: opts.title,
        type: "short-drama",
        aspectRatio: opts.aspectRatio,
        description: opts.description || "0 元引导剧本与多集连载工程",
    });
    const { unit } = await createProjectUnit(project.id, {
        kind: "episode",
        title: opts.unitTitle || "第 1 集",
        sourceText: opts.script,
        position: 0,
    });
    const drafts = opts.script.trim() ? splitScriptToShots(opts.script, opts.durationSec) : [];
    if (drafts.length > 0) {
        const detailSnap = await getProject(project.id);
        await replaceUnitShots(project.id, unit.id, {
            expectedShotIds: [],
            expectedRevision: detailSnap.project.revision,
            shots: drafts.map((draft, index) => ({
                unitId: unit.id,
                title: draft.title,
                description: draft.plotDescription,
                position: index,
                durationMs: draft.durationMs,
                status: "draft",
                revision: {
                    plotDescription: draft.plotDescription,
                    action: draft.action,
                    dialogue: draft.dialogue,
                    shotSize: draft.shotSize,
                    cameraAngle: draft.cameraAngle,
                    cameraMovement: draft.cameraMovement,
                    durationMs: draft.durationMs,
                    imagePrompt: draft.imagePrompt,
                    videoPrompt: draft.videoPrompt,
                },
            })),
        });
        const { workflow } = await createUnitWorkflow(project.id, unit.id);
        const storyStep = workflow.steps.find((s) => s.stepKey === "story");
        if (storyStep) {
            for (const nextStatus of getWorkflowStepTransitionPlan(storyStep.status)) {
                await updateWorkflowStep(project.id, storyStep.id, {
                    status: nextStatus,
                    outputJson: nextStatus === "completed" ? JSON.stringify({ shotCount: drafts.length }) : undefined,
                });
            }
        }
    }
    const readyDetail = await getProject(project.id);
    const readyUnits = readyDetail.units.slice().sort((a, b) => a.position - b.position);
    const canvasUrl = await openOrCreateCanvasForUnit(readyDetail, readyUnits[0] || unit);
    const canvasId = decodeURIComponent(canvasUrl.replace(/^\/canvas\//, "").split(/[?#]/)[0] || "");
    return { project, unit, canvasId };
}
