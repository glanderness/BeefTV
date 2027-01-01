// BeefTV 7 个能力命名空间的 Pi 原生映射：
// 直接从 Go backend/internal/operations/namespaces.go 同步生成的 namespaces.fixture.json 装载，
// 保证外部 MCP 与内置 Pi 扩展共享同一份单一真相能力清单（不再手工维护两张皮）。
import fs from 'node:fs';
import { defineExtension } from '@earendil-works/pi-durable';

const OP_ID_PATTERN = /\b(canvas|director|media|asset|project|file|localmount|workspace|skill|plugin|web|model|generation|task|business)\.[a-z0-9_]+(?:\.[a-z0-9_]+)*/g;

function normalizeToolNamesForPi(text) {
  return String(text || '').replace(OP_ID_PATTERN, (match) => match.replace(/\./g, '_'));
}

const CANONICAL_NAMESPACES = JSON.parse(
  fs.readFileSync(new URL('./namespaces.fixture.json', import.meta.url), 'utf8'),
);

export const DEFAULT_BEEFTV_NAMESPACES = CANONICAL_NAMESPACES.map((item) => ({
  name: item.name,
  aliases: Array.isArray(item.aliases) ? [...item.aliases] : [],
  description: String(item.description || '').trim(),
  ...(item.instructions ? { instructions: normalizeToolNamesForPi(item.instructions) } : {}),
}));

// 低频/专项工具默认标为 deferred，平时不塞进模型工具声明，由 Pi 原生 tool_search 或 codemode 按命名空间按需加载。
export const DEFERRED_HOST_TOOL_LABELS = new Set([
  // canvas 低频操作（canvas.node.move、canvas.digest 保持直露）
  'canvas.ui.control',
  'canvas.create',
  'canvas.node.delete',
  'canvas.edge.delete',
  'canvas.edges.delete',
  'canvas.node.bind_asset',
  'canvas.task.bind',
  'canvas.document.commit',
  // 3D 导演片场专项操作（按需由 tool_search / codemode 装载，不占用日常对话工具预算）
  'director.stage.create',
  'director.cast.block',
  'director.camera.direct',
  'director.stage.inspect',
  'director.export.pack',
  'director.prop.generate_3d',
  // generate 低频操作（generation.estimate、task.get 保持直露，避免中途触发 tool_search 击穿 KV 缓存）
  'task.cancel',
  // media 加工与专项检测（media.review、media.check、canvas.video.extract_frames、canvas.video.separate_audio 保持直露）
  'canvas.video.add_label',
  'canvas.video.proof_reel',
  'canvas.video.split_shots',
  'canvas.image.split_grid',
  'canvas.media.upscale',
  'canvas.video.smart_erase',
  'media.analyze_facts',
  'media.compile_facts',
  'media.transcribe',
  'media.quota',
  // timeline 剪辑与渲染（canvas_timeline_deliver 与恢复导出 canvas_project_export 保持直露）
  'canvas.timeline.update',
  'canvas.timeline.render',
  'studio.editor.review',
  // library 检索与设定集（asset.get 保持直露以兼容既有探针与单素材速查）
  'asset.organize',
  'project.media.search',
  'project.canvas.search',
  'project.bible.get',
  'project.bible.update',
  'file.export',
  'localmount.list',
  'localmount.items',
  'localmount.materialize',
  // workspace 技能市场、投稿、生态配置与底层网关（web.search / web.fetch 保持直露）
  'skill.catalog',
  'skill.market.search',
  'skill.market.get',
  'skill.market.file',
  'skill.market.install',
  'skill.github.install',
  'skill.publish.prepare',
  'skill.publish.status',
  'skill.draft',
  'workspace.channel.list',
  'workspace.channel.probe',
  'workspace.channel.upsert',
  'workspace.web_search.configure',
  'workspace.settings.get',
  'workspace.settings.update',
  'workspace.diagnose',
  'workspace.storage.inspect',
  'workspace.storage.cleanup',
  'workspace.cloud_sync.status',
  'workspace.cloud_sync.list',
  'workspace.cloud_sync.push',
  'workspace.cloud_sync.pull',
  'workspace.cloud_sync.revisions',
  'workspace.cloud_sync.restore',
  'workspace.cloud_sync.remove',
  'workspace.cloud_sync.purge_trash',
  'workspace.cloud_sync.preferences',
  'workspace.cloud_sync.set_space',
  'plugin.catalog',
  'plugin.market.search',
  'plugin.protocol.inspect',
  'plugin.protocol.validate',
  'plugin.protocol.try',
  'plugin.protocol.install',
  'plugin.install',
  'business.list',
  'business.call',
]);

