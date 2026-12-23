import type {
  FuzzySafetyTarget,
  NormalizedTextView,
  SafetyMatchSignal,
} from '../types/index.js';

/**
 * Computes Optimal String Alignment (Damerau-Levenshtein) edit distance
 * supporting insertions, deletions, substitutions, and adjacent transpositions,
 * with early cutoff when every cell in a row exceeds `maxDistance`.
 */
export function damerauLevenshtein(a: string, b: string, maxDistance: number): number {
  const m = a.length;
  const n = b.length;

  if (Math.abs(m - n) > maxDistance) {
    return maxDistance + 1;
  }
  if (a === b) {
    return 0;
  }

  const outside = maxDistance + 1;
  let twoBack = new Uint16Array(n + 1);
  let previous = Uint16Array.from({ length: n + 1 }, (_, index) => Math.min(index, outside));
  let current = new Uint16Array(n + 1);
  twoBack.fill(outside);
  for (let i = 1; i <= m; i++) {
    current.fill(outside);
    current[0] = Math.min(i, outside);
    let rowMin = current[0];
    for (let j = Math.max(1, i - maxDistance); j <= Math.min(n, i + maxDistance); j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let val = Math.min(previous[j]! + 1, current[j - 1]! + 1, previous[j - 1]! + cost);

      if (
        i > 1 &&
        j > 1 &&
        a[i - 1] === b[j - 2] &&
        a[i - 2] === b[j - 1]
      ) {
        val = Math.min(val, twoBack[j - 2]! + 1);
      }

      current[j] = val;
      if (val < rowMin) {
        rowMin = val;
      }
    }

    if (rowMin > maxDistance) {
      return outside;
    }
    [twoBack, previous, current] = [previous, current, twoBack];
  }

  return previous[n]!;
}

/**
 * Scans normalized tokens and n-grams against high-severity fuzzy safety targets
 * to catch typo and transposition evasions (e.g. "suicdal", "kil myslf").
 */
export function scanFuzzySafetyTargets(
  view: NormalizedTextView,
  targets: readonly FuzzySafetyTarget[],
): SafetyMatchSignal[] {
  if (view.tokens.length === 0) {
    return [];
  }

  const signals: SafetyMatchSignal[] = [];
  const windows = new Map<number, readonly string[]>();

  for (const target of targets) {
    const wordCount = target.term.split(' ').length;
    let candidates = windows.get(wordCount);
    if (!candidates) {
      candidates = wordCount === 1 ? view.tokens :
        Array.from({ length: Math.max(0, view.tokens.length - wordCount + 1) },
          (_, index) => view.tokens.slice(index, index + wordCount).join(' '));
      windows.set(wordCount, candidates);
    }
    for (const candidate of candidates) {
      if (candidate.length < 5 || Math.abs(candidate.length - target.term.length) > target.maxDistance) {
        continue;
      }

      const distance = damerauLevenshtein(candidate, target.term, target.maxDistance);
      if (distance > 0 && distance <= target.maxDistance) {
        const idx = view.normalized.indexOf(candidate);
        const startIndex = idx >= 0 ? idx : 0;
        const endIndex = idx >= 0 ? idx + candidate.length : view.normalized.length;
        signals.push({
          ruleId: target.ruleId,
          category: target.category,
          algorithm: 'damerau_levenshtein',
          severity: target.severity ?? 'hard',
          matchedText: candidate,
          canonicalTerm: target.term,
          startIndex,
          endIndex,
          imminentActionable: target.imminentActionable,
          canSuppressByContext: target.canSuppressByContext,
          editDistance: distance,
        });
        break;
      }
    }
  }

  return signals;
}
