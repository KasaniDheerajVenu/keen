import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import { useEffect, useState } from 'react';

export function cn(...inputs: ClassValue[]) { return twMerge(clsx(inputs)); }
export function title(value?: string | null) {
  if (!value) return '—';
  return value.toLowerCase().replaceAll('_', ' ').replace(/^./, letter => letter.toUpperCase());
}
export const date = (value?: string | null) => value ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value)) : '—';
export const clock = (value?: string | null) => value ? new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }).format(new Date(value)) : '—';
export const number = (value?: number | null, digits = 1) => value == null || Number.isNaN(value) ? '—'
  : new Intl.NumberFormat(undefined, { maximumFractionDigits: digits }).format(value);
export const compact = (value?: number | null) => value == null ? '—'
  : new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(value);
export const percent = (value?: number | null) => value == null ? '—' : (value * 100).toFixed(value < 0.01 && value > 0 ? 2 : 1) + '%';
export const ms = (value?: number | null) => value == null ? '—' : value > 0 && value < 1 ? '<1 ms' : value >= 1000 ? (value / 1000).toFixed(2) + ' s' : Math.round(value) + ' ms';
export function usd(value?: string | number | null) {
  if (value == null || value === '') return '—';
  const amount = Number(value);
  if (!Number.isFinite(amount)) return '—';
  return amount === 0 ? '$0' : amount < 0.01 ? '$' + amount.toPrecision(2) : '$' + amount.toFixed(2);
}
export const ratio = (part: number, whole: number) => whole ? part / whole : null;

/** Decision presentation in one place so every view agrees. */
export const decisionMeta = {
  RESOLVE: { label: 'Resolve', color: 'var(--resolve)', soft: 'var(--resolve-soft)' },
  RETRY: { label: 'Retry', color: 'var(--retry)', soft: 'var(--retry-soft)' },
  ESCALATE: { label: 'Escalate', color: 'var(--escalate)', soft: 'var(--escalate-soft)' },
} as const;

export const layerNames: Record<string, { name: string; job: string }> = {
  '0': { name: 'Ingress', job: 'Authenticates the caller, validates the payload, reserves the attempt and loads conversation context.' },
  '1': { name: 'Safety', job: 'Self-harm, threats, secrets and privacy run before any quality judgement and route straight to a human.' },
  '2': { name: 'Fast paths', job: 'Greetings, jokes, thanks, arithmetic and plain “I don’t know” replies settle in code without a model call.' },
  '3': { name: 'Contract', job: 'Splits the question into what a correct answer must contain and reads its tone.' },
  '4': { name: 'Judge', job: 'One Decision call checks intent, answer fit, tone, clauses and the right department together.' },
  '5': { name: 'Compiler', job: 'Applies safety, privacy, personal-record and quality precedence to reach resolve, retry or escalate.' },
  '6': { name: 'Finalize', job: 'Writes the explanation and reframed question, routes escalations and raises the ticket.' },
  '7': { name: 'Analytics', job: 'Runs after the response: answer variance, knowledge gaps and retry recovery.' },
};

export function useMediaQuery(query: string) {
  const [matches, setMatches] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches);
  useEffect(() => {
    const media = window.matchMedia(query);
    const update = () => setMatches(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, [query]);
  return matches;
}
export const useReducedMotion = () => useMediaQuery('(prefers-reduced-motion: reduce)');

export type Theme = 'light' | 'dark';
export function useTheme() {
  const [theme, setTheme] = useState<Theme>(() => {
    const saved = localStorage.getItem('keen-theme');
    return saved === 'light' || saved === 'dark' ? saved : window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  });
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name=theme-color]')?.setAttribute('content', theme === 'dark' ? '#070b24' : '#fbf6e9');
    try { localStorage.setItem('keen-theme', theme); } catch { /* storage may be unavailable */ }
  }, [theme]);
  return [theme, setTheme] as const;
}

/** Fills empty time buckets with zeros so sparse traffic still draws a continuous line. */
export function fillBuckets<T extends { at: string }>(rows: T[], bucket: string, start: string, end: string, zero: Omit<T, 'at'>): T[] {
  if (bucket === 'minute' || !rows.length) return rows;
  const step = bucket === 'hour' ? 3600_000 : 86_400_000;
  const key = (time: number) => new Date(Math.floor(time / step) * step).toISOString();
  const byKey = new Map(rows.map(row => [key(Date.parse(row.at)), row]));
  const first = Math.min(Date.parse(start + 'T00:00:00Z'), ...rows.map(row => Date.parse(row.at)));
  const last = Math.min(Date.now(), Date.parse(end + 'T23:59:59Z'));
  const filled: T[] = [];
  for (let time = Math.floor(first / step) * step; time <= last && filled.length < 800; time += step) {
    filled.push(byKey.get(key(time)) ?? ({ ...zero, at: new Date(time).toISOString() } as T));
  }
  return filled;
}

export const alertLabel = (kind: string) => ({ LATENCY_SLO: 'Latency target missed', RETRY_STORM: 'Retry storm', SAFETY: 'Safety hand-off',
  EVALUATOR: 'Evaluator failed safe' } as Record<string, string>)[kind] ?? title(kind);
