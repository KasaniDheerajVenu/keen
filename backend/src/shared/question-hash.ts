import { createHash } from 'node:crypto';

/** Normalised per-tenant question fingerprint. Written at intake, so repeated-question checks need no background worker. */
export function questionHash(tenantId: string, question: string) {
  return createHash('sha256').update(tenantId + '|' + question.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase()).digest('hex');
}
