import fs from 'node:fs';
import { expect, test } from 'bun:test';
import { SYSTEM_PROMPT, SYSTEM_PROMPT_EN, systemPromptForLocale } from './system-prompt.mjs';

test('media policy chooses minimum evidence and never presents frames as watched or heard media', () => {
  for (const instruction of ['最低必要', 'mode=frames', 'mode=video', 'mode=audio', '静态截图', '不能据此声称', '15 秒', '分段', '实际读取的区间']) {
    expect(SYSTEM_PROMPT).toContain(instruction);
  }
  expect(SYSTEM_PROMPT).toContain('不必读取原生视频或音频');
  expect(SYSTEM_PROMPT).toContain('用户明确要求看视频并听音频');
  expect(SYSTEM_PROMPT).toContain('优先用 mode=video 一次覆盖音画');
  expect(SYSTEM_PROMPT).toContain('可对同区间补调 mode=audio');
  expect(SYSTEM_PROMPT).toContain('evidence:{startMs,endMs,modes,checks:true}');
  expect(SYSTEM_PROMPT).toContain('单个 media.overview evidence');
  expect(SYSTEM_PROMPT).toContain('媒体检查不能证明 ZIP 已生成');
});

test('skills apply to matching workflow without permanently locking topic switches', () => {
  for (const instruction of ['仅在继续对应工作流时按其步骤与限制执行', '连续推进无需确认的步骤', '用户明确要求分步确认', '系统暂停等待审批时才暂停', '当前工具与模型目录', 'action:"unload"', '按需 skill_load 读取', '没做的步骤不能说成已完成']) {
    expect(SYSTEM_PROMPT).toContain(instruction);
  }
  expect(SYSTEM_PROMPT).toContain('不要因题材相同而把单张图片、单个视频扩展成整套流程');
  expect(SYSTEM_PROMPT_EN.length).toBeLessThanOrEqual(2500);
  expect(systemPromptForLocale('en')).toBe(SYSTEM_PROMPT_EN);
  expect(systemPromptForLocale('zh-CN')).toBe(SYSTEM_PROMPT);
});

test('storyboard image and video nodes are bound back to their rows with the row prompts', () => {
  for (const instruction of ['imageNodeId', 'videoNodeId', 'imageGenerationPrompt', 'videoMotionPrompt']) {
    expect(SYSTEM_PROMPT).toContain(instruction);
  }
});

test('producer workflow respects studio changes, maintains plan_update, and inspects generated media', () => {
  for (const instruction of ['制作现场摘要', '不要用旧草稿覆盖用户的改动', 'plan_update', '查看产物是否符合分镜要求', 'canvas_generation_regenerate']) {
    expect(SYSTEM_PROMPT).toContain(instruction);
  }
  expect(SYSTEM_PROMPT).not.toContain('canvas_generation_propose');
  expect(SYSTEM_PROMPT).not.toContain('成功提案会结束本轮并等待用户确认');
  expect(SYSTEM_PROMPT).toContain('若仅发文章/剧本/素材且未要求生成，先给方案或分镜等确认，勿直接提交付费生成');
  expect(SYSTEM_PROMPT).toContain('明确要求生成且现场见「本片制作预算包已生效」时额度内自动连续执行并同轮审片/重做/剪辑');
  expect(SYSTEM_PROMPT).toContain('canvas_generation_submit');
  expect(SYSTEM_PROMPT).toContain('无预算包或超额时系统自动暂停等待用户批准');
});

test('optional short-film storyboard and cross-shot method lives in the versioned builtin skill instead of resident prompt', () => {
  expect(SYSTEM_PROMPT.length).toBeLessThanOrEqual(2500);
  expect(SYSTEM_PROMPT).not.toContain('短片分镜只填本次必需字段');
  expect(SYSTEM_PROMPT).not.toContain('同一商品、角色或场景需要跨镜一致时');
  expect(SYSTEM_PROMPT).not.toContain('H3 系列');
  expect(SYSTEM_PROMPT).not.toContain('prepareMedia');
  expect(SYSTEM_PROMPT).not.toContain('syncBoundNodes');
  expect(SYSTEM_PROMPT).toContain('省略 image/video');
  expect(SYSTEM_PROMPT).toContain('媒体节点只写提示词，连线用 @[node:id]');
  expect(SYSTEM_PROMPT).toContain('不要编造审批，也不要承诺已经扣费或已经出图');
  const skills = JSON.parse(fs.readFileSync(new URL('../backend/internal/skills/seed/skills.json', import.meta.url), 'utf8'));
  const producerSkill = skills.find((item) => item.skill_id === '14811816970252');
  const producerFullText = [producerSkill?.instruction ?? '', ...Object.values(producerSkill?.files ?? {})].join('\n');
  expect(producerFullText).toContain('短片分镜只填本次必需字段');
  expect(producerFullText).toContain('同一商品、角色或场景需要跨镜一致时');
  expect(producerFullText).toContain('H3 系列');
  expect(producerFullText).toContain('此规则不用于多素材参考模式');
  expect(producerFullText).toContain('不声称完成工具未提供的模式切换');
});
test('storyboard preparation and proposals allow full-batch submission without artificial 8/24 caps', () => {
  for (const instruction of [
    'canvas_script_prepare', 'canvas_script_rows_append', 'canvas_nodes_configure',
    'canvas_generation_submit', 'canvas_generation_regenerate',
  ]) {
    expect(SYSTEM_PROMPT).toContain(instruction);
  }
  expect(SYSTEM_PROMPT).not.toContain('单次最多 8 行');
  expect(SYSTEM_PROMPT).not.toContain('每批≤24');
  const skills = JSON.parse(fs.readFileSync(new URL('../backend/internal/skills/seed/skills.json', import.meta.url), 'utf8'));
  const producerSkill = skills.find((item) => item.skill_id === '14811816970252');
  const producerFullText = [producerSkill?.instruction ?? '', ...Object.values(producerSkill?.files ?? {})].join('\n');
  for (const instruction of [
    'canvas_script_prepare', 'canvas_script_rows_append', 'canvas_nodes_configure',
    'productionNodeIds 列出全部计划素材', 'audioVoice', 'title 模板',
  ]) {
    expect(producerFullText).toContain(instruction);
  }
  expect(producerFullText).not.toContain('单次最多 8 行');
  expect(producerFullText).not.toContain('每批不超过 24 的提案');
  const descriptors = JSON.parse(
    fs.readFileSync(new URL('./operation-descriptors.fixture.json', import.meta.url), 'utf8'),
  );
  const propose = descriptors.find((item) => item.id === 'canvas.generation.propose');
  expect(propose?.assistantModes).toEqual([]);
  expect(propose?.params?.properties?.nodeIds?.maxItems).toBeUndefined();
  expect(propose?.params?.properties?.productionNodeIds?.maxItems).toBeUndefined();
  const submit = descriptors.find((item) => item.id === 'canvas.generation.submit');
  expect(submit?.assistantModes).toContain('canvas');
  expect(submit?.assistantModes).not.toContain('read-only');
  const regenerate = descriptors.find((item) => item.id === 'canvas.generation.regenerate');
  expect(regenerate?.assistantModes).toContain('canvas');
  expect(regenerate?.assistantModes).not.toContain('read-only');
  const batchConfigure = descriptors.find((item) => item.id === 'canvas.nodes.configure');
  expect(batchConfigure?.assistantModes).toContain('canvas');
  expect(batchConfigure?.params?.properties?.nodes?.maxItems).toBeUndefined();
});
