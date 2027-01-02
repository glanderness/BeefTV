// 对话内技能与插件原地热生效（不断当前会话）：
// 1. skill.draft / skill.market.install / skill.github.install 成功后，立即清空本地技能目录条目缓存，
//    并把已加载技能的新版本 pin 以追加方式写入 doc.loadedSkills 且替换 Go 轮次登记表中的旧版本，
//    同一轮下一步 skill.script.run / skill.file 直接跑新版，不破坏分叉历史，也不触发误判压缩恢复；
// 2. plugin.install / plugin.protocol.install 成功后，立即触发插件同步并在 afterTools 回合边界
//    原地重载扩展工具，同一会话下一次模型请求即可直接使用新插件工具，无需重启或重开对话。
import { latestLoadedSkillRecords } from './active-skills.mjs';

const SKILL_HASH_PATTERN = /^[a-f0-9]{64}$/;

export const SKILL_MUTATION_TOOLS = new Set([
  'skill.draft',
  'skill.market.install',
  'skill.github.install',
]);

export const PLUGIN_MUTATION_TOOLS = new Set([
  'plugin.install',
  'plugin.protocol.install',
]);

export function extractHotSkillPinFromResult(rawResult) {
  const parts = Array.isArray(rawResult?.content) ? rawResult.content : [];
  for (const part of parts) {
    if (!part || part.type !== 'text' || typeof part.text !== 'string') continue;
    let parsed;
    try {
      parsed = JSON.parse(part.text);
    } catch {
      continue;
    }
    const root = parsed?.result && typeof parsed.result === 'object' ? parsed.result : parsed;
    // skill.draft returns SkillItem directly; skill.market.install / skill.github.install wrap it under .skill.
    const candidate = root?.skill && typeof root.skill === 'object' ? root.skill : root;
    if (!candidate || typeof candidate !== 'object') continue;
    const skillId = String(candidate.skillId || candidate.id || '').trim();
    const versionId = String(candidate.versionId || candidate.currentVersionId || '').trim();
    const contentHash = String(candidate.contentHash || '').trim().toLowerCase();
    if (!skillId || !versionId || !SKILL_HASH_PATTERN.test(contentHash)) continue;
    return {
      skillId,
      versionId,
      contentHash,
      name: String(candidate.skillName || candidate.name || skillId).trim(),
      version: String(candidate.version || candidate.versionLabel || '').trim(),
    };
  }
  return null;
}

// Append-only upgrade for skills that are already active in loadedSkills:
// - Never mutates prior turn records in place (preserves forkSession history).
// - Never auto-activates brand-new skills that were not loaded yet (invalidateSkillCaches makes
//   resolveSkillPinById fetch their fresh pin on demand when skill.file / skill.script.run runs).
// - Marks hotUpgraded: true so beforeRequest does not treat a freshly authored JSON result as a
//   compaction loss and spam POST /ops/skill.get on every subsequent model call.
export function applyHotSkillPinUpgrade(loadedSkills, pin, turnId = '') {
  const prev = Array.isArray(loadedSkills) ? loadedSkills : [];
  if (!pin?.skillId || !pin?.versionId || !SKILL_HASH_PATTERN.test(pin?.contentHash || '')) {
    return prev;
  }
  const latest = latestLoadedSkillRecords(prev).find((item) => item?.skillId === pin.skillId);
  if (!latest) return prev;
  if (latest.versionId === pin.versionId && latest.contentHash === pin.contentHash) {
    return prev;
  }
  return [
    ...prev,
    {
      skillId: pin.skillId,
      versionId: pin.versionId,
      contentHash: pin.contentHash,
      name: pin.name || latest.name || pin.skillId,
      version: pin.version || latest.version || '',
      source: latest.source === 'selected' ? 'selected' : 'tool',
      turnId: String(turnId || ''),
      hotUpgraded: true,
    },
  ];
}

export async function handlePostToolHotReload({
  toolLabel,
  rawResult,
  entry,
  update,
  recordLoadedPin,
  invalidateSkillCaches,
  onExtensionsChanged,
}) {
  if (rawResult?.isError === true) return;
  if (SKILL_MUTATION_TOOLS.has(toolLabel)) {
    invalidateSkillCaches?.(entry);
    const pin = extractHotSkillPinFromResult(rawResult);
    if (pin && entry) {
      const turnId = String(entry.turn?.turnId || '');
      let pinSynced = true;
      if (typeof recordLoadedPin === 'function') {
        try {
          await recordLoadedPin(entry, {
            skillId: pin.skillId,
            versionId: pin.versionId,
            contentHash: pin.contentHash,
          }, turnId, { replace: true });
        } catch (error) {
          pinSynced = false;
          console.error(`agent-host: 技能热生效登记新版 pin 失败（${pin.skillId}）：${error?.message || error}`);
        }
      }
      if (pinSynced && typeof update === 'function') {
        await update(entry, (doc) => {
          doc.loadedSkills = applyHotSkillPinUpgrade(doc.loadedSkills, pin, turnId);
        }).catch((error) => {
          console.error(`agent-host: 技能热生效更新会话 pin 失败（${pin.skillId}）：${error?.message || error}`);
        });
      }
    }
    return;
  }
  if (PLUGIN_MUTATION_TOOLS.has(toolLabel) && typeof onExtensionsChanged === 'function') {
    await Promise.resolve(onExtensionsChanged(entry)).catch((error) => {
      console.error(`agent-host: 插件安装后触发热同步失败：${error?.message || error}`);
    });
  }
}
