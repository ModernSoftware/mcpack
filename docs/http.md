# Standalone Streamable HTTP

```sh
node dist/cli.js serve examples/mixed/mcpack.json --transport http --port 3000
```

Connect an MCP client to `http://127.0.0.1:3000/mcp`. Stdio remains the default, so
existing Forge installations and client commands continue to work unchanged.

## Lifecycle and sessions

The host starts all declared workers before listening. A fresh official SDK server
handles each HTTP request over the same persistent native runtime. Both modern
negotiated requests and legacy stateless Streamable HTTP are supported. No MCP session
ID, session store, resumable stream, subscription, or per-client worker is created.
Legacy GET/DELETE session operations return 405. Worker state is shared across clients;
do not use it as implicit per-user storage.

Disconnecting a client does not close the shared runtime. Aborting an active HTTP
request propagates to its native call and retires that worker; queued cancellation
removes only the queued call. The host combines the HTTP request signal with the SDK
call signal for tools, resources, and prompts. A legacy cancellation notification sent
as a separate request cannot locate a call in another stateless request: the client
must abort the original HTTP exchange, or the configured deadline will bound execution.
Cancellation never proves an external write was rolled back; no automatic retry occurs.

SIGINT/SIGTERM trigger CLI shutdown on platforms that deliver those signals. The host
stops accepting new connections, grants in-flight requests a grace period, then aborts
remaining exchanges, closes workers using their individual shutdown limits, and closes
HTTP sockets. Calling the embedding handle’s `close()` is idempotent. Forced OS process
termination cannot promise cleanup, particularly on Windows or for application-spawned
child processes.

## Access control

The default bind address is `127.0.0.1`. Local unauthenticated mode is for development.
For a service token, set an environment variable and name it on the command line:

```sh
# Set MCPACK_HTTP_TOKEN in your process environment or secret manager first.
node dist/cli.js serve /project/mcpack.json --transport http --token-env MCPACK_HTTP_TOKEN
```

Send `Authorization: Bearer <token>` on every MCP request. Token values are not CLI
arguments and are not implicitly forwarded to native workers. This is a service-token
gate, not an OAuth authorization server or user identity contract.

For signed access tokens use `--jwt-config /path/to/jwt.json` or the embedding
`jwt` option. This validates the token, requires a per-call principal and exposes
protected resource metadata. It is exclusive with service-token/custom authorization.
See [JWT validation](jwt.md) and the [M2M workshop](jwt-testing.md).

Non-loopback binding requires both authentication and an explicit Host allowlist:

```sh
node dist/cli.js serve /project/mcpack.json --transport http --host 0.0.0.0 \
  --allow-host mcp.example.com --token-env MCPACK_HTTP_TOKEN
```

Terminate TLS at a reverse proxy and forward the configured Host. The server does not
trust `Forwarded` or `X-Forwarded-*` headers. `--allow-host` takes hostnames without ports;
it can be repeated. Origin, when present, must match the request origin or an exact
`--allow-origin https://app.example.com` entry. An origin allowlist does not enable CORS:
browser cross-origin credentials/preflight policies remain a reverse-proxy concern.

Embedding hosts can use their own asynchronous authentication/authorization logic:

```ts
import { serveHttp } from '@modern-software/mcpack';

const host = await serveHttp('/project/mcpack.json', {
  host: '127.0.0.1',
  port: 3000,
  authorize: async ({ headers, signal }) => {
    // Verify credentials with your identity service; fail closed on errors.
    return verifyAccess(headers.get('authorization'), signal);
  },
});
// During application shutdown:
await host.close();
```

`authorize` receives method, URL, Headers, and an AbortSignal before the body is read.
Return false to deny (401); ordinary exceptions produce a generic 500. The explicit
`JwtAuthorizationError` class maps safe codes to 401, 403 or 503 without echoing
credentials. The callback is bounded by the HTTP deadline. It may also return
`{ principal }` to propagate a bounded trusted
identity to every native operation. Set `requirePrincipal: true` to reject identity-free
admission. The host must verify credentials first; scopes/ownership remain application
policy. See [trusted call identity](identity.md) for the full contract, Node/Python examples
and compatibility. Existing authenticated applications can also mount
`createMcpServer(runtime, { principal })` behind their own per-request middleware.

## Limits and health

| CLI option                  | Default | Meaning                                                                   |
| --------------------------- | ------: | ------------------------------------------------------------------------- |
| `--max-body-bytes`          | 1048576 | Maximum POST body, checked for both length-declared and streamed requests |
| `--max-in-flight`           |     128 | Concurrent admitted MCP exchanges, including authentication/body reads    |
| `--max-tool-input-elements` |   10000 | Combined object members and array slots in tool arguments                 |
| `--max-tool-input-depth`    |      64 | Maximum nested containers in tool arguments, counting the root as one     |
| `--request-timeout-ms`      |   60000 | Entire HTTP exchange, including authentication, upload and response       |
| `--shutdown-grace-ms`       |    5000 | Drain period before aborting remaining HTTP exchanges                     |

Native `timeoutMs` and `maxQueue` still apply inside each worker. HTTP request deadlines
are independent: whichever deadline expires first wins. Excess HTTP admission returns
503; oversized bodies return 413. Compressed request bodies are not accepted. Headers
are limited to 16 KiB. These are process-level limits, not distributed rate limiting.
Worker `maxOutputBytes` and `maxDiagnosticBytesPerSecond` apply independently of HTTP
limits; see [native contracts](contracts.md#output-limits-and-compatibility). There is no
worker memory quota in v0.9.0.

`GET /healthz` reports that the HTTP process is responding; `GET /readyz` returns 200
only while every worker is ready, otherwise 503. A failed worker makes readiness fail,
while unaffected workers can still execute. Probe responses contain only a status and
require Host/Origin validation but no bearer token. Detailed state is available to an
embedding host through `host.runtime.health()` (worker state, boolean active flag, numeric activeCount, queue length).
A retired worker restarts only when its optional recovery policy allows it. See
[worker recovery](recovery.md) for budgets, health fields and no-replay semantics.

With worker concurrency enabled, cancelling or timing out an executing HTTP call
retires its worker and fails other calls already running in that process as well as
queued calls. Use separate named workers when process-level fault isolation is needed.
