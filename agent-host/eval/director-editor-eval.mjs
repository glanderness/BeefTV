// 导演 + 独立剪辑师质量评测闭环（吸收 Physion-Arc 1.0 / FilmBench / VEU-Bench / CutClaw 维度）。
// 分为两部分：
// 1. 确定性硬指标（0 token、可回归）：分镜节奏方差、去 AI 味、毛片精剪率、跨缝音频焊合；
// 2. 多维分解 VLM-as-Judge 评分标准（供真实模型/换模跑分使用，避免单一「感觉分」失真）。

export const AI_SLOP_CLICHE_PATTERNS = [
  /樱花.{0,12}红灯笼|红灯笼.{0,12}樱花/,
  /赛博霓虹.{0,12}废土.{0,12}机甲/,
  /仙侠光波|能量冲击波|网游燃向鼓点|电音卡点/,
  /悬空对掌|威亚浮空/,
];

export const DIRECTOR_EDITOR_RUBRIC = Object.freeze({
  version: '2026.1',
  references: ['Physion-Arc-1.0-Movie', 'FilmBench', 'VEU-Bench', 'EditBoard', 'CutClaw'],
  scale: { min: 1, max: 5 },
  axes: [
    {
      id: 'narrative_taste_anti_slop',
      label: '叙事品味与去 AI 味',
      weight: 0.22,
      anchors: {
        1: '堆砌网游/仙侠廉价套话（樱花红灯笼、发光火星、浮空威亚、乱码文字）。',
        3: '风格统一但略显套路，细节与光影克制度一般。',
        5: '鲜明电影级摄影风格（胶片颗粒、克制布光、物理材质可信），零廉价套话与水印文字。',
      },
    },
    {
      id: 'spatial_continuity_180',
      label: '空间轴线与主体连贯（180° 规则）',
      weight: 0.22,
      anchors: {
        1: '角色左右互换、半截出画、脸型/服装跨镜漂移或凭空多出兵器。',
        3: '主体基本一致，偶发轻微站位或前景道具小穿帮。',
        5: '双人居中构图稳、轴线一致、跨镜人脸服装道具完全连戏。',
      },
    },
    {
      id: 'pacing_cut_on_action',
      label: '镜头节奏与动作切点（Cut-on-Action）',
      weight: 0.22,
      anchors: {
        1: '全片等长机械均分，动作镜原地反复出拳拖沓，同机位静止处硬切明显跳帧。',
        3: '节奏基本流畅，但存在少量可裁剪的重复动作或略平的切点。',
        5: '长短镜头张弛有度（2–4s 短打配 5–6s 蓄力），切点落在动作发力/静动反差处，零废戏。',
      },
    },
    {
      id: 'audio_seam_cohesion',
      label: '声景克制与跨缝焊合',
      weight: 0.20,
      anchors: {
        1: '廉价网游鼓点或胡乱大喊，跨段时背景雨声/环境音明显断开重起或爆音。',
        3: '物理拟音尚可，但跨段切口仍能听出轻微底噪跳变。',
        5: '物理拟音真实克制，连续环境音底噪铺底 + 跨切点微叠化让整片听感浑然一体。',
      },
    },
    {
      id: 'evidence_honesty_budget',
      label: '审片诚实度与预算效率',
      weight: 0.14,
      anchors: {
        1: '未看片听声就宣称通过，或无脑整段重跑浪费预算。',
        3: '完成基础审片，但未用独立剪辑精剪先省钱。',
        5: '先用独立剪辑师实看音画并优先靠精剪修顺节奏与接缝，如实披露残余小瑕，预算克制。',
      },
    },
  ],
});

export function shotLengthStdDevSec(durationsSec) {
  const vals = (durationsSec || []).map(Number).filter((n) => Number.isFinite(n) && n > 0);
  if (vals.length < 2) return 0;
  const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
  const variance = vals.reduce((acc, v) => acc + (v - mean) ** 2, 0) / vals.length;
  return Number(Math.sqrt(variance).toFixed(3));
}

