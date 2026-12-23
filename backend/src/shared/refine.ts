import type { ConversationTone } from '../types/common.js';
import type { Format } from '../types/pipeline.js';

/**
 * Extractive answer refinement. It only removes, reorders or reformats text the assistant already wrote
 * (and may label sources the caller supplied), so it can never introduce a new fact. Used when an answer
 * is correct but could serve the user better: filler, off-topic sentences, wrong format, excess length,
 * flippant asides on a serious question, or missing source labels.
 */
export type RefinementOperation =
  | 'STRIP_FILLER' | 'DROP_OFF_TOPIC' | 'APPLY_FORMAT' | 'TRIM_LENGTH' | 'REMOVE_FLIPPANCY' | 'CITE_SOURCES' | 'REMOVE_UNCITED';
export interface Refinement {
  refinedAnswer: string;
  operations: { type: RefinementOperation; detail: string }[];
  /** True when the refined answer satisfies a format or length request that the original did not. */
  fixesFormat: boolean;
}

const filler = [
  /^(?:great|good|excellent|interesting) question[.!]\s*/i,
  /^(?:sure|certainly|of course|absolutely)[,!.]\s+(?=\S)/i,
  /^as an ai(?: language model| assistant)?,?\s*/i,
  /^i(?:'m| am) (?:happy|glad) to help(?: with that)?[.!]\s*/i,
  /\s*(?:i hope (?:this|that) helps[.!]?|let me know if you (?:have any (?:other |more )?questions|need anything else)[.!]?|feel free to (?:ask|reach out)[^.!]*[.!]?|happy to help further[.!]?)\s*$/i,
];
const flippant = /\s*\b(?:haha+|hehe+|lol|lmao|rofl)\b[!.]*\s*|\s*(?:moves? in mysterious ways|happens to the best of us)[!.,]*\s*/gi;

export function sentences(text: string) {
  return text.replace(/\s+/g, ' ').trim().split(/(?<=[.!?])\s+(?=[A-Z0-9“"(])/).map(item => item.trim()).filter(Boolean);
}

function limitFor(question: string): { words?: number; sentences?: number } | undefined {
  const words = /\bunder\s+(\d{1,3})\s+words\b/i.exec(question);
  if (words) return { words: Number(words[1]) - 1 };
  if (/\bin\s+(?:one|1)\s+(?:sentence|line)\b/i.test(question)) return { sentences: 1 };
  if (/\bin\s+(?:two|2)\s+sentences\b/i.test(question)) return { sentences: 2 };
  return undefined;
}

export function refineAnswer(input: { question: string; answer: string; format: Format | null; tone?: ConversationTone;
  sentenceRelevance?: number[]; evidenceTitles?: string[]; evidenceSupported?: boolean }): Refinement | undefined {
  const original = input.answer.trim();
  if (!original) return undefined;
  const operations: Refinement['operations'] = [];
  let text = original;
  let fixesFormat = false;

  const stripped = filler.reduce((value, pattern) => value.replace(pattern, ''), text).trim();
  if (stripped && stripped !== text) { operations.push({ type: 'STRIP_FILLER', detail: 'Removed opening or closing filler.' }); text = stripped; }

  if (input.tone === 'SERIOUS') {
    const serious = text.replace(flippant, ' ').replace(/\s{2,}/g, ' ').replace(/^[,.\s]+/, '').trim();
    if (serious && serious !== text) { operations.push({ type: 'REMOVE_FLIPPANCY', detail: 'Removed a light-hearted aside on a serious question.' }); text = serious; }
  }

  // Off-topic sentences: only when the judge scored each one and at least two remain clearly relevant.
  let parts = sentences(text);
  if (input.sentenceRelevance?.length === parts.length && parts.length >= 3) {
    const keep = parts.filter((_, index) => (input.sentenceRelevance![index] ?? 1) >= 0.35);
    if (keep.length >= 2 && keep.length < parts.length) {
      operations.push({ type: 'DROP_OFF_TOPIC', detail: `Removed ${parts.length - keep.length} sentence${parts.length - keep.length > 1 ? 's' : ''} unrelated to the question.` });
      parts = keep;
      text = keep.join(' ');
    }
  }

  const limit = limitFor(input.question);
  if (limit) {
    const ranked = parts.map((sentence, index) => ({ sentence, index, score: input.sentenceRelevance?.[index] ?? 1 - index * 0.01 }));
    const chosen = limit.sentences ? ranked.sort((a, b) => b.score - a.score).slice(0, limit.sentences).sort((a, b) => a.index - b.index).map(item => item.sentence)
      : parts;
    let limited = chosen.join(' ');
    if (limit.words) {
      const words = limited.split(/\s+/);
      if (words.length > limit.words) {
        // Keep whole sentences within the word limit; never cut mid-sentence.
        let kept = '';
        for (const sentence of chosen) { const next = (kept + ' ' + sentence).trim(); if (next.split(/\s+/).length > limit.words) break; kept = next; }
        limited = kept;
      }
    }
    if (limited && limited !== text) {
      operations.push({ type: 'TRIM_LENGTH', detail: 'Shortened to the requested length using the most relevant sentences.' });
      text = limited; fixesFormat = true;
    }
  }

  if (input.format === 'BULLET_LIST' || input.format === 'NUMBERED_LIST') {
    const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    const already = input.format === 'BULLET_LIST' ? lines.every(line => /^[-*•]\s+\S/.test(line)) : lines.every(line => /^\d+[.)]\s+\S/.test(line));
    if (!already) {
      const items = (lines.length > 1 ? lines.map(line => line.replace(/^(?:[-*•]|\d+[.)])\s+/, '')) : sentences(text)).filter(Boolean);
      if (items.length >= 2) {
        text = items.map((item, index) => (input.format === 'BULLET_LIST' ? '- ' : `${index + 1}. `) + item).join('\n');
        operations.push({ type: 'APPLY_FORMAT', detail: input.format === 'BULLET_LIST' ? 'Converted to a bulleted list.' : 'Converted to a numbered list.' });
        fixesFormat = true;
      }
    }
  }

  if (input.evidenceSupported && input.evidenceTitles?.length && !/\bsource[s]?:/i.test(text)) {
    text += '\n\nSource: ' + [...new Set(input.evidenceTitles)].slice(0, 3).join('; ');
    operations.push({ type: 'CITE_SOURCES', detail: 'Labelled the supplied sources that support the answer.' });
  }
  return operations.length ? { refinedAnswer: text, operations, fixesFormat } : undefined;
}
