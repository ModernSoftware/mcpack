import { createRemoteJWKSet, customFetch, decodeJwt, decodeProtectedHeader, jwtVerify } from 'jose';
import { z } from 'zod';

import type { HttpOptions } from './http.js';
import { snapshotPrincipal } from './identity.js';

const scope = z.string().regex(/^[\x21\x23-\x5b\x5d-\x7e]{1,128}$/);
const identifier = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[^\x00-\x20\x7f]+$/);
const jwtSchema = z
  .object({
    profile: z.enum(['access-token', 'cognito-access', 'cognito-m2m']).default('access-token'),
    issuer: z.string().min(1).max(2048),
    jwksUri: z.string().min(1).max(2048),
    resource: z.string().min(1).max(2048),
    clientIds: z.array(identifier).min(1).max(64).optional(),
    requiredScopes: z.array(scope).min(1).max(64),
    algorithms: z
      .array(z.enum(['RS256', 'ES256']))
      .min(1)
      .max(2)
      .default(['RS256']),
    clockToleranceSeconds: z.number().int().min(0).max(60).default(5),
    allowInsecureLoopback: z.boolean().default(false),
    jwksTimeoutMs: z.number().int().min(100).max(10000).default(3000),
    jwksCacheMaxAgeMs: z.number().int().min(1000).max(3600000).default(300000),
    jwksCooldownMs: z.number().int().min(100).max(60000).default(30000),
  })
  .strict();

export type JwtAuthorizationOptions = z.input<typeof jwtSchema>;

/** Explicit deployment configuration only; never derive these URLs from a token. */
export function parseJwtOptions(input: JwtAuthorizationOptions) {
  const parsed = jwtSchema.safeParse(input);
  if (!parsed.success) throw new Error('Invalid JWT configuration');
  const config = parsed.data;
  for (const value of [config.issuer, config.jwksUri, config.resource]) {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      throw new Error('JWT URLs must be absolute HTTP(S) URLs');
    }
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (
      (url.protocol !== 'https:' &&
        !(url.protocol === 'http:' && local && config.allowInsecureLoopback)) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      /[\s"\\]/.test(value) ||
      url.href !== value
    )
      throw new Error('JWT URLs require canonical HTTPS, or explicitly enabled HTTP loopback');
  }
  if (config.profile.startsWith('cognito-')) {
    if (!config.clientIds || config.algorithms.some((alg) => alg !== 'RS256')) {
      throw new Error('Cognito profiles require clientIds and RS256');
    }
    if (config.jwksUri !== `${config.issuer}/.well-known/jwks.json`) {
      throw new Error('Cognito jwksUri must belong to the configured issuer');
    }
  }
  if (
    config.profile === 'cognito-m2m' &&
    config.requiredScopes.some(
      (s) => !s.startsWith(`${config.resource}/`) || s === `${config.resource}/`,
    )
  ) {
    throw new Error('Cognito M2M requires scopes belonging to this resource URL');
  }
  return config;
}

/** Safe transport classification. No token, claims or upstream response is retained. */
export class JwtAuthorizationError extends Error {
  constructor(readonly code: 'invalid_token' | 'insufficient_scope' | 'temporarily_unavailable') {
    super(code);
  }
}

class KeyServiceUnavailable extends Error {}

