import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { Algorithm, hash, verify } from '@node-rs/argon2';
import { SignJWT, jwtVerify } from 'jose';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import type { Request, RequestHandler, Response } from 'express';
import { z } from 'zod';
import { type Database, type Transaction, one, rows } from '../db/index.js';
import { adminMemberships, adminSessions, adminUsers, assistantCredentials, assistants, securityAuditEvents, tenants } from '../db/schema.js';
import { email, id, password, type AdminActor, type AssistantScope, type ServiceActor, type TenantRole } from '../types/enterprise.js';
import { contextFor, type TenantAdmin } from './authorization.js';
import { ApiError, forbidden, invalid, parse, unauthorized } from './errors.js';

export { requireTenantAdmin } from './authorization.js';

const issuer = 'keen';
const audience = 'keen-administrators';
const tokenAge = 300;
const refreshAge = 7 * 24 * 3600;
const activationTokenPattern = /^[A-Za-z0-9_-]{43}$/;
const cookieName = (sessionId: string) => 'keen_refresh_' + sessionId;
const argon = { algorithm: Algorithm.Argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 };
export const digest = (value: string) => createHash('sha256').update(value).digest('hex');
export const secret = () => randomBytes(32).toString('base64url');
export const hashPassword = (value: string) => hash(value, argon);

type Membership = { tenant_id: string; membership_id: string; name: string; role: TenantRole };
type Session = { sid: string; raw: string; adminId: string; tenantId: string | null; cookieSeconds: number };

export async function audit(tx: Transaction, tenantId: string | null, actorId: string | null,
  action: string, resource: string, resourceId: string | null, outcome: 'SUCCESS' | 'DENIED' | 'FAILURE' = 'SUCCESS',
  metadata: Record<string, unknown> = {}) {
  await tx.insert(securityAuditEvents).values({
    tenantId, actorType: 'ADMIN', actorId, action, resourceType: resource, resourceId, outcome, metadata,
  });
}