export function resolveHostToolCategory(tool) {
  const explicit = String(tool?.category || '').trim().toLowerCase();
  if (explicit && DEFAULT_BEEFTV_NAMESPACES.some((ns) => ns.name === explicit)) {
    return explicit;
  }
  const id = String(tool?.label || tool?.name || '').replace(/_/g, '.');
  if (id === 'canvas.script.prepare' || id.startsWith('canvas.script.')) return 'storyboard';
  if (
    id === 'canvas.node.configure' ||
    id === 'canvas.nodes.configure' ||
    id === 'model.catalog' ||
    id === 'generation.estimate' ||
    id.startsWith('canvas.generation.') ||
    id.startsWith('task.')
  ) {
    return 'generate';
  }
  if (
    id === 'canvas.video.extract.frames' ||
    id === 'canvas.video.extract_frames' ||
    id === 'canvas.video.separate.audio' ||
    id === 'canvas.video.separate_audio' ||
    id === 'canvas.video.add.label' ||
    id === 'canvas.video.add_label' ||
    id === 'canvas.video.proof.reel' ||
    id === 'canvas.video.proof_reel' ||
    id === 'canvas.video.split.shots' ||
    id === 'canvas.video.split_shots' ||
    id === 'canvas.image.split.grid' ||
    id === 'canvas.image.split_grid' ||
    id === 'canvas.media.upscale' ||
    id === 'canvas.video.smart.erase' ||
    id === 'canvas.video.smart_erase' ||
    id.startsWith('media.')
  ) {
    return 'media';
  }
  if (id.startsWith('canvas.timeline.') || id === 'canvas.project.export') return 'timeline';
  if (id.startsWith('asset.') || id.startsWith('project.') || id.startsWith('file.') || id.startsWith('localmount.')) return 'library';
  if (
    id.startsWith('skill.') ||
    id.startsWith('business.') ||
    id.startsWith('plan.') ||
    id.startsWith('conversation.') ||
    id.startsWith('web.') ||
    id.startsWith('workspace.') ||
    id.startsWith('plugin.')
  ) {
    return 'workspace';
  }
  if (id.startsWith('canvas.') || id === 'agent.guide') return 'canvas';
  return 'workspace';
}

export function normalizeNamespaces(customNamespaces = []) {
  const byName = new Map();
  for (const item of DEFAULT_BEEFTV_NAMESPACES) {
    byName.set(item.name, item);
  }
  for (const item of Array.isArray(customNamespaces) ? customNamespaces : []) {
    const name = String(item?.name || '').trim().toLowerCase();
    if (!name) continue;
    byName.set(name, {
      name,
      aliases: Array.isArray(item.aliases) ? item.aliases.filter(Boolean) : [],
      description: String(item.description || '').trim() || name,
      ...(item.instructions ? { instructions: normalizeToolNamesForPi(item.instructions).trim() } : {}),
    });
  }
  return [...byName.values()];
}

// 把宿主的业务工具按 7 个能力域拆成 Pi 原生带 namespace 的 Extension 列表。
export function buildHostNamespaceExtensions({ tools = [], namespaces = [], wrapTool }) {
  const specs = normalizeNamespaces(namespaces);
  const grouped = new Map(specs.map((spec) => [spec.name, []]));
  for (const tool of tools) {
    const category = resolveHostToolCategory(tool);
    const bucket = grouped.get(category) || grouped.get('workspace');
    bucket.push(typeof wrapTool === 'function' ? wrapTool(tool) : tool);
  }
  return specs.map((spec) => defineExtension({
    name: `beeftv.ns.${spec.name}.v1`,
    namespace: {
      name: spec.name,
      description: spec.description,
      ...(spec.instructions ? { instructions: spec.instructions } : {}),
    },
    tools: grouped.get(spec.name) || [],
  }));
}