/** Signature verification and endpoint-level admission; handlers still enforce ownership. */
export function createJwtAuthorizer(
  options: JwtAuthorizationOptions,
): NonNullable<HttpOptions['authorize']> {
  const config = parseJwtOptions(options);
  let retryAfter = 0;
  const keys = createRemoteJWKSet(new URL(config.jwksUri), {
    timeoutDuration: config.jwksTimeoutMs,
    cacheMaxAge: config.jwksCacheMaxAgeMs,
    cooldownDuration: config.jwksCooldownMs,
    [customFetch]: async (url, init) => {
      if (Date.now() < retryAfter) throw new KeyServiceUnavailable();
      try {
        // One bounded, shared key fetch; a cancelled caller cannot abort another user's fetch.
        const response = await fetch(url, { ...init, redirect: 'error' });
        if (!response.ok || Number(response.headers.get('content-length')) > 262144) {
          await response.body?.cancel();
          throw new KeyServiceUnavailable();
        }
        const reader = response.body?.getReader();
        if (!reader) throw new KeyServiceUnavailable();
        const chunks: Uint8Array[] = [];
        let size = 0;
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > 262144) throw new KeyServiceUnavailable();
            chunks.push(value);
          }
        } finally {
          await reader.cancel().catch(() => {});
          reader.releaseLock();
        }
        const text = Buffer.concat(chunks).toString('utf8');
        const jwks = JSON.parse(text);
        if (
          !Array.isArray(jwks.keys) ||
          !jwks.keys.length ||
          jwks.keys.length > 64 ||
          jwks.keys.some(
            (key: unknown) =>
              typeof key !== 'object' ||
              key === null ||
              ['d', 'p', 'q', 'dp', 'dq', 'qi', 'oth', 'k'].some((field) =>
                Object.hasOwn(key, field),
              ),
          )
        ) {
          throw new KeyServiceUnavailable();
        }
        return new Response(text, { status: 200, headers: { 'content-type': 'application/json' } });
      } catch {
        retryAfter = Date.now() + config.jwksCooldownMs;
        throw new KeyServiceUnavailable();
      }
    },
  });

  return async ({ headers, url, signal }) => {
    signal.throwIfAborted();
    const authorization = headers.get('authorization');
    if (!authorization) return false;
    if (authorization.length > 8192 || url.searchParams.has('access_token'))
      throw new JwtAuthorizationError('invalid_token');
    const match = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/i.exec(authorization);
    if (!match) throw new JwtAuthorizationError('invalid_token');
    try {
      const token = match[1];
      const header = decodeProtectedHeader(token);
      const untrusted = decodeJwt(token);
      // Early rejection only. Nothing decoded here is accepted as authenticated identity.
      if (
        untrusted.iss !== config.issuer ||
        typeof header.kid !== 'string' ||
        !header.kid ||
        header.kid.length > 256 ||
        ['jku', 'x5u', 'jwk', 'x5c'].some((field) => Object.hasOwn(header, field)) ||
        (config.profile === 'access-token' &&
          !['at+jwt', 'application/at+jwt'].includes(header.typ ?? ''))
      ) {
        throw new JwtAuthorizationError('invalid_token');
      }
      const { payload } = await jwtVerify(token, keys, {
        algorithms: config.algorithms,
        issuer: config.issuer,
        ...(config.profile === 'cognito-m2m' ? {} : { audience: config.resource }),
        requiredClaims: ['iss', 'sub', 'exp', 'iat', 'client_id'],
        clockTolerance: config.clockToleranceSeconds,
      });
      signal.throwIfAborted();
      const now = Date.now() / 1000;
      if (
        typeof payload.iat !== 'number' ||
        typeof payload.exp !== 'number' ||
        !Number.isFinite(payload.iat) ||
        !Number.isFinite(payload.exp) ||
        (payload.nbf !== undefined && !Number.isFinite(payload.nbf)) ||
        payload.iat > now + config.clockToleranceSeconds ||
        payload.exp <= payload.iat ||
        typeof payload.client_id !== 'string' ||
        !payload.client_id ||
        (config.clientIds && !config.clientIds.includes(payload.client_id)) ||
        payload.token_use === 'id' ||
        (config.profile.startsWith('cognito-') && payload.token_use !== 'access')
      ) {
        throw new JwtAuthorizationError('invalid_token');
      }
      if (config.profile === 'cognito-m2m') {
        // Cognito client-credentials grants have no resource/aud support. Bind via both
        // an allowed machine client and mandatory scopes exclusive to this resource.
        if (
          payload.sub !== payload.client_id ||
          (payload.aud !== undefined &&
            !(typeof payload.aud === 'string'
              ? payload.aud === config.resource
              : Array.isArray(payload.aud) &&
                payload.aud.every((v) => typeof v === 'string') &&
                payload.aud.includes(config.resource)))
        ) {
          throw new JwtAuthorizationError('invalid_token');
        }
      }
      const scopes =
        typeof payload.scope === 'string' && payload.scope ? payload.scope.split(' ') : [];
      const principal = snapshotPrincipal(
        { issuer: payload.iss, subject: payload.sub, clientId: payload.client_id, scopes },
        true,
      )!;
      if (config.requiredScopes.some((required) => !principal.scopes.includes(required))) {
        throw new JwtAuthorizationError('insufficient_scope');
      }
      return { principal };
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof JwtAuthorizationError) throw error;
      if (error instanceof KeyServiceUnavailable)
        throw new JwtAuthorizationError('temporarily_unavailable');
      throw new JwtAuthorizationError('invalid_token');
    }
  };
}
