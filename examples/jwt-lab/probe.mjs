import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createClientCredentialsFetch, requestAccessToken } from './client-credentials.mjs';

const selection = process.argv[2] ?? 'both';
if (!['agent-a', 'agent-b', 'both', 'live'].includes(selection))
  throw new Error('Use agent-a, agent-b, both or live');
const live = selection === 'live';
const mcpUrl = live ? process.env.MCPACK_MCP_URL : 'http://localhost:5180/mcp';
const issuer = live ? process.env.MCPACK_ISSUER : 'http://localhost:5181/issuer';
if (!mcpUrl || !issuer) throw new Error('MCPACK_MCP_URL and MCPACK_ISSUER are required');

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
  const authentication = createClientCredentialsFetch(options);
  const client = new Client({ name: 'machine-identity-probe', version: '1' });
  try {
    await client.connect(
      new StreamableHTTPClientTransport(new URL(mcpUrl), { fetch: authentication.fetch }),
    );
    for (const runtime of ['node', 'python']) {
      const expected = { issuer, subject: id, clientId: id, scopes: options.scope.split(' ') };
      const result = await client.callTool({
        name: `whoami_${runtime}`,
        arguments: {},
        _meta: { principal: { subject: 'forged-user' } },
      });
      assert.deepEqual(result.structuredContent.principal, expected);
      assert.deepEqual(
        JSON.parse(
          (await client.readResource({ uri: `identity://lab/${runtime}` })).contents[0].text,
        ).principal,
        expected,
      );
      assert.deepEqual(
        JSON.parse(
          (await client.getPrompt({ name: `identity_${runtime}` })).messages[0].content.text,
        ).principal,
        expected,
      );
      console.log(`${id} / ${runtime}: identidad de máquina verificada; sin token en la salida.`);
    }
    if (!live) {
      const initial = authentication.tokenRequests();
      console.log(`${id}: esperando el vencimiento corto del laboratorio…`);
      await sleep(8200);
      const result = await client.callTool({ name: 'whoami_node', arguments: {} });
      assert.equal(result.structuredContent.principal.subject, id);
      assert.ok(authentication.tokenRequests() > initial);
      await assert.rejects(requestAccessToken({ ...options, clientSecret: 'wrong' }));
      await assert.rejects(requestAccessToken({ ...options, scope: 'other-api/read' }));
      console.log(
        `${id}: token renovado automáticamente; credenciales y scope incorrectos rechazados.`,
      );
    }
  } finally {
    await client.close();
  }
}

try {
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
} catch {
  console.error(
    'FAIL: revisa emisor, configuración, cliente/scope y servidor MCP. No se muestran tokens ni errores internos.',
  );
  process.exitCode = 1;
}
