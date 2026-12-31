// 安全的工具错误机器码白名单提取，防止私有报错正文泄漏到诊断或遥测字段。
export const SAFE_TOOL_ERROR_REASONS = new Set([
  'duplicate_node_title',
  'stale_revision',
  'revision_conflict',
  'canvas_context_changed',
  'canvas_snapshot_unavailable',
  'turn_intent_changed',
  'unsupported_patch_field',
  'scope_denied',
  'permission_denied',
  'invalid_params',
  'invalid_parameter',
  'bad_request',
  'not_found',
  'conflict',
  'precondition_failed',
  'unauthorized',
  'forbidden',
  'rate_limited',
  'budget_exceeded',
  'approval_required',
  'mandate_budget_exceeded',
  'external_write_blocked',
  'mcp_tool_error',
  'mcp_server_unavailable',
  'aborted',
  'timeout',
  'blocked',
  'invalid_arguments',
  'invalid_media_target',
  'tool_unavailable',
  'invalid_park',
  'interrupted',
  'invalid_structured_output',
  'tool_error',
]);

export function extractSafeToolErrorReason(value, fallback = '') {
  const check = (candidate) => {
    if (typeof candidate !== 'string') return '';
    const trimmed = candidate.trim();
    return SAFE_TOOL_ERROR_REASONS.has(trimmed) ? trimmed : '';
  };
  if (value && typeof value === 'object') {
    const direct = check(value.reason) || check(value.details?.errorReason) || check(value.errorReason);
    if (direct) return direct;
    const text = typeof value.message === 'string'
      ? value.message
      : Array.isArray(value.output)
        ? value.output.find((item) => item?.type === 'text' && typeof item.text === 'string')?.text || ''
        : Array.isArray(value.content)
          ? value.content.find((item) => item?.type === 'text' && typeof item.text === 'string')?.text || ''
          : '';
    const colonIdx = text.indexOf(':');
    if (colonIdx > 1 && colonIdx <= 64) {
      const prefix = check(text.slice(0, colonIdx));
      if (prefix) return prefix;
    }
    if (check(text)) return check(text);
  }
  return check(fallback);
}
