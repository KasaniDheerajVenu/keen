import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { eq, sql } from 'drizzle-orm';
import { requireDatabaseUrl } from '../db/config.js';
import { databaseError, one, openDatabase, openMigrationDatabase, rows } from '../db/index.js';
import { createDefaultDepartments } from '../db/organization.js';
import { adminUsers, assistantCredentials, assistants, conversationSessions, departments, evaluations,
  interactions, securityAuditEvents, tenants, tickets } from '../db/schema.js';
import { settingsSchema, type Decision } from '../types/enterprise.js';
import type { EvaluationResponse } from '../types/pipeline.js';

const ownerUrl = process.env.KEEN_TEST_MIGRATION_URL;
const appUrl = process.env.KEEN_TEST_DATABASE_URL;
const workerUrl = process.env.KEEN_TEST_WORKER_URL;
const hasDatabase = Boolean(ownerUrl && appUrl && workerUrl);
const hasCode = (code: string) => (error: unknown) => databaseError(error) === code;

test('database URL configuration accepts only PostgreSQL URLs', () => {
  assert.equal(requireDatabaseUrl('DATABASE_URL', { DATABASE_URL: 'postgresql://localhost/keen' }), 'postgresql://localhost/keen');
  assert.throws(() => requireDatabaseUrl('DATABASE_URL', {}), /DATABASE_URL/);
  assert.throws(() => openDatabase('https://localhost/keen', 'keen_app'), /PostgreSQL/);
  assert.throws(() => openDatabase('postgresql://%/keen', 'keen_app'), /PostgreSQL/);
});

