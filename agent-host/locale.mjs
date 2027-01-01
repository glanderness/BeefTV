// Session/turn locale resolution for agent-host.
// Defaults to 'zh-CN' when unset so existing Chinese prompts, digests, and tests remain byte-stable.

export function normalizeLocale(raw) {
  const value = String(raw ?? '').trim().toLowerCase();
  if (!value) return '';
  if (value === 'en' || value.startsWith('en-') || value.startsWith('en_')) return 'en';
  if (value === 'zh' || value.startsWith('zh-') || value.startsWith('zh_')) return 'zh-CN';
  return '';
}

export function isEnglishLocale(raw) {
  return normalizeLocale(raw) === 'en';
}

export function resolveLocale(...candidates) {
  for (const candidate of candidates) {
    const norm = normalizeLocale(candidate);
    if (norm) return norm;
  }
  return 'zh-CN';
}

export function headerLocale(headers) {
  if (!headers || typeof headers !== 'object') return '';
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === 'x-beeftv-locale') {
      return normalizeLocale(Array.isArray(value) ? value[0] : value);
    }
  }
  return '';
}
