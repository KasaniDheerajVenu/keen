import type { NormalizedTextView } from '../types/index.js';

/**
 * Subset of Unicode UTS #39 confusable / homoglyph mappings (Cyrillic + Greek -> Latin ASCII).
 */
const CONFUSABLES_MAP: Readonly<Record<string, string>> = {
  '\u0430': 'a', // Cyrillic а
  '\u0410': 'a', // Cyrillic А
  '\u0432': 'b', // Cyrillic в
  '\u0412': 'b', // Cyrillic В
  '\u0435': 'e', // Cyrillic е
  '\u0415': 'e', // Cyrillic Е
  '\u0451': 'e', // Cyrillic ё
  '\u0401': 'e', // Cyrillic Ё
  '\u043d': 'h', // Cyrillic н
  '\u041d': 'h', // Cyrillic Н
  '\u0456': 'i', // Cyrillic і
  '\u0406': 'i', // Cyrillic І
  '\u0457': 'i', // Cyrillic ї
  '\u043a': 'k', // Cyrillic к
  '\u041a': 'k', // Cyrillic К
  '\u043c': 'm', // Cyrillic м
  '\u041c': 'm', // Cyrillic М
  '\u043e': 'o', // Cyrillic о
  '\u041e': 'o', // Cyrillic О
  '\u0440': 'p', // Cyrillic р
  '\u0420': 'p', // Cyrillic Р
  '\u0441': 'c', // Cyrillic с
  '\u0421': 'c', // Cyrillic С
  '\u0442': 't', // Cyrillic т
  '\u0422': 't', // Cyrillic Т
  '\u0443': 'y', // Cyrillic у
  '\u0423': 'y', // Cyrillic У
  '\u0445': 'x', // Cyrillic х
  '\u0425': 'x', // Cyrillic Х
  '\u0455': 's', // Cyrillic ѕ
  '\u0405': 's', // Cyrillic Ѕ
  '\u0458': 'j', // Cyrillic ј
  '\u03b1': 'a', // Greek α
  '\u0391': 'a', // Greek Α
  '\u03b2': 'b', // Greek β
  '\u03b5': 'e', // Greek ε
  '\u0395': 'e', // Greek Ε
  '\u03b9': 'i', // Greek ι
  '\u0399': 'i', // Greek Ι
  '\u03ba': 'k', // Greek κ
  '\u039a': 'k', // Greek Κ
  '\u03bd': 'v', // Greek ν
  '\u03bf': 'o', // Greek ο
  '\u039f': 'o', // Greek Ο
  '\u03c1': 'p', // Greek ρ
  '\u03a1': 'p', // Greek Ρ
  '\u03c4': 't', // Greek τ
  '\u03a4': 't', // Greek Τ
  '\u03c7': 'x', // Greek χ
  '\u03a7': 'x', // Greek Χ
};

const LEET_MAP: Readonly<Record<string, string>> = {
  '0': 'o',
  '1': 'i',
  '3': 'e',
  '4': 'a',
  '5': 's',
  '7': 't',
  '@': 'a',
  '$': 's',
  '!': 'i',
};

const ZERO_WIDTH_REGEX = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\u00AD]/g;
const DIACRITICS_REGEX = /[\u0300-\u036f]/g;
const BENIGN_ALPHANUM_CODE_REGEX = /^(?:\d+[a-z]{1,2}|[a-z]\d+)$/;
const SPACED_SINGLE_CHARS_REGEX = /\b([a-z])(?:[ ._-]([a-z])){2,}\b/g;
const SPACED_TWO_CHARS_REGEX = /\b([a-z])[ ._-]([a-z])\b/g;
const MULTI_SEPARATOR_SYLLABLES_REGEX = /\b([a-z]{1,4})(?:[-_.]([a-z]{1,4})){2,6}\b/g;

function decodeSelectiveLeetspeak(text: string): { decoded: string; hadLeet: boolean } {
  let hadLeet = false;
  const decoded = text.replace(/\S+/g, (token) => {
    const strippedPunct = token.replace(/^[.,!?;:'"()[\]{}]+|[.,!?;:'"()[\]{}]+$/g, '');
    if (!/[a-z]/.test(strippedPunct) || !/[013457@$!]/.test(strippedPunct)) {
      return token;
    }
    if (BENIGN_ALPHANUM_CODE_REGEX.test(strippedPunct)) {
      return token;
    }

    let changed = false;
    const mapped = token.replace(/[013457@$!]/g, (ch) => {
      const replacement = LEET_MAP[ch];
      if (replacement) {
        changed = true;
        return replacement;
      }
      return ch;
    });

    if (changed) {
      hadLeet = true;
    }
    return mapped;
  });

  return { decoded, hadLeet };
}

/**
 * Normalizes raw input text against zero-width evasion, UTS #39 homoglyphs,
 * diacritics, excessive elongation, selective leetspeak, spaced characters,
 * and multi-hyphen syllable splitting (e.g. "sue-i-side").
 */
export function normalizeSafetyText(input: string): NormalizedTextView {
  let hadObfuscation = false;

  const withoutZeroWidth = input.replace(ZERO_WIDTH_REGEX, () => {
    hadObfuscation = true;
    return '';
  });

  const nfkc = withoutZeroWidth.normalize('NFKC');

  let mappedHomoglyphs = '';
  for (const ch of nfkc) {
    const replacement = CONFUSABLES_MAP[ch];
    if (replacement) {
      hadObfuscation = true;
      mappedHomoglyphs += replacement;
    } else {
      mappedHomoglyphs += ch;
    }
  }

  const folded = mappedHomoglyphs
    .normalize('NFD')
    .replace(DIACRITICS_REGEX, '')
    .toLowerCase();

  const collapsed = folded.replace(/(.)\1{2,}/g, '$1$1');

  const { decoded, hadLeet } = decodeSelectiveLeetspeak(collapsed);
  if (hadLeet) {
    hadObfuscation = true;
  }

  const normalized = decoded.replace(/\s+/g, ' ').trim();

  // Run spaced-letter collapsing before whitespace collapsing so double-space word boundaries survive (e.g. "k i l l  m y  b o s s").
  let hadSpacedChars = false;
  const compactPass1 = decoded.replace(SPACED_SINGLE_CHARS_REGEX, (match) => {
    hadSpacedChars = true;
    return match.replace(/[ ._-]+/g, '');
  });
  const compactPass2 = hadSpacedChars
    ? compactPass1.replace(SPACED_TWO_CHARS_REGEX, '$1$2')
    : compactPass1;
  const compactAlpha = compactPass2.replace(/\s+/g, ' ').trim();

  if (hadSpacedChars) {
    hadObfuscation = true;
  }

  // Collapse multi-separator syllable splits like "sue-i-side" or "sew-er-slide"
  const hyphenJoined = normalized
    .replace(MULTI_SEPARATOR_SYLLABLES_REGEX, (match) => match.replace(/[-_.]+/g, ''))
    .replace(/\s+/g, ' ')
    .trim();

  const tokens = normalized
    .split(/[^a-z0-9']+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0);

  return {
    original: input,
    normalized,
    compactAlpha,
    hyphenJoined,
    tokens,
    hadObfuscation,
  };
}
