/**
 * Deterministic Aho-Corasick multi-pattern string automaton.
 * Compiles all safety lexicon phrases into a single finite-state machine
 * scanning text in O(n + m + z) time in a single pass.
 */
export class AhoCorasickAutomaton<TPayload> {
  private readonly next: Array<Map<string, number>> = [new Map()];
  private readonly fail: number[] = [0];
  private readonly outputs: Array<Array<{ length: number; payload: TPayload }>> = [[]];
  private built = false;

  addPattern(pattern: string, payload: TPayload): void {
    const clean = pattern.toLowerCase();
    if (clean.length === 0) {
      return;
    }

    let state = 0;
    for (const ch of clean) {
      const transitions = this.next[state]!;
      let nextState = transitions.get(ch);
      if (nextState === undefined) {
        nextState = this.next.length;
        transitions.set(ch, nextState);
        this.next.push(new Map());
        this.fail.push(0);
        this.outputs.push([]);
      }
      state = nextState;
    }

    this.outputs[state]!.push({ length: clean.length, payload });
    this.built = false;
  }

  build(): void {
    const queue: number[] = [];
    const rootTransitions = this.next[0]!;

    for (const child of rootTransitions.values()) {
      this.fail[child] = 0;
      queue.push(child);
    }

    let head = 0;
    while (head < queue.length) {
      const current = queue[head++]!;
      const transitions = this.next[current]!;

      for (const [ch, target] of transitions.entries()) {
        queue.push(target);

        let fallback = this.fail[current] ?? 0;
        while (fallback !== 0 && !this.next[fallback]!.has(ch)) {
          fallback = this.fail[fallback] ?? 0;
        }

        const failTarget = this.next[fallback]!.get(ch) ?? 0;
        this.fail[target] = failTarget;

        const inherited = this.outputs[failTarget]!;
        if (inherited.length > 0) {
          this.outputs[target]!.push(...inherited);
        }
      }
    }

    this.built = true;
  }

  search(
    text: string,
    requireWordBoundaries = true,
  ): Array<{ start: number; end: number; matchedText: string; payload: TPayload }> {
    if (!this.built) {
      this.build();
    }

    const matches: Array<{ start: number; end: number; matchedText: string; payload: TPayload }> = [];
    let state = 0;

    for (let i = 0; i < text.length; i++) {
      const ch = text[i]!;
      while (state !== 0 && !this.next[state]!.has(ch)) {
        state = this.fail[state] ?? 0;
      }
      state = this.next[state]!.get(ch) ?? 0;

      const stateOutputs = this.outputs[state]!;
      if (stateOutputs.length === 0) {
        continue;
      }

      for (const out of stateOutputs) {
        const end = i + 1;
        const start = end - out.length;
        if (requireWordBoundaries && !hasWordBoundaries(text, start, end)) {
          continue;
        }
        matches.push({
          start,
          end,
          matchedText: text.slice(start, end),
          payload: out.payload,
        });
      }
    }

    return matches;
  }
}

function isAlphaNum(ch: string | undefined): boolean {
  if (!ch) {
    return false;
  }
  const code = ch.charCodeAt(0);
  return (
    (code >= 48 && code <= 57) ||
    (code >= 97 && code <= 122) ||
    (code >= 65 && code <= 90)
  );
}

function hasWordBoundaries(text: string, start: number, end: number): boolean {
  const prev = start > 0 ? text[start - 1] : undefined;
  const next = end < text.length ? text[end] : undefined;
  return !isAlphaNum(prev) && !isAlphaNum(next);
}
