// Generic configurable Pi 1.6.0 compaction extension factory.
// BeefTV-agnostic: domain apps inject their own systemPrompt, prompt builder,
// post-processor, and lifecycle hooks.
import { CompactionTask, ProviderDoc, defineExtension, hook, recordUsage } from '@earendil-works/pi-durable';

const DEFAULT_TOOL_RESULT_MAX_CHARS = 2400;

export function extractBlockText(content) {
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';
  return content
    .filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n')
    .trim();
}

export function serializeConversationTranscript(messages, { toolResultMaxChars = DEFAULT_TOOL_RESULT_MAX_CHARS } = {}) {
  const parts = [];
  for (const message of messages || []) {
    if (!message || typeof message !== 'object') continue;
    if (message.role === 'user') {
      const text = extractBlockText(message.content);
      if (text) parts.push(`[User]: ${text}`);
    } else if (message.role === 'assistant') {
      const text = (message.content || [])
        .filter((block) => block?.type === 'text' && typeof block.text === 'string' && block.text.trim())
        .map((block) => block.text);
      const calls = (message.content || [])
        .filter((block) => block?.type === 'toolCall')
        .map((block) => {
          const args = block.arguments && typeof block.arguments === 'object'
            ? Object.entries(block.arguments).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(', ')
            : '';
          return `${block.name}(${args})`;
        });
      if (text.length) parts.push(`[Assistant]: ${text.join('\n')}`);
      if (calls.length) parts.push(`[Assistant tool calls]: ${calls.join('; ')}`);
    } else if (message.role === 'toolResult') {
      const text = extractBlockText(message.content);
      if (text) {
        const clipped = text.length > toolResultMaxChars
          ? `${text.slice(0, toolResultMaxChars)}\n[... omitted ${text.length - toolResultMaxChars} chars]`
          : text;
        parts.push(`[Tool result]: ${clipped}`);
      }
    }
  }
  return parts.join('\n\n');
}

function normalizeUsage(usage) {
  const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const cost = usage.cost && typeof usage.cost === 'object' ? usage.cost : {};
  const out = {
    input: n(usage.input),
    output: n(usage.output),
    cacheRead: n(usage.cacheRead),
    cacheWrite: n(usage.cacheWrite),
    totalTokens: n(usage.totalTokens),
    cost: {
      input: n(cost.input),
      output: n(cost.output),
      cacheRead: n(cost.cacheRead),
      cacheWrite: n(cost.cacheWrite),
      total: n(cost.total),
    },
  };
  for (const key of ['cacheWrite1h', 'reasoning', 'imageOutput']) {
    if (usage[key] !== undefined) out[key] = n(usage[key]);
  }
  return out;
}

export async function recordUsageToUsageDoc(api, message, context) {
  const usage = message?.usage;
  if (!usage || typeof usage !== 'object') return;
  const modelKey = `${message.provider || 'unknown'}/${message.model || 'unknown'}`;
  await api.commit((tx) => recordUsage(tx, api.conversationId, 'models', modelKey, normalizeUsage(usage)), context);
}

function cleanCompactionSummaryText(message) {
  if (!message || message.stopReason !== 'stop') return undefined;
  if (Array.isArray(message.content) && message.content.some((block) => block?.type === 'toolCall')) {
    return undefined;
  }
  const text = extractBlockText(message.content);
  return text.length > 0 ? text : undefined;
}

const DEFAULT_SYSTEM_PROMPT = 'You are a structured conversation compaction assistant. Produce only a faithful checkpoint summary preserving all identifiers, artifact references, active tasks, and constraints. Never continue the conversation.';

function defaultPromptBuilder({ messages, instructions }) {
  const transcript = serializeConversationTranscript(messages);
  const extra = String(instructions || '').trim();
  return [
    `<conversation>\n${transcript}\n</conversation>`,
    'Summarize the conversation above into a structured continuation checkpoint preserving all IDs, references, decisions, and next steps.',
    extra ? `Additional instructions: ${extra}` : '',
  ].filter(Boolean).join('\n\n');
}

