import { z } from 'zod';

import type { TrustedPrincipal } from './contracts.js';

import { MCPackError } from './errors.js';

const identifier = (maximum: number) =>
  z
    .string()
    .min(1)
    .max(maximum)
    .refine((value) => value.trim().length > 0 && !/[\x00-\x1f\x7f]/.test(value));

// An allowlist, not a bag of JWT claims. Credentials never belong in this envelope.
export const principalSchema = z
  .object({
    issuer: identifier(2048),
    subject: identifier(256),
    clientId: identifier(256).optional(),
    scopes: z.array(z.string().regex(/^[\x21\x23-\x5b\x5d-\x7e]{1,128}$/)).max(64),
  })
  .strict();

/** Validate and detach a host-provided identity before it can enter a queue. */
export function snapshotPrincipal(value: unknown, required = false): TrustedPrincipal | undefined {
  if (value === undefined) {
    if (required) throw new MCPackError('UNAUTHENTICATED', 'A trusted principal is required');
    return undefined;
  }

  const parsed = principalSchema.safeParse(value);
  if (!parsed.success || Buffer.byteLength(JSON.stringify(parsed.data), 'utf8') > 8192) {
    throw new MCPackError('INVALID_PRINCIPAL', 'Invalid trusted principal');
  }
  return Object.freeze({ ...parsed.data, scopes: Object.freeze(parsed.data.scopes) });
}
