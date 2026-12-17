import { createStyleProfileSnapshot, parseStyleProfile } from "@/lib/canvas/style-profile";
import {
    compileCanvasStylePreset,
    customCanvasStylePreset,
    recommendedCanvasStylePresets,
    type CanvasStylePreset,
    type ProjectStyleSelection,
} from "@/lib/canvas/canvas-style-system";

export type { CanvasStylePreset } from "@/lib/canvas/canvas-style-system";

// 精简画风提示词：聚焦视觉媒介、色彩光影与成片质感，直接同时服务图片与视频模型，不塞入负面词或固定服装约束。
const curatedCanvasStylePresets: CanvasStylePreset[] = [
    {
        id: "urban-live-action",
        title: "都市真人短剧",
        category: "真人实拍",
        description: "中性城市色调、真实东亚演员与自然实景光感，适合职场、都市与情感题材。",
        tags: ["职场", "情感", "现实生活"],
        prompt: "当代中国都市真人电影实拍质感，真实东亚人物与自然皮肤纹理，实景自然光与中性城市色调（雾灰、浅木、藏蓝与少量暖琥珀点缀），克制景深与真实生活空间质感。",
        imageUrl: "/short-drama-styles/urban-live-action.jpg",
    },
    {
        id: "period-live-action",
        title: "古装 / 年代真人",
        category: "真人实拍",
        description: "低饱和东方传统色与木构建筑光影，真实织物、器物与时代质感。",
        tags: ["古装", "民国", "历史"],
        prompt: "东方历史年代真人电影实拍质感，低饱和东方色板（米白、黛灰、木褐、靛青与少量朱砂点色），自然天光、窗纸漫射与烛火暖光，真实丝麻织物、木石建筑与年代器物质感。",
        imageUrl: "/short-drama-styles/period-live-action.jpg",
    },
    {
        id: "suspense-noir",
        title: "悬疑犯罪夜景",
        category: "真人实拍",
        description: "蓝黑低照度基底配实景冷暖光，强对比层次与心理压迫感。",
        tags: ["悬疑", "犯罪", "反转"],
        prompt: "现代悬疑犯罪真人电影暗调实拍质感，低照度高对比光影，蓝黑与炭灰冷基调配潮湿街景钠灯脏黄与冷白屏幕实景光，保留暗部层次与真实颗粒质感。",
        imageUrl: "/short-drama-styles/suspense-noir.jpg",
    },
    {
        id: "chinese-2d",
        title: "国漫 2D",
        category: "二维动画",
        description: "手绘粗细线稿、赛璐璐上色与工笔东方场景，清晰剪影与矿物东方色。",
        tags: ["古风", "仙侠", "二维"],
        prompt: "半写实国漫 2D 动画质感，有粗细变化的手绘线稿与赛璐璐分层明暗，工笔东方山水与中式建筑场景，月白、黛青、石青与朱砂金色矿物色板，清晰主体剪影与淡雅空气透视。",
        imageUrl: "/short-drama-styles/chinese-2d.jpg",
    },
    {
        id: "ink-narrative",
        title: "水墨叙事",
        category: "风格化动画",
        description: "宣纸留白与焦墨淡墨五级灰，少量朱砂石青点色，诗意国画笔触。",
        tags: ["水墨", "东方", "情绪"],
        prompt: "中国传统水墨叙事动画质感，宣纸纤维底纹与大面积留白，干湿浓淡墨阶与飞白笔触结合工笔勾线，焦墨主体轮廓清晰，少量朱砂与石青作情绪点色。",
        imageUrl: "/short-drama-styles/ink-narrative.jpg",
    },
    {
        id: "three-d-cartoon",
        title: "3D 卡通短剧",
        category: "三维动画",
        description: "轮廓鲜明的风格化 3D 角色、柔和次表面散射材质与明快温暖配色。",
        tags: ["3D", "喜剧", "治愈"],
        prompt: "风格化 3D 动画电影质感，造型简洁圆润、剪影鲜明、表情生动可读，柔和次表面散射半哑光材质，明快温暖配色与柔和体积光，细腻织物与木质触感。",
        imageUrl: "/short-drama-styles/three-d-cartoon.jpg",
    },
    {
        id: "fantasy-3d",
        title: "国风 3D 玄幻",
        category: "三维动画",
        description: "半写实东方人物、电影级 PBR 材质、中式奇观建筑与受控体积光特效。",
        tags: ["玄幻", "法术", "宏大场景"],
        prompt: "东方玄幻半写实 3D 动画电影质感，电影级 PBR 丝绸金属玉石材质，中式山门楼阁与云海奇观，黛青墨黑与古铜基底配单一高亮法术能量色及克制体积光。",
        imageUrl: "/short-drama-styles/fantasy-3d.jpg",
    },
    {
        id: "future-tech",
        title: "未来科技",
        category: "科幻实拍",
        description: "洁净白灰工业空间、精密机械材质与克制冷光构成的硬科幻质感。",
        tags: ["科技", "近未来", "硬科幻"],
        prompt: "近未来硬科幻电影实拍质感，洁净冷白、浅灰、石墨黑与拉丝钛金属工业结构，精密玻璃与哑光技术织物，清晰冷静顶光与极少量青蓝状态指示光。",
        imageUrl: "/short-drama-styles/future-tech.jpg",
    },
    {
        id: "cyberpunk-neon",
        title: "赛博霓虹",
        category: "科幻实拍",
        description: "高密度亚洲夜城、潮湿旧材质反光与受控青红霓虹实景光。",
        tags: ["赛博朋克", "霓虹", "都市夜景"],
        prompt: "高密度亚洲都市赛博朋克电影夜景实拍，潮湿沥青、旧水泥与氧化金属反射冷青与洋红霓虹实景光源，浓重城市烟火气与清晰可读的人物主光层次。",
        imageUrl: "/short-drama-styles/cyberpunk-neon.jpg",
    },
    {
        id: "retro-hong-kong",
        title: "复古港风",
        category: "年代实拍",
        description: "八九十年代胶片质感、钨丝暖光与青绿阴影，密集骑楼与怀旧烟火气。",
        tags: ["港风", "胶片", "年代都市"],
        prompt: "八九十年代华语都市复古港风 35mm 胶片电影质感，细腻胶片颗粒与柔和高光，钨丝灯暖黄与青绿色阴影交织，奶油白旧墙、墨绿瓷砖与骑楼茶餐厅时代气息。",
        imageUrl: "/short-drama-styles/retro-hong-kong.jpg",
    },
    {
        id: "clay-stop-motion",
        title: "黏土定格",
        category: "定格动画",
        description: "保留手塑质感的黏土角色、微缩实景棚拍景深与温暖实体手工感。",
        tags: ["黏土", "定格", "手工质感"],
        prompt: "手工黏土定格动画微缩棚拍质感，可见细微陶土与毛毡织物颗粒及手塑边缘，真实浅景深微缩布景与柔和棚内体积光，温暖陶土、米白与珊瑚黄手工配色。",
        imageUrl: "/short-drama-styles/clay-stop-motion.jpg",
    },
    {
        id: "black-white-noir",
        title: "黑白默片",
        category: "风格化实拍",
        description: "经典黑白灰阶、硬朗侧逆光影与胶片颗粒，强轮廓戏剧表现力。",
        tags: ["黑白", "默片", "电影感"],
        prompt: "经典黑白电影实拍质感，纯粹黑白与丰富中性灰阶层次，硬朗侧光、逆光轮廓与清晰投影塑造戏剧张力，适度银盐胶片颗粒与几何感构图。",
        imageUrl: "/short-drama-styles/black-white-noir.jpg",
    },
    {
        id: "space-opera",
        title: "太空歌剧",
        category: "科幻动画",
        description: "宏大星际舰船尺度、深空黑与舱体冷光，庄重史诗太空冒险质感。",
        tags: ["星际", "阵营", "史诗"],
        prompt: "史诗太空歌剧电影质感，宏大星际空间站与深空黑冷灰金属舱体，克制体积光与舷窗星云光晕，冷白与深蓝金属基调配少量警戒橙或能源蓝点缀。",
        imageUrl: "/short-drama-styles/space-opera.jpg",
    },
    {
        id: "comic-pop",
        title: "漫画分镜",
        category: "风格化动画",
        description: "强外轮廓、平涂高对比色块与网点纹理，鲜明动作喜剧表现力。",
        tags: ["漫画", "动作", "高对比"],
        prompt: "高对比漫画分镜视觉风格，清晰硬朗黑色外轮廓线、平涂大色块与细腻印刷网点纹理，米白墨黑基底配高饱和红黄蓝冲击色，强动势与鲜明剪影。",
        imageUrl: "/short-drama-styles/comic-pop.jpg",
    },
    {
        id: "storybook-fantasy",
        title: "绘本童话",
        category: "插画动画",
        description: "水彩纸张颗粒、手绘柔边与暖调童话色块，温暖治愈的插画世界。",
        tags: ["绘本", "童话", "温暖"],
        prompt: "温暖童话绘本插画动画质感，水彩纸张颗粒与柔和手绘笔触边缘，暖白、雾蓝、鼠尾草绿配蜜糖黄与珊瑚红点色，方向柔和的自然光影与童趣手工空间感。",
        imageUrl: "/short-drama-styles/storybook-fantasy.jpg",
    },
    {
        id: "surreal-dream",
        title: "超现实梦境",
        category: "风格化实拍",
        description: "写实材质与镜像错位空间并置，雾化冷暖光线营造心理梦境氛围。",
        tags: ["梦境", "超现实", "心理"],
        prompt: "超现实梦境电影实拍质感，写实物理材质与镜像、漂浮或尺度错位的梦境建筑并置，雾白、浅金、冷青与暗紫柔光氛围，平静神秘且细节真实。",
        imageUrl: "/short-drama-styles/surreal-dream.jpg",
    },
    {
        id: "nature-healing",
        title: "自然疗愈",
        category: "真人实拍",
        description: "通透自然日光、植物草木与棉麻木石质感，松弛清新的慢生活影调。",
        tags: ["疗愈", "自然", "慢生活"],
        prompt: "自然疗愈真人电影实拍质感，通透自然日光与林间斑驳光影，叶绿、苔藓绿、原木与米白低饱和清新色板，真实棉麻织物与乡野微风空气感。",
        imageUrl: "/short-drama-styles/nature-healing.jpg",
    },
    {
        id: "real-life-documentary",
        title: "现实生活纪实",
        category: "真人实拍",
        description: "低饱和自然灰土色、真实生活空间痕迹与观察式纪录片影像质感。",
        tags: ["家庭", "成长", "纪实"],
        prompt: "观察式现实纪实电影实拍质感，自然现场混合色温与轻微胶片颗粒，低饱和灰白、旧木与水泥在地色调，保留真实皮肤质感与日常生活空间痕迹。",
        imageUrl: "/short-drama-styles/real-life.jpg",
    },
];

