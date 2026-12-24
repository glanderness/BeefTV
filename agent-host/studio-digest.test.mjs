import { describe, expect, test } from 'bun:test';
import {
  applyMonotoneMediaCutoff,
  buildStudioDigest,
  buildUnboundMediaReminder,
  describeChangesSince,
  evaluateMonotoneMediaCutoff,
  isTransientStudioTailMessage,
  nodeState,
  normalizeSystemHeaderMessages,
  snapshotOf,
  withCurrentStudio,
} from './studio-digest.mjs';

const media = (id, type, title, meta = {}) => ({ id, type, title, metadata: meta });
const board = (rows) => ({ id: 'board-1', type: 'script', title: '13楼的外卖', metadata: { storyboard: { rows } } });
const row = (n, extra = {}) => ({ id: `row-${n}`, shotNumber: n, durationSeconds: 5, plotDescription: `第${n}镜剧情`, imageGenerationPrompt: 'p', videoMotionPrompt: '', ...extra });

describe('nodeState', () => {
  test('进行中、失败、完成、空', () => {
    expect(nodeState(media('a', 'image', 'x', { status: 'loading' }))).toBe('running');
    expect(nodeState(media('a', 'image', 'x', { taskStatus: 'queued' }))).toBe('running');
    expect(nodeState(media('a', 'image', 'x', { status: 'error' }))).toBe('failed');
    expect(nodeState(media('a', 'image', 'x', { assetId: 'asset-1' }))).toBe('done');
    expect(nodeState(media('a', 'image', 'x', { providerAsset: { uri: 'asset://asset-ext-1' } }))).toBe('done');
    expect(nodeState(media('a', 'video', 'x', { providerAsset: { uri: 'asset://asset-ext-2' } }))).toBe('done');
    expect(nodeState(media('a', 'image', 'x'))).toBe('empty');
  });

  test('providerAsset.uri 变更会被内容指纹识别为节点变动', () => {
    const before = snapshotOf([media('ext-1', 'image', '女主播', { providerAsset: { uri: 'asset://asset-v1' } })]);
    const after = snapshotOf([media('ext-1', 'image', '女主播', { providerAsset: { uri: 'asset://asset-v2' } })]);
    expect(describeChangesSince(before, after)).toContain('用户修改了「女主播」');
  });
});

