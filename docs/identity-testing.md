# Test Workshop: trusted identity propagation

Start here when reviewing PR #46. The [identity contract](identity.md) explains the
API; this guide gives you commands and observable results. Run these in the **MCPack
repository**, separately from the gas demo and Forge. No AWS/Cognito account, model,
database or running Forge is needed.

This stage tests **propagation of an already authenticated identity**. The local lab
recognizes two fixed synthetic bearer tokens and creates the corresponding principal.
It does not verify JWT signatures or test Cognito. The next stage will replace this
synthetic authentication with a real JWT/JWKS verifier.

## 1. Prepare the branch

From your MCPack checkout in Git Bash:

```sh
git fetch origin
git switch feat/trusted-call-identity
git pull --ff-only
npm ci

if [ ! -d .venv ]; then
  uv venv .venv --python 3.12
fi
source .venv/Scripts/activate
python --version

npm run build
```

On Linux/macOS, activate with `source .venv/bin/activate` instead. MCPack's Python
runner uses only the standard library; nothing needs installing into this environment.
Keep it activated in the terminal that starts the host. These commands build the PR's
source into local `dist/`, which the lab imports directly.

## 2. Run the automated identity tests

```sh
node --test --test-concurrency=1 test/identity.test.mjs
```

Expected: **19 passed, zero failed**. They start/stop their own hosts and workers.

| Test area                   | What passing establishes                                                                        |
| --------------------------- | ----------------------------------------------------------------------------------------------- |
| Node and Python             | Each tool/resource/prompt receives the correct principal. Python sync handlers are covered too. |
| Concurrent users            | Ana/A and Luis/B style clients retain separate identities while sharing workers.                |
| Queues and mutation         | A queued call retains its original identity even if the caller changes its original object.     |
| Cancellation/deadline/crash | Retired calls are not replayed; replacement workers do not inherit a previous user.             |
| Spoofing                    | Arguments, `_meta` and client identity headers cannot populate the trusted principal.           |
| Required identity           | Missing/malformed principal is rejected before handler dispatch.                                |
| Compatibility               | Anonymous local and boolean service-token modes still work without inventing a user.            |
| Both HTTP protocol modes    | Modern and legacy clients get the same isolation guarantees.                                    |

For the complete checks, also run:

```sh
npm test
npm run test:package
npm run format:check
npm run audit:dependencies
```

The current complete suite has 140 tests. Audit findings can change over time; report
any failure rather than assuming an earlier clean scan still applies.

## 3. Start the interactive lab

In terminal A, from the MCPack root with the Python environment activated:

```sh
node examples/identity-lab/serve.mjs
```

It listens only on loopback at **http://localhost:5180/mcp**, with
`requirePrincipal: true`. Leave this terminal running.

| Authorization header       | Host decision                     | Expected outcome                              |
| -------------------------- | --------------------------------- | --------------------------------------------- |
| `Bearer demo-ana`          | Principal with subject `ana`      | Allowed                                       |
| `Bearer demo-luis`         | Principal with subject `luis`     | Allowed                                       |
| No header                  | Denied                            | HTTP 401                                      |
| `Bearer incorrecto`        | Denied                            | HTTP 401                                      |
| `Bearer demo-service-only` | Boolean `true`, no user principal | HTTP 401, because this host requires identity |

These tokens are deliberately public, fictional test data. The lab echoes synthetic
identity for learning and belongs on loopback, not a public endpoint. Real handlers
should return their business result and enforce customer ownership server-side.

## 4. Call it as Ana and Luis

In terminal B, from the same repository root:

```sh
node examples/identity-lab/probe.mjs ana
node examples/identity-lab/probe.mjs luis
node examples/identity-lab/probe.mjs both
```

The probe uses the official MCP client, handles protocol setup and makes no model
calls. `both` connects both users concurrently. Each run verifies both tools, both
resources and both prompts, rejects a supplied `customer_id`, checks that a forged
principal in `_meta` cannot change the user, and checks all three HTTP 401 cases.

For Ana's Node tool, you should see:

```json
{
  "synthetic": true,
  "runtime": "node",
  "principal": {
    "issuer": "urn:mcpack:identity-lab",
    "subject": "ana",
    "clientId": "identity-lab",
    "scopes": ["identity:read"]
  }
}
```

The Python result changes `runtime` to `python`. Luis's results have `subject: luis`.
Each successful probe finishes with:

```text
PASS: herramientas, recursos, prompts, aislamiento y rechazos de autenticación.
```

For an optional visual rehearsal, connect your MCP Inspector using Streamable HTTP,
the URL above and one of the Authorization headers. Call `whoami_node` and
`whoami_python` with `{}`; read `identity://lab/node` and `identity://lab/python`;
retrieve prompts `identity_node` and `identity_python` without arguments. Reconnect
with the other token and verify the subject changes. Typing a customer number in the
tool input never authenticates that customer. The command-line probes already cover
these checks if your Inspector's token configuration is inconvenient.

## 5. What to inspect and report

- `examples/identity-lab/serve.mjs`: the host maps each synthetic token to a principal.
- `examples/identity-lab/handlers.mjs`: Node reads `call.principal`.
- `examples/identity-lab/handlers.py`: Python reads `call.principal["subject"]`.
- Factory configuration has no current user. The per-call context carries identity.

Share `git rev-parse HEAD`, test summaries and the three probe outputs. No real token
or credentials are needed. Stop terminal A with Ctrl+C when finished; there is no
database or cloud resource to tear down.

If startup cannot find Python, check `python --version` in terminal A and activate
the virtual environment there. If port 5180 is occupied, stop your previous lab host.
If a probe reports 401 for a valid lab token, verify that it is talking to this lab
host on 5180. The gas server on 5173/5174 still uses its existing identity configuration.

Acceptance of this workshop establishes identity transport and isolation. JWT
verification, application permission checks, the gas `(issuer, subject)` customer
mapping and Forge's authenticated export path are subsequent integration work.
