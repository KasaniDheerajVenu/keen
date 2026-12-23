import { createHash } from 'node:crypto';
import { z } from 'zod';
import { assessGuardrails, blockedContent } from '../layer-1-safety-tripwire/guardrails.js';
import { evaluateSafetyTripwire } from '../layer-1-safety-tripwire/tripwire.js';
import { createModelGovernor, defaultModelQuota, type JudgeTraffic, type ModelQuota } from '../layer-4-decision-judge/governor.js';
import { recordUsage, type ModelUsage } from '../shared/model-usage.js';
import type { EvaluationData } from '../types/pipeline.js';
import { intentOutput, semanticModel, semanticPromptVersion, semanticSystemPrompt, type SemanticRecord } from './semantic-contract.js';

type IntentInput = Pick<EvaluationData, 'question' | 'conversationHistory' | 'conversationSummary'>;
type Failure = 'UNAVAILABLE' | 'TIMEOUT' | 'THROTTLED' | 'INPUT_LIMIT' | 'INVALID_OUTPUT';
type IntentOutcome = { semantic: SemanticRecord; usage?: ModelUsage } | { failure: Failure; usage?: ModelUsage };
const operator = 'semantic_intent';
const responseJsonSchema = z.toJSONSchema(intentOutput, { target: 'draft-7' });
delete responseJsonSchema.$schema;
const tokenCount = z.number().int().nonnegative().max(100_000_000);
const usageSchema = z.object({
  promptTokenCount: tokenCount.optional(), candidatesTokenCount: tokenCount.optional(),
  cachedContentTokenCount: tokenCount.optional(), thoughtsTokenCount: tokenCount.optional(),
});
const completionSchema = z.object({
  candidates: z.array(z.object({
    finishReason: z.literal('STOP'),
    content: z.object({ parts: z.array(z.object({ text: z.string().max(32_768), thought: z.boolean().optional() })).min(1).max(8) }),
  })).length(1),
});

