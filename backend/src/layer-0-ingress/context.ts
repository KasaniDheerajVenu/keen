import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { one, rows, type Database } from '../db/index.js';
import type { ContextInfo, ConversationMessage, EvaluationWork } from '../types/pipeline.js';
import { checkGreetingFastPath, isContextAcknowledgement } from '../layer-2-fast-paths/fast-paths.js';

export const defaultContextLimits = { turns: 5, bytes: 32768, modelBytes: 7200, ttlSeconds: 3600 };
export type ContextLimits = typeof defaultContextLimits;
export type ConversationPosition = { sessionId: string; sequence: number; version?: number; latest?: number };
export type ConversationIdentity = { tenantId: string; assistantId: string; sessionId: string };
const turnSchema = z.object({ sequence: z.number().int(), question: z.string(), answer: z.string(), assumed: z.boolean() });
type Turn = z.infer<typeof turnSchema>;
const snapshotSchema = z.object({ version: z.number().int(), before: z.number().int(), turns: z.array(turnSchema).max(10) });
export type ContextSnapshot = z.infer<typeof snapshotSchema>;
export interface ContextCache {
  limits: ContextLimits;
  get(key: string): Promise<string | null>;
  put(key: string, snapshot: ContextSnapshot): Promise<void>;
}

export function contextKey(identity: ConversationIdentity) {
  // The scoped session UUID represents the exact external session and external-user tuple in PostgreSQL.
  const hash = createHash('sha256').update(JSON.stringify([identity.tenantId, identity.assistantId, identity.sessionId])).digest('hex');
  return 'keen:context:' + hash;
}
const contextReference = /\b(?:the (?:first|second|third|fourth|fifth|sixth|seventh|eighth|last|next|previous|other|above|\d+(?:st|nd|rd|th)) (?:one|item|option|part|point)|what about|how about|are you sure|(?:explain|expand|summari[sz]e|shorten|rewrite|correct|check|make|translate|repeat|continue|verify)\s+(?:it|that|this|the (?:previous|last) (?:answer|response))|(?:its|their) (?:deadline|cost|price|requirements)|what (?:is|was) (?:it|that)|tell me more|do it)\b/i;
const acceptance = /^\s*(?:yes|no|sure|please do|go ahead)[.!?\s]*$/i;
const continuation = /^\s*(?:continue|that one)[.!?\s]*$/i;
const timingReply = /^\s*(?:(?:yes|no|actually)[, ]+)?(?:today|tonight|tomorrow|right now|this (?:morning|afternoon|evening))[.!?\s]*$/i;
const missingReferent = /^\s*(?:how (?:many|much)(?: (?:days?|hours?|more|left))?|is (?:it|this|that) (?:allowed|applicable)|can i apply|what is (?:my status|the process))[.!?\s]*$/i;
const pendingPrompt = /\?|\b(?:i can|let me know if|please (?:confirm|choose|select)|pending|waiting for|awaiting|would you like|do you want|before i can|cannot (?:find|complete)|was unable)\b/i;
const words = (text: string) => text.toLowerCase().match(/\p{L}+/gu) ?? [];
function shortFragment(question: string) {
  const tokens = words(question);
  return tokens.length > 0 && tokens.length <= 5 && !tokens.some(word => /^(?:policy|requirements?|types?|options?|employees|procedure)$/i.test(word));
}
export function followsClarification(question: string, history: readonly ConversationMessage[]) {
  const priorAnswer = history.at(-1);
  if (!shortFragment(question) || priorAnswer?.role !== 'assistant' || !/\?\s*$/.test(priorAnswer.text)) return false;
  const priorWords = new Set(words(priorAnswer.text));
  return words(question).some(word => word.length >= 4 &&
    !/^(?:what|which|many|much|when|where|would|could|please|about|does|have)$/.test(word) && priorWords.has(word));
}
export function likelyContextDependent(question: string, hasHistory = false) {
  return contextReference.test(question) || /^\s*(?:and|also)\b/i.test(question) ||
    continuation.test(question) || missingReferent.test(question) || timingReply.test(question) ||
    (hasHistory && (isContextAcknowledgement(question) || acceptance.test(question)));
}