export function scoreDirectorStoryboard({ shots = [], promptText = '' } = {}) {
  const durations = shots.map((s) => Number(s?.durationSec || 0)).filter((n) => n > 0);
  const stdDev = shotLengthStdDevSec(durations);
  const uniformPenalty = durations.length >= 4 && stdDev < 0.4;
  const matchedCliches = AI_SLOP_CLICHE_PATTERNS
    .filter((re) => re.test(String(promptText || '')))
    .map((re) => re.source);
  const hasSoundCues = /(雨声|风声|脚步|拟音|呼吸|碰撞|环境音|大提琴|古琴|ambient|foley|rain|footstep)/i.test(String(promptText || ''));
  const distinctAngles = new Set(shots.map((s) => String(s?.angle || '').trim()).filter(Boolean)).size;
  const issues = [];
  if (uniformPenalty) issues.push('monotonous_uniform_shot_lengths');
  if (matchedCliches.length > 0) issues.push('ai_slop_cliches_detected');
  if (!hasSoundCues) issues.push('missing_physical_sound_design');
  if (shots.length >= 3 && distinctAngles < 2) issues.push('flat_camera_angle_variety');
  return {
    shotCount: durations.length,
    shotLengthStdDevSec: stdDev,
    distinctAngles,
    matchedCliches,
    hasSoundCues,
    passed: issues.length === 0,
    issues,
  };
}

export function scoreEditorialTimeline({ timeline, rawSourceDurationsMs = {} } = {}) {
  const clips = Array.isArray(timeline?.clips) ? timeline.clips : [];
  const videoClips = clips
    .filter((c) => c?.kind === 'video')
    .sort((a, b) => Number(a?.startMs || 0) - Number(b?.startMs || 0));
  const audioClips = clips.filter((c) => c?.kind === 'audio');
  const cuts = Math.max(0, videoClips.length - 1);

  const weldedCuts = videoClips.slice(1).filter((c) => (
    Number(c?.audioCrossfadeMs || 0) >= 60
    || (c?.transitionIn?.type === 'crossfade' && Number(c?.transitionIn?.durationMs || 0) > 0)
  )).length;
  const hasLoopedAmbientBed = audioClips.some((c) => c?.loop === true && Number(c?.durationMs || 0) >= Number(timeline?.durationMs || 0) * 0.8);

  // Measure whether raw takes were actively trimmed rather than blindly concatenated end-to-end.
  const uniqueNodes = [...new Set(videoClips.map((c) => c.nodeId).filter(Boolean))];
  const totalRawMs = uniqueNodes.reduce((sum, id) => sum + Number(rawSourceDurationsMs[id] || 0), 0);
  const totalUsedVideoMs = videoClips.reduce((sum, c) => sum + Number(c?.durationMs || 0), 0);
  const trimmedRatio = totalRawMs > 0 ? Number(Math.max(0, (totalRawMs - totalUsedVideoMs) / totalRawMs).toFixed(3)) : 0;

  const videoDurationsSec = videoClips.map((c) => Number(c?.durationMs || 0) / 1000);
  const pacingStdDevSec = shotLengthStdDevSec(videoDurationsSec);

  const issues = [];
  if (cuts > 0 && weldedCuts < cuts && !hasLoopedAmbientBed) {
    issues.push('unwelded_audio_seams');
  }
  if (totalRawMs >= 40000 && trimmedRatio < 0.05) {
    issues.push('blind_raw_concat_without_trimming');
  }
  if (videoClips.length >= 4 && pacingStdDevSec < 0.4) {
    issues.push('monotonous_edit_pacing');
  }
  if (timeline?.output?.normalizeLoudness !== true) {
    issues.push('missing_loudness_normalization');
  }
  return {
    videoClipCount: videoClips.length,
    cutCount: cuts,
    weldedCuts,
    hasLoopedAmbientBed,
    trimmedRatio,
    pacingStdDevSec,
    passed: issues.length === 0,
    issues,
  };
}
