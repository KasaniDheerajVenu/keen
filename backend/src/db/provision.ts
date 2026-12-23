
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { digest, secret } from '../api/auth.js';
import { loadDotEnv } from '../shared/env.js';
import { email, label } from '../types/enterprise.js';
import { requireDatabaseUrl } from './config.js';
import { openMigrationDatabase } from './index.js';
import { adminSessions, adminUsers, securityAuditEvents } from './schema.js';

loadDotEnv();
const [action, address, name] = process.argv.slice(2);
if (action !== 'platform' && action !== 'reset' && action !== 'disable') {
  throw new Error('Use platform <email> <name>, reset <email>, or disable <email>');
}
const normalized = email.parse(address);
const { db, close } = openMigrationDatabase(requireDatabaseUrl('MIGRATION_DATABASE_URL'));
const token = action === 'disable' ? null : secret();
try {
  await db.transaction(async tx => {
    let account: { id: string } | undefined;
    if (action === 'platform') {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended('keen:platform-bootstrap', 0))`);
      const existing = await tx.select({ id: adminUsers.id }).from(adminUsers).where(eq(adminUsers.isPlatformAdmin, true)).limit(1);
      if (existing.length) throw new Error('Platform administrator already provisioned');
      [account] = await tx.insert(adminUsers).values({
        email: normalized, fullName: label.parse(name), isPlatformAdmin: true,
        activationHash: digest(token!), activationExpiresAt: sql`now() + interval '24 hours'`,
      }).returning({ id: adminUsers.id });
    } else {
      [account] = await tx.update(adminUsers).set(token
        ? { activationHash: digest(token), activationExpiresAt: sql`now() + interval '30 minutes'`, updatedAt: sql`now()` }
        : { status: 'DISABLED', activationHash: null, activationExpiresAt: null, updatedAt: sql`now()` })
        .where(and(eq(adminUsers.email, normalized), inArray(adminUsers.status, ['ACTIVE', 'INVITED'])))
        .returning({ id: adminUsers.id });
      if (account && action === 'disable') {
        await tx.update(adminSessions).set({ revokedAt: sql`now()` })
          .where(and(eq(adminSessions.adminUserId, account.id), isNull(adminSessions.revokedAt)));
      }
    }
    if (!account) throw new Error('Account unavailable');
    const auditAction = { platform: 'PLATFORM_BOOTSTRAPPED', reset: 'PASSWORD_RESET_INITIATED', disable: 'ACCOUNT_DISABLED' }[action];
    await tx.insert(securityAuditEvents).values({
      actorType: 'SYSTEM', action: auditAction, resourceType: 'administrator', resourceId: account.id, outcome: 'SUCCESS',
    });
  });
  if (token) {
    console.log('Single-use activation token. Deliver through a verified private channel.');
    console.log(token);
  } else {
    console.log('Administrator disabled and sessions revoked.');
  }
} finally {
  await close();
}
