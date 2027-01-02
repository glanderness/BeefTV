export const STAGE_TEMPLATES = [
    { id: "empty_studio", label: "摄影棚空地" },
    { id: "living_room", label: "室内客厅" },
    { id: "street_alley", label: "街头巷口" },
    { id: "city_crosswalk", label: "都市十字路口" },
    { id: "cafe_interior", label: "咖啡馆室内" },
    { id: "corridor", label: "纵深走廊" },
    { id: "rooftop_plaza", label: "天台广场" },
] as const;

export const SHOT_SIZES = [
    { id: "extreme_wide", label: "大远景" },
    { id: "wide", label: "全景" },
    { id: "full", label: "全身景" },
    { id: "medium", label: "中景" },
    { id: "medium_close", label: "中近景" },
    { id: "close_up", label: "特写" },
    { id: "extreme_close_up", label: "大特写" },
] as const;

export const CAMERA_ANGLES = [
    { id: "eye_level", label: "平视机位" },
    { id: "low_angle", label: "低角度仰拍" },
    { id: "high_angle", label: "高角度俯拍" },
    { id: "over_shoulder", label: "过肩镜头" },
    { id: "dutch", label: "倾斜构图" },
    { id: "bird_eye", label: "顶视俯拍" },
    { id: "rear_chase", label: "背后追焦" },
    { id: "low_side_track", label: "低角度侧跟" },
] as const;

export const CAMERA_MOVES = [
    { id: "static", label: "固定机位" },
    { id: "dolly_in", label: "推镜" },
    { id: "dolly_out", label: "拉镜" },
    { id: "truck_left", label: "左移跟拍" },
    { id: "truck_right", label: "右移跟拍" },
    { id: "orbit_left", label: "左环绕" },
    { id: "orbit_right", label: "右环绕" },
    { id: "orbit_180", label: "180° 环绕" },
    { id: "orbit_360", label: "360° 环绕" },
    { id: "crane_up", label: "升起俯览" },
    { id: "crane_down", label: "下降聚焦" },
    { id: "handheld", label: "轻微手持" },
    { id: "push_to_closeup", label: "推至特写" },
    { id: "rear_chase", label: "背后跟跑" },
    { id: "low_side_track", label: "侧面贴地跟跑" },
    { id: "dolly_zoom", label: "希区柯克变焦" },
    { id: "whip_pan", label: "甩镜切入" },
    { id: "fpv_dive", label: "俯冲穿越" },
] as const;

export const DIRECTOR_POSES = [
    { id: "stand", label: "自然站立" },
    { id: "walk", label: "行走" },
    { id: "run", label: "奔跑" },
    { id: "sit", label: "坐姿" },
    { id: "squat", label: "蹲姿" },
    { id: "kneel", label: "跪地" },
    { id: "lean", label: "倚靠" },
    { id: "look_back", label: "回头" },
    { id: "talk", label: "交谈" },
    { id: "argue", label: "争执" },
    { id: "reach", label: "伸手触碰" },
    { id: "hold_cup", label: "手持饮品" },
    { id: "phone", label: "看手机" },
    { id: "arms_crossed", label: "双臂交叉" },
    { id: "hands_hips", label: "双手叉腰" },
    { id: "bow", label: "鞠躬" },
    { id: "wave", label: "挥手示意" },
    { id: "fight_guard", label: "格斗起手" },
    { id: "punch", label: "出拳" },
    { id: "kick", label: "踢腿" },
    { id: "push", label: "推开" },
    { id: "collapse", label: "倒地" },
] as const;

export const BODY_PRESETS = [
    { id: "standard_male", label: "标准成年男性 (1.72m)" },
    { id: "standard_female", label: "标准成年女性 (1.66m)" },
    { id: "athletic", label: "高大健硕 (1.80m)" },
    { id: "slim", label: "纤瘦体态 (1.66m)" },
    { id: "teen", label: "青少年 (1.58m)" },
    { id: "child", label: "儿童 (1.25m)" },
] as const;

export const ACTOR_STYLES = [
    { id: "capsule", label: "色块胶囊（默认推荐）" },
    { id: "mannequin", label: "高幅人形（可选）" },
] as const;

export const ACTOR_COLOR_ORDER = ["red", "blue", "amber", "emerald", "violet", "slate"] as const;

export const COLOR_TAG_HEX: Record<string, string> = {
    red: "#ef4444",
    blue: "#3b82f6",
    amber: "#f59e0b",
    emerald: "#10b981",
    violet: "#8b5cf6",
    slate: "#64748b",
};

export const COLOR_TAG_LABEL: Record<string, string> = {
    red: "红色",
    blue: "蓝色",
    amber: "黄色",
    emerald: "绿色",
    violet: "紫色",
    slate: "灰白色",
};

export const PLACEMENT_SLOTS = [
    { id: "center", label: "画面中心" },
    { id: "front_center", label: "前景正中" },
    { id: "front_left", label: "前景左侧" },
    { id: "front_right", label: "前景右侧" },
    { id: "back_center", label: "后景正中" },
    { id: "back_left", label: "后景左侧" },
    { id: "back_right", label: "后景右侧" },
] as const;

export function templateLabel(id?: string): string {
    return STAGE_TEMPLATES.find((t) => t.id === id)?.label || "摄影棚空地";
}

export function poseLabel(id?: string): string {
    return DIRECTOR_POSES.find((p) => p.id === id)?.label || "自然站立";
}

export function shotSizeLabel(id?: string): string {
    return SHOT_SIZES.find((s) => s.id === id)?.label || "中景";
}

export function angleLabel(id?: string): string {
    return CAMERA_ANGLES.find((a) => a.id === id)?.label || "平视机位";
}

export function moveLabel(id?: string): string {
    return CAMERA_MOVES.find((m) => m.id === id)?.label || "固定机位";
}
