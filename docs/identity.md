# Trusted call identity

For runnable local tests with two synthetic users, follow the
[identity testing workshop](identity-testing.md).

This is the first implementation slice for [#45](https://github.com/ModernSoftware/mcpack/issues/45).
It propagates identity already verified by an embedding host. The separate
[JWT/JWKS validator](jwt.md) can now establish that identity for HTTP requests; the
[M2M workshop](jwt-testing.md) exercises it with signed access tokens. Propagation
does not create an OAuth authorization server, map customers, enforce business
permissions or make a deployment production-ready by itself. Forge/export integration
and the gas demo's customer mapping remain follow-up work.

## HTTP admission

`serveHttp` accepts `authorize` returning `false` (401), `true` (admitted without
identity), or `{ principal }` (admitted with a validated snapshot). Exceptions return
a generic 500. Malformed objects and other truthy values return 401 without exposing
validation details. Existing boolean callbacks and `bearerToken` remain compatible.
The latter is still a service-token gate and never invents a user.

Set `requirePrincipal: true` for a host whose operations require identity. Startup
requires an `authorize` callback, and a boolean `true` is then insufficient. The same
requirement is applied to the host's runtime, so a missing principal cannot silently
fall back to a configured demo user. Health endpoints remain identity-free and return
only readiness. CLI `--token-env` remains service-token-only; `--jwt-config` selects
the separate JWT validation mode and automatically requires identity.

```ts
import { serveHttp } from '@modern-software/mcpack';
// Application-owned verifier: verify signature, algorithm, issuer, expiry,
// audience/client and required scopes before returning these normalized fields.
import { verifyAccessToken } from './verified-access.js';

const host = await serveHttp('./mcpack.json', {
  requirePrincipal: true,
  authorize: async ({ headers, signal }) => {
    const verified = await verifyAccessToken(headers.get('authorization'), signal);
    if (!verified) return false;
    return {
      principal: {
        issuer: verified.issuer,
        subject: verified.subject,
        clientId: verified.clientId,
        scopes: verified.scopes,
      },
    };
  },
});
```

Decoding a JWT without verification is **not** authentication. Never copy arbitrary
claims, the raw bearer token, email, customer numbers supplied in chat, or credentials
into the principal. The principal schema accepts only the fields below; unknown fields
are rejected. A host is trusted application code, not a boundary against hostile code
running inside the same process.

| Field             | Bound                                                                                      |
| ----------------- | ------------------------------------------------------------------------------------------ |
| `issuer`          | Nonempty string, at most 2048 UTF-16 code units, no control characters                     |
| `subject`         | Nonempty string, at most 256 code units, no control characters                             |
| `clientId`        | Optional string with the subject limits                                                    |
| `scopes`          | Required array, at most 64 OAuth-style printable ASCII scope tokens, each 1–128 characters |
| Complete envelope | At most 8192 bytes of UTF-8 JSON                                                           |

Whitespace-only identifiers are rejected; identifiers are not trimmed or normalized.
Use the pair `(issuer, subject)` as the external identity key. Scopes are data for the
application's authorization policy; propagation alone does not enforce them.

## Native handlers

Node tools, resource handlers and prompt handlers receive `call.principal`, a detached
frozen object with a frozen scopes array, or `undefined` for identity-free calls.
The property itself cannot be replaced. Python receives `context.principal`, a
read-only mapping with a tuple of scopes, or `None`. These exist on call contexts,
never on the once-per-worker factory context.

```js
async function ownedOrders(args, call) {
  if (!call.principal) throw new Error('Authenticated identity required');
  const { issuer, subject } = call.principal;
  // Resolve the internal customer and scope every DB operation server-side.
  return readOwnedOrders(issuer, subject, args);
}
```

```python
async def owned_orders(args, context):
    if context.principal is None:
        raise RuntimeError("Authenticated identity required")
    return await read_owned_orders(
        context.principal["issuer"], context.principal["subject"], args
    )
```

Do not store a "current user" on a worker, connection pool, module global or mutable
factory object. Call arguments, `_meta`, HTTP identity headers and prompt text never
populate the trusted principal. Handler code must still treat all those inputs as
untrusted and enforce ownership on reads and writes. Immutability prevents accidental
mutation; workers run trusted code and are not a security sandbox.

The HTTP host uses request-scoped async context while the SDK constructs a fresh
server. This also handles the SDK's legacy Request cloning. Each server captures its
own immutable identity; the runtime snapshots it again before queue admission, includes
it in that call's private IPC envelope, and the runner freezes the received copy.
No principal is set on worker initialization, global state, or process environment.
No raw token is copied into IPC or automatically added to results/diagnostics.

Active cancellation, deadlines and crashes retain existing retirement behavior:
the worker generation and its pending calls fail, and none are replayed. A replacement
worker starts without an identity. Queued cancellation removes only that invocation.
Identity-free calls following authenticated calls remain identity-free.

## Embedded API and compatibility

Trusted hosts may pass a final optional principal argument while preserving existing
signal positions:

```ts
runtime.callTool(name, args, signal, principal);
runtime.readResource(uri, signal, principal);
runtime.getPrompt(name, args, signal, principal);
createMcpServer(runtime, { signal, principal });
```

`MCPackRuntime.load(path, { requirePrincipal: true })` rejects identity-free operations
with `UNAUTHENTICATED`. Malformed principals fail with `INVALID_PRINCIPAL`. Both are
infrastructure failures; never treat them as successful tool/business results. The
transport-neutral server maps these to JSON-RPC -32603 with `data.mcpackCode`.
Direct embedded API calls are trusted host operations, not authentication APIs.
Create a separate SDK server/context for each authenticated request, as `serveHttp`
does; do not bind one customer's principal to a server shared by other customers.

Public manifest v1 and existing handler signatures stay unchanged. The private v1
call envelope gains an optional `principal`; upgrade the complete MCPack package,
including its bundled runners, together. Do not mix runtime/runner package versions.

`test/identity.test.mjs` checks both runtimes, modern and legacy HTTP, simultaneous
users, queue snapshots, spoofed arguments/metadata, absent/malformed identity,
immutability, cancellation, deadline, crash/recovery and boolean-token compatibility.
These tests use synthetic host authentication, not real JWTs or AWS credentials.