function tailWithinBudget<T>(items: readonly T[], bytes: number, size: (item: T) => number) {
  const selected: T[] = [];
  for (const item of [...items].reverse()) {
    bytes -= size(item);
    if (bytes < 0) break;
    selected.unshift(item);
  }
  return selected;
}

export function boundMessages(messages: readonly ConversationMessage[], limits = defaultContextLimits) {
  const pairs: ConversationMessage[][] = [];
  for (const message of messages.slice(-limits.turns * 2)) {
    if (message.role === 'assistant' && pairs.at(-1)?.[0]?.role === 'user') pairs.at(-1)!.push(message);
    else pairs.push([message]);
  }
  return tailWithinBudget(pairs, limits.modelBytes, pair => Buffer.byteLength(JSON.stringify(pair)) + 1).flat();
}

export async function readVisibleTurns(db: Database, identity: ConversationIdentity, before: number, count: number, timeoutMs = 150,
  confirmedOnly = false) {
  return db.transaction({ tenantId: identity.tenantId, operationBudgetMs: timeoutMs }, tx => rows<Turn>(tx, sql`
      SELECT recent.turn_sequence AS sequence, recent.question, coalesce(recent.delivered_answer, e.answer) AS answer,
        recent.delivery_status='ASSUMED' AS assumed
      FROM (
        SELECT i.id, i.tenant_id, i.assistant_id, i.retry_count, i.turn_sequence, i.question, i.delivery_status, i.delivered_answer
        FROM interactions i
        WHERE i.tenant_id=${identity.tenantId} AND i.assistant_id=${identity.assistantId}
          AND i.session_id=${identity.sessionId} AND i.turn_sequence IS NOT NULL AND i.turn_sequence<${before}::bigint
          AND i.delivery_status IS NOT NULL AND i.content_purged_at IS NULL
          AND (NOT ${confirmedOnly} OR i.delivery_status='CONFIRMED')
        ORDER BY i.turn_sequence DESC LIMIT ${count}
      ) recent JOIN evaluations e ON e.tenant_id=recent.tenant_id AND e.assistant_id=recent.assistant_id
        AND e.interaction_id=recent.id AND e.attempt_number=recent.retry_count
      ORDER BY recent.turn_sequence ASC`));
}

function storeSnapshot(cache: ContextCache, key: string, version: number, before: number, turns: Turn[]) {
  const bounded = tailWithinBudget(turns, cache.limits.bytes - 100, turn => Buffer.byteLength(JSON.stringify(turn)) + 1);
  void cache.put(key, { version, before, turns: bounded }).catch(() => {});
}

export async function refreshContext(db: Database, identity: ConversationIdentity, cache: ContextCache) {
  const session = await db.transaction({ tenantId: identity.tenantId }, tx =>
    one<{ history_version: number; last_turn_sequence: number }>(tx, sql`
      SELECT history_version,last_turn_sequence FROM conversation_sessions WHERE tenant_id=${identity.tenantId}
      AND assistant_id=${identity.assistantId} AND id=${identity.sessionId}`));
  if (!session) return;
  const before = session.last_turn_sequence + 1;
  const turns = await readVisibleTurns(db, identity, before, cache.limits.turns);
  storeSnapshot(cache, contextKey(identity), session.history_version, before, turns);
}

