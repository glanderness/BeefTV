import { describe, expect, test } from 'bun:test';
import { headerLocale, isEnglishLocale, normalizeLocale, resolveLocale } from './locale.mjs';
import { turnContextPrefix } from './canvas-turn.mjs';
import { mediaCapabilityContext } from './media-content.mjs';
import { isTransientStudioTailText } from './studio-digest.mjs';
import { restoredSkillMessage } from './active-skills.mjs';
import { formatDecisionCardSummary, normalizeDecisionCardInput } from './decision-card.mjs';

describe('locale helpers and English runtime scaffolds', () => {
  test('normalizes and resolves locale with zh-CN fallback', () => {
    expect(normalizeLocale('en-US')).toBe('en');
    expect(normalizeLocale('zh-Hans')).toBe('zh-CN');
    expect(normalizeLocale('fr')).toBe('');
    expect(isEnglishLocale('EN')).toBe(true);
    expect(isEnglishLocale('zh-CN')).toBe(false);
    expect(resolveLocale('', undefined, 'en-GB')).toBe('en');
    expect(resolveLocale('', undefined)).toBe('zh-CN');
    expect(headerLocale({ 'X-BeefTV-Locale': 'en' })).toBe('en');
    expect(headerLocale({ 'x-beeftv-locale': ['en-US'] })).toBe('en');
  });

  test('renders English turn/media context and recognizes EN restored skill tail', () => {
    const prefix = turnContextPrefix({ canvasId: 'c1', permissionMode: 'canvas', selectedNodeIds: ['n1'], locale: 'en' });
    expect(prefix).toContain('Current canvas c1');
    expect(prefix).toContain('Selected: n1');
    const media = mediaCapabilityContext({ inputModalities: ['text'], locale: 'en' });
    expect(media).toContain('text-only primary model');
    const msg = restoredSkillMessage([{
      pin: { skillId: 's1', versionId: 'v1', contentHash: 'a'.repeat(64) },
      name: 'Demo', version: '1', description: '', files: [], unsupportedCapabilities: [], instruction: 'Body',
    }], 1, 'en');
    expect(msg.content[0].text).toContain('[System restore:');
    expect(isTransientStudioTailText(msg.content[0].text)).toBe(true);
  });

  test('decision card defaults and summaries localize to English', () => {
    const card = normalizeDecisionCardInput({ cardType: 'asset_input', title: 'Upload hero' }, { locale: 'en' });
    expect(card.fallbackLabel).toContain("don't have assets");
    expect(formatDecisionCardSummary(card, { action: 'cancel' }, 'en')).toContain('skipped');
    expect(formatDecisionCardSummary(card, { action: 'submit', source: 'ai_fallback' }, 'en')).toContain('User chose:');
  });
});