const legacyStyleUpgrades: Partial<Record<string, ProjectStyleSelection>> = {
    "urban-live-action": { world: "urban", tone: "romantic", medium: "live-action", character: "realistic" },
    "period-live-action": { world: "historical", tone: "epic", medium: "live-action", character: "realistic" },
    "suspense-noir": { world: "suspense", tone: "dark", medium: "live-action", character: "realistic" },
    "chinese-2d": { world: "xianxia", tone: "epic", medium: "2d-guoman", character: "semi-real" },
    "ink-narrative": { world: "xianxia", tone: "healing", medium: "ink", character: "semi-real" },
    "three-d-cartoon": { world: "urban", tone: "light-comedy", medium: "3d-cartoon", character: "stylized" },
    "fantasy-3d": { world: "xianxia", tone: "epic", medium: "3d-anime", character: "semi-real" },
    "future-tech": { world: "science-fiction", tone: "epic", medium: "live-action", character: "realistic" },
    "cyberpunk-neon": { world: "science-fiction", tone: "dark", medium: "live-action", character: "realistic" },
    "space-opera": { world: "science-fiction", tone: "epic", medium: "3d-anime", character: "semi-real" },
    "nature-healing": { world: "pastoral", tone: "healing", medium: "live-action", character: "realistic" },
    "real-life-documentary": { world: "urban", tone: "healing", medium: "live-action", character: "realistic" },
};