export function createAuth(db: Database, signingKey: string, secure: boolean) {
  if (Buffer.byteLength(signingKey) < 32 || signingKey.startsWith('REPLACE_')) {
    throw new Error('SESSION_SIGNING_KEY must be a configured secret of at least 32 bytes');
  }
  const key = new TextEncoder().encode(signingKey);
  const cookieOptions = { httpOnly: true, secure, sameSite: 'strict' as const, path: '/api/v1/auth' };
  const dummyHash = hashPassword(secret());
  const actors = new WeakMap<Request, AdminActor>();

  async function limit(req: Request, action: 'LOGIN_ATTEMPT' | 'ACTIVATION_ATTEMPT', identity = '') {
    const ip = createHmac('sha256', key).update(req.ip || 'unknown').digest('hex');
    const subject = identity ? createHmac('sha256', key).update(identity).digest('hex') : ip;
    await db.transaction({}, async tx => {
      for (const tag of [...new Set([ip, subject])].sort()) {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${'auth:' + tag},0))`);
      }
      const count = await one<{ ip: number; subject: number }>(tx, sql`
        SELECT * FROM auth_attempt_counts(${action},${ip},${subject})`);
      if ((count?.ip ?? 0) >= 40 || (count?.subject ?? 0) >= (identity ? 10 : 40)) {
        throw new ApiError(429, 'RATE_LIMITED', 'Try again later');
      }
      await audit(tx, null, null, action, 'authentication', null, 'SUCCESS', { ip, subject });
    });
  }

  function choices(tx: Transaction, adminId: string) {
    // Membership discovery intentionally crosses tenant RLS for the authenticated account only.
    return rows<Membership>(tx, sql`SELECT * FROM membership_choices(${adminId})`);
  }

  async function activeSession(tx: Transaction, sessionId: string, adminId: string, tenantId: string | null) {
    const s = adminSessions;
    const u = adminUsers;
    const m = adminMemberships;
    const [session] = await tx.select({
      id: s.id, tenantId: s.tenantId, membershipId: s.membershipId, adminId: s.adminUserId,
      name: u.fullName, email: u.email, platform: u.isPlatformAdmin, role: m.role,
    }).from(s).innerJoin(u, and(eq(u.id, s.adminUserId), eq(u.status, 'ACTIVE')))
      .leftJoin(m, and(eq(m.id, s.membershipId), eq(m.tenantId, s.tenantId), eq(m.status, 'ACTIVE')))
      .leftJoin(tenants, and(eq(tenants.id, m.tenantId), eq(tenants.status, 'ACTIVE')))
      .where(and(eq(s.id, sessionId), eq(s.adminUserId, adminId), tenantId ? eq(s.tenantId, tenantId) : isNull(s.tenantId),
        isNull(s.revokedAt), gt(s.expiresAt, sql`now()`), tenantId ? sql`${tenants.id} IS NOT NULL` : eq(u.isPlatformAdmin, true)));
    return session;
  }

  async function issue(tx: Transaction, adminId: string, membership?: Membership): Promise<Session> {
    const sid = randomUUID();
    const raw = secret();
    await tx.insert(adminSessions).values({
      id: sid, adminUserId: adminId, tenantId: membership?.tenant_id, membershipId: membership?.membership_id,
      refreshTokenHash: digest(raw), expiresAt: sql`now() + ${refreshAge} * interval '1 second'`,
    });
    return { sid, raw, adminId, tenantId: membership?.tenant_id ?? null, cookieSeconds: refreshAge };
  }

  async function send(res: Response, session: Session) {
    const accessToken = await new SignJWT({ sid: session.sid, tid: session.tenantId })
      .setProtectedHeader({ alg: 'HS256' }).setIssuer(issuer).setAudience(audience).setSubject(session.adminId)
      .setIssuedAt().setExpirationTime(`${tokenAge}s`).sign(key);
    res.cookie(cookieName(session.sid), `${session.sid}.${session.tenantId ?? '-'}.${session.raw}`,
      { ...cookieOptions, maxAge: session.cookieSeconds * 1000 });
    return { accessToken, sessionId: session.sid, expiresIn: tokenAge };
  }

  async function login(req: Request, res: Response) {
    const body = parse(z.strictObject({ email, password: z.string().min(1).max(128) }), req.body);
    await limit(req, 'LOGIN_ATTEMPT', body.email);
    const identity = await db.transaction({}, tx => one<{ id: string; password_hash: string; is_platform_admin: boolean }>(
      tx, sql`SELECT * FROM login_identity(${body.email})`));
    const valid = await verify(identity?.password_hash ?? await dummyHash, body.password, argon);
    if (!identity || !valid) {
      await db.transaction({}, tx => audit(tx, null, null, 'LOGIN', 'authentication', null, 'DENIED'));
      unauthorized();
    }
    const session = await db.transaction({ adminId: identity.id }, async tx => {
      const confirmed = await one<{ valid: boolean }>(tx, sql`SELECT confirm_login(${identity.id},${identity.password_hash}) AS valid`);
      if (!confirmed?.valid) unauthorized();
      const membership = identity.is_platform_admin ? undefined : (await choices(tx, identity.id))[0];
      if (!identity.is_platform_admin && !membership) unauthorized();
      await tx.update(adminUsers).set({ lastLoginAt: sql`now()` }).where(eq(adminUsers.id, identity.id));
      await audit(tx, null, identity.id, 'LOGIN', 'authentication', null);
      return issue(tx, identity.id, membership);
    });
    return send(res, session);
  }

  function refreshCookie(req: Request) {
    const selector = parseSessionSelector(req);
    const name = cookieName(selector);
    const entry = req.headers.cookie?.split(';').map(item => item.trim()).find(item => item.startsWith(name + '='));
    if (!entry) unauthorized();
    const [sid, tenant, raw, extra] = entry.slice(name.length + 1).split('.');
    if (extra !== undefined || sid !== selector || !raw || !/^[A-Za-z0-9_-]{43}$/.test(raw)) unauthorized();
    if (tenant === '-') return { sid, tenantId: null, raw };
    if (!tenant || !id.safeParse(tenant).success) unauthorized();
    return { sid, tenantId: tenant, raw };
  }

  async function refresh(req: Request, res: Response) {
    const { sid, tenantId, raw } = refreshCookie(req);
    const oldHash = digest(raw);
    const adminId = await db.transaction({}, async tx => (await one<{ id: string | null }>(tx,
      sql`SELECT refresh_identity(${sid},${oldHash}) AS id`))?.id);
    if (!adminId) unauthorized();
    const session = await db.transaction({ adminId, tenantId: tenantId ?? undefined }, async tx => {
      if (!await activeSession(tx, sid, adminId, tenantId)) unauthorized();
      const replacement = secret();
      const s = adminSessions;
      const [rotated] = await tx.update(s).set({ refreshTokenHash: digest(replacement), lastUsedAt: sql`now()` })
        .where(and(eq(s.id, sid), eq(s.refreshTokenHash, oldHash), isNull(s.revokedAt), gt(s.expiresAt, sql`now()`)))
        .returning({ seconds: sql<number>`greatest(0,floor(extract(epoch FROM ${s.expiresAt}-now())))::int` });
      if (!rotated) unauthorized();
      return { sid, raw: replacement, adminId, tenantId, cookieSeconds: rotated.seconds };
    });
    return send(res, session);
  }

  async function current(req: Request): Promise<AdminActor> {
    const cached = actors.get(req);
    if (cached) return cached;
    const payload = await jwtVerify(bearer(req), key, { issuer, audience, algorithms: ['HS256'],
      requiredClaims: ['exp', 'iat', 'sub'] }).then(result => result.payload).catch(() => unauthorized());
    const sub = id.safeParse(payload.sub);
    const sid = id.safeParse(payload.sid);
    const tid = id.nullable().safeParse(payload.tid);
    if (!sub.success || !sid.success || !tid.success) unauthorized();
    const session = await db.transaction({ adminId: sub.data, tenantId: tid.data ?? undefined },
      tx => activeSession(tx, sid.data, sub.data, tid.data));
    if (!session || (session.tenantId !== null && !session.role)) unauthorized();
    const { id: sessionId, ...data } = session;
    const actor: AdminActor = { ...data, sessionId, role: session.role ?? 'PLATFORM_ADMIN' };
    actors.set(req, actor);
    return actor;
  }

  const middleware: RequestHandler = async (req, _res, next) => { await current(req); next(); };

  async function revokeSession(tx: Transaction, actor: AdminActor) {
    const s = adminSessions;
    const [revoked] = await tx.update(s).set({ revokedAt: sql`now()` })
      .where(and(eq(s.id, actor.sessionId), eq(s.adminUserId, actor.adminId), isNull(s.revokedAt), gt(s.expiresAt, sql`now()`)))
      .returning({ id: s.id });
    return revoked;
  }

  async function logout(req: Request, res: Response) {
    const actor = await current(req);
    await db.transaction(contextFor(actor), async tx => {
      if (await revokeSession(tx, actor)) await audit(tx, actor.tenantId, actor.adminId, 'LOGOUT', 'session', actor.sessionId);
    });
    res.clearCookie(cookieName(actor.sessionId), cookieOptions);
  }

  async function switchTenant(req: Request, res: Response) {
    const actor = await current(req);
    const { tenantId } = parse(z.strictObject({ tenantId: id.nullable() }), req.body);
    const session = await db.transaction(contextFor(actor), async tx => {
      const membership = (await choices(tx, actor.adminId)).find(item => item.tenant_id === tenantId);
      if (tenantId ? !membership : !actor.platform) {
        await audit(tx, actor.tenantId, actor.adminId, 'TENANT_SWITCH', 'session', actor.sessionId, 'DENIED');
        return null;
      }
      if (!await revokeSession(tx, actor)) unauthorized();
      const issued = await issue(tx, actor.adminId, membership);
      await audit(tx, actor.tenantId, actor.adminId, 'TENANT_SWITCH', 'session', actor.sessionId, 'SUCCESS', { tenantId });
      return issued;
    });
    if (!session) forbidden();
    res.clearCookie(cookieName(actor.sessionId), cookieOptions);
    return send(res, session);
  }

  async function activate(req: Request) {
    const body = parse(z.strictObject({ token: z.string().trim(), password }), req.body);
    if (!activationTokenPattern.test(body.token)) invalid('Paste the complete 43-character activation or reset token.');
    await limit(req, 'ACTIVATION_ATTEMPT');
    const hashed = await hashPassword(body.password);
    await db.transaction({}, async tx => {
      const record = await one<{ id: string | null }>(tx, sql`SELECT redeem_identity(${digest(body.token)},${hashed}) AS id`);
      if (!record?.id) invalid('Activation token is invalid or expired');
      await audit(tx, null, record.id, 'PASSWORD_ACTIVATED', 'administrator', record.id);
    });
  }

  return { login, refresh, current, logout, activate, switchTenant, choices, middleware };
}

function bearer(req: Request) {
  const match = /^Bearer ([A-Za-z0-9_.~-]{1,2048})$/i.exec(req.get('authorization') ?? '');
  if (!match?.[1]) unauthorized();
  return match[1];
}

function parseSessionSelector(req: Request) {
  const selector = id.safeParse(req.get('X-Keen-Session'));
  if (!selector.success) unauthorized();
  return selector.data;
}

export async function authenticateAssistant(db: Database, req: Request, scope: AssistantScope): Promise<ServiceActor> {
  const match = /^keen_live_([a-f0-9]{24})\.([A-Za-z0-9_-]{43})$/.exec(
    /^(?:Bearer)[ \t]+([^\s]+)$/i.exec(req.get('authorization')?.trim() ?? '')?.[1] ?? '');
  const prefix = match?.[1];
  const raw = match?.[2];
  const denied = () => new ApiError(401, 'UNAUTHENTICATED', 'Supply a valid, active integration key in the Authorization Bearer header.');
  if (!prefix || !raw) throw denied();
  const hash = digest(raw);
  const alternate = scope === 'evaluation:create' ? 'evaluation:read' : 'evaluation:create';
  // This function authenticates the secret before any tenant context is established.
  const credential = await db.transaction({}, tx => one<{ tenant_id: string; assistant_id: string; credential_id: string; scopes: AssistantScope[] }>(
    tx, sql`WITH permitted AS MATERIALIZED (SELECT * FROM authenticate_credential(${prefix},${hash},${scope}))
      SELECT * FROM permitted UNION ALL
      SELECT * FROM authenticate_credential(${prefix},${hash},${alternate}) WHERE NOT EXISTS (SELECT 1 FROM permitted)`));
  if (!credential) throw denied();
  if (!credential.scopes.includes(scope)) throw new ApiError(403, 'CREDENTIAL_SCOPE_REQUIRED', 'Use an integration key with permission for this operation.');
  return { tenantId: credential.tenant_id, assistantId: credential.assistant_id, credentialId: credential.credential_id, scopes: credential.scopes };
}

export async function createCredential(tx: Transaction, actor: TenantAdmin,
  assistantId: string, scopes: AssistantScope[], days: number, rotateId?: string) {
  const a = assistants;
  const c = assistantCredentials;
  const [assistant] = await tx.select({ id: a.id }).from(a)
    .where(and(eq(a.id, assistantId), eq(a.tenantId, actor.tenantId), eq(a.status, 'ACTIVE'))).for('share');
  if (!assistant) invalid('Assistant is unavailable');
  if (rotateId) {
    const [revoked] = await tx.update(c).set({ status: 'REVOKED', revokedAt: sql`now()` })
      .where(and(eq(c.id, rotateId), eq(c.assistantId, assistantId), eq(c.tenantId, actor.tenantId), eq(c.status, 'ACTIVE')))
      .returning({ id: c.id });
    if (!revoked) invalid('Credential cannot be rotated');
    await audit(tx, actor.tenantId, actor.adminId, 'CREDENTIAL_REVOKED', 'credential', rotateId);
  }
  const prefix = randomBytes(12).toString('hex');
  const raw = secret();
  const [credential] = await tx.insert(c).values({
    tenantId: actor.tenantId, assistantId, keyPrefix: prefix, secretHash: digest(raw), scopes,
    expiresAt: sql`now() + ${days} * interval '1 day'`, createdByMembershipId: actor.membershipId,
  }).returning({ id: c.id, expires_at: c.expiresAt });
  await audit(tx, actor.tenantId, actor.adminId, 'CREDENTIAL_ISSUED', 'credential', credential!.id);
  return { ...credential!, apiKey: `keen_live_${prefix}.${raw}` };
}

