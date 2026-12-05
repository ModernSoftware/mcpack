import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { serveHttp } from '../dist/index.js';
import { startLabIssuer } from '../examples/jwt-lab/issuer.mjs';
import {
  createClientCredentialsFetch,
  requestAccessToken,
} from '../examples/jwt-lab/client-credentials.mjs';

test('agent obtains signed M2M tokens without a browser, isolates machines and renews before next call', async (t) => {
  const issuer = await startLabIssuer({ port: 0, lifetimeSeconds: 3 });
  let host;
  const clients = [];
  t.after(async () => {
    for (const c of clients) await c.close();
    await host?.close();
    await issuer.close();
  });
  host = await serveHttp(
    fileURLToPath(new URL('../examples/identity-lab/mcpack.json', import.meta.url)),
    {
      port: 0,
      jwt: {
        profile: 'cognito-m2m',
        issuer: issuer.issuer,
        jwksUri: `${issuer.issuer}/.well-known/jwks.json`,
        resource: 'http://localhost:5180/mcp',
        requiredScopes: [issuer.scope],
        clientIds: ['agent-a', 'agent-b'],
        allowInsecureLoopback: true,
        clockToleranceSeconds: 0,
      },
    },
  );
  const options = {
    tokenUrl: issuer.tokenUrl,
    scope: issuer.scope,
    mcpUrl: host.url,
    clientId: 'agent-a',
    clientSecret: 'lab-a-only',
    allowInsecureLoopback: true,
  };
  const auth = [];
  for (const [id, secret] of [
    ['agent-a', 'lab-a-only'],
    ['agent-b', 'lab-b-only'],
  ]) {
    const authentication = createClientCredentialsFetch({
      ...options,
      clientId: id,
      clientSecret: secret,
    });
    auth.push(authentication);
    const client = new Client({ name: id, version: '1' });
    clients.push(client);
    await client.connect(
      new StreamableHTTPClientTransport(new URL(host.url), { fetch: authentication.fetch }),
    );
  }
  await Promise.all(
    clients.map(async (client, i) => {
      for (const runtime of ['node', 'python']) {
        const r = await client.callTool({ name: `whoami_${runtime}`, arguments: {} });
        assert.equal(r.structuredContent.principal.subject, i ? 'agent-b' : 'agent-a');
      }
    }),
  );
  const initial = auth[0].tokenRequests();
  await sleep(3100);
  await clients[0].callTool({ name: 'whoami_node', arguments: {} });
  assert.ok(auth[0].tokenRequests() > initial);
  for (const change of [{ clientSecret: 'incorrect-private-secret' }, { scope: 'other/read' }]) {
    await assert.rejects(
      requestAccessToken({ ...options, ...change }),
      (e) =>
        !e.message.includes('incorrect-private-secret') &&
        e.message.startsWith('Token request failed'),
    );
  }
  await assert.rejects(auth[0].fetch('https://other.example/mcp'), /outside the configured/);
  await assert.rejects(auth[0].fetch(`${host.url}?access_token=private`), /outside the configured/);
});

test('machine transport shares pending token requests and never retries a rejected write', async (t) => {
  const issuer = await startLabIssuer({ port: 0 });
  let writes = 0;
  const server = createServer((_request, response) => {
    writes++;
    response.writeHead(401);
    response.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await issuer.close();
  });
  const mcpUrl = `http://127.0.0.1:${server.address().port}/mcp`;
  const auth = createClientCredentialsFetch({
    mcpUrl,
    tokenUrl: issuer.tokenUrl,
    clientId: 'agent-a',
    clientSecret: 'lab-a-only',
    scope: issuer.scope,
    allowInsecureLoopback: true,
  });
  await Promise.all(
    Array.from({ length: 3 }, () => auth.fetch(mcpUrl, { method: 'POST', body: 'write' })),
  );
  assert.equal(writes, 3);
  assert.equal(auth.tokenRequests(), 1);
  await auth.fetch(mcpUrl, { method: 'POST', body: 'next-write' });
  assert.equal(writes, 4);
  assert.equal(auth.tokenRequests(), 2);
});
