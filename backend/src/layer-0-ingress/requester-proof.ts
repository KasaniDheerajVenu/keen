import { createHash } from 'node:crypto';
import { importSPKI, jwtVerify } from 'jose';
import { z } from 'zod';
import type { ServiceActor } from '../types/enterprise.js';
import type { EvaluationData } from '../types/pipeline.js';

const question = /^how many (?:paid )?leave days do i have(?: (?:left|remaining))?\?$/i;
const answer = /^you have (\d{1,3}) (?:paid )?leave days? remaining\.$/i;
const keyringSchema = z.record(z.uuid(), z.string().max(512));
let keyring: z.infer<typeof keyringSchema> | undefined;
const keys = new Map<string, ReturnType<typeof importSPKI>>();
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

export async function verifyRequesterProof(
  token: string | undefined, actor: ServiceActor, input: EvaluationData & { requestId: string; sessionId: string },
  publicKeyOverride?: string,
) {
  const { requester } = input;
  if (!token || token.length > 4096 || !requester || !question.test(input.question)) return false;
  const balance = answer.exec(input.answer.trim());
  if (!balance || Number(balance[1]) > 366 ||
    (/\bpaid\b/i.test(input.question) && !/\bpaid\b/i.test(input.answer))) return false;
  keyring ??= keyringSchema.parse(JSON.parse(process.env.KEEN_REQUESTER_PUBLIC_KEYS_JSON || '{}'));
  const key = publicKeyOverride ?? keyring[actor.tenantId];
  if (!key) return false;
  try {
    const cached = keys.get(key) ?? importSPKI(key, 'EdDSA');
    keys.set(key, cached);
    const { payload } = await jwtVerify(token, await cached, {
      issuer: actor.assistantId, audience: 'keen:record-authorization', subject: requester.userId, algorithms: ['EdDSA'],
      maxTokenAge: 60, requiredClaims: ['iat', 'exp'],
    });
    return typeof payload.iat === 'number' && typeof payload.exp === 'number' && payload.exp - payload.iat <= 60 &&
      payload.tenantId === actor.tenantId && payload.recordOwnerId === requester.userId &&
      payload.recordType === 'LEAVE_BALANCE' && payload.permission === 'READ' &&
      payload.requestId === input.requestId && payload.sessionId === input.sessionId &&
      payload.questionSha256 === hash(input.question) && payload.answerSha256 === hash(input.answer);
  } catch {
    return false;
  }
}
