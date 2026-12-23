import { setTimeout as delay } from 'node:timers/promises';
import { openDatabase } from '../db/index.js';
import { loadWorkerConfig } from '../config/env.js';
import { buildKeenGraph } from '../pipeline.js';
import { createJudge } from '../layer-4-decision-judge/index.js';
import { workerCycle } from './worker.js';

const env = loadWorkerConfig();
const db = openDatabase(env.WORKER_DATABASE_URL, 'keen_worker');
const graph = buildKeenGraph({ db, judge: createJudge(undefined, env.GEMINI_DECISION_MODEL), modelVersion: env.GEMINI_DECISION_MODEL });
const controller = new AbortController();
process.once('SIGINT', () => controller.abort());
process.once('SIGTERM', () => controller.abort());
try {
  await db.checkConnection();
  console.log('KEEN analytics worker started');
  while (!controller.signal.aborted) {
    try { await workerCycle(db, graph); } catch { console.error('Worker could not read pending jobs'); }
    await delay(1000, undefined, { signal: controller.signal }).catch(() => {});
  }
} finally {
  await db.close();
}

