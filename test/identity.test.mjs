import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, copyFile, writeFile, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { MCPackRuntime, serveHttp, createMcpServer, bearerToken } from '../dist/index.js';

const principal = (subject) => ({
  issuer: 'https://issuer.example',
  subject,
  clientId: 'demo',
  scopes: ['orders:read'],
});
const code = (expected) => (error) => error.code === expected;
async function until(check) {
  const deadline = performance.now() + 6000;
  while (!(await check())) {
    if (performance.now() >= deadline) assert.fail('Identity fixture did not settle');
    await sleep(10);
  }
}

async function fixture(t, kind, workerOptions = {}, runtimeOptions = {}) {
  const root = await mkdtemp(join(tmpdir(), 'mcpack-identity-'));
  const module = kind === 'node' ? 'identity.mjs' : 'identity.py';
  let runtime, host;
  t.after(async () => {
    await host?.close();
    await runtime?.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  await copyFile(new URL(`./fixtures/${module}`, import.meta.url), join(root, module));
  const filename = join(root, 'mcpack.json');
  await writeFile(
    filename,
    JSON.stringify({
      schemaVersion: 1,
      name: 'identity',
      version: '1',
      workers: {
        primary: {
          runtime: kind,
          module: `./${module}`,
          maxConcurrent: 3,
          timeoutMs: 10000,
          shutdownTimeoutMs: 200,
          ...workerOptions,
        },
      },
      tools: [
        { name: 'probe', handler: 'probe', worker: 'primary', inputSchema: { type: 'object' } },
        ...(kind === 'python'
          ? [{ name: 'sync', handler: 'sync', worker: 'primary', inputSchema: { type: 'object' } }]
          : []),
      ],
      resources: [{ name: 'read', uri: 'identity://me', handler: 'read', worker: 'primary' }],
      prompts: [{ name: 'render', handler: 'render', worker: 'primary' }],
    }),
  );
  return {
    filename,
    async start() {
      runtime = await MCPackRuntime.load(filename, runtimeOptions);
      await runtime.start();
      return runtime;
    },
    async http(options) {
      host = await serveHttp(filename, { port: 0, ...options });
      return host;
    },
    started: (gate) =>
      until(() =>
        access(join(root, `started-${gate}`)).then(
          () => true,
          () => false,
        ),
      ),
    release: (gate) => writeFile(join(root, `release-${gate}`), 'release'),
  };
}

function check(result, who) {
  assert.deepEqual(result.principal, who);
  assert.equal(result.same, true);
  assert.equal(result.immutable, true);
  assert.equal(result.factoryHasPrincipal, false);
}

for (const kind of ['node', 'python']) {
  test(`${kind}: immutable identity across concurrent tools, resources and prompts; arguments cannot impersonate`, async (t) => {
    const f = await fixture(t, kind);
    const runtime = await f.start();
    const a = principal('a'),
      b = principal('b');
    const result = await Promise.all([
      runtime.callTool(
        'probe',
        { principal: b, _meta: { principal: b }, customer_id: 'b' },
        undefined,
        a,
      ),
      runtime.readResource('identity://me', undefined, b),
      runtime.getPrompt('render', {}, undefined, a),
      runtime.callTool('probe', { principal: a }),
    ]);
    check(result[0].structuredContent, a);
    check(JSON.parse(result[1].contents[0].text), b);
    check(JSON.parse(result[2].messages[0].content.text), a);
    check(result[3].structuredContent, null);
    if (kind === 'python')
      check((await runtime.callTool('sync', {}, undefined, b)).structuredContent, b);
  });

  test(`${kind}: queued principal is a snapshot; cancelling another queued user cannot contaminate it`, async (t) => {
    const f = await fixture(t, kind, { maxConcurrent: 1 });
    const runtime = await f.start();
    const active = runtime.callTool('probe', { gate: 'first' }, undefined, principal('a'));
    await f.started('first');
    const controller = new AbortController();
    const cancelled = assert.rejects(
      runtime.callTool('probe', {}, controller.signal, principal('cancelled')),
      code('CANCELLED'),
    );
    const mutable = principal('b');
    const queued = runtime.callTool('probe', {}, undefined, mutable);
    mutable.subject = 'forged';
    mutable.scopes.push('admin');
    controller.abort();
    await cancelled;
    await f.release('first');
    check((await active).structuredContent, principal('a'));
    check((await queued).structuredContent, principal('b'));
    check((await runtime.callTool('probe')).structuredContent, null);
  });

  for (const failure of ['crash', 'cancel', 'deadline']) {
    test(`${kind}: ${failure} retires identity with its generation; recovery never reuses the user`, async (t) => {
      const f = await fixture(t, kind, {
        maxConcurrent: 1,
        timeoutMs: failure === 'deadline' ? 300 : 10000,
        recovery: { baseDelayMs: 10, maxDelayMs: 10 },
      });
      const runtime = await f.start();
      const controller = new AbortController();
      const active = assert.rejects(
        runtime.callTool(
          'probe',
          { gate: 'failure', crash: failure === 'crash' },
          controller.signal,
          principal('old'),
        ),
        code(
          failure === 'crash'
            ? 'WORKER_EXITED'
            : failure === 'cancel'
              ? 'CANCELLED'
              : 'DEADLINE_EXCEEDED',
        ),
      );
      await f.started('failure');
      const queued = assert.rejects(
        runtime.callTool('probe', {}, undefined, principal('never-run')),
      );
      if (failure === 'crash') await f.release('failure');
      if (failure === 'cancel') controller.abort();
      await Promise.all([active, queued]);
      await until(() => runtime.health().ready);
      const fresh = await runtime.callTool('probe', {}, undefined, principal('new'));
      check(fresh.structuredContent, principal('new'));
      assert.equal(fresh.structuredContent.calls, 1);
      check((await runtime.callTool('probe')).structuredContent, null);
    });
  }

  test(`${kind}: protected runtime rejects absent and malformed principals before dispatch`, async (t) => {
    const f = await fixture(t, kind, {}, { requirePrincipal: true });
    const runtime = await f.start();
    for (const invoke of [
      () => runtime.callTool('probe', { principal: principal('forged') }),
      () => runtime.readResource('identity://me'),
      () => runtime.getPrompt('render'),
    ]) {
      await assert.rejects(invoke(), code('UNAUTHENTICATED'));
    }
    for (const invalid of [
      null,
      {},
      { ...principal('a'), token: 'raw-jwt-secret' },
      principal(''),
      principal('a'.repeat(257)),
      { ...principal('a'), scopes: ['invalid scope'] },
      { ...principal('a'), scopes: Array(65).fill('a') },
      { ...principal('a'), issuer: 'é'.repeat(2048), scopes: Array(64).fill('s'.repeat(128)) },
    ]) {
      await assert.rejects(runtime.callTool('probe', {}, undefined, invalid), (error) => {
        assert.equal(error.code, 'INVALID_PRINCIPAL');
        assert.equal(error.message, 'Invalid trusted principal');
        return true;
      });
    }
    const result = await runtime.callTool('probe', {}, undefined, principal('valid'));
    assert.equal(result.structuredContent.calls, 1);
    check(result.structuredContent, principal('valid'));
  });

  for (const mode of ['auto', 'legacy']) {
    test(`${kind}: HTTP ${mode} carries only host-authenticated identity for simultaneous clients`, async (t) => {
      const f = await fixture(t, kind);
      const host = await f.http({
        requirePrincipal: true,
        authorize: ({ headers }) => {
          const token = headers.get('authorization');
          return ['Bearer a', 'Bearer b'].includes(token)
            ? { principal: principal(token.slice(-1)) }
            : false;
        },
      });
      const clients = [];
      for (const subject of ['a', 'b']) {
        const client = new Client(
          { name: subject, version: '1' },
          { versionNegotiation: { mode } },
        );
        t.after(() => client.close());
        await client.connect(
          new StreamableHTTPClientTransport(new URL(host.url), {
            requestInit: { headers: { authorization: `Bearer ${subject}`, 'x-user-id': 'forged' } },
          }),
        );
        clients.push(client);
      }
      await Promise.all(
        clients.map(async (client, i) => {
          const who = principal(i === 0 ? 'a' : 'b');
          const results = await Promise.all([
            client.callTool({
              name: 'probe',
              arguments: { principal: principal('forged') },
              _meta: { principal: principal('forged') },
            }),
            client.readResource({ uri: 'identity://me' }),
            client.getPrompt({ name: 'render' }),
          ]);
          check(results[0].structuredContent, who);
          check(JSON.parse(results[1].contents[0].text), who);
          check(JSON.parse(results[2].messages[0].content.text), who);
        }),
      );
      assert.equal(
        (await fetch(host.url, { method: 'POST', headers: { 'x-user-id': 'a' } })).status,
        401,
      );
    });
  }
}

test('HTTP authorization rejects truthy impostors, malformed claims and boolean-only gates when principal is required', async (t) => {
  const f = await fixture(t, 'node');
  let decision = true;
  const host = await f.http({ requirePrincipal: true, authorize: () => decision });
  for (const invalid of [
    true,
    false,
    null,
    1,
    'yes',
    {},
    { principal: undefined },
    { principal: principal('a'), extra: 'bad' },
    { principal: { ...principal('a'), token: 'raw-jwt-secret' } },
  ]) {
    decision = invalid;
    const response = await fetch(host.url, { method: 'POST' });
    assert.equal(response.status, 401);
    assert.equal(response.headers.get('www-authenticate'), 'Bearer realm="mcpack"');
    assert.deepEqual(await response.json(), { error: 'Unauthorized' });
  }
  await assert.rejects(serveHttp(f.filename, { requirePrincipal: true }), /requires an authorize/);
});

test('legacy service-token and anonymous local modes never invent a principal', async (t) => {
  for (const authorize of [undefined, bearerToken('service-test-token')]) {
    const f = await fixture(t, 'node');
    const host = await f.http({ authorize });
    const client = new Client({ name: 'legacy-auth', version: '1' });
    t.after(() => client.close());
    await client.connect(
      new StreamableHTTPClientTransport(new URL(host.url), {
        requestInit: { headers: { authorization: 'Bearer service-test-token' } },
      }),
    );
    check((await client.callTool({ name: 'probe' })).structuredContent, null);
  }
});

test('SDK server rejects malformed host identity at construction', async (t) => {
  const f = await fixture(t, 'node');
  const runtime = await f.start();
  assert.throws(
    () => createMcpServer(runtime, { principal: { ...principal('a'), token: 'secret' } }),
    code('INVALID_PRINCIPAL'),
  );
});
