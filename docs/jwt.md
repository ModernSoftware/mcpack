# JWT access-token validation

MCPack can validate signed access tokens before dispatching tools, resources or
prompts. [Run the M2M workshop](jwt-testing.md) for a browser-free example. This is
the v0.10.0 validator; the workshop records a successful user-run Cognito M2M
rehearsal. See the [release notes](releases/v0.10.0.md) for upgrade guidance and
the distinction between tested provider behavior and publication status.

An **agent host** obtains a token from an authorization server. The LLM never
generates, sees or stores credentials. In client-credentials authorization the
principal is a service/application, not a human customer. The issuer signs the JWT
with its private key; MCPack verifies it using the configured public JWKS endpoint.
Verification normally uses cached keys. No client secret is needed by MCPack.

## Configuration

Use `serveHttp(manifest, { jwt: config })` or:

```sh
mcpack serve pack/mcpack.json --transport http --jwt-config /path/to/jwt.json
```

JWT mode automatically requires a principal. It cannot combine with `authorize`,
`--token-env` or `requirePrincipal: false`. Existing local/service-token modes remain
unchanged. Configuration belongs to the host, outside the pack manifest. An exported
pack can use the CLI flag without changing its handlers; Forge's configuration UI
and export integration will follow separately.

Example for an RFC 9068 access-token issuer:

```json
{
  "profile": "access-token",
  "issuer": "https://issuer.example/tenant",
  "jwksUri": "https://issuer.example/tenant/keys",
  "resource": "https://mcp.example/mcp",
  "clientIds": ["agent-service"],
  "requiredScopes": ["mcp:invoke"],
  "algorithms": ["RS256"]
}
```

URLs must be canonical HTTPS without credentials, query or fragment. Only explicitly
setting `allowInsecureLoopback: true` permits HTTP on localhost, 127.0.0.1 or ::1.
This is for local experiments. Public HTTP hosts still need the existing explicit
Host allowlist and deployment TLS ingress. URLs/keys are never selected from `jku`,
`x5u`, inline `jwk`, arbitrary token issuer URLs or untrusted request headers.

| Profile                  | Required token and recipient checks                                                                                                                                                                 |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `access-token` (default) | RFC 9068 `typ: at+jwt` (or `application/at+jwt`), `aud` containing `resource`, `client_id`; optional allowed `clientIds`.                                                                           |
| `cognito-access`         | RS256, `token_use: access`, `aud` containing `resource`, allowed `clientIds`. Suitable for resource-bound user access tokens.                                                                       |
| `cognito-m2m`            | RS256, `token_use: access`, allowed `clientIds`, `sub === client_id`, mandatory custom scopes under `resource/`. Missing `aud` is allowed only here; a present `aud` must still contain `resource`. |

All profiles verify signature, exact issuer, required `sub`, `exp`, `iat` and
`client_id`, expiration, optional `nbf`, future issuance, bounded claims and all
configured scopes. Only RS256 and ES256 are supported; default RS256. Cognito modes
require RS256 and `jwksUri: <issuer>/.well-known/jwks.json`. Scope claims use the
space-separated `scope` form. This is not a promise to accept every provider's token
shape; opaque access tokens, arbitrary ID tokens and token introspection are outside
this slice.

**Cognito M2M is an explicit exception, not a fallback.** AWS does not support
resource binding in client-credentials grants. An app client ID alone does not prove
which API a token may call. Therefore this profile requires both an allowed client
and a custom scope exclusive to this MCP resource, for example
`https://mcp.example/mcp/invoke`. Do not share that scope with an unrelated API. A
token for some other resource server is rejected. User-token modes still require
an audience; no automatic retry with weaker validation occurs.

Optional bounds:

| Setting                 | Default | Allowed range |
| ----------------------- | ------- | ------------- |
| `clockToleranceSeconds` | 5       | 0–60          |
| `jwksTimeoutMs`         | 3000    | 100–10000     |
| `jwksCacheMaxAgeMs`     | 300000  | 1000–3600000  |
| `jwksCooldownMs`        | 30000   | 100–60000     |

JWT authorization headers are capped at 8192 characters; JWKS responses at 256 KiB
and 64 keys. Fetches have deadlines, reject redirects/private key material, share an
in-flight request, and back off after failures. Unknown keys cannot force unlimited
refreshes during the cooldown. Rotation can require waiting for that cooldown;
issuers should overlap published old/new public keys. Cached keys work during an
outage only while fresh; after expiry verification fails closed. Offline verification
does not provide immediate token revocation or logout detection.

## HTTP behavior and application permissions

- Missing/invalid/expired credentials: 401, safe Bearer challenge.
- Valid identity missing a required endpoint scope: 403 `insufficient_scope`.
- Unavailable/unusable JWKS service: 503 with a safe message and retry guidance.
- Configured resource metadata: unauthenticated GET on
  `/.well-known/oauth-protected-resource` and its resource-path variant.
- `WWW-Authenticate` points to that configured metadata URL. It never trusts
  forwarded Host/protocol headers to construct security metadata.

Metadata advertises the configured issuer, resource and required scopes. The
authorization server still owns token issuance and OAuth client registration.
This lab exercises a pre-registered confidential M2M client; it does not implement
a browser login UI, an authorization server or every OAuth client registration flow.
When deploying behind a path-rewriting proxy, route the advertised metadata URL as
well as `/mcp` to this host.

`createJwtAuthorizer(config)` is also exported for embedding hosts. It returns the
existing authorization callback shape. Expected failures throw `JwtAuthorizationError`
with only `invalid_token`, `insufficient_scope` or `temporarily_unavailable`; missing
credentials return false. `serveHttp` translates these safely. Prefer its `jwt`
option to get metadata and mandatory-principal behavior automatically. Other hosts
must implement those HTTP responsibilities themselves.

Only `{ issuer, subject, clientId, scopes }` crosses into Node/Python. Raw tokens,
secrets and arbitrary JWT claims never enter workers. Endpoint scope checks do not
replace per-tool permissions, tenant isolation or database ownership checks. For the
gas demo, a machine token does not authorize a supplied customer number. Customer
delegation/mapping remains application work; there is no fallback to the demo customer
in JWT mode. Google federation and other IdP rehearsals are optional later work.

## Sources and acceptance scope

- [MCP authorization](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/specification/2026-07-28/basic/authorization/index.mdx)
- [RFC 9068 JWT access-token profile](https://www.rfc-editor.org/rfc/rfc9068.html)
- [Cognito M2M and resource binding](https://docs.aws.amazon.com/cognito/latest/developerguide/cognito-user-pools-define-resource-servers.html)
- [Cognito M2M claims](https://docs.aws.amazon.com/cognito/latest/developerguide/amazon-cognito-user-pools-using-the-access-token.html)
- [Cognito token endpoint](https://docs.aws.amazon.com/cognito/latest/developerguide/token-endpoint.html)
- [JOSE verification library](https://github.com/panva/jose)

Automated tests use locally generated signing keys, not live Cognito. Record a real
provider rehearsal separately; passing local tests is not evidence that an AWS
tenant, scope configuration or external integration has been tested.
