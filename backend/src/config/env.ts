import { z } from 'zod';
import { loadDotEnv } from '../shared/env.js';
import { requireDatabaseUrl } from '../db/config.js';
import { defaultDecisionModel } from '../shared/model.js';
import { defaultModelQuota } from '../layer-4-decision-judge/governor.js';

const origin = z.url().refine(value => {
  const parsed = new URL(value);
  return ['http:', 'https:'].includes(parsed.protocol) && parsed.origin === value;
}, 'Expected an HTTP(S) origin without a path');
const common = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  APP_ORIGIN: origin,
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  SESSION_SIGNING_KEY: z.string().min(32),
  GEMINI_API_KEY: z.preprocess(value => value === '' ? undefined : value, z.string().min(1).optional()),
  GEMINI_DECISION_MODEL: z.string().min(1).max(80).default(defaultDecisionModel),
  MODEL_REQUESTS_PER_MINUTE: z.coerce.number().int().min(1).max(10_000).default(defaultModelQuota.requestsPerMinute),
  MODEL_INPUT_TOKENS_PER_MINUTE: z.coerce.number().int().min(1).max(100_000_000).default(defaultModelQuota.inputTokensPerMinute),
  MODEL_LIVE_CONCURRENCY: z.coerce.number().int().min(1).max(128).default(defaultModelQuota.liveConcurrency),
  MODEL_BACKGROUND_CONCURRENCY: z.coerce.number().int().min(0).max(32).default(defaultModelQuota.backgroundConcurrency),
  LIVE_CONCURRENCY: z.coerce.number().int().min(1).max(128).default(24),
  REPLAY_CONCURRENCY: z.coerce.number().int().min(1).max(8).default(2),
  REDIS_URL: z.preprocess(value => value === '' ? undefined : value, z.url().refine(value =>
    ['redis:', 'rediss:'].includes(new URL(value).protocol)).optional()),
  CONTEXT_CACHE_TURNS: z.coerce.number().int().min(1).max(10).default(5),
  CONTEXT_CACHE_TTL_SECONDS: z.coerce.number().int().min(30).max(3600).default(3600),
  CONTEXT_CACHE_MAX_BYTES: z.coerce.number().int().min(1024).max(32768).default(32768),
  CONTEXT_MODEL_MAX_BYTES: z.coerce.number().int().min(1024).max(12000).default(7200),
  CONTEXT_REDIS_TIMEOUT_MS: z.coerce.number().int().min(5).max(100).default(25),
  KEEN_SEMANTIC_EXTRACTION: z.enum(['on', 'off']).default('off'),
});

function read<T extends z.ZodType>(schema: T, env: NodeJS.ProcessEnv = process.env): z.infer<T> {
  loadDotEnv();
  const result = schema.safeParse(env);
  if (!result.success) {
    const fields = result.error.issues.map(issue => issue.path.join('.') || 'environment').join(', ');
    throw new Error(`Invalid backend environment configuration: ${fields}`);
  }
  return result.data;
}

export function loadApiConfig(env: NodeJS.ProcessEnv = process.env) {
  const value = read(common.extend({ DATABASE_URL: z.string().min(1) }), env);
  const databaseUrl = requireDatabaseUrl('DATABASE_URL', { DATABASE_URL: value.DATABASE_URL });
  if (value.NODE_ENV === 'production' && new URL(value.APP_ORIGIN).protocol !== 'https:') {
    throw new Error('Invalid backend environment configuration: production APP_ORIGIN must use HTTPS');
  }
  if (value.NODE_ENV === 'production' && value.REDIS_URL && new URL(value.REDIS_URL).protocol !== 'rediss:') {
    throw new Error('Production conversation cache requires a rediss:// connection');
  }
  return { ...value, DATABASE_URL: databaseUrl };
}

export function loadWorkerConfig(env: NodeJS.ProcessEnv = process.env) {
  const value = read(z.object({
    NODE_ENV: common.shape.NODE_ENV,
    GEMINI_DECISION_MODEL: common.shape.GEMINI_DECISION_MODEL,
    WORKER_DATABASE_URL: z.string().min(1),
  }), env);
  return { ...value, WORKER_DATABASE_URL: requireDatabaseUrl('WORKER_DATABASE_URL', { WORKER_DATABASE_URL: value.WORKER_DATABASE_URL }) };
}
