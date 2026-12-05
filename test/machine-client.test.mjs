import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { serveHttp } from '../dist/index.js';
import { startLabIssuer } from '../examples/jwt-lab/issuer.mjs';
import {
  createClientCredentialsFetch,
  requestAccessToken,
} from '../examples/jwt-lab/client-credentials.mjs';

function runLiveProbe(env) {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [fileURLToPath(new URL('../examples/jwt-lab/probe.mjs', import.meta.url)), 'live'],
      {
        env: { ...process.env, ...env },
        timeout: 15000,
      },
      (error, stdout, stderr) => resolve({ code: error?.code ?? 0, output: stdout + stderr }),
    );
  });
}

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
  const liveEnvironment = {
    MCPACK_MCP_URL: host.url,
    MCPACK_TOKEN_URL: issuer.tokenUrl,
    MCPACK_ISSUER: issuer.issuer,
    MCPACK_SCOPE: issuer.scope,
    MCPACK_CLIENT_ID: options.clientId,
    MCPACK_CLIENT_SECRET: options.clientSecret,
  };
  const success = await runLiveProbe(liveEnvironment);
  assert.equal(success.code, 0, success.output);
  assert.match(success.output, /PASS:/);
  assert.match(success.output, /live \/ python/);
  assert.doesNotMatch(success.output, /lab-a-only|eyJ|Authorization/);
  const mismatch = await runLiveProbe({
    ...liveEnvironment,
    MCPACK_ISSUER: 'urn:wrong-expected-issuer',
  });
  assert.equal(mismatch.code, 1);
  assert.match(mismatch.output, /tool_node_identity/);
  assert.match(mismatch.output, /obtained/);
  assert.doesNotMatch(mismatch.output, /urn:wrong-expected-issuer|AssertionError|lab-a-only/);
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

test('token diagnostics allowlist OAuth codes and bound/redact all response bodies', async (t) => {
  const secret = 'private-secret-must-not-appear';
  let status = 400;
  let body;
  const server = createServer((_req, res) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const options = {
    tokenUrl: `http://127.0.0.1:${server.address().port}/token`,
    clientId: 'agent-a',
    clientSecret: secret,
    scope: 'demo/invoke',
    allowInsecureLoopback: true,
  };
  for (const [httpStatus, responseBody, code] of [
    [
      400,
      JSON.stringify({ error: 'invalid_scope', error_description: secret, access_token: secret }),
      'invalid_scope',
    ],
    [401, JSON.stringify({ error: 'invalid_client', error_description: secret }), 'invalid_client'],
    [400, JSON.stringify({ error: secret }), 'http_error'],
    [502, `<html>${secret}</html>`, 'http_error'],
    [
      400,
      JSON.stringify({ error: 'invalid_scope', error_description: secret.repeat(4000) }),
      'http_error',
    ],
    [200, JSON.stringify({ access_token: secret }), 'invalid_response'],
  ]) {
    status = httpStatus;
    body = responseBody;
    await assert.rejects(requestAccessToken(options), (error) => {
      assert.deepEqual(error.diagnostic, { code, httpStatus });
      assert.doesNotMatch(
        `${error.stack}${JSON.stringify(error)}`,
        /private-secret-must-not-appear/,
      );
      assert.equal(error.cause, undefined);
      return true;
    });
  }
});

test('probe distinguishes token rejection from MCP 401/403/503 without exposing responses', async (t) => {
  const issuer = await startLabIssuer({ port: 0 });
  let status = 403;
  const server = createServer((_req, res) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'private-server-detail-must-not-appear' }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await issuer.close();
  });
  const env = {
    MCPACK_MCP_URL: `http://127.0.0.1:${server.address().port}/mcp`,
    MCPACK_TOKEN_URL: issuer.tokenUrl,
    MCPACK_ISSUER: issuer.issuer,
    MCPACK_CLIENT_ID: 'agent-a',
    MCPACK_CLIENT_SECRET: 'lab-a-only',
    MCPACK_SCOPE: issuer.scope,
  };
  const rejected = await runLiveProbe({ ...env, MCPACK_SCOPE: 'wrong/scope' });
  assert.equal(rejected.code, 1);
  assert.match(rejected.output, /"token":\{"code":"invalid_scope","httpStatus":400\}/);
  assert.match(rejected.output, /"mcp":\{"code":"not_requested"\}/);
  for (const code of [401, 403, 503]) {
    status = code;
    const result = await runLiveProbe(env);
    assert.equal(result.code, 1);
    assert.match(result.output, /"token":\{"code":"obtained"\}/);
    assert.ok(result.output.includes(`"mcp":{"code":"http_error","httpStatus":${code}}`));
    assert.doesNotMatch(result.output, /private-server-detail|lab-a-only|eyJ|Authorization/);
  }
});

test('network diagnostics retain only recognized codes for token and MCP requests', async (t) => {
  const options = {
    mcpUrl: 'http://localhost:5180/mcp',
    tokenUrl: 'http://localhost:5181/token',
    clientId: 'agent-a',
    clientSecret: 'private-secret',
    scope: 'demo/invoke',
    allowInsecureLoopback: true,
  };
  let networkError = new Error('private-secret', {
    cause: { code: 'ENOTFOUND', message: 'private-secret' },
  });
  const mock = t.mock.method(globalThis, 'fetch', async () => {
    throw networkError;
  });
  await assert.rejects(requestAccessToken(options), (error) => {
    assert.deepEqual(error.diagnostic, { code: 'ENOTFOUND' });
    assert.doesNotMatch(error.stack + JSON.stringify(error), /private-secret/);
    return true;
  });
  networkError = new Error('private-secret', { cause: { code: 'private-secret' } });
  await assert.rejects(
    requestAccessToken(options),
    (error) => error.diagnostic.code === 'network_error',
  );
  let calls = 0;
  mock.mock.mockImplementation(async () => {
    if (calls++ === 0)
      return Response.json({
        access_token: 'synthetic.token.only',
        token_type: 'Bearer',
        expires_in: 60,
      });
    throw new DOMException('private-secret', 'TimeoutError');
  });
  const auth = createClientCredentialsFetch(options);
  await assert.rejects(auth.fetch(options.mcpUrl), /MCP request failed/);
  assert.deepEqual(auth.diagnostics(), { token: { code: 'obtained' }, mcp: { code: 'timeout' } });
});
