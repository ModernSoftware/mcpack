# Workshop: an agent authenticates without a browser

Run this in the **MCPack repository**, not Forge or the gas repository. This workshop
uses an MCP client as the agent's transport; no LLM, database or paid inference is
needed. The agent host uses a client ID/secret to request a signed access token. It
caches the token and obtains another before expiry. Client credentials issue no
refresh token; renewal is another client-credentials grant.

Two machines (`agent-a`, `agent-b`) replace the previous fictional people. Their
identities do not imply a gas customer. [The validator contract](jwt.md) explains the
three token profiles, permissions and remaining application work.

## 1. Prepare and verify

In Git Bash, from your MCPack checkout:

```sh
git fetch origin
git switch feat/jwt-access-validation
git pull --ff-only
npm ci
if [ ! -d .venv ]; then
  uv venv .venv --python 3.12
fi
source .venv/Scripts/activate
npm run build
node --test --test-concurrency=1 test/jwt.test.mjs test/machine-client.test.mjs
```

On Linux/macOS use `source .venv/bin/activate`. Keep Python available in the terminal
that starts MCPack. Expected: all JWT and machine-client tests pass. They test real
cryptographic signatures with local synthetic issuers, including invalid tokens,
resource/scope rejection, key rotation/outages, concurrency and automatic renewal.

Complete regression checks:

```sh
npm test
npm run test:package
npm run format:check
npm run audit:dependencies
npm run release:check
```

## 2. Start the local token issuer (terminal A)

```sh
node examples/jwt-lab/serve-issuer.mjs
```

This loopback-only fixture listens at `http://localhost:5181/issuer`. It generates a
new private signing key in memory every time it starts, publishes the public key as
JWKS, and accepts two deliberately public lab credentials. No keys/tokens are saved.
The signed tokens imitate Cognito M2M claims (`sub === client_id`, `token_use=access`,
resource-specific custom scope, no `aud`). It is not an OAuth server for deployment.

## 3. Start protected MCPack (terminal B)

From the MCPack root, activate Python as in step 1, then:

```sh
node dist/cli.js serve examples/identity-lab/mcpack.json \
  --transport http --host localhost --port 5180 \
  --jwt-config examples/jwt-lab/jwt.json
```

This reuses the Node/Python identity tools, resources and prompts. The server can
stay quiet after startup: the probes provide verification output. Forge stays stopped.
The existing synthetic-token server on 5180 must be stopped first.

## 4. Exercise the machine flow (terminal C)

```sh
node examples/jwt-lab/probe.mjs agent-a
node examples/jwt-lab/probe.mjs agent-b
node examples/jwt-lab/probe.mjs both
```

Each local run checks tools/resources/prompts, forged metadata and the expected
machine principal. It waits about eight seconds and makes another call to demonstrate
automatic token renewal, then checks incorrect client secrets and scopes. `both`
connects both machines concurrently. Expect:

```text
agent-a / node: identidad de máquina verificada; sin token en la salida.
agent-a / python: identidad de máquina verificada; sin token en la salida.
agent-a: token renovado automáticamente; credenciales y scope incorrectos rechazados.
PASS: autenticación M2M sin navegador, identidad en Node/Python, recursos y prompts.
```

Output order varies for concurrent clients. The client does not retry a failed MCP
write automatically; renewal applies to the next request, avoiding duplicate orders.
Its example `fetch` wrapper is the component an agent host attaches to its MCP
transport. Secrets belong in that host's protected configuration, never in a prompt,
tool argument, browser widget or git commit.

Optional HTTP checks, without a token:

```sh
curl -i http://localhost:5180/mcp
curl http://localhost:5180/.well-known/oauth-protected-resource/mcp
```

Expect 401 with a `WWW-Authenticate` metadata link, then JSON describing the resource
and issuer. Stop terminals A/B with Ctrl+C. If you restart the issuer, also restart
MCPack (or wait for its key refresh cooldown), because the ephemeral signing key changed.

## 5. Optional real Cognito M2M rehearsal

