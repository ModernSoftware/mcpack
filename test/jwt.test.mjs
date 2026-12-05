import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, copyFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createJwtAuthorizer, JwtAuthorizationError, serveHttp } from '../dist/index.js';

const pairs = await Promise.all([
  generateKeyPair('RS256'),
  generateKeyPair('RS256'),
  generateKeyPair('ES256'),
]);
const jwks = await Promise.all(
  pairs.map(async ({ publicKey }, i) => ({
    ...(await exportJWK(publicKey)),
    kid: String(i),
    alg: i === 2 ? 'ES256' : 'RS256',
    use: 'sig',
  })),
);
const exec = promisify(execFile);
const rejection = (code) => (error) =>
  error instanceof JwtAuthorizationError && error.code === code && error.message === code;

async function fixture(t) {
  const state = { requests: 0, keys: [jwks[0]], mode: 'ok', delay: 0 };
  const server = createServer(async (_req, res) => {
    state.requests++;
    if (state.delay) await sleep(state.delay);
    if (res.destroyed) return;
    if (state.mode === 'hang') {
      res.writeHead(200);
      res.write('{');
      return;
    }
    if (state.mode === 'redirect') {
      res.writeHead(302, { location: 'http://127.0.0.1:1/private' });
      res.end();
      return;
    }
    if (state.mode === 'failure') {
      res.writeHead(500);
      res.end('private upstream message');
      return;
    }
    res.setHeader('content-type', 'application/json');
    res.end(
      state.mode === 'invalid'
        ? 'not JSON'
        : state.mode === 'large'
          ? 'x'.repeat(262145)
          : JSON.stringify({ keys: state.keys }),
    );
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const issuer = `http://127.0.0.1:${server.address().port}/issuer`;
  const resource = 'http://localhost:5180/mcp';
  const options = {
    issuer,
    resource,
    jwksUri: `${issuer}/.well-known/jwks.json`,
    requiredScopes: [`${resource}/invoke`],
    clientIds: ['agent-a', 'agent-b'],
    allowInsecureLoopback: true,
    clockToleranceSeconds: 0,
    jwksCooldownMs: 100,
  };
  const mint = (claims = {}, header = {}, keyIndex = 0) => {
    const now = Math.floor(Date.now() / 1000);
    return new SignJWT({
      iss: issuer,
      sub: 'agent-a',
      client_id: 'agent-a',
      aud: resource,
      scope: options.requiredScopes.join(' '),
      iat: now,
      exp: now + 300,
      ...claims,
    })
      .setProtectedHeader({
        alg: keyIndex === 2 ? 'ES256' : 'RS256',
        kid: String(keyIndex),
        typ: 'at+jwt',
        ...header,
      })
      .sign(pairs[keyIndex].privateKey);
  };
  const request = (token, signal = new AbortController().signal) => ({
    headers: new Headers(token ? { authorization: `Bearer ${token}` } : {}),
    url: new URL(resource),
    method: 'POST',
    signal,
  });
  return { options, mint, request, state };
}

test('JWT configuration fails closed and never silently enables insecure or ambiguous modes', async (t) => {
  const f = await fixture(t);
  for (const change of [
    { allowInsecureLoopback: false },
    { issuer: 'http://remote.example/issuer' },
    { issuer: 'https://user:password@example.com/issuer' },
    { jwksUri: 'https://example.com/keys#fragment' },
    { resource: 'https://example.com/mcp?token=x' },
    { algorithms: ['HS256'] },
    { requiredScopes: [] },
    { requiredScopes: ['bad scope'] },
    { unknown: true },
    { profile: 'cognito-m2m', clientIds: undefined },
    { profile: 'cognito-m2m', requiredScopes: ['another-api/read'] },
    { profile: 'cognito-access', jwksUri: 'https://elsewhere.example/keys' },
    { profile: 'cognito-m2m', algorithms: ['ES256'] },
  ])
    assert.throws(() => createJwtAuthorizer({ ...f.options, ...change }));
  assert.equal(f.state.requests, 0);
  const authorize = createJwtAuthorizer(f.options);
  const token = await f.mint();
  f.options.clientIds.length = 0;
  f.options.requiredScopes.push('new');
  assert.equal((await authorize(f.request(token))).principal.subject, 'agent-a');
});

test('verified JWT fields become a bounded immutable principal; extra claims never propagate', async (t) => {
  const f = await fixture(t),
    authorize = createJwtAuthorizer(f.options);
  const result = await authorize(
    f.request(
      await f.mint({ email: 'private@example.com', customer_id: 'forged', roles: ['admin'] }),
    ),
  );
  assert.deepEqual(result.principal, {
    issuer: f.options.issuer,
    subject: 'agent-a',
    clientId: 'agent-a',
    scopes: f.options.requiredScopes,
  });
  assert.ok(Object.isFrozen(result.principal));
  assert.ok(Object.isFrozen(result.principal.scopes));
  assert.equal(await authorize(f.request()), false);
});

test('invalid signed claims, ID tokens and wrong algorithms never authenticate', async (t) => {
  const f = await fixture(t),
    authorize = createJwtAuthorizer(f.options);
  const now = Math.floor(Date.now() / 1000);
  for (const claims of [
    { iss: 'https://wrong.example/issuer' },
    { aud: 'another-api' },
    { aud: undefined },
    { exp: now - 1 },
    { exp: undefined },
    { exp: 'tomorrow' },
    { exp: now - 2, iat: now - 1 },
    { nbf: now + 60 },
    { iat: now + 60 },
    { iat: undefined },
    { sub: undefined },
    { sub: 'x'.repeat(257) },
    { client_id: 'unapproved' },
    { client_id: undefined },
    { token_use: 'id' },
    { scope: 'bad\nvalue' },
  ])
    await assert.rejects(authorize(f.request(await f.mint(claims))), rejection('invalid_token'));
  for (const header of [
    { typ: 'JWT' },
    { typ: undefined },
    { kid: undefined },
    { jku: 'http://127.0.0.1:1/keys' },
    { jwk: jwks[0] },
    { x5u: 'https://untrusted.example' },
  ]) {
    await assert.rejects(
      authorize(f.request(await f.mint({}, header))),
      rejection('invalid_token'),
    );
  }
  f.state.keys = [jwks[2]];
  await assert.rejects(
    createJwtAuthorizer(f.options)(f.request(await f.mint({}, {}, 2))),
    rejection('invalid_token'),
  );
  const es = createJwtAuthorizer({ ...f.options, algorithms: ['ES256'] });
  assert.equal((await es(f.request(await f.mint({}, {}, 2)))).principal.subject, 'agent-a');
});

test('tampering, unsigned/symmetric tokens, oversized headers and query credentials are rejected', async (t) => {
  const f = await fixture(t),
    authorize = createJwtAuthorizer(f.options);
  const token = await f.mint(),
    parts = token.split('.');
  const altered = [
    parts[0],
    Buffer.from(
      JSON.stringify({ ...JSON.parse(Buffer.from(parts[1], 'base64url')), sub: 'agent-b' }),
    ).toString('base64url'),
    parts[2],
  ].join('.');
  const unsigned = `${Buffer.from('{"alg":"none"}').toString('base64url')}.${parts[1]}.`;
  const symmetric = await new SignJWT({ sub: 'agent-a' })
    .setProtectedHeader({ alg: 'HS256', kid: '0', typ: 'at+jwt' })
    .sign(new Uint8Array(32));
  for (const value of [altered, unsigned, symmetric, 'not-a-token', 'a'.repeat(9000)]) {
    await assert.rejects(authorize(f.request(value)), rejection('invalid_token'));
  }
  const request = f.request(token);
  request.url.searchParams.set('access_token', token);
  await assert.rejects(authorize(request), rejection('invalid_token'));
  assert.equal((await authorize(f.request(token))).principal.subject, 'agent-a');
});

test('missing API scope is a permission denial; Cognito M2M has explicit resource/client binding', async (t) => {
  const f = await fixture(t);
  await assert.rejects(
    createJwtAuthorizer(f.options)(f.request(await f.mint({ scope: 'other/read' }))),
    rejection('insufficient_scope'),
  );
  const authorize = createJwtAuthorizer({ ...f.options, profile: 'cognito-m2m' });
  const claims = { aud: undefined, token_use: 'access' };
  assert.equal(
    (await authorize(f.request(await f.mint(claims, { typ: 'JWT' })))).principal.subject,
    'agent-a',
  );
  for (const change of [
    { token_use: 'id' },
    { token_use: undefined },
    { sub: 'human-subject' },
    { client_id: 'other', sub: 'other' },
    { aud: 'wrong-api' },
    { aud: 42 },
  ]) {
    await assert.rejects(
      authorize(f.request(await f.mint({ ...claims, ...change }, { typ: 'JWT' }))),
      rejection('invalid_token'),
    );
  }
  await assert.rejects(
    authorize(f.request(await f.mint({ ...claims, scope: 'openid' }, { typ: 'JWT' }))),
    rejection('insufficient_scope'),
  );
  // The no-audience exception never applies to the generic or Cognito user-token modes.
  for (const profile of ['access-token', 'cognito-access']) {
    await assert.rejects(
      createJwtAuthorizer({ ...f.options, profile })(f.request(await f.mint(claims))),
      rejection('invalid_token'),
    );
  }
  assert.equal(
    (
      await createJwtAuthorizer({ ...f.options, profile: 'cognito-access' })(
        f.request(await f.mint({ token_use: 'access', sub: 'user-123' }, { typ: 'JWT' })),
      )
    ).principal.subject,
    'user-123',
  );
});

test('JWKS requests are cached/coalesced; unknown keys are throttled and rotation recovers', async (t) => {
  const f = await fixture(t),
    authorize = createJwtAuthorizer(f.options);
  f.state.delay = 30;
  const a = await f.mint(),
    b = await f.mint({ sub: 'agent-b', client_id: 'agent-b' });
  const results = await Promise.all(
    Array.from({ length: 20 }, (_, i) => authorize(f.request(i % 2 ? a : b))),
  );
  assert.equal(f.state.requests, 1);
  assert.equal(results[0].principal.subject, 'agent-b');
  assert.equal(results[1].principal.subject, 'agent-a');
  f.state.keys = [jwks[0], jwks[1]];
  const next = await f.mint({}, {}, 1);
  await assert.rejects(authorize(f.request(next)), rejection('invalid_token'));
  assert.equal(f.state.requests, 1);
  await sleep(120);
  assert.equal((await authorize(f.request(next))).principal.subject, 'agent-a');
  assert.equal(f.state.requests, 2);
});

for (const mode of [
  'failure',
  'invalid',
  'large',
  'redirect',
  'hang',
  'private-key',
  'too-many-keys',
]) {
  test(`JWKS ${mode} fails closed with safe bounded errors and backoff`, async (t) => {
    const f = await fixture(t),
      authorize = createJwtAuthorizer({ ...f.options, jwksTimeoutMs: 100, jwksCooldownMs: 1000 });
    f.state.mode = mode;
    if (mode === 'private-key') f.state.keys = [{ ...jwks[0], d: 'private' }];
    if (mode === 'too-many-keys') f.state.keys = Array(65).fill(jwks[0]);
    const token = await f.mint(),
      start = performance.now();
    await assert.rejects(authorize(f.request(token)), rejection('temporarily_unavailable'));
    await assert.rejects(authorize(f.request(token)), rejection('temporarily_unavailable'));
    assert.equal(f.state.requests, 1);
    assert.ok(performance.now() - start < 3000);
  });
}

test('expired JWKS cache cannot authorize during an outage; cancelled caller does not cancel another', async (t) => {
  const f = await fixture(t),
    authorize = createJwtAuthorizer({ ...f.options, jwksCacheMaxAgeMs: 1000 });
  f.state.delay = 100;
  const token = await f.mint(),
    controller = new AbortController();
  const cancelled = assert.rejects(
    authorize(f.request(token, controller.signal)),
    (e) => e.name === 'AbortError',
  );
  const valid = authorize(f.request(token));
  controller.abort();
  await cancelled;
  assert.equal((await valid).principal.subject, 'agent-a');
  f.state.mode = 'failure';
  await sleep(1050);
  await assert.rejects(authorize(f.request(token)), rejection('temporarily_unavailable'));
});

for (const mode of ['auto', 'legacy']) {
  test(`JWT HTTP ${mode}: Node/Python isolation, discovery, safe failures and no rejected handler calls`, async (t) => {
    const f = await fixture(t),
      root = await mkdtemp(join(tmpdir(), 'mcpack-jwt-'));
    const filename = join(root, 'mcpack.json');
    const kinds = ['node', 'python'];
    for (const kind of kinds)
      await copyFile(
        new URL(`./fixtures/identity.${kind === 'node' ? 'mjs' : 'py'}`, import.meta.url),
        join(root, `${kind}.${kind === 'node' ? 'mjs' : 'py'}`),
      );
    await writeFile(
      filename,
      JSON.stringify({
        schemaVersion: 1,
        name: 'jwt',
        version: '1',
        workers: Object.fromEntries(
          kinds.map((k) => [
            k,
            { runtime: k, module: `./${k}.${k === 'node' ? 'mjs' : 'py'}`, maxConcurrent: 4 },
          ]),
        ),
        tools: kinds.map((k) => ({
          name: k,
          handler: 'probe',
          worker: k,
          inputSchema: { type: 'object' },
        })),
        resources: kinds.map((k) => ({
          name: k,
          uri: `identity://${k}`,
          handler: 'read',
          worker: k,
        })),
        prompts: kinds.map((k) => ({ name: k, handler: 'render', worker: k })),
      }),
    );
    let host;
    const clients = [];
    t.after(async () => {
      for (const c of clients) await c.close();
      await host?.close();
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    });
    await assert.rejects(serveHttp(filename, { jwt: f.options, requirePrincipal: false }));
    await assert.rejects(serveHttp(filename, { jwt: f.options, authorize: () => true }));
    host = await serveHttp(filename, { port: 0, jwt: f.options });
    for (const path of [
      '/.well-known/oauth-protected-resource',
      '/.well-known/oauth-protected-resource/mcp',
    ]) {
      const response = await fetch(new URL(path, host.url));
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), {
        resource: f.options.resource,
        authorization_servers: [f.options.issuer],
        scopes_supported: f.options.requiredScopes,
        bearer_methods_supported: ['header'],
      });
    }
    for (const [token, status, code] of [
      [undefined, 401],
      [await f.mint({ aud: 'wrong' }), 401, 'invalid_token'],
      [await f.mint({ scope: 'other/read' }), 403, 'insufficient_scope'],
    ]) {
      const response = await fetch(host.url, {
        method: 'POST',
        headers: token ? { authorization: `Bearer ${token}` } : {},
      });
      assert.equal(response.status, status);
      assert.match(
        response.headers.get('www-authenticate'),
        /resource_metadata="http:\/\/localhost:5180\/\.well-known\/oauth-protected-resource\/mcp"/,
      );
      if (code) assert.ok(response.headers.get('www-authenticate').includes(code));
      assert.deepEqual(await response.json(), {
        error: status === 403 ? 'Insufficient scope' : 'Unauthorized',
      });
    }
    for (const subject of ['agent-a', 'agent-b']) {
      const client = new Client({ name: subject, version: '1' }, { versionNegotiation: { mode } });
      clients.push(client);
      await client.connect(
        new StreamableHTTPClientTransport(new URL(host.url), {
          requestInit: {
            headers: {
              authorization: `Bearer ${await f.mint({ sub: subject, client_id: subject })}`,
              'x-user-id': 'forged',
            },
          },
        }),
      );
    }
    // Admission rejects above did not increment either worker's counter.
    for (const kind of kinds)
      assert.equal((await clients[0].callTool({ name: kind })).structuredContent.calls, 1);
    await Promise.all(
      clients.map(async (client, i) => {
        for (const kind of kinds) {
          const results = await Promise.all([
            client.callTool({
              name: kind,
              arguments: { customer_id: 'forged' },
              _meta: { principal: { subject: 'forged' } },
            }),
            client.readResource({ uri: `identity://${kind}` }),
            client.getPrompt({ name: kind }),
          ]);
          for (const data of [
            results[0].structuredContent,
            JSON.parse(results[1].contents[0].text),
            JSON.parse(results[2].messages[0].content.text),
          ]) {
            assert.equal(data.principal.subject, i ? 'agent-b' : 'agent-a');
            assert.equal(data.immutable, true);
            assert.equal(data.factoryHasPrincipal, false);
          }
        }
      }),
    );
    assert.equal((await fetch(host.url, { method: 'POST' })).status, 401);
    f.state.mode = 'failure';
    const cold = await serveHttp(filename, { port: 0, jwt: f.options });
    try {
      const response = await fetch(cold.url, {
        method: 'POST',
        headers: { authorization: `Bearer ${await f.mint()}` },
      });
      assert.equal(response.status, 503);
      assert.deepEqual(await response.json(), { error: 'Authentication service unavailable' });
    } finally {
      await cold.close();
    }
  });
}

test('CLI rejects JWT misconfiguration before starting workers, with no secret in errors', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'mcpack-jwt-cli-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = join(root, 'jwt.json');
  await writeFile(config, '{"secret":"never-print-this"}');
  for (const flags of [
    ['--jwt-config', config],
    ['--transport', 'http', '--jwt-config', config],
    ['--transport', 'http', '--jwt-config', config, '--token-env', 'EXAMPLE_TOKEN'],
  ]) {
    await assert.rejects(
      exec(process.execPath, [
        'dist/cli.js',
        'serve',
        'examples/identity-lab/mcpack.json',
        ...flags,
      ]),
      (error) => {
        assert.equal(error.code, 1);
        assert.ok(!error.stderr.includes('never-print-this'));
        return true;
      },
    );
  }
});
