# MCPack and Modern MCP Forge roadmap

This is a direction of travel, not a delivery-date commitment. Track implementation
through issues and reviewed PRs in each repository.

## v0.9.0 scope — implemented and frozen

- Manifest/handler/error contracts and persistent Node/Python workers.
- Stdio and stateless Streamable HTTP, embedding API and installed-package tests.
- Bounded opt-in concurrency, FIFO queues, deadlines, cancellation, shutdown,
  output/diagnostic limits and opt-in worker recovery without operation replay.
- Service-token/custom admission auth, Host/Origin checks, probes and request limits.
- Linux/Windows CI, Docker reference, reproducible benchmarks and staged publishing.
- Support Desk local/AWS sample, 10K orders, S3 evidence, refund simulator and
  deterministic agent approval/reconciliation tests.
- Forge native integration prototype verified; this is not yet its final project UI.

## v0.10.0 — trusted identity and JWT validation

- Bounded, immutable, per-invocation identity in Node/Python tools, resources and prompts.
- Explicit required-principal mode and compatible local/service-token modes.
- JWT/JWKS validation, resource-scoped authorization, protected-resource metadata
  and CLI/HTTP host configuration with bounded key retrieval and safe errors.
- Synthetic signed-token M2M lab, renewal, concurrent isolation and adversarial tests.
- User-run Cognito M2M acceptance, recorded in the [workshop](jwt-testing.md), plus
  safe diagnostics and app-client scope configuration guidance.

The [0.10.0 release preparation](releases/v0.10.0.md) keeps publication separate
from provider acceptance. After staging and maintainer approval, update consumer
pins and retain source-built compatibility tests. Collect sustained-load, full
process-tree memory, restart and rolling-update evidence separately.

## MCPack follow-up

1. .NET runner with contract, cancellation, framing, lifecycle and packaging parity.
2. Go runner with the same acceptance criteria.
3. Extend provider interoperability and broader MCP capabilities against actual
   consumer needs. Application authorization and tenant/customer mapping remain
   separate from identity propagation; a service token does not establish a user.
4. Consider worker pools, memory controls and operational tooling only with measured
   requirements and explicit failure semantics.

## Forge follow-up

Work lives in [Modern MCP Forge](https://github.com/ModernSoftware/modern-mcp-forge).
The gas-demo workshops exercise native authoring, tests, prompts/resources and
standalone export. Next work includes:

1. Pin released MCPack 0.10.0 and integrate JWT configuration/trusted identity in the
   host and exported launch configuration. Preserve standalone parity and ownership.
2. Finish the tracked dependency remediation with functional and export checks.
3. Improve test-case authoring, response assertions and setup hooks.
4. Complete the gas demo's authenticated customer mapping and AWS/Terraform
   walkthrough, then produce the article and promotional video.

External MCP/bridge aggregation remains Forge's responsibility. MCPack manifests
and deployments remain native-only; .NET/Go are deferred beyond v0.10.0.