describe('buildStudioDigest', () => {
  const canvas = {
    revision: 12,
    nodes: [
      board([row(1, { imageNodeId: 'img-1', videoNodeId: 'vid-1' }), row(2, { imageNodeId: 'img-2' }), row(3)]),
      media('img-1', 'image', '镜1首帧', { status: 'success', assetId: 'a1' }),
      media('vid-1', 'video', '镜1视频', { status: 'loading' }),
      media('img-2', 'image', '镜2首帧', { status: 'error', generationErrorSummary: '内容审核未通过' }),
    ],
    connections: [{ id: 'c1', fromNodeId: 'img-1', toNodeId: 'vid-1' }],
  };
  test('包含版本、分镜行绑定、进行中与失败，并带上 id', () => {
    const { text } = buildStudioDigest(canvas, { selectedNodeIds: ['img-2'] });
    expect(text).toContain('画布版本 12');
    expect(text).toContain('分镜板「13楼的外卖」id=board-1，共 3 镜');
    expect(text).toContain('镜1 5s｜行id=row-1｜首帧 img-1 完成｜视频 vid-1 生成中');
    expect(text).toContain('镜2 5s｜行id=row-2｜首帧 img-2 失败｜视频 — 未建');
    expect(text).toContain('镜3 5s｜行id=row-3｜首帧 — 未建');
    expect(text).toContain('生成中：vid-1');
    expect(text).toContain('失败：img-2「镜2首帧」内容审核未通过');
    expect(text).toContain('用户选中：img-2');
  });
  test('用户选中超过 8 个节点时显式提示总数', () => {
    const many = Array.from({ length: 10 }, (_, i) => media(`sel-${i + 1}`, 'image', `图${i + 1}`, { status: 'success', assetId: `a${i + 1}` }));
    const { text } = buildStudioDigest({ revision: 2, nodes: many, connections: [] }, { selectedNodeIds: many.map((n) => n.id) });
    const selectedLine = text.split('\n').find((line) => line.startsWith('用户选中：')) || '';
    expect(selectedLine).toContain('sel-1');
    expect(selectedLine).toContain('sel-8');
    expect(selectedLine).not.toContain('sel-9');
    expect(selectedLine).toContain('…共 10 个');
  });
  test('同一状态输出完全相同（缓存友好）', () => {
    expect(buildStudioDigest(canvas).text).toBe(buildStudioDigest(JSON.parse(JSON.stringify(canvas))).text);
  });
  test('超预算先收缩分镜明细，关键信息保留', () => {
    const rows = Array.from({ length: 60 }, (_, i) => row(i + 1, { imageNodeId: `i${i}`, plotDescription: '很长的剧情描述'.repeat(5) }));
    const big = { revision: 3, nodes: [board(rows), media('i0', 'image', 'x', { status: 'error', generationErrorSummary: '失败了' })], connections: [] };
    const { text } = buildStudioDigest(big, { maxBytes: 1500 });
    expect(Buffer.byteLength(text, 'utf8')).toBeLessThanOrEqual(1500);
    expect(text).toContain('失败：i0');
    expect(text).toContain('分镜明细已收缩');
  });
  test('空画布', () => {
    expect(buildStudioDigest({ revision: 0, nodes: [], connections: [] }).text).toContain('画布是空的');
  });
  test('文本节点的身份与当前正文预览可见，长文仍需按版本读取原文', () => {
    const { text } = buildStudioDigest({ revision: 23, nodes: [media('brief', 'text', '用户刚修改的要求', { content: '保持角色一致性。'.repeat(40) })] });
    expect(text).toContain('brief');
    expect(text).toContain('用户刚修改的要求');
    expect(text).toContain('保持角色一致性');
    expect(text).toContain('预览');
    expect(text).toContain('canvas_get');
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(3600);
  });
  test('已完成视频与音频在摘要中直接带出 durationMs，避免重复调用 canvas_get', () => {
    const { text } = buildStudioDigest({
      revision: 15,
      nodes: [
        board([row(1, { imageNodeId: 'img-1', videoNodeId: 'vid-1' })]),
        media('img-1', 'image', '镜1首帧', { status: 'success', assetId: 'a1' }),
        media('vid-1', 'video', '镜1视频', { status: 'success', assetId: 'v1', durationMs: 5120 }),
        media('aud-1', 'audio', '旁白', { status: 'success', assetId: 'au1', durationMs: 4800 }),
      ],
      connections: [],
    });
    expect(text).toContain('视频 vid-1 完成(5120ms)');
    expect(text).toContain('aud-1「旁白」音频完成(4800ms)');
  });
  test('生效预算包摘要注入制作现场，且超预算裁剪时仍被保留', () => {
    const mandateDigest = '本片制作预算包已生效（剩余 ¥42.50 / 上限 ¥50.00，已用 ¥5.00，预留 ¥2.50）：额度内可直接调用 canvas_generation_submit 生成新节点，或调用 canvas_generation_regenerate 原地重做已结束节点，连续推进无需停轮；超额或未覆盖项将由系统自动暂停询问。';
    const { text } = buildStudioDigest({
      ...canvas,
      activeMandateDigest: mandateDigest,
    });
    expect(text).toContain('本片制作预算包已生效');
    expect(text).toContain('剩余 ¥42.50');

    // 超出预算裁剪分镜明细时，预算包摘要必须保留
    const rows = Array.from({ length: 60 }, (_, i) => row(i + 1, { imageNodeId: `i${i}`, plotDescription: '很长的剧情描述'.repeat(5) }));
    const truncated = buildStudioDigest({
      revision: 3,
      nodes: [board(rows)],
      connections: [],
      activeMandateDigest: mandateDigest,
    }, { maxBytes: 1500 });
    expect(Buffer.byteLength(truncated.text, 'utf8')).toBeLessThanOrEqual(1500);
    expect(truncated.text).toContain('本片制作预算包已生效');
  });
});

