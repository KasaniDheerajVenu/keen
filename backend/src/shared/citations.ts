import type { Citation, Enrichment, Judgment } from '../types/pipeline.js';
import type { Refinement } from './refine.js';

/**
 * Citation enforcement. L4 checks each material claim of the answer against the supplied evidence and names the
 * excerpt that bears on it. This module turns that into a per-claim citation list and, when the tenant asks for it,
 * a cited answer with inline [n] markers and the uncited statements removed. It never adds text other than markers
 * and source labels.
 */
export function buildCitations(enrichment: Enrichment, judgment: Judgment): Citation[] {
  const claims = judgment.assessment?.evidence.claims ?? [];
  if (!enrichment.evidence.length || !enrichment.candidateClaims?.length) return [];
  return enrichment.candidateClaims.flatMap(candidate => {
    const assessed = claims.find(item => item.claimId === candidate.id);
    if (!assessed || assessed.status === 'NOT_APPLICABLE') return [];
    const status: Citation['status'] = assessed.status === 'SUPPORTED' ? 'CITED' : assessed.status === 'PARTIALLY_SUPPORTED' ? 'PARTIAL'
      : assessed.status === 'CONTRADICTED' ? 'CONTRADICTED' : 'UNCITED';
    const sources = status === 'UNCITED' ? [] : assessed.evidenceIds.flatMap(id => {
      const index = Number(id.replace('chunk_', ''));
      const evidence = enrichment.evidence[index - 1];
      return evidence ? [{ id, index, ...(evidence.title ? { title: evidence.title } : {}),
        ...(evidence.sourceId ? { sourceId: evidence.sourceId } : {}) }] : [];
    });
    return [{ claimId: candidate.id, text: candidate.text, status, sources }];
  });
}

export const uncited = (citations: readonly Citation[]) => citations.filter(item => item.status === 'UNCITED');

/** Answer with inline markers; uncited claims removed when strip is set. Undefined when nothing would change. */
export function citeAnswer(answer: string, citations: readonly Citation[], evidence: Enrichment['evidence'], strip: boolean):
  { text: string; operations: Refinement['operations']; removed: number } | undefined {
  let text = answer.trim();
  let removed = 0;
  let marked = 0;
  for (const citation of citations) {
    const at = text.indexOf(citation.text);
    if (at < 0) continue;
    if (citation.status === 'UNCITED' && strip) {
      text = (text.slice(0, at) + text.slice(at + citation.text.length)).replace(/[ \t]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
      removed += 1;
      continue;
    }
    const indexes = [...new Set(citation.sources.map(source => source.index))].sort((a, b) => a - b);
    if (!indexes.length || citation.status === 'CONTRADICTED') continue;
    const end = at + citation.text.length;
    const markers = indexes.map(index => `[${index}]`).join('');
    // Put the marker before the sentence's closing punctuation.
    const punctuation = /[.!?]$/.test(citation.text) ? 1 : 0;
    text = text.slice(0, end - punctuation) + ' ' + markers + text.slice(end - punctuation);
    marked += 1;
  }
  if (!removed && !marked) return undefined;
  const used = [...new Set(citations.flatMap(citation => citation.status === 'UNCITED' ? [] : citation.sources.map(source => source.index)))].sort((a, b) => a - b);
  if (used.length) text += '\n\nSources:\n' + used.map(index => {
    const item = evidence[index - 1];
    return `[${index}] ` + (item?.title ?? item?.sourceId ?? 'Supplied source ' + index);
  }).join('\n');
  const operations: Refinement['operations'] = [];
  if (removed) operations.push({ type: 'REMOVE_UNCITED', detail: `Removed ${removed} statement${removed > 1 ? 's' : ''} that no supplied source backs.` });
  if (marked) operations.push({ type: 'CITE_SOURCES', detail: `Marked ${marked} statement${marked > 1 ? 's' : ''} with the source that backs ${marked > 1 ? 'them' : 'it'}.` });
  return { text, operations, removed };
}