export async function prepareContext(work: EvaluationWork, options?: {
  db: Database; identity: ConversationIdentity; position: ConversationPosition; cache?: ContextCache;
}, limits = options?.cache?.limits ?? defaultContextLimits): Promise<EvaluationWork> {
  if (work.context) return work.context.required ? work : { ...work,
    context: { ...work.context, mode: 'STANDALONE', source: 'NONE', turns: 0, assumedDelivery: undefined },
    data: { ...work.data, conversationHistory: [], conversationSummary: undefined } };
  const start = performance.now();
  const supplied = work.data.conversationHistory ?? [];
  const summary = work.data.conversationSummary;
  const acknowledgement = isContextAcknowledgement(work.data.question);
  const independentCourtesy = !acknowledgement && Boolean(checkGreetingFastPath(work.data.question));
  const independent = independentCourtesy || (!likelyContextDependent(work.data.question, true) && !shortFragment(work.data.question));
  let source: ContextInfo['source'] = supplied.length || summary ? 'PROVIDED' : 'NONE';
  let turns: Turn[] = [];
  let cacheResult: ContextInfo['cache'];
  let redisMs: number | undefined;
  let postgresMs: number | undefined;
  if (source === 'NONE' && !independent && options && work.attemptNumber === 0 && options.position.sequence > 1 && work.deadline - performance.now() > 200) {
    const { db, identity, position } = options;
    const confirmedOnly = work.settings.requireConfirmedDelivery ?? false;
    const cache = confirmedOnly ? undefined : options.cache;
    const key = contextKey(identity);
    if (cache && position.version !== undefined) {
      const lookup = performance.now();
      try {
        const raw = await cache.get(key);
        const candidate = raw && Buffer.byteLength(raw) <= limits.bytes && snapshotSchema.safeParse(JSON.parse(raw));
        if (candidate && candidate.success && candidate.data.version === position.version &&
          candidate.data.before <= position.sequence) {
          turns = candidate.data.turns.filter(turn => turn.sequence < position.sequence);
          cacheResult = 'HIT';
          source = 'REDIS';
        } else cacheResult = 'MISS';
      } catch { cacheResult = 'UNAVAILABLE'; }
      redisMs = performance.now() - lookup;
    }
    if (source === 'NONE' && work.deadline - performance.now() > 180) {
      const lookup = performance.now();
      try {
        turns = await readVisibleTurns(db, identity, position.sequence, limits.turns, 150, confirmedOnly);
        source = 'POSTGRESQL';
        if (cache && position.version !== undefined && position.sequence === position.latest) {
          storeSnapshot(cache, key, position.version, position.sequence, turns);
        }
      } catch { /* A context read is optional. Missing references remain inconclusive. */ }
      postgresMs = performance.now() - lookup;
    }
  }
  const available = source === 'PROVIDED' ? supplied : turns.flatMap(({ question, answer }): ConversationMessage[] =>
    [{ role: 'user', text: question }, { role: 'assistant', text: answer }]);
  const lastTurn = available.at(-1);
  const acknowledgementSafe = acknowledgement && !summary && lastTurn?.role === 'assistant' &&
    !!lastTurn.text.trim() && !pendingPrompt.test(lastTurn.text) &&
    (!options || options.position.sequence <= 1 || source === 'PROVIDED' || turns.at(-1)?.sequence === options.position.sequence - 1);
  const required = likelyContextDependent(work.data.question, !acknowledgementSafe && Boolean(acknowledgement || available.length || summary)) ||
    followsClarification(work.data.question, available);
  const history = required ? boundMessages(available, limits) : [];
  const usable = history.length > 0 || Boolean(required && summary);
  const precedingTurnUnavailable = required && Boolean(options && options.position.sequence > 1 &&
    source !== 'PROVIDED' && turns.at(-1)?.sequence !== options.position.sequence - 1);
  const context: ContextInfo = {
    mode: !usable ? 'STANDALONE' : source === 'PROVIDED' ? 'PROVIDED_CONTEXT' : 'STORED_CONTEXT',
    source: required ? source : 'NONE', required, sufficiency: !required ? 'NOT_REQUIRED' : usable ? 'UNKNOWN' : 'INSUFFICIENT',
    turns: Math.ceil(history.length / 2), latencyMs: performance.now() - start, cache: cacheResult, redisMs, postgresMs,
    ...(required && turns.length ? { assumedDelivery: turns.some(turn => turn.assumed) } : {}),
    ...(precedingTurnUnavailable ? { precedingTurnUnavailable: true } : {}),
    ...(acknowledgementSafe ? { acknowledgementSafe: true } : {}),
  };
  return { ...work, context, data: { ...work.data, conversationHistory: history, conversationSummary: required ? summary : undefined } };
}