export function createConfigurableCompactionExtension({
  name = 'pi-creative-media.compaction.v1',
  systemPrompt = DEFAULT_SYSTEM_PROMPT,
  buildPrompt = defaultPromptBuilder,
  postProcessSummary = null,
  resolveSessionId = null,
  onBeforeCall = null,
  onSummaryAccepted = null,
  onFinally = null,
} = {}) {
  return defineExtension({
    name,
    hooks: [hook(CompactionTask, {
      beforeCompact: async (compaction, api, context) => {
        const agent = await api.agent(context);
        const ref = agent?.model;
        const model = ref ? api.models.getModel(ref.provider, ref.modelId) : undefined;
        if (!ref || !model) return undefined;

        const signal = api.signal || context.abortSignal;
        const built = await buildPrompt({
          compaction,
          messages: compaction.messages,
          instructions: compaction.instructions,
          api,
          context,
          signal,
        });
        const promptText = typeof built === 'string' ? built : String(built?.prompt || '');
        const promptMeta = typeof built === 'object' && built !== null ? built : {};
        if (!promptText) return undefined;

        const resolvedSystem = typeof systemPrompt === 'function'
          ? await systemPrompt({ compaction, api, context, promptMeta })
          : String(promptMeta.systemPrompt || systemPrompt || DEFAULT_SYSTEM_PROMPT);

        const reserveTokens = Number(
          agent?.compaction?.reserveTokens
          ?? api.settings?.compaction?.reserveTokens
          ?? 16384,
        );
        const maxTokens = Math.min(
          Math.max(512, Math.floor(0.8 * reserveTokens)),
          model.maxTokens > 0 ? model.maxTokens : 8192,
        );
        const providerDoc = await api.snapshot(ProviderDoc, api.conversationId, context).catch(() => null);
        const now = api.now();
        const messages = [
          { role: 'system', content: resolvedSystem, timestamp: now },
          { role: 'user', content: [{ type: 'text', text: promptText }], timestamp: now },
        ];
        const { deferred: _deferred, ...forwardedStream } = api.settings?.stream || {};
        const fallbackSessionId = typeof resolveSessionId === 'function'
          ? resolveSessionId({ compaction, api, context })
          : api.conversationId;
        const options = {
          ...forwardedStream,
          cacheRetention: 'none',
          maxTokens,
          signal,
          telemetry: context.telemetry,
          sessionId: providerDoc?.sessionId || fallbackSessionId,
          ...(agent.thinkingLevel && agent.thinkingLevel !== 'off' ? { reasoning: agent.thinkingLevel } : {}),
        };

        await onBeforeCall?.({ compaction, api, context, promptMeta });
        try {
          const message = await api.models.completeSimple(model, { messages }, options);
          signal?.throwIfAborted?.();
          await recordUsageToUsageDoc(api, message, context).catch(() => {});
          const rawSummary = cleanCompactionSummaryText(message);
          if (!rawSummary) {
            // Return undefined so Pi CompactionTask's built-in retry loop handles empty/non-stop results.
            return undefined;
          }
          const finalSummary = typeof postProcessSummary === 'function'
            ? await postProcessSummary(rawSummary, { compaction, api, context, promptMeta })
            : rawSummary;
          await onSummaryAccepted?.({
            summary: finalSummary,
            compaction,
            api,
            context,
            promptMeta,
          });
          return { kind: 'summary', summary: finalSummary };
        } catch (error) {
          if (api.signal?.aborted || context.abortSignal?.aborted) throw error;
          // Transient model/network failures fall back to Pi CompactionTask's native retry loop.
          return undefined;
        } finally {
          await onFinally?.({ compaction, api, context, promptMeta });
        }
      },
    })],
  });
}