const resolvedCuratedPresets: CanvasStylePreset[] = curatedCanvasStylePresets.map((preset) => ({
    ...preset,
    selection: legacyStyleUpgrades[preset.id],
    profile: createStyleProfileSnapshot({
        presetId: preset.id,
        title: preset.title,
        description: preset.description,
        tags: preset.tags,
        prompt: preset.prompt,
        coverUrl: preset.imageUrl,
        source: "builtin",
        revision: 1,
    }),
}));

const resolvableCanvasStylePresets: CanvasStylePreset[] = [...resolvedCuratedPresets, ...recommendedCanvasStylePresets];

// 风格中心优先展示 18 套精选图文风格，同时兼容历史 v2-* 组合 ID 解析。
export const canvasStylePresets: CanvasStylePreset[] = resolvedCuratedPresets;

export function resolveCanvasStylePreset(id?: string) {
    return resolvableCanvasStylePresets.find((preset) => preset.id === id) || customCanvasStylePreset(id);
}

export function resolveProjectCanvasStyle(presetId?: string, profileJson?: string | null): CanvasStylePreset | undefined {
    const preset = resolveCanvasStylePreset(presetId);
    const profile = parseStyleProfile(profileJson);
    if (!profile) return preset;
    return {
        id: profile.presetId,
        title: profile.title,
        category: preset?.category || "我的风格",
        description: profile.description,
        tags: [...profile.tags],
        prompt: profile.prompt,
        imageUrl: profile.coverUrl || preset?.imageUrl || "/short-drama-styles/real-life.jpg",
        selection: preset?.selection,
        profile,
    };
}