describe('describeChangesSince', () => {
  const before = snapshotOf([
    media('a', 'image', '镜1首帧', { status: 'loading' }),
    media('b', 'text', '角色设定', { content: '老内容' }),
    media('c', 'image', '要删的', { assetId: 'x' }),
  ]);
  test('生成完成、用户修改、新增、删除都能说出来', () => {
    const after = snapshotOf([
      media('a', 'image', '镜1首帧', { status: 'success', assetId: 'a1' }),
      media('b', 'text', '角色设定', { content: '用户改过的内容' }),
      media('d', 'image', '新的', {}),
    ]);
    const text = describeChangesSince(before, after);
    expect(text).toContain('用户修改了「角色设定」');
    expect(text).toContain('新增 1 个节点');
    expect(text).toContain('删除了「要删的」');
    expect(text).toContain('「镜1首帧」生成完成');
  });
  test('失败要说出来；位置变化不算改动；无变化返回空串', () => {
    const failed = snapshotOf([media('a', 'image', '镜1首帧', { status: 'error' }), media('b', 'text', '角色设定', { content: '老内容' }), media('c', 'image', '要删的', { assetId: 'x' })]);
    expect(describeChangesSince(before, failed)).toContain('「镜1首帧」生成失败');
    const moved = snapshotOf([{ ...media('a', 'image', '镜1首帧', { status: 'loading' }), position: { x: 99, y: 1 } }, media('b', 'text', '角色设定', { content: '老内容' }), media('c', 'image', '要删的', { assetId: 'x' })]);
    expect(describeChangesSince(before, moved)).toBe('');
    expect(describeChangesSince(null, moved)).toBe('');
  });
  test('列表过长时压缩成“等 N 个”', () => {
    const many = (suffix) => snapshotOf(Array.from({ length: 9 }, (_, i) => media(`n${i}`, 'text', `节点${i}`, { content: suffix })));
    expect(describeChangesSince(many('旧'), many('新'))).toContain('等 9 个');
  });
});

