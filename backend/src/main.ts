import { pathToFileURL } from 'node:url';
import { once } from 'node:events';
import { openDatabase } from './db/index.js';
import { createApp } from './api/app.js';
import { loadApiConfig } from './config/env.js';
import { openContextCache } from './layer-0-ingress/redis-context.js';
import { warmNlp } from './shared/nlp.js';
export { buildKeenGraph } from './pipeline.js';

export async function start() {
  const env = loadApiConfig();
  const secureCookies = env.NODE_ENV === 'production';
  const db = openDatabase(env.DATABASE_URL, 'keen_app');
  const contextLimits = { turns: env.CONTEXT_CACHE_TURNS,
    bytes: env.CONTEXT_CACHE_MAX_BYTES, ttlSeconds: env.CONTEXT_CACHE_TTL_SECONDS,
    modelBytes: env.CONTEXT_MODEL_MAX_BYTES };
  const contextCache = env.REDIS_URL ? openContextCache(env.REDIS_URL, contextLimits, env.CONTEXT_REDIS_TIMEOUT_MS) : undefined;
  try {
    await db.checkConnection();
    const app = createApp(db, { origin: env.APP_ORIGIN, signingKey: env.SESSION_SIGNING_KEY, secureCookies,
      modelVersion: env.GEMINI_DECISION_MODEL, liveConcurrency: env.LIVE_CONCURRENCY, replayConcurrency: env.REPLAY_CONCURRENCY,
      contextCache, contextLimits, semanticExtraction: env.KEEN_SEMANTIC_EXTRACTION === 'on',
      modelQuota: { requestsPerMinute: env.MODEL_REQUESTS_PER_MINUTE, inputTokensPerMinute: env.MODEL_INPUT_TOKENS_PER_MINUTE,
        liveConcurrency: env.MODEL_LIVE_CONCURRENCY, backgroundConcurrency: env.MODEL_BACKGROUND_CONCURRENCY } });
    warmNlp();
    const server = app.listen(env.PORT);
    await once(server, 'listening');
    console.log(`KEEN is listening on port ${env.PORT}`);
    let stopping = false;
    const stop = () => {
      if (stopping) return;
      stopping = true;
      const timeout = setTimeout(() => server.closeAllConnections(), 15000);
      timeout.unref();
      server.close(() => { clearTimeout(timeout); contextCache?.close(); void db.close(); });
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  } catch (error) {
    contextCache?.close();
    await db.close();
    throw error;
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await start();
