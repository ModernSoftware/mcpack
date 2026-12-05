# Changelog

## 0.10.0 — trusted identity and JWT validation

Release preparation: publication follows the staged npm workflow and maintainer approval.

- Validate signed access tokens with JOSE, configured issuer/JWKS, strict algorithm,
  time, audience/client and scope checks before native dispatch. Explicit Cognito M2M
  mode binds recipient access to allowed machine clients plus resource-specific scopes.
- Add HTTP `jwt` configuration and CLI `--jwt-config`, mandatory identity, protected
  resource metadata and safe 401/403/503 responses. Existing boolean/local auth remains.
- Add bounded JWKS fetch/cache/rotation behavior, signed-token adversarial tests and a
  browser-free client-credentials lab with automatic renewal and no write replay.
  Include a successful user-run Cognito M2M rehearsal through Node/Python tools,
  resources and prompts, recorded on December 5, 2026. Live renewal and other IdPs
  remain separate from the synthetic lab's renewal and isolation checks.
- Add safe probe diagnostics that distinguish token acquisition, MCP HTTP rejection
  and identity mismatch without printing tokens, secrets or provider error bodies.
  Document the Cognito app-client scope assignment under Login pages.

- Carry an optional bounded immutable principal from trusted HTTP/embedded hosts through
  runtime queues and IPC into Node/Python tool, resource and prompt call contexts.
- Add opt-in `requirePrincipal` to reject identity-free protected operations; preserve
  boolean service-token/local behavior without inventing user identity. Business
  authorization, Forge integration and customer mapping remain follow-up work.
- Add mixed-user, legacy/modern HTTP, mutation/spoofing, queue/cancel/deadline and worker
  recovery regressions. Identity never belongs to persistent factory state.
- Refresh the development MCP client's transitive `cross-spawn` lock from 7.0.6 to 7.1.2,
  addressing GHSA-ghv9-86vm-4v8m, GHSA-m6qr-m48x-3xhh and GHSA-w3gc-668g-rf8f.
  Root dependency audit on December 5 reports zero findings after the update; this
  does not cover separate example lockfiles or the Forge workbench.
- Update the separate Support Desk registry example from MCPack 0.9.0 to the
  published 0.9.1 security patch and include its lockfile in the dependency-security
  workflow. Its move to 0.10.0 follows registry approval.

## 0.9.1 — security patch

- Update the MCP client/server SDK to 2.3.0 and raise AJV/Zod minimums; refresh the
  runtime lockfile to patched dependencies.
- Bound tool arguments before AJV validation and worker serialization: 10,000
  combined array elements/object members and 64 container levels by default.
  Applies to the embedded API, stdio and HTTP. Oversized inputs now fail with
  `INVALID_ARGUMENTS`; applications with larger legitimate payloads can configure
  the limits through runtime/HTTP options.
- Apply the configured HTTP body cap inside the SDK too; the patched SDK rejects
  JSON-RPC batches longer than 100 messages.
- Audit runtime dependencies on PRs, main pushes, weekly, and before npm staging;
  high/critical advisories and audit-service failures block the check. Keep full
  reports for review and propose dependency updates with Dependabot.

## 0.9.0

First non-prerelease distribution of the Node/Python runtime. Available on npm
only after the release tag has been staged and approved by the maintainer.
Version 0.x continues to allow API evolution; pin a version and review changes
before upgrading. This is not a 1.0 compatibility or universal capacity promise.

- Serve native tools, resources and prompts from one versioned manifest over
  stdio or stateless Streamable HTTP; embed the same runtime in another host.
- Persistent Node and Python workers with explicit environments, per-worker
  interpreters, opt-in bounded concurrency and FIFO waiting queues.
- Invocation deadlines, cancellation, bounded cleanup, diagnostic/output limits,
  crash isolation and opt-in bounded worker restart without operation replay.
- HTTP service-token or custom admission authorization, Host/Origin validation,
  request limits and liveness/readiness probes. TLS is provided by deployment ingress.
- Non-root Docker reference, reproducible benchmark harness, installed-package
  tests and Linux/Windows CI.
- Support Desk sample: Compose or Terraform/AWS, PostgreSQL/S3/refund simulator,
  mixed runtime tools and a Strands agent with deterministic evidence/approval checks.
- Numbered alpha and non-prerelease packages use staged npm trusted publishing,
  with manual maintainer approval; no permanent npm token is required in CI.

Known scope: trusted handler code, endpoint-level service identity, static
capabilities and text/JSON results. No built-in OAuth issuer, tenant identity
propagation, per-tool authorization, runtime sandbox, .NET or Go runner.
See the README, security policy and deployment guide before exposing a service.

## 0.1.0-alpha.1

Initial npm bootstrap publication. Development continued through reviewed PRs;
0.9.0 collects the runtime and deployment work completed since that alpha.