describe('normalizeSystemHeaderMessages & withCurrentStudio', () => {
  test('头部只保留 instructions 与 beeftv_skill_catalog，保留后续工具增量，且不丢弃以标签开头的真实用户消息', () => {
    const toolDef = { name: 'extra_tool', description: 'extra', parameters: { type: 'object', properties: {} } };
    const messages = [
      {
        role: 'system',
        content: 'legacy prefix',
        sections: {
          beeftv_skill_catalog: 'CAT',
          instructions: 'INSTR',
          beeftv_studio: 'OLD_STUDIO',
          unknown_sec: 'NOPE',
        },
      },
      {
        role: 'system',
        content: 'mid convo text',
        toolsAdded: [toolDef],
        sections: { beeftv_plan: 'OLD_PLAN' },
      },
      {
        role: 'user',
        content: [{ type: 'text', text: '<beeftv_plan>\n用户自己贴的计划文本\n</beeftv_plan>' }],
      },
    ];

    const once = withCurrentStudio(messages, '[制作现场｜画布版本 1｜本轮请求前的实际状态]\n概况：画布是空的。', {
      planText: '当前制作计划：所有步骤已完成。',
    });
    expect(once[0].content).toBe('');
    expect(Object.keys(once[0].sections)).toEqual(['instructions', 'beeftv_skill_catalog']);
    expect(once[1].role).toBe('system');
    expect(once[1].content).toBe('');
    expect(once[1].sections).toBeUndefined();
    expect(once[1].toolsAdded).toEqual([toolDef]);
    // 真实用户消息即使以 <beeftv_plan> 开头也必须完整保留
    expect(once[2].role).toBe('user');
    expect(once[2].content[0].text).toContain('用户自己贴的计划文本');
    expect(isTransientStudioTailMessage(once[3])).toBe(true);

    // 再次叠加时只替换末尾生成的 transientStudioTail，不误删用户的消息
    const twice = withCurrentStudio(once, '[制作现场｜画布版本 2｜本轮请求前的实际状态]\n概况：画布是空的。');
    expect(twice.length).toBe(4);
    expect(twice[2].content[0].text).toContain('用户自己贴的计划文本');
    expect(twice[3].content[0].text).toContain('画布版本 2');
  });

  test('单调媒体裁剪游标：连续视觉轮次保持前缀 100% 字节一致，超预算才单调前推且不回退', () => {
    const bigPad = 'A'.repeat(20 * 1024);
    const imgPart = (tag) => ({ type: 'image', mimeType: 'image/jpeg', data: `${tag}_${bigPad}` });
    const tinyPart = { type: 'image', mimeType: 'image/png', data: 'TINY_ICON' };

    const turn1 = [
      { role: 'user', content: [{ type: 'text', text: '看第一张首帧图' }] },
      { role: 'assistant', content: [{ type: 'toolCall', id: 'c1', name: 'media_overview', arguments: { nodeId: 'img-1' } }] },
      { role: 'toolResult', toolCallId: 'c1', content: [{ type: 'text', text: '{"op":"media.overview"}' }, imgPart('SHOT_1'), tinyPart] },
      { role: 'assistant', content: [{ type: 'text', text: '镜1构图不错。' }] },
    ];
    const turn2 = [
      ...turn1,
      { role: 'user', content: [{ type: 'text', text: '再对比第二张首帧图' }, imgPart('USER_REF')] },
      { role: 'assistant', content: [{ type: 'toolCall', id: 'c2', name: 'media_overview', arguments: { nodeId: 'img-2' } }] },
      { role: 'toolResult', toolCallId: 'c2', content: [{ type: 'text', text: '{"op":"media.overview"}' }, imgPart('SHOT_2')] },
    ];

    const entryMap = new Map();
    turn2.forEach((m, idx) => entryMap.set(m, idx + 1));

    // 1. 预算足够时（例如 100KB），连续两轮对比镜1与镜2，游标保持 0 不动，前 4 条消息字节级完全一致
    const evalTurn1 = evaluateMonotoneMediaCutoff(turn1, {
      cutoffEntryId: 0,
      messageEntryId: entryMap,
      maxInlineImageChars: 100 * 1024,
    });
    expect(evalTurn1.advanced).toBe(false);
    expect(evalTurn1.cutoffEntryId).toBe(0);

    const evalTurn2 = evaluateMonotoneMediaCutoff(turn2, {
      cutoffEntryId: evalTurn1.cutoffEntryId,
      messageEntryId: entryMap,
      maxInlineImageChars: 100 * 1024,
    });
    expect(evalTurn2.advanced).toBe(false);
    expect(evalTurn2.cutoffEntryId).toBe(0);

    const req1 = withCurrentStudio(turn1, '现场摘要1', { mediaCutoffEntryId: evalTurn1.cutoffEntryId, messageEntryId: entryMap });
    const req2 = withCurrentStudio(turn2, '现场摘要2', { mediaCutoffEntryId: evalTurn2.cutoffEntryId, messageEntryId: entryMap });
    // 关键 KV-Cache 性质：turn2 的前缀与 turn1 的非尾消息 100% 字节一致
    expect(JSON.stringify(req2.slice(0, turn1.length))).toBe(JSON.stringify(req1.slice(0, turn1.length)));
    expect(req2[2].content[1]).toEqual(imgPart('SHOT_1'));
    expect(req2[6].content[1]).toEqual(imgPart('SHOT_2'));

    // 2. 第三张图到来导致累计内联图超过预算（例如 45KB）时，游标单调前推，只折叠最旧的 SHOT_1，保留最新 SHOT_2/SHOT_3 与小图标及用户附件
    const turn3 = [
      ...turn2,
      { role: 'assistant', content: [{ type: 'toolCall', id: 'f1', name: 'file_read', arguments: { resourceId: 'pdf-1' } }] },
      { role: 'toolResult', toolCallId: 'f1', toolName: 'file_read', content: [{ type: 'text', text: '{"op":"file.read","result":{"format":"pdf-images"}}' }, imgPart('SCAN_1')] },
    ];
    turn3.forEach((m, idx) => entryMap.set(m, idx + 1));

    const evalOverflow = evaluateMonotoneMediaCutoff(turn3, {
      cutoffEntryId: 0,
      messageEntryId: entryMap,
      maxInlineImageChars: 45 * 1024,
    });
    expect(evalOverflow.advanced).toBe(true);
    expect(evalOverflow.cutoffEntryId).toBe(3); // SHOT_1 所在的 entryId=3

    const folded = applyMonotoneMediaCutoff(turn3, {
      cutoffEntryId: evalOverflow.cutoffEntryId,
      messageEntryId: entryMap,
    });
    expect(folded[2].content[1]).toEqual({
      type: 'text',
      text: '[此前已展示过的历史媒体预览图已在后续步骤折叠以节省上下文；如需复查概览请调 media_overview，查看原图或局部细节请调 media_inspect]',
    });
    // 小图标与用户附件永不折叠，且不修改原数组
    expect(folded[2].content[2]).toEqual(tinyPart);
    expect(folded[4].content[1]).toEqual(imgPart('USER_REF'));
    expect(folded[6].content[1]).toEqual(imgPart('SHOT_2'));
    expect(folded[8].content[1]).toEqual(imgPart('SCAN_1'));
    expect(turn3[2].content[1]).toEqual(imgPart('SHOT_1'));

    // 3. 当扫描件（file_read）被游标越过时，使用 file_read 专用占位文案；且游标永远单调不回退
    const foldedPastScan = applyMonotoneMediaCutoff(turn3, {
      cutoffEntryId: 9,
      messageEntryId: entryMap,
    });
    expect(foldedPastScan[8].content[1]).toEqual({
      type: 'text',
      text: '[此前已展示过的文档扫描页画面已在后续步骤折叠以节省上下文；你此前据此读取并记录的内容仍然有效，如需再次查看请重新调用 file_read]',
    });
    const evalNoRollback = evaluateMonotoneMediaCutoff(turn1, {
      cutoffEntryId: 9,
      messageEntryId: entryMap,
      maxInlineImageChars: 100 * 1024,
    });
    expect(evalNoRollback.advanced).toBe(false);
    expect(evalNoRollback.cutoffEntryId).toBe(9);
  });
});

