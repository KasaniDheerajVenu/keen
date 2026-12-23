import type {
  NormalizedTextView,
  PhoneticSafetyTarget,
  SafetyMatchSignal,
} from '../types/index.js';

const VOWELS = new Set(['A', 'E', 'I', 'O', 'U', 'Y']);

function isVowel(ch: string | undefined): boolean {
  return ch !== undefined && VOWELS.has(ch);
}

/**
 * Lightweight Double Metaphone phonetic encoder for English evasion folding
 * (e.g., "sueiside" / "suicide" -> "SST", "suysidal" / "suicidal" -> "SSTL").
 */
export function doubleMetaphone(rawWord: string): readonly [string, string] {
  const word = rawWord.toUpperCase().replace(/[^A-Z]/g, '');
  if (word.length === 0) {
    return ['', ''];
  }

  let primary = '';
  let secondary = '';
  let i = 0;

  const add = (p: string, s = p) => {
    primary += p;
    secondary += s;
  };

  if (/^(?:GN|KN|PN|WR|PS)/.test(word)) {
    i += 1;
  }

  while (i < word.length && primary.length < 8) {
    const ch = word[i]!;
    const next = word[i + 1];
    const prev = i > 0 ? word[i - 1] : undefined;

    if (isVowel(ch)) {
      if (i === 0) {
        add('A');
      }
      i += 1;
      continue;
    }

    switch (ch) {
      case 'B':
        add('P');
        i += next === 'B' ? 2 : 1;
        break;
      case 'C':
        if (next === 'H') {
          add('X', 'K');
          i += 2;
        } else if (next === 'I' || next === 'E' || next === 'Y') {
          add('S');
          i += 1;
        } else {
          add('K');
          i += next === 'C' || next === 'K' ? 2 : 1;
        }
        break;
      case 'D':
        if (next === 'G' && (word[i + 2] === 'E' || word[i + 2] === 'I' || word[i + 2] === 'Y')) {
          add('J');
          i += 2;
        } else {
          add('T');
          i += next === 'D' ? 2 : 1;
        }
        break;
      case 'F':
        add('F');
        i += next === 'F' ? 2 : 1;
        break;
      case 'G':
        if (next === 'H') {
          if (i > 0 && !isVowel(prev)) {
            i += 2;
          } else {
            add('K');
            i += 2;
          }
        } else if (next === 'E' || next === 'I' || next === 'Y') {
          add('J', 'K');
          i += 1;
        } else {
          add('K');
          i += next === 'G' ? 2 : 1;
        }
        break;
      case 'H':
        if (isVowel(next) && !isVowel(prev)) {
          add('H');
        }
        i += 1;
        break;
      case 'J':
        add('J', 'H');
        i += next === 'J' ? 2 : 1;
        break;
      case 'K':
        add('K');
        i += next === 'K' ? 2 : 1;
        break;
      case 'L':
        add('L');
        i += next === 'L' ? 2 : 1;
        break;
      case 'M':
        add('M');
        i += next === 'M' ? 2 : 1;
        break;
      case 'N':
        add('N');
        i += next === 'N' ? 2 : 1;
        break;
      case 'P':
        if (next === 'H') {
          add('F');
          i += 2;
        } else {
          add('P');
          i += next === 'P' ? 2 : 1;
        }
        break;
      case 'Q':
        add('K');
        i += 1;
        break;
      case 'R':
        add('R');
        i += next === 'R' ? 2 : 1;
        break;
      case 'S':
        if (next === 'H') {
          add('X');
          i += 2;
        } else if (next === 'C' && (word[i + 2] === 'I' || word[i + 2] === 'E')) {
          add('S');
          i += 2;
        } else {
          add('S');
          i += next === 'S' ? 2 : 1;
        }
        break;
      case 'T':
        if (next === 'H') {
          add('0', 'T');
          i += 2;
        } else if (next === 'I' && (word[i + 2] === 'O' || word[i + 2] === 'A')) {
          add('X');
          i += 2;
        } else {
          add('T');
          i += next === 'T' ? 2 : 1;
        }
        break;
      case 'V':
        add('F');
        i += next === 'V' ? 2 : 1;
        break;
      case 'W':
      case 'Y':
        if (isVowel(next)) {
          add(ch);
        }
        i += 1;
        break;
      case 'X':
        add('KS');
        i += 1;
        break;
      case 'Z':
        add('S');
        i += next === 'Z' ? 2 : 1;
        break;
      default:
        i += 1;
        break;
    }
  }

  return [primary, secondary];
}

/**
 * Scans normalized and hyphen-joined tokens against distinctive multi-syllable
 * phonetic safety targets (catching "sue-i-side", "suysidal", "sooicide").
 */
export function scanPhoneticSafetyTargets(
  view: NormalizedTextView,
  targets: readonly PhoneticSafetyTarget[],
): SafetyMatchSignal[] {
  const joinedTokens = view.hyphenJoined
    .split(/[^a-z0-9']+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 6);

  const uniqueCandidateTokens = Array.from(
    new Set([...view.tokens.filter((t) => t.length >= 6), ...joinedTokens]),
  );

  if (uniqueCandidateTokens.length === 0) {
    return [];
  }

  const signals: SafetyMatchSignal[] = [];
  const codes = new Map<string, readonly [string, string]>();

  for (const target of targets) {
    const [targetP, targetS] = doubleMetaphone(target.term);
    for (const token of uniqueCandidateTokens) {
      if (token === target.term) {
        continue;
      }
      if (Math.abs(token.length - target.term.length) > 3) {
        continue;
      }
      let code = codes.get(token);
      if (!code) {
        code = doubleMetaphone(token);
        codes.set(token, code);
      }
      const [candP, candS] = code;
      if (candP === targetP || candP === targetS || candS === targetP || candS === targetS) {
        const idx = view.hyphenJoined.indexOf(token);
        const startIndex = idx >= 0 ? idx : 0;
        const endIndex = idx >= 0 ? idx + token.length : view.normalized.length;
        signals.push({
          ruleId: target.ruleId,
          category: target.category,
          algorithm: 'double_metaphone',
          severity: target.severity,
          matchedText: token,
          canonicalTerm: target.term,
          startIndex,
          endIndex,
          imminentActionable: target.imminentActionable,
          canSuppressByContext: target.canSuppressByContext,
        });
        break;
      }
    }
  }

  return signals;
}
