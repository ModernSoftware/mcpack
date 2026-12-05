# Dependency review — December 5, 2026

Reviewed all 14 open MCPack and 11 open Forge Dependabot PRs: proposed dependency or
workflow changes, recorded CI outcomes, and relevant failing job logs. Historical
green checks from November are not evidence that today's advisory set is clear.
No dependency PR was merged based only on those old checks.

## MCPack

| PR  | Update                 | Decision                                                                                                                                                        |
| --- | ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| #27 | setup-node 7           | Keep: useful runner maintenance; refresh/test with other Actions upgrades.                                                                                      |
| #28 | setup-terraform 4      | Keep: useful CI maintenance, separate from identity runtime.                                                                                                    |
| #29 | checkout 7             | Keep: investigate the recorded Forge integration failure before merging.                                                                                        |
| #30 | setup-python 7         | Keep: useful runner maintenance; refresh/test with other Actions upgrades.                                                                                      |
| #31 | upload-artifact 7      | Keep: useful runner/artifact maintenance, with retention/download checks.                                                                                       |
| #32 | Prettier 3.9.10        | Keep: optional tested formatting update, not a security fix.                                                                                                    |
| #33 | pg 8.23.1 (example)    | Keep: applicable maintenance update; rerun the Support Desk checks.                                                                                             |
| #34 | Node 26 typings        | Closed: retain the minimum supported Node 22 API surface while supporting Node 22/24. Revisit with the runtime support policy.                                  |
| #35 | MCP server SDK 2.4     | Keep: evaluate together with #36 after the identity baseline; not superseded by this implementation.                                                            |
| #36 | MCP client SDK 2.4     | Keep: evaluate with #35 and protocol/export regressions.                                                                                                        |
| #39 | TypeScript 7           | Closed: package-only bump fails compilation on all four supported OS/Node CI combinations. Needs an intentional compiler/tsconfig migration.                    |
| #40 | S3 client (example)    | Keep: useful SDK maintenance; rerun the example checks.                                                                                                         |
| #42 | MCPack 0.9.1 (example) | Keep: the example still consumes 0.9.0; this patch pin is relevant, not redundant.                                                                              |
| #44 | Strands 1.68 (example) | Keep: repair the hash-locked Windows dependency set before merging. The failing job requires `pywin32>=311` transitively from MCP, without an exact pin/hashes. |

TypeScript evidence: [CI run](https://github.com/ModernSoftware/mcpack/actions/runs/43473704406)
shows missing Node globals/modules and related type errors. Strands evidence:
[Support Desk run](https://github.com/ModernSoftware/mcpack/actions/runs/47290396287).
Closures explain their rationale in the PR body; no audit gate or Dependabot security
configuration was disabled.

The fresh root audit found `cross-spawn` 7.0.6 under the development MCP client with
critical/high Windows advisories:

- [GHSA-ghv9-86vm-4v8m](https://github.com/advisories/GHSA-ghv9-86vm-4v8m)
- [GHSA-m6qr-m48x-3xhh](https://github.com/advisories/GHSA-m6qr-m48x-3xhh)
- [GHSA-w3gc-668g-rf8f](https://github.com/advisories/GHSA-w3gc-668g-rf8f)

Updating that permitted transitive dependency to 7.1.2 changes only the root lockfile.
The new root audit reports zero findings. This is not an audit of the independent
Support Desk lockfiles or Forge, and it is not proof of absence of application defects.

## Modern MCP Forge

| PR  | Update                     | Decision                                                                                                                                                                        |
| --- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| #31 | docker/login-action 4      | Keep for the tested container-workflow maintenance batch.                                                                                                                       |
| #32 | docker/build-push-action 7 | Keep; inspect recorded CI failure while updating workflows. Docker job itself previously passed.                                                                                |
| #33 | Svelte Vite plugin 7.3.1   | Keep and coordinate with the security framework migration.                                                                                                                      |
| #34 | Ollama SDK 4.6.3           | Keep: applicable provider maintenance; test agent tool execution.                                                                                                               |
| #35 | attest-build-provenance 4  | Keep: useful provenance/runner maintenance.                                                                                                                                     |
| #36 | docker/metadata-action 6   | Keep for container-workflow maintenance.                                                                                                                                        |
| #37 | SvelteKit 3.2              | Keep: relevant to security issue #43; package-only bump fails with `config_file_unsupported`. Must migrate configuration and test compatible adapter/plugin versions.           |
| #38 | docker/setup-qemu-action 4 | Keep for multi-architecture container maintenance.                                                                                                                              |
| #39 | TypeScript 7               | Closed: Svelte checks require both TypeScript 6 and 7 in the current setup. Forge already has the 7 alias; replacing primary TypeScript 6 breaks checks on all three platforms. |
| #40 | Anthropic SDK 4.0.104      | Keep: applicable provider maintenance; rerun tool/agent checks.                                                                                                                 |
| #41 | json-schema-faker 0.6.4    | Keep: applicable sample-data maintenance; rerun schema/sample tests.                                                                                                            |

Evidence: [TypeScript CI](https://github.com/ModernSoftware/modern-mcp-forge/actions/runs/43882780977),
[SvelteKit CI](https://github.com/ModernSoftware/modern-mcp-forge/actions/runs/43882774692).
The manually authored Forge export-helper PR #42 is not a Dependabot PR and was not
closed. Forge security remediation remains tracked in
[Forge #43](https://github.com/ModernSoftware/modern-mcp-forge/issues/43), before a new
promoted release/public deployment. These 22 retained maintenance PRs are not all
blockers for the identity implementation, but closing them as unnecessary would
discard useful pending work.
