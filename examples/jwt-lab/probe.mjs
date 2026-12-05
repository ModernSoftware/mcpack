import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createClientCredentialsFetch, requestAccessToken } from './client-credentials.mjs';

const selection = process.argv[2] ?? 'both';
const live = selection === 'live';
const mcpUrl = live ? process.env.MCPACK_MCP_URL : 'http://localhost:5180/mcp';
const issuer = live ? process.env.MCPACK_ISSUER : 'http://localhost:5181/issuer';

class ProbeFailure extends Error {
  constructor(diagnostic) {
    super('Machine identity probe failed');
    this.diagnostic = diagnostic;
  }
}

async function probe(id) {
  const options = {
    mcpUrl,
    tokenUrl: live ? process.env.MCPACK_TOKEN_URL : `${issuer}/token`,
    clientId: id,
    clientSecret: live
      ? process.env.MCPACK_CLIENT_SECRET
      : id === 'agent-a'
        ? 'lab-a-only'
        : 'lab-b-only',
    scope: live ? process.env.MCPACK_SCOPE : `${mcpUrl}/invoke`,
    allowInsecureLoopback: true,
  };
  let authentication;
  let stage = 'configuration';
  const label = live ? 'live' : id;
  const client = new Client({ name: 'machine-identity-probe', version: '1' });
  try {
    authentication = createClientCredentialsFetch(options);
    stage = 'mcp_connect';
    await client.connect(
      new StreamableHTTPClientTransport(new URL(mcpUrl), { fetch: authentication.fetch }),
    );
    for (const runtime of ['node', 'python']) {
      const expected = { issuer, subject: id, clientId: id, scopes: options.scope.split(' ') };
      stage = `tool_${runtime}`;
      const result = await client.callTool({
        name: `whoami_${runtime}`,
        arguments: {},
        _meta: { principal: { subject: 'forged-user' } },
      });
      stage = `tool_${runtime}_identity`;
      assert.deepEqual(result.structuredContent.principal, expected);
      stage = `resource_${runtime}`;
      const resource = await client.readResource({ uri: `identity://lab/${runtime}` });
      stage = `resource_${runtime}_identity`;
      assert.deepEqual(JSON.parse(resource.contents[0].text).principal, expected);
      stage = `prompt_${runtime}`;
      const prompt = await client.getPrompt({ name: `identity_${runtime}` });
      stage = `prompt_${runtime}_identity`;
      assert.deepEqual(JSON.parse(prompt.messages[0].content.text).principal, expected);
      console.log(
        `${label} / ${runtime}: identidad de máquina verificada; sin token en la salida.`,
      );
    }
    if (!live) {
      stage = 'local_renewal';
      const initial = authentication.tokenRequests();
      console.log(`${id}: esperando el vencimiento corto del laboratorio…`);
      await sleep(8200);
      const result = await client.callTool({ name: 'whoami_node', arguments: {} });
      assert.equal(result.structuredContent.principal.subject, id);
      assert.ok(authentication.tokenRequests() > initial);
      stage = 'local_negative_checks';
      await assert.rejects(requestAccessToken({ ...options, clientSecret: 'wrong' }));
      await assert.rejects(requestAccessToken({ ...options, scope: 'other-api/read' }));
      console.log(
        `${id}: token renovado automáticamente; credenciales y scope incorrectos rechazados.`,
      );
    }
  } catch {
    // Snapshot before closing the client: DELETE/cleanup must not overwrite the failure.
    throw new ProbeFailure({ stage, ...authentication?.diagnostics() });
  } finally {
    await client.close().catch(() => {});
  }
}

try {
  if (!['agent-a', 'agent-b', 'both', 'live'].includes(selection) || !mcpUrl || !issuer)
    throw new ProbeFailure({ stage: 'configuration' });
  await Promise.all(
    (live
      ? [process.env.MCPACK_CLIENT_ID]
      : selection === 'both'
        ? ['agent-a', 'agent-b']
        : [selection]
    ).map(probe),
  );
  console.log(
    'PASS: autenticación M2M sin navegador, identidad en Node/Python, recursos y prompts.',
  );
} catch (error) {
  console.error(
    'Diagnóstico seguro:',
    JSON.stringify(error instanceof ProbeFailure ? error.diagnostic : { stage: 'probe' }),
  );
  console.error(
    'FAIL: consulta docs/jwt-testing.md según la etapa y el código. No se muestran tokens, secretos ni errores internos.',
  );
  process.exitCode = 1;
}