export function createIntentExtractor(apiKey = process.env.GEMINI_API_KEY, transport = fetch,
  quota: ModelQuota = defaultModelQuota) {
  const governor = createModelGovernor(quota);
  return async (input: IntentInput, deadline: number, traffic: JudgeTraffic, previous?: SemanticRecord): Promise<IntentOutcome> => {
    const sources = (input.conversationHistory ?? []).slice(-16).map((turn, index) =>
      ({ source: index + 1, role: turn.role, text: turn.text }));
    if (input.conversationSummary) sources.push({ source: sources.length + 1, role: 'user', text: input.conversationSummary });
    const context = JSON.stringify({ originalQuestion: input.question, sources });
    if (Buffer.byteLength(context) > 32_768) return { failure: 'INPUT_LIMIT' };
    const inputDigest = createHash('sha256').update(context).digest('hex');
    function normalizeOutput(raw: unknown) {
      const parsed = intentOutput.parse(raw);
      if (parsed.understandingStatus === 'CLEAR' && !parsed.requirements.some(item => item.importance === 'MANDATORY')) {
        throw new Error('Missing mandatory requirements');
      }
      const normalizedText = (value: string) => value.normalize('NFKC').replace(/\s+/gu, ' ').toLowerCase();
      const requirements = parsed.requirements.map(item => normalizedText(item.description));
      const constraints = parsed.constraints.map(item => normalizedText(item.type + ' ' + item.value));
      if (new Set(requirements).size !== requirements.length || new Set(constraints).size !== constraints.length) {
        throw new Error('Duplicate requirements');
      }
      for (const item of [...parsed.requirements, ...parsed.constraints]) {
        const text = item.source === 0 ? input.question : sources[item.source - 1]?.text;
        if (!text || !normalizedText(text).includes(normalizedText(item.supportingText))) throw new Error('Untraceable requirement');
      }
      const output = JSON.stringify(parsed);
      const findings = assessGuardrails({ question: output, answer: '' }).findings;
      if (blockedContent(findings) || findings.some(item => item.type === 'PII') ||
        evaluateSafetyTripwire({ question: output, answer: '' }).triggered) throw new Error('Restricted intent output');
      return { ...parsed, originalQuestion: input.question };
    }
    if (previous?.promptVersion === semanticPromptVersion && previous.model === semanticModel && previous.inputDigest === inputDigest) {
      try {
        const { originalQuestion: _original, ...output } = previous.context;
        return { semantic: { ...previous, status: 'REUSED', context: normalizeOutput(output) } };
      } catch {
        // A persisted record from an invalid or older contract is extracted again.
      }
    }
    if (!apiKey) return { failure: 'UNAVAILABLE' };
    // Leave time for the dependent Decision API call and durable finalization.
    const available = deadline - performance.now() - 125;
    const remaining = Math.floor(Math.min(4200, available - Math.min(1050, available * 0.35)));
    if (remaining <= 0) return { failure: 'TIMEOUT' };
    const body = JSON.stringify({
      systemInstruction: { parts: [{ text: semanticSystemPrompt }] },
      contents: [{ role: 'user', parts: [{ text: context }] }],
      generationConfig: { candidateCount: 1, maxOutputTokens: 4096, thinkingConfig: { thinkingLevel: 'MINIMAL' },
        responseMimeType: 'application/json', responseJsonSchema },
    });
    const release = governor.acquire(traffic, Buffer.byteLength(body));
    if (!release) return { failure: 'THROTTLED' };
    const controller = new AbortController();
    const started = performance.now();
    let timeout: NodeJS.Timeout | undefined;
    let stats: z.infer<typeof usageSchema> | undefined;
    let requestId: string | undefined;
    let actualModel: string | undefined;
    const expires = new Promise<IntentOutcome>(resolve => {
      timeout = setTimeout(() => { controller.abort(); resolve({ failure: 'TIMEOUT' }); }, remaining);
    });
    async function request(): Promise<IntentOutcome> {
      let response: Response;
      try {
        response = await transport('https://generativelanguage.googleapis.com/v1beta/models/' + semanticModel + ':generateContent',
          { method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey! },
            body, signal: controller.signal });
      } catch {
        return { failure: controller.signal.aborted ? 'TIMEOUT' : 'UNAVAILABLE' };
      }
      const id = response.headers.get('x-request-id') ?? response.headers.get('x-goog-request-id');
      if (id && /^[\w.-]{1,128}$/.test(id)) requestId = id;
      const httpFailure = response.ok ? undefined : response.status === 429 ? 'THROTTLED'
        : response.status === 408 || response.status === 504 ? 'TIMEOUT' : 'UNAVAILABLE';
      if (httpFailure === 'THROTTLED') governor.throttle(response.headers.get('retry-after'));
      const reader = response.body?.getReader();
      try {
        if (!reader) return { failure: httpFailure ?? 'INVALID_OUTPUT' };
        const decoder = new TextDecoder('utf-8', { fatal: true });
        let output = '';
        let bytes = 0;
        while (true) {
          const chunk = await reader.read();
          if (controller.signal.aborted) return { failure: 'TIMEOUT' };
          if (chunk.done) break;
          bytes += chunk.value.byteLength;
          if (bytes > 64 * 1024) return { failure: httpFailure ?? 'INVALID_OUTPUT' };
          output += decoder.decode(chunk.value, { stream: true });
        }
        const payload = JSON.parse(output + decoder.decode()) as { usageMetadata?: unknown; modelVersion?: unknown };
        stats = usageSchema.safeParse(payload?.usageMetadata).data;
        if (typeof payload?.modelVersion === 'string' && /^[\w.-]{1,128}$/.test(payload.modelVersion)) actualModel = payload.modelVersion;
        if (httpFailure) return { failure: httpFailure };
        const result = completionSchema.parse(payload).candidates[0]!;
        const text = result.content.parts.filter(part => !part.thought).map(part => part.text).join('');
        return { semantic: { promptVersion: semanticPromptVersion, model: semanticModel, inputDigest, status: 'EXTRACTED',
          context: normalizeOutput(JSON.parse(text)) } };
      } catch {
        return { failure: controller.signal.aborted ? 'TIMEOUT' : httpFailure ?? 'INVALID_OUTPUT' };
      } finally {
        void reader?.cancel().catch(() => {});
      }
    }
    try {
      const result = await Promise.race([request(), expires]);
      const usage = recordUsage({ provider: 'google', requestedModel: semanticModel, actualModel, operator, requestId,
        inputTokens: stats?.promptTokenCount ?? null, outputTokens: stats?.candidatesTokenCount ?? null,
        cachedInputTokens: stats?.cachedContentTokenCount, reasoningTokens: stats?.thoughtsTokenCount,
        provenance: stats?.promptTokenCount !== undefined || stats?.candidatesTokenCount !== undefined ? 'PROVIDER' : 'UNAVAILABLE',
        durationMs: performance.now() - started,
        status: 'semantic' in result ? 'SUCCESS' : result.failure === 'TIMEOUT' ? 'TIMEOUT' : 'FAILED' });
      return { ...result, usage };
    } finally {
      clearTimeout(timeout);
      release(stats?.promptTokenCount);
    }
  };
}
export type IntentExtractor = ReturnType<typeof createIntentExtractor>;
