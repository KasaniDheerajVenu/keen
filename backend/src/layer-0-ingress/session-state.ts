import { sql } from 'drizzle-orm';
import { rows, type Database } from '../db/index.js';
import { readEmotion, unhappyMoods } from '../shared/emotion.js';
import type { ConversationMessage, SessionState, SessionTurn } from '../types/pipeline.js';

/**
 * How the conversation has gone so far: each earlier turn's mood word and KEEN's final outcome. Loaded on every
 * turn after the first (one indexed query, ~2 ms), independently of whether the question needs earlier context,
 * because escalation depends on whether the user has been unhappy across turns, not on one message.
 */
const failing = new Set(['RETRY', 'ESCALATE']);
const unhappyCodes = ['USER_DISSATISFIED', 'NEGATIVE_SENTIMENT', 'SESSION_DISSATISFIED'];

export function summarize(turns: SessionTurn[]): SessionState {
  const ordered = [...turns].sort((a, b) => a.turn - b.turn).slice(-6);
  const unhappy = (turn: SessionTurn) => unhappyMoods.has(turn.mood ?? '') || turn.reasonCodes.some(code => unhappyCodes.includes(code));
  const unhappyTurns = ordered.filter(unhappy).length;
  const failedTurns = ordered.filter(turn => turn.decision && failing.has(turn.decision)).length;
  const outcome = (turn: SessionTurn) => !turn.decision ? 'answered'
    : turn.decision === 'RESOLVE' ? 'answer accepted' : turn.decision === 'RETRY' ? 'answer rejected' : 'escalated';
  const summary = ordered.length ? ordered.map(turn => `Turn ${turn.turn}: user ${turn.mood ?? 'neutral'}; ${outcome(turn)}` +
    (turn.question ? ` (“${turn.question.slice(0, 80)}”)` : '')).join('. ') + '.' : '';
  return { turns: ordered, unhappyTurns, failedTurns, summary };
}

/** Earlier turns of this session from PostgreSQL. Best-effort: an error or a slow read just means no history. */
export async function loadSessionState(db: Database, identity: { tenantId: string; assistantId: string; sessionId: string },
  interactionId: string, timeoutMs = 120): Promise<SessionState | undefined> {
  const found = await db.transaction({ tenantId: identity.tenantId, operationBudgetMs: timeoutMs }, tx => rows<{
    turn: number | null; decision: string | null; reason_codes: string[] | null; mood: string | null; question: string | null }>(tx, sql`
    SELECT * FROM (
      SELECT DISTINCT ON (i.id) i.turn_sequence AS turn, e.decision, e.reason_codes, e.response->>'userMood' AS mood,
        left(i.question, 160) AS question, i.created_at
      FROM interactions i JOIN evaluations e ON e.tenant_id=i.tenant_id AND e.interaction_id=i.id
      WHERE i.tenant_id=${identity.tenantId} AND i.assistant_id=${identity.assistantId} AND i.session_id=${identity.sessionId}
        AND i.id<>${interactionId} AND e.processing_status='COMPLETED' AND i.content_purged_at IS NULL
      ORDER BY i.id, e.attempt_number DESC
    ) latest ORDER BY created_at DESC LIMIT 6`));
  if (!found.length) return undefined;
  return summarize(found.map((row, index) => ({ turn: row.turn ?? found.length - index, decision: row.decision as SessionTurn['decision'],
    reasonCodes: row.reason_codes ?? [], mood: row.mood ?? undefined, question: row.question ?? undefined })));
}

/** Without stored turns (playground, first integration), read the mood of the user turns the chatbot supplied. */
export function sessionFromHistory(history: readonly ConversationMessage[] = []): SessionState | undefined {
  const users = history.filter(turn => turn.role === 'user');
  if (!users.length) return undefined;
  return summarize(users.map((turn, index) => ({ turn: index + 1, mood: readEmotion(turn.text).mood, reasonCodes: [],
    question: turn.text.slice(0, 160) })));
}
