import type { ConversationTone } from '../types/common.js';

/**
 * Deterministic register detection. The judge may refine it; this keeps L2 and
 * failure paths tone-aware without a model call.
 */
const playful = /\b(?:joke|jokes|pun|riddle|funny|lol|lmao|rofl|haha+|hehe+|banter|meme|fun fact|make me laugh|cheer me up|knock knock|roast me|be honest,? are you (?:a )?(?:robot|human)|do you (?:like|dream|sleep|eat)|favou?rite (?:colou?r|movie|food|song|emoji))\b|[\u{1F602}\u{1F923}\u{1F61C}\u{1F61D}\u{1F92A}\u{1F609}\u{1F60E}]/iu;
const serious = /\b(?:urgent(?:ly)?|asap|immediately|emergency|escalate|complaint|complain|unacceptable|frustrat(?:ed|ing)|angry|furious|disappointed|legal|lawsuit|lawyer|tribunal|grievance|harass(?:ed|ment)?|discriminat(?:ed|ion)|termination|terminated|fired|dismiss(?:al|ed)|disciplinary|layoff|redundan(?:t|cy)|overdue|overcharged|double charged|fraud|breach|compromised|hacked|locked out|data leak|not (?:been )?paid|missing (?:salary|payment|pay)|deadline (?:is )?(?:today|tomorrow)|audit)\b/i;
const exclamations = /!{2,}|\?{2,}/;

export function detectTone(question: string, history: readonly { role: string; text: string }[] = []): { tone: ConversationTone; cues: string[] } {
  const text = question.normalize('NFKC');
  const cues: string[] = [];
  const seriousMatch = serious.exec(text)?.[0];
  if (seriousMatch) cues.push(seriousMatch.toLowerCase());
  const capsShout = /\b[A-Z]{4,}\b/.test(text) && text.replace(/[^A-Z]/g, '').length > text.replace(/[^a-z]/g, '').length;
  if (capsShout) cues.push('emphatic capitals');
  if (seriousMatch || (capsShout && exclamations.test(text))) return { tone: 'SERIOUS', cues };
  const playfulMatch = playful.exec(text)?.[0];
  if (playfulMatch) return { tone: 'FUN', cues: [playfulMatch.toLowerCase()] };
  const lastUser = [...history].reverse().find(turn => turn.role === 'user')?.text ?? '';
  if (text.length <= 40 && playful.test(lastUser) && !/\b(?:policy|leave|pay|invoice|access|password|claim)\b/i.test(text)) {
    return { tone: 'FUN', cues: ['continuing playful exchange'] };
  }
  return { tone: 'NORMAL', cues };
}

export const toneLabels: Readonly<Record<ConversationTone, string>> = {
  FUN: 'playful', SERIOUS: 'serious', NORMAL: 'everyday',
};
