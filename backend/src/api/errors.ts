import { z } from 'zod';
import type { Response } from 'express';
type ErrorDetail = { field: string; message: string };
export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: ErrorDetail[]) { super(message); }
}
export function errorPayload(res: Response, error: ApiError) {
  return { error: { code: error.code, message: error.message,
    requestId: String(res.locals.requestId),
    retryable: [429, 502, 503, 504].includes(error.status),
    ...(error.details?.length ? { details: error.details } : {}) } };
}
export function invalid(message = 'Invalid request'): never { throw new ApiError(400, 'INVALID_REQUEST', message); }
export function unauthorized(): never { throw new ApiError(401, 'UNAUTHENTICATED', 'Sign in again, or check that your session is active.'); }
export function forbidden(): never { throw new ApiError(403, 'FORBIDDEN', 'Your account does not have access to this action or workspace.'); }
export function missing(): never { throw new ApiError(404, 'NOT_FOUND', 'Resource not found'); }
export function conflict(message: string): never { throw new ApiError(409, 'CONFLICT', message); }
export function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    const details = result.error.issues.slice(0, 12).map(issue => ({
      field: issue.path.map(part => typeof part === 'number' || /^[a-z][a-z0-9_]{0,63}$/i.test(String(part)) ? part : '?').join('.') || 'body',
      message: issue.code === 'too_small' ? 'Provide a value that meets the minimum requirement.'
        : issue.code === 'too_big' ? 'Reduce the length, item count or numeric value.'
          : issue.code === 'unrecognized_keys' ? 'Remove fields outside the documented request schema.'
            : 'Provide a value in the documented format.',
    }));
    throw new ApiError(400, 'INVALID_REQUEST', 'Correct the invalid or missing fields and submit again.', details);
  }
  return result.data;
}

