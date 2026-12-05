// Official MCP client: no model, cloud account, database or Forge needed.
import assert from 'node:assert/strict';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

const selection = process.argv[2] ?? 'both';
if (!['ana', 'luis', 'both'].includes(selection)) throw new Error('Use ana, luis or both.');
const url = new URL('http://localhost:5180/mcp');

async function probe(subject) {
  const client = new Client({ name: `identity-lab-${subject}`, version: '1' });
  try {
    await client.connect(
      new StreamableHTTPClientTransport(url, {
        requestInit: { headers: { authorization: `Bearer demo-${subject}` } },
      }),
    );
    const expected = {
      issuer: 'urn:mcpack:identity-lab',
      subject,
      clientId: 'identity-lab',
      scopes: ['identity:read'],
    };
    for (const runtime of ['node', 'python']) {
      const result = await client.callTool({ name: `whoami_${runtime}`, arguments: {} });
      assert.deepEqual(result.structuredContent.principal, expected);
      console.log(`${subject} / ${runtime}: ${JSON.stringify(result.structuredContent)}`);
      const resource = await client.readResource({ uri: `identity://lab/${runtime}` });
      assert.deepEqual(JSON.parse(resource.contents[0].text).principal, expected);
      const prompt = await client.getPrompt({ name: `identity_${runtime}` });
      assert.deepEqual(JSON.parse(prompt.messages[0].content.text).principal, expected);
      // Tool arguments do not select the authenticated customer.
      await assert.rejects(
        client.callTool({ name: `whoami_${runtime}`, arguments: { customer_id: 'otra-persona' } }),
        (error) => error.code === -32602,
      );
      const forged = await client.callTool({
        name: `whoami_${runtime}`,
        arguments: {},
        _meta: { principal: { subject: 'otra-persona' } },
      });
      assert.deepEqual(forged.structuredContent.principal, expected);
    }
  } finally {
    await client.close();
  }
}

await Promise.all((selection === 'both' ? ['ana', 'luis'] : [selection]).map(probe));
for (const authorization of [undefined, 'Bearer incorrecto', 'Bearer demo-service-only']) {
  const response = await fetch(url, {
    method: 'POST',
    headers: authorization ? { authorization } : {},
  });
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: 'Unauthorized' });
}
console.log('PASS: herramientas, recursos, prompts, aislamiento y rechazos de autenticación.');