This is the next manual provider acceptance gate, not an already completed test.
There is no browser login for the consuming agent. You use the AWS console once to
provision its credentials. **Cognito M2M token requests are billed and have no free
tier**; check [current pricing](https://aws.amazon.com/cognito/pricing/) before creating
the experiment. The local workshop above creates no AWS resources.

Use a disposable user pool in your chosen region (for example us-east-1):

1. Create a resource server with identifier `http://localhost:5180/mcp` and a custom
   scope named `invoke`, yielding `http://localhost:5180/mcp/invoke`.
2. Create a confidential M2M app client with a generated secret, enable only the
   `client_credentials` OAuth grant and allow that custom scope. No human users,
   redirect URLs, Google configuration or `openid`/`profile` scopes are required.
3. Add a user-pool domain so `/oauth2/token` is available. Record the user-pool issuer
   (`https://cognito-idp.<region>.amazonaws.com/<pool-id>`) separately from the domain's
   token endpoint (`https://<domain>/oauth2/token`). They are different URLs.
4. Optionally create a second M2M app client to repeat isolation checks with another
   machine identity. Configure only clients intended for this MCP resource.

Create the ignored directory with `mkdir -p .jwt-lab`. Save `.jwt-lab/cognito.json`
with your public issuer/client settings:

```json
{
  "profile": "cognito-m2m",
  "issuer": "https://cognito-idp.us-east-1.amazonaws.com/REPLACE_POOL_ID",
  "jwksUri": "https://cognito-idp.us-east-1.amazonaws.com/REPLACE_POOL_ID/.well-known/jwks.json",
  "resource": "http://localhost:5180/mcp",
  "clientIds": ["REPLACE_CLIENT_ID"],
  "requiredScopes": ["http://localhost:5180/mcp/invoke"],
  "allowInsecureLoopback": true
}
```

The loopback exception is for the local MCP URL; AWS issuer/JWKS/token URLs stay HTTPS.
Do not add an `aud` requirement copied from the browser-login workshop: Cognito
client-credentials grants do not support resource binding. This explicit profile
instead requires the allowed machine client **and this resource's custom scope**.

Save `.jwt-lab/cognito.env` locally, replacing placeholders without sharing the secret:

```dotenv
MCPACK_MCP_URL=http://localhost:5180/mcp
MCPACK_ISSUER=https://cognito-idp.us-east-1.amazonaws.com/REPLACE_POOL_ID
MCPACK_TOKEN_URL=https://REPLACE_DOMAIN/oauth2/token
MCPACK_CLIENT_ID=REPLACE_CLIENT_ID
MCPACK_CLIENT_SECRET=REPLACE_CLIENT_SECRET
MCPACK_SCOPE=http://localhost:5180/mcp/invoke
```

Stop the local lab servers. Start MCPack in terminal B:

```sh
node dist/cli.js serve examples/identity-lab/mcpack.json \
  --transport http --host localhost --port 5180 \
  --jwt-config .jwt-lab/cognito.json
```

In terminal C:

```sh
node --env-file=.jwt-lab/cognito.env examples/jwt-lab/probe.mjs live
```

The client obtains a real Cognito token and verifies the machine principal through
Node/Python tools, resources and prompts. Live mode does not wait for Cognito's longer
expiry or deliberately request bad credentials. The local suite covers those cases
without repeated billable requests. To check the provider boundary, remove this
client ID from the MCP config (or replace the required scope with a different scope
under the same resource), restart MCPack and rerun; it must fail. Restore the correct
configuration and confirm it succeeds. A second app client uses its own env file.

Record the commit SHA, command summaries, region, expected machine subject and PASS/
FAIL outcomes. Do not share client secrets, Authorization headers, JWTs or env files.
Keep real-provider results separate from local cryptographic tests. No paid LLM is
involved. After testing, stop MCPack, delete the disposable app clients, domain,
resource server and user pool, and remove local credential files.

## 6. Return to the gas demo

Machine authentication proves which agent service called MCPack. It does not prove
which customer typed into the widget. Do not map every machine call to Ana, accept
a chat-provided customer ID as identity, or distribute an agent secret to browsers.
The customer flow still needs user authentication/delegation and server-side ownership
checks. Google federation and Okta are optional later examples, not v0.10.0 blockers.
