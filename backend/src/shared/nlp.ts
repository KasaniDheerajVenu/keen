import winkNLP from 'wink-nlp';
import model from 'wink-eng-lite-web-model';

/**
 * One shared wink-nlp pipeline: sentence splitting, negation, sentiment, part of speech and entities.
 * Loads once (~60 ms) and then reads a message in about a millisecond, so it fits in the live budget.
 */
const nlp = winkNLP(model, ['sbd', 'negation', 'sentiment', 'pos', 'ner']);
const its = nlp.its;
const content = new Set(['NOUN', 'PROPN', 'VERB', 'ADJ', 'NUM']);

export interface ReadText {
  sentences: { text: string; sentiment: number }[];
  sentiment: number;
  /** Lower-case lemmas of content words (nouns, verbs, adjectives, numbers), stop words removed. */
  terms: string[];
  entities: { value: string; type: string }[];
}

export function readText(text: string): ReadText {
  const doc = nlp.readDoc(text.normalize('NFKC'));
  const sentences = doc.sentences().out() as string[];
  const scores = doc.sentences().out(its.sentiment) as unknown as number[];
  const tokens = doc.tokens().filter((token: any) => token.out(its.type) === 'word' && !token.out(its.stopWordFlag) && content.has(token.out(its.pos)));
  return {
    sentences: sentences.map((sentence, index) => ({ text: sentence.trim(), sentiment: Number(scores[index] ?? 0) })),
    sentiment: Number(doc.out(its.sentiment)),
    terms: ((tokens.out as (f: unknown) => string[])(its.lemma)).map(term => term.toLowerCase()),
    entities: doc.entities().out(its.detail) as unknown as { value: string; type: string }[],
  };
}

/** Warm the model at start-up so the first live request does not pay for loading it. */
export function warmNlp() { readText('Warm up the language model.'); }