test('PostgreSQL database and tenant isolation', { skip: !hasDatabase }, async t => {
  const owner = openMigrationDatabase(ownerUrl!);
  const app = openDatabase(appUrl!, 'keen_app', 1);
  const worker = openDatabase(workerUrl!, 'keen_worker');
  t.after(() => Promise.all([owner.close(), app.close(), worker.close()]));

  await t.test('restricted runtime roles connect and all journaled migrations are applied', async () => {
    await Promise.all([app.checkConnection(), worker.checkConnection()]);
    const privileged = openDatabase(ownerUrl!, 'keen_app');
    try {
      await assert.rejects(privileged.checkConnection(), /restricted runtime database login/);
    } finally {
      await privileged.close();
    }
    const catalog = await app.transaction({}, tx => one<{ tables: number; forced: number }>(tx, sql`
      SELECT count(*)::int AS tables, count(*) FILTER(WHERE c.relrowsecurity AND c.relforcerowsecurity)::int AS forced
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='keen' AND c.relkind='r'`));
    assert.deepEqual(catalog, { tables: 16, forced: 16 });
    const applied = await owner.db.execute<{ count: number }>(sql`SELECT count(*)::int AS count FROM drizzle.__drizzle_migrations`);
    assert(applied.rows[0] && applied.rows[0].count >= 8);
  });

  const tag = randomUUID();
  const settings = settingsSchema.parse({});
  const { alpha, beta, platformId, ordinaryId } = await owner.db.transaction(async tx => {
    async function tenant(label: string) {
      const [created] = await tx.insert(tenants).values({
        slug: `database-test-${label}-${tag}`, name: `Test ${label}`, status: 'ACTIVE', settings,
      }).returning({ id: tenants.id });
      assert(created);
      await createDefaultDepartments(tx, created.id);
      const children = await tx.select({ id: departments.id, code: departments.code }).from(departments)
        .where(eq(departments.tenantId, created.id));
      const hr = children.find(d => d.code === 'HR');
      const it = children.find(d => d.code === 'IT');
      assert(hr && it);
      return { id: created.id, hr: hr.id, it: it.id };
    }
    const alpha = await tenant('alpha');
    const beta = await tenant('beta');
    const [platform, ordinary] = await tx.insert(adminUsers).values([
      { email: `platform-${tag}@example.test`, fullName: 'Database Platform Test', isPlatformAdmin: true,
        status: 'ACTIVE', passwordHash: 'unused-test-digest' },
      { email: `tenant-${tag}@example.test`, fullName: 'Database Tenant Test', status: 'ACTIVE', passwordHash: 'unused-test-digest' },
    ]).returning({ id: adminUsers.id });
    assert(platform && ordinary);
    return { alpha, beta, platformId: platform.id, ordinaryId: ordinary.id };
  });
  const ctx = { tenantId: alpha.id };

  await t.test('RLS and transaction-local context hold on the same pooled connection after commit and rollback', async () => {
    const read = (tenantId?: string) => app.transaction({ tenantId }, async tx => ({
      pid: (await one<{ pid: number }>(tx, sql`SELECT pg_backend_pid() AS pid`))?.pid,
      departments: await tx.select({ tenantId: departments.tenantId }).from(departments),
    }));
    const a = await read(alpha.id);
    const b = await read(beta.id);
    assert(a.pid);
    assert.equal(b.pid, a.pid);
    assert.deepEqual(a.departments.map(d => d.tenantId), Array(3).fill(alpha.id));
    assert.deepEqual(b.departments.map(d => d.tenantId), Array(3).fill(beta.id));
    await assert.rejects(app.transaction(ctx, async tx => {
      await tx.insert(departments).values({ tenantId: alpha.id, code: 'ROLLBACK_TEST', name: 'Rollback test' });
      throw new Error('Rollback sentinel');
    }), /Rollback sentinel/);
    assert.deepEqual(await read(), { pid: a.pid, departments: [] });
    assert.equal((await read(alpha.id)).departments.length, 3);
    await assert.rejects(app.transaction(ctx, tx => tx.insert(departments)
      .values({ tenantId: beta.id, code: 'CROSS_TENANT_TEST', name: 'Cross-tenant test' })), hasCode('42501'));
  });

  await t.test('platform, bootstrap, and worker operations use separate privileges', async () => {
    for (const context of [{}, { platform: true }, { adminId: ordinaryId, platform: true }]) {
      await app.transaction(context, async tx => {
        assert.equal((await one<{ metrics: object | null }>(tx,
          sql`SELECT platform_metrics(current_date,current_date) AS metrics`))?.metrics, null);
        assert.equal((await tx.select({ id: tenants.id }).from(tenants)).length, 0);
        assert.equal((await tx.select({ id: securityAuditEvents.id }).from(securityAuditEvents)).length, 0);
      });
    }
    await assert.rejects(app.transaction(ctx,
      tx => tx.insert(tenants).values({ id: alpha.id, slug: `denied-${tag}`, name: 'Denied' })), hasCode('42501'));
    await assert.rejects(app.transaction(ctx,
      tx => tx.update(tenants).set({ name: 'Unauthorized name' }).where(eq(tenants.id, alpha.id))), hasCode('42501'));
    await assert.rejects(app.transaction({}, tx => tx.execute(sql`
      SELECT invite_identity(${`denied-${tag}@example.test`},'Denied','digest')`)), hasCode('42501'));
    await assert.rejects(app.transaction(ctx, tx => tx.execute(sql`SELECT worker_tenants()`)), hasCode('42501'));
    await assert.rejects(worker.transaction(ctx, tx => tx.select({ id: adminUsers.id }).from(adminUsers)), hasCode('42501'));
    await assert.rejects(worker.transaction(ctx,
      tx => tx.update(evaluations).set({ requestId: 'denied' })), hasCode('42501'));
    await app.transaction({ platform: true, adminId: platformId }, async tx => {
      const platformMetrics = (await one<{ metrics: { tenants: number } & Record<string, unknown> }>(tx,
        sql`SELECT platform_metrics(current_date,current_date) AS metrics`))!.metrics;
      assert(platformMetrics.tenants >= 2);
      assert.deepEqual(Object.keys(platformMetrics).sort(), ['activeTenants', 'assistants', 'suspendedTenants', 'tenants']);
      assert.equal((await tx.select({ id: departments.id }).from(departments)).length, 0);
    });
    await worker.transaction(ctx, async tx => {
      const available = await rows<{ id: string }>(tx, sql`SELECT worker_tenants() AS id`);
      assert(available.some(tenant => tenant.id === alpha.id));
      assert((await tx.select({ tenantId: departments.tenantId }).from(departments)).every(d => d.tenantId === alpha.id));
    });
  });

  const fixture = await app.transaction(ctx, async tx => {
    const [a, b] = await tx.insert(assistants).values([
      { tenantId: alpha.id, name: 'Fixture A', code: 'fixture-a' },
      { tenantId: alpha.id, name: 'Fixture B', code: 'fixture-b' },
    ]).returning({ id: assistants.id });
    assert(a && b);
    const [credential] = await tx.insert(assistantCredentials).values({ tenantId: alpha.id, assistantId: a.id,
      keyPrefix: tag, secretHash: 'unused-test-digest', scopes: ['evaluation:create'], expiresAt: new Date(Date.now() + 60000) })
      .returning({ id: assistantCredentials.id });
    const [session] = await tx.insert(conversationSessions).values({ tenantId: alpha.id, assistantId: a.id, externalSessionId: tag })
      .returning({ id: conversationSessions.id });
    assert(credential && session);
    const [first, second] = await tx.insert(interactions).values([1, 2].map(n => ({
      tenantId: alpha.id, assistantId: a.id, sessionId: session.id, question: `Fixture question ${n}`, maxRetries: 1,
    }))).returning({ id: interactions.id });
    assert(first && second);
    return { a: a.id, b: b.id, credential: credential.id, session: session.id, first: first.id, second: second.id };
  });
  const pending = {
    tenantId: alpha.id, assistantId: fixture.a, interactionId: fixture.first, credentialId: fixture.credential,
    requestId: tag, requestFingerprint: 'a'.repeat(64), answer: 'Fixture answer', attemptNumber: 0,
    leaseToken: randomUUID(), leaseUntil: new Date(Date.now() + 30000), evaluatorVersion: 'test',
    policyVersion: 1, policySnapshot: settings,
  } satisfies typeof evaluations.$inferInsert;

  await t.test('composite references reject cross-tenant and cross-assistant rows and protect idempotency', async () => {
    const insert = (record: typeof evaluations.$inferInsert) =>
      app.transaction(ctx, tx => tx.insert(evaluations).values(record));
    await assert.rejects(insert({ ...pending, departmentId: beta.hr }), hasCode('23503'));
    await assert.rejects(insert({ ...pending, assistantId: fixture.b }), hasCode('23503'));
    await assert.rejects(app.transaction(ctx, tx => tx.insert(interactions).values({
      tenantId: alpha.id, assistantId: fixture.b, sessionId: fixture.session, question: 'Wrong assistant', maxRetries: 1,
    })), hasCode('23503'));
    await insert(pending);
    await assert.rejects(insert({ ...pending, attemptNumber: 1 }), hasCode('23505'));
    await assert.rejects(insert({ ...pending, requestId: tag + '-different' }), hasCode('23505'));
    await assert.rejects(insert({ ...pending, requestId: tag + '-negative', attemptNumber: -1 }), hasCode('23514'));
  });

  await t.test('tickets belong to one escalation and its initial department, with reassignment available', async () => {
    async function complete(decision: Decision, interactionId: string, requestId: string, attemptNumber: number) {
      const response: EvaluationResponse = {
        decision, intent: 'OTHER', scope: 'GENERAL', priority: 'NORMAL', reasonCodes: [], reason: 'Fixture',
        factualVerification: 'NOT_EVALUATED', contractClauses: [], missingClauses: [], retryInstruction: null,
        explanation: 'Fixture', reframedQuestion: null, retryCount: attemptNumber, maxRetries: 1,
        evaluationId: null, interactionId, remainingRetries: 0, ticketId: null, ticketNumber: null, department: 'HR',
        ticketStatus: null, completedLayer: 6, decisionLayer: 5, latencyMs: 0, nodeTrace: [],
        model: null, modelInvoked: false, inputTokens: null, modelProbabilities: null,
      };
      const [record] = await app.transaction(ctx, tx => tx.insert(evaluations).values({
        ...pending, interactionId, requestId, attemptNumber, decision, departmentId: alpha.hr,
        processingStatus: 'COMPLETED', completedLayer: 6, completedAt: new Date(), reasonCodes: [],
        priority: 'NORMAL', reasonMessage: 'Fixture reason', response,
      }).returning({ id: evaluations.id }));
      assert(record);
      return record.id;
    }
    const escalation = await complete('ESCALATE', fixture.first, tag + '-escalate', 1);
    const resolved = await complete('RESOLVE', fixture.second, tag + '-resolve', 0);
    await assert.rejects(complete('RETRY', fixture.first, tag + '-invalid-retry', 2), hasCode('23514'));
    const base = { tenantId: alpha.id, ticketNumber: 'KEEN-' + tag, interactionId: fixture.first,
      evaluationId: escalation, departmentId: alpha.hr, title: 'Database fixture', priority: 'NORMAL' } as const;
    const insert = (record: typeof tickets.$inferInsert) =>
      app.transaction(ctx, tx => tx.insert(tickets).values(record).returning({ id: tickets.id }));
    await assert.rejects(insert({ ...base, interactionId: fixture.second }), hasCode('23503'));
    await assert.rejects(insert({ ...base, interactionId: fixture.second, evaluationId: resolved }), hasCode('23503'));
    await assert.rejects(insert({ ...base, departmentId: alpha.it }), hasCode('23503'));
    await assert.rejects(insert({ ...base, departmentId: beta.hr }), hasCode('23503'));
    await assert.rejects(app.transaction({ ...ctx, adminId: ordinaryId },
      tx => tx.insert(tickets).values(base)), hasCode('42501'));
    const [ticket] = await insert(base);
    assert(ticket);
    await assert.rejects(app.transaction(ctx, tx => tx.update(tickets).set({ status: 'CLOSED' })
      .where(eq(tickets.id, ticket.id))), hasCode('23514'));
    await assert.rejects(insert({ ...base, ticketNumber: 'duplicate-' + tag }), hasCode('23505'));
    await assert.rejects(app.transaction(ctx, tx => tx.update(tickets).set({ departmentId: beta.it })
      .where(eq(tickets.id, ticket.id))), hasCode('23503'));
    const [reassigned] = await app.transaction(ctx, tx => tx.update(tickets).set({ departmentId: alpha.it, version: 2 })
      .where(eq(tickets.id, ticket.id)).returning({ department: tickets.departmentId, version: tickets.version }));
    assert.deepEqual(reassigned, { department: alpha.it, version: 2 });
  });
});
