export type InteractiveTourGesture = "click" | "drag" | "type" | "spotlight";

export type InteractiveTourPlacement = "auto" | "top" | "bottom" | "left" | "right";

export type BuiltinTourId =
    | "director_3d"
    | "canvas_basics"
    | "first_video"
    | "cloud_sync"
    | "timeline_deliver";

export type InteractiveTourStep = {
    /** Matches `[data-tour-id="<target>"]` in the live DOM. */
    target: string;
    title: string;
    body: string;
    gesture?: InteractiveTourGesture;
    placement?: InteractiveTourPlacement;
    /** Optional hint shown when target is on another surface. */
    fallbackHint?: string;
};

export type InteractiveTourDefinition = {
    id: string;
    title: string;
    subtitle: string;
    steps: InteractiveTourStep[];
};

export const BUILTIN_INTERACTIVE_TOURS: Record<BuiltinTourId, InteractiveTourDefinition> = {
    director_3d: {
        id: "director_3d",
        title: "3D 导演片场互动教程",
        subtitle: "4 步从零摆好机位并免费导出到画布",
        steps: [
            {
                target: "director-prompt-bar",
                title: "第 1 步 · 一句话摆戏或上传实景图",
                body: "输入剧情可快速排好草稿，也可点左上「场景」上传自己的实景图一键重建 3D 空间。",
                gesture: "type",
                placement: "top",
                fallbackHint: "请先在画布新建或双击打开一个「3D 导演片场」节点。",
            },
            {
                target: "director-actor-toggle",
                title: "第 2 步 · 绑定主角图、调姿势与站位",
                body: "点开「角色」可绑定画布主角定妆照、挑动作姿态，也能在场景里直接拖拽小人调整站位。",
                gesture: "click",
                placement: "top",
            },
            {
                target: "director-view-switcher",
                title: "第 3 步 · 环绕 / 俯视自由拖机位",
                body: "已为你切到「环绕」视角：直接拖动画面里的蓝色相机改构图，右上角小窗会同步显示实时画面。",
                gesture: "click",
                placement: "bottom",
            },
            {
                target: "director-export-btn",
                title: "第 4 步 · 免费导出到画布",
                body: "机位满意后点「导出到画布」，¥0 生成白模运镜与首尾帧草稿；回画布后先精修首帧确认人物画风，再手动或让右侧助手出正片。",
                gesture: "click",
                placement: "bottom",
            },
        ],
    },
    canvas_basics: {
        id: "canvas_basics",
        title: "画布新手动画导览",
        subtitle: "30 秒摸清新建、助手和剪辑入口",
        steps: [
            {
                target: "canvas-toolbar-add",
                title: "第 1 步 · 新建图片、视频或 3D 片场",
                body: "点这里可以添加图片、视频、音频、分镜脚本或 3D 导演片场；空白处双击也能快速添加。",
                gesture: "click",
                placement: "top",
            },
            {
                target: "canvas-toolbar-assistant",
                title: "第 2 步 · 随时呼叫创作助手",
                body: "遇到不会操作的功能，直接问助手「怎么用」，它可以替你执行，或像现在这样高亮按钮一步步带你点。",
                gesture: "click",
                placement: "left",
            },
            {
                target: "canvas-toolbar-timeline",
                title: "第 3 步 · 进剪辑合片交付",
                body: "生成完满意的镜头后点这里打开多轨时间线，加配音、字幕并免费导出完整 MP4。",
                gesture: "click",
                placement: "bottom",
            },
        ],
    },
    first_video: {
        id: "first_video",
        title: "零基础做出第一条成片",
        subtitle: "从素材到成片的 3 个核心入口",
        steps: [
            {
                target: "canvas-toolbar-add",
                title: "先建首帧图或 3D 导演片场",
                body: "想自由抽卡就建图片节点；想精准控制推拉环绕运镜，直接建「3D 导演片场」。",
                gesture: "click",
                placement: "top",
            },
            {
                target: "canvas-toolbar-assistant",
                title: "用助手配好画风与分镜",
                body: "点右上角打开创作助手，直接说你要的主题和画风，助手会自动锁画风并帮你排好节点。",
                gesture: "click",
                placement: "left",
            },
            {
                target: "canvas-toolbar-timeline",
                title: "多轨拼接与导出",
                body: "镜头都生成好后，点这里把视频与音频排进时间线，一键导出成片。",
                gesture: "click",
                placement: "bottom",
            },
        ],
    },
    cloud_sync: {
        id: "cloud_sync",
        title: "画布云同步导览",
        subtitle: "跨设备接续编辑与团队共享",
        steps: [
            {
                target: "canvas-header-cloud-sync",
                title: "点云朵图标管理同步",
                body: "登录账号即可免费使用 1 GB 云空间，手动上传或拉取当前画布，不扣算力余额。",
                gesture: "click",
                placement: "bottom",
            },
            {
                target: "canvas-toolbar-assistant",
                title: "也可以一句话交给助手",
                body: "在右侧助手里说「把当前画布同步到云端」，助手会直接替你上传并汇报空间余量。",
                gesture: "click",
                placement: "left",
            },
        ],
    },
    timeline_deliver: {
        id: "timeline_deliver",
        title: "多轨剪辑与交付导览",
        subtitle: "免费本地合成 MP4 与字幕",
        steps: [
            {
                target: "canvas-toolbar-timeline",
                title: "打开多轨时间线",
                body: "点这里进入剪辑台，把画布上的视频、图片和配音拖拽排轨，支持转场、多行字幕和响度均衡。",
                gesture: "click",
                placement: "bottom",
            },
            {
                target: "canvas-toolbar-assistant",
                title: "让助手帮你自动拼轨加字幕",
                body: "不想手动拖轨道时，直接告诉助手「把这几条视频拼成完整成片并加字幕」即可。",
                gesture: "click",
                placement: "left",
            },
        ],
    },
};

export const SHORTCUT_MENU_TOURS: ReadonlyArray<{ id: BuiltinTourId; label: string }> = [
    { id: "canvas_basics", label: "画布基础导览" },
    { id: "director_3d", label: "3D 导演片场教程" },
    { id: "first_video", label: "零基础出第一条片" },
    { id: "timeline_deliver", label: "多轨剪辑交付" },
];

export function resolveInteractiveTour(input: {
    tourId?: string;
    tourTitle?: string;
    tourSteps?: InteractiveTourStep[];
}): InteractiveTourDefinition | null {
    if (Array.isArray(input.tourSteps) && input.tourSteps.length > 0) {
        const cleanSteps = input.tourSteps
            .slice(0, 8)
            .filter((s) => Boolean(s?.target?.trim() && s?.title?.trim() && s?.body?.trim()));
        if (cleanSteps.length > 0) {
            return {
                id: input.tourId?.trim() || "custom",
                title: input.tourTitle?.trim() || "交互式操作指引",
                subtitle: "按高亮提示点击或跟随操作",
                steps: cleanSteps,
            };
        }
    }
    const id = input.tourId?.trim() as BuiltinTourId | undefined;
    if (id && id in BUILTIN_INTERACTIVE_TOURS) {
        return BUILTIN_INTERACTIVE_TOURS[id];
    }
    return null;
}