describe('buildUnboundMediaReminder', () => {
  test('时间线交付成片、宫格拆图、派生占位与非分镜参考资产不触发分镜写回拦截，且摘要不误导绑定分镜行', () => {
    const canvas = {
      revision: 455,
      nodes: [
        board([row(1, { imageNodeId: 'img-1', videoNodeId: 'vid-1' })]),
        media('img-1', 'image', '镜1首帧', { status: 'success', workflowKind: 'shot' }),
        media('vid-1', 'video', '镜1视频', { status: 'success', workflowKind: 'shot' }),
        media('final-film', 'video', '5分钟完整成片', { status: 'success', taskType: 'timeline_render', nodeRole: 'result', resultOrigin: 'generated', durationMs: 300648 }),
        media('grid-cell-1', 'image', '主角正面特写', { status: 'success', nodeRole: 'result', resultOrigin: 'derived', derivedKind: 'image_grid_split', derivedFromNodeId: 'grid-src' }),
        media('upscale-pending', 'image', '镜1超分', { status: 'loading', derivedKind: 'upscale', derivedFromNodeId: 'img-1' }),
        media('char-anchor', 'image', '角色定妆', { status: 'idle', workflowKind: 'character' }),
        media('style-board', 'image', '风格板', { status: 'success', workflowKind: 'styleboard' }),
      ],
      connections: [],
    };
    expect(buildUnboundMediaReminder(canvas, ['final-film', 'grid-cell-1', 'upscale-pending', 'char-anchor', 'style-board'])).toBe('');

    const { text } = buildStudioDigest(canvas);
    expect(text).toContain('已交付成片 1 个：final-film「5分钟完整成片」视频完成(300648ms)');
    expect(text).toContain('参考/派生媒体资产 4 个');
    expect(text).toContain('grid-cell-1');
    expect(text).toContain('char-anchor');
    expect(text).not.toContain('不在分镜行里的媒体节点');
  });

  test('新建未绑定分镜草稿与同轮已生成但漏绑分镜行的镜头节点仍被拦住，不误伤同轮交付成片', () => {
    const canvas = {
      revision: 32,
      nodes: [
        board([row(1)]),
        media('final-film', 'video', '成片', { status: 'success', taskType: 'timeline_render', nodeRole: 'result' }),
        media('draft-img', 'image', '镜1首帧', { status: 'idle' }),
        media('draft-vid', 'video', '镜1视频', { status: 'idle' }),
        media('gen-shot', 'image', '镜2首帧', { status: 'success', nodeRole: 'result', resultOrigin: 'generated', taskType: 'canvas_image' }),
      ],
      connections: [],
    };
    const reminder = buildUnboundMediaReminder(canvas, ['final-film', 'draft-img', 'draft-vid', 'gen-shot']);
    expect(reminder).toContain('制作现场检查');
    expect(reminder).toContain('draft-img');
    expect(reminder).toContain('draft-vid');
    expect(reminder).toContain('gen-shot');
    expect(reminder).not.toContain('final-film');

    const { text } = buildStudioDigest(canvas);
    expect(text).toContain('已交付成片 1 个：final-film');
    expect(text).toContain('不在分镜行里的媒体节点 3 个');
    expect(text).toContain('gen-shot');
  });

  test('主体卡（角色/场景/道具）独立呈现有图张数与音色状态，不被超量普通文本挤掉，且换图可被变更指纹感知', () => {
    const extraTexts = Array.from({ length: 10 }, (_, i) => media(`txt-${i}`, 'text', `说明${i}`, { content: `普通说明文本${i}` }));
    const charCard = media('char-1', 'text', '林晚', {
      workflowKind: 'character',
      entityCategory: 'character',
      characterAssetId: 'ent-linwan',
      characterVisualStatus: 'ready',
      entityRepresentationCount: 2,
      characterVoiceStatus: 'ready',
      characterVoiceName: '清冷女声',
      characterCoverUrl: '/api/resources/res-cover-1/file',
      storageKey: 'resource:res-cover-1',
      entityLocked: true,
    });
    const envCard = media('env-1', 'text', '旧书店', {
      workflowKind: 'character',
      entityCategory: 'environment',
      characterAssetId: 'ent-shop',
      characterVisualStatus: 'ready',
      entityRepresentationCount: 1,
      characterCoverUrl: '/api/resources/res-env-1/file',
    });
    const propCard = media('prop-1', 'text', '铜钥匙', {
      workflowKind: 'character',
      entityCategory: 'prop',
      characterAssetId: 'ent-key',
      characterVisualStatus: 'missing',
      entityRepresentationCount: 0,
      status: 'success',
    });
    const { text } = buildStudioDigest({ revision: 9, nodes: [...extraTexts, charCard, envCard, propCard], connections: [] });
    expect(text).toContain('主体卡（角色/场景/道具');
    expect(text).toContain('char-1「林晚」角色卡 有图(2张) 有音色(清冷女声) assetId=ent-linwan 已锁定');
    expect(text).toContain('env-1「旧书店」场景卡 有图(1张) assetId=ent-shop');
    expect(text).toContain('prop-1「铜钥匙」道具卡 无图 assetId=ent-key');

    const before = snapshotOf([propCard]);
    const after = snapshotOf([{
      ...propCard,
      metadata: {
        ...propCard.metadata,
        characterVisualStatus: 'ready',
        entityRepresentationCount: 1,
        characterCoverUrl: '/api/resources/res-key-1/file',
        storageKey: 'resource:res-key-1',
      },
    }]);
    expect(describeChangesSince(before, after)).toContain('用户修改了「铜钥匙」');
  });

  test('3D片场、媒体转换、画板、批量表、调色、超分、角色工作流图片与仅含 /api/resources URL 的媒体节点均正确呈现', () => {
    const nodes = [
      media('dir-1', 'director', '雨夜片场', {
        directorStage: { stage: { kind: 'street_alley' }, cast: [{ id: 'a1' }, { id: 'a2' }], shots: [{ id: 's1' }], activeShotId: 's1' },
      }),
      media('conv-1', 'media-conversion', '线稿提取', {
        mediaConversion: { operation: 'lineart', status: 'completed', outputKind: 'image', resultStorageKey: 'resource:res-lineart' },
      }),
      media('draw-1', 'drawing', '分镜草图', {
        drawingId: 'd-real', drawingEngine: 'excalidraw', drawingShapeCount: 12,
      }),
      media('bt-1', 'batch-table', '批量换装表', {
        batchTable: { operation: 'try_on', rows: [{ id: 'r1' }, { id: 'r2' }, { id: 'r3' }] },
      }),
      media('cg-1', 'colorgrade', '冷色调色', { colorGrade: { brightness: 95 } }),
      media('up-1', 'upscale', '4K超分', {
        upscale: { scale: 2 },
        upscaleBatch: {
          id: 'ub-1', createdAt: 1700000000000,
          items: [
            { sourceNodeId: 's1', outputNodeId: 'o1', status: 'accepted', detachedResult: 'succeeded' },
            { sourceNodeId: 's2', outputNodeId: 'o2', status: 'submitting' },
            { sourceNodeId: 's3', outputNodeId: 'o3', status: 'accepted', detachedResult: 'restartable' },
            { sourceNodeId: 's4', outputNodeId: 'o4', status: 'waiting', detachedResult: 'skipped' },
          ],
        },
      }),
      media('img-url-only', 'image', '仅URL参考图', { content: '/api/resources/res-url-only/file' }),
      media('char-img-workflow', 'image', '角色定妆单图', { workflowKind: 'character', characterName: '林晚', content: '/api/resources/res-char-img/file' }),
    ];
    expect(nodeState(nodes[6])).toBe('done');
    expect(nodeState(nodes[7])).toBe('done');
    const { text } = buildStudioDigest({ revision: 5, nodes, connections: [] });
    expect(text).not.toContain('其他 ');
    expect(text).not.toContain('无预览图');
    expect(text).not.toContain('主体卡');
    expect(text).toContain('3D片场 1');
    expect(text).toContain('媒体转换 1');
    expect(text).toContain('画板 1');
    expect(text).toContain('dir-1「雨夜片场」3D片场(street_alley，2角色，1镜头，当前s1)');
    expect(text).toContain('conv-1「线稿提取」媒体转换(lineart，completed，有结果)');
    expect(text).toContain('draw-1「分镜草图」画板(excalidraw，12图形，已保存画板)');
    expect(text).toContain('bt-1「批量换装表」批量表(try_on，3行)');
    expect(text).toContain('cg-1「冷色调色」调色(实时调色)');
    expect(text).toContain('up-1「4K超分」超分(2x，4项/完成1/进行中1/失败2)');
    expect(text).toContain('img-url-only「仅URL参考图」图片完成');
    expect(text).toContain('char-img-workflow「角色定妆单图」图片完成');

    // Legacy snapshot compatibility: a persisted snapshot without `e` for a completed media node (carrying storageKey)
    // must NOT trigger false "用户修改了" diffs on upgrade.
    const completedMedia = media('m-legacy', 'image', '历史首帧', { storageKey: 'resource:res-legacy', content: '/api/resources/res-legacy/file', prompt: '旧书店窗边' });
    const currentSnap = snapshotOf([completedMedia]);
    const legacySnap = { 'm-legacy': { t: currentSnap['m-legacy'].t, h: currentSnap['m-legacy'].h, s: currentSnap['m-legacy'].s, y: 'image' } };
    expect(describeChangesSince(legacySnap, currentSnap)).toBe('');
  });
});
