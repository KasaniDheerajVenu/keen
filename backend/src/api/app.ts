import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type ErrorRequestHandler } from 'express';
import helmet from 'helmet';
import { databaseError, type Database } from '../db/index.js';
import { buildKeenGraph } from '../pipeline.js';
import { createJudge, type Judge } from '../layer-4-decision-judge/index.js';
import { createIntentExtractor, type IntentExtractor } from '../layer-3-context-enrichment/semantic.js';
import type { ModelQuota } from '../layer-4-decision-judge/governor.js';
import { createAuth } from './auth.js';
import { ApiError, errorPayload } from './errors.js';
import { auditRoutes } from './audit.js';
import { contextFor, departmentAssignments } from './authorization.js';
import { getDepartments, managementRoutes } from './management.js';
import { ticketRoutes } from './tickets.js';
import { evaluationRoutes } from './evaluations.js';
import { analyticsRoutes } from './analytics.js';
import { observatoryRoutes } from './observatory.js';
import { apiRevision, openApi } from './openapi.js';
import type { ContextCache, ContextLimits } from '../layer-0-ingress/context.js';

export interface AppConfig {
  origin: string; signingKey: string; secureCookies: boolean; modelVersion: string;
  liveConcurrency: number; replayConcurrency: number;
  modelQuota?: ModelQuota;
  contextCache?: ContextCache;
  contextLimits?: ContextLimits;
  /** Run Flash-Lite intent extraction before the judge. Off by default to keep one model round-trip. */
  semanticExtraction?: boolean;
}
export function createApp(db: Database, config: AppConfig, judge?: Judge,
  extractIntent: IntentExtractor | undefined = judge ? undefined : createIntentExtractor(undefined, fetch, config.modelQuota)) {
  const app = express();
  const origin = new URL(config.origin).origin;
  const auth = createAuth(db, config.signingKey, config.secureCookies);
  const graph = buildKeenGraph({ db, judge: judge ?? createJudge(undefined, config.modelVersion, fetch, config.modelQuota),
    modelVersion: config.modelVersion, contextCache: config.contextCache, contextLimits: config.contextLimits, extractIntent,
    singlePass: Boolean(extractIntent) && config.semanticExtraction !== true });
  app.disable('x-powered-by');
  app.use(helmet({ strictTransportSecurity: config.secureCookies ? undefined : false,
    contentSecurityPolicy: { directives: { upgradeInsecureRequests: config.secureCookies ? [] : null,
      styleSrc: ["'self'", "'unsafe-inline'"], scriptSrc: ["'self'"] } } }));
  app.get('/health/live', (_req, res) => res.set('Cache-Control', 'no-store').json({ status: 'ok', apiRevision }));
  app.get('/health/ready', async (_req, res) => {
    try {
      await db.checkConnection();
      res.set('Cache-Control', 'no-store').json({ status: 'ready', apiRevision });
    } catch {
      res.status(503).json({ status: 'unavailable' });
    }
  });
  const api = express.Router();
  api.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    res.locals.requestId = randomUUID();
    res.set('X-Request-Id', res.locals.requestId);
    const providedOrigin = req.get('origin');
    if (providedOrigin && providedOrigin !== origin) return next(new ApiError(403, 'ORIGIN_DENIED', 'Origin is not permitted'));
    if (providedOrigin) {
      res.set({ 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Credentials': 'true',
        'Access-Control-Expose-Headers': 'X-Request-Id,Retry-After,Server-Timing' });
      res.vary('Origin');
    }
    if (req.method === 'OPTIONS') {
      return res.set({ 'Access-Control-Allow-Methods': 'GET,POST,PATCH,PUT,OPTIONS',
        'Access-Control-Allow-Headers': 'Authorization,Content-Type,X-Keen-Session,X-Keen-Requester-Proof' }).sendStatus(204);
    }
    return next();
  });
  api.use('/auth', (req, _res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.get('origin') !== origin) {
      return next(new ApiError(403, 'ORIGIN_REQUIRED', 'A trusted origin is required'));
    }
    return next();
  });
  api.use('/evaluate', (_req, res, next) => { res.locals.evaluationStarted = performance.now(); next(); });
  api.use(express.json({ limit: '512kb', strict: true }));
  api.get('/openapi.json', (_req, res) => res.json(openApi));
  api.post('/auth/login', async (req, res) => res.json(await auth.login(req, res)));
  api.post('/auth/refresh', async (req, res) => res.json(await auth.refresh(req, res)));
  api.post('/auth/logout', auth.middleware, async (req, res) => { await auth.logout(req, res); res.sendStatus(204); });
  api.post('/auth/activate', async (req, res) => { await auth.activate(req); res.sendStatus(204); });
  api.post('/auth/switch-tenant', auth.middleware, async (req, res) => res.json(await auth.switchTenant(req, res)));
  api.get('/auth/me', auth.middleware, async (req, res) => {
    const actor = await auth.current(req);
    const data = await db.transaction(contextFor(actor), async tx => {
      const memberships = await auth.choices(tx, actor.adminId);
      if (!actor.membershipId) return { memberships, departments: [] };
      const grants = await departmentAssignments(tx, actor);
      const departments = (await getDepartments(tx)).flatMap(department => {
        const grant = grants.find(g => g.department_id === department.id);
        if (actor.role === 'TENANT_ADMIN') {
          return [{ id: department.id, name: department.name, code: department.code, access: 'VIEW' }];
        }
        return grant ? [{ id: department.id, name: department.name, code: department.code, access: grant.access_level }] : [];
      });
      return { memberships, departments };
    });
    const { sessionId, ...identity } = actor;
    res.json({ ...identity, ...data });
  });
  api.use(auditRoutes(db, auth.current));
  api.use(managementRoutes(db, auth.current, auth.middleware), ticketRoutes(db, auth.current),
    evaluationRoutes(db, graph, auth.current, config), analyticsRoutes(db, auth.current),
    observatoryRoutes(db, auth.current));
  api.use((_req, _res, next) => next(new ApiError(404, 'NOT_FOUND', 'Resource not found')));
  app.use('/api/v1', api);

  const frontend = resolve(dirname(fileURLToPath(import.meta.url)), '../../../frontend/dist');
  if (existsSync(resolve(frontend, 'index.html'))) {
    app.use(express.static(frontend, { index: false }));
    app.get(/^(?!\/api(?:\/|$)|\/health(?:\/|$)).*$/, (_req, res) => res.sendFile(resolve(frontend, 'index.html')));
  }
  const errors: ErrorRequestHandler = (error: unknown, _req, res, _next) => {
    const type = error && typeof error === 'object' && 'type' in error ? error.type : undefined;
    const pgCode = databaseError(error);
    const failure = error instanceof ApiError ? error
      : type === 'entity.too.large' ? new ApiError(413, 'PAYLOAD_TOO_LARGE', 'Request exceeds the payload limit')
      : type === 'entity.parse.failed' ? new ApiError(400, 'INVALID_JSON', 'Malformed JSON body')
      : pgCode === '23505' ? new ApiError(409, 'CONFLICT', 'The resource already exists')
      : pgCode === '23503' || pgCode === '23514' || pgCode === '22P02' ? new ApiError(400, 'INVALID_VALUE', 'The requested values conflict with resource constraints')
      : pgCode ? new ApiError(503, 'SERVICE_UNAVAILABLE', 'KEEN could not complete the operation. Try again shortly.')
        : new ApiError(500, 'INTERNAL_ERROR', 'KEEN could not complete the operation. Share the request reference with support.');
    if (failure.status >= 500) console.error('KEEN operation failed', { requestId: res.locals.requestId, code: pgCode ?? failure.code });
    if (failure.status === 429) res.set('Retry-After', '2');
    res.status(failure.status).json(errorPayload(res, failure));
  };
  app.use(errors);
  return app;
}

