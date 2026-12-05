// Teaching fixture only: ephemeral keys, public synthetic client secrets, loopback only.
// It imitates Cognito M2M claim shape. It is NOT a production OAuth authorization server.
import { createServer } from 'node:http';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';

export async function startLabIssuer({ port = 5181, lifetimeSeconds = 8 } = {}) {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const kid = randomUUID();
  const jwk = { ...(await exportJWK(publicKey)), kid, alg: 'RS256', use: 'sig' };
  const scope = 'http://localhost:5180/mcp/invoke';
  const clients = new Map([
    ['agent-a', 'lab-a-only'],
    ['agent-b', 'lab-b-only'],
  ]);
  let issuer;
  const send = (response, status, value) => {
    response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    response.end(JSON.stringify(value));
  };
  const server = createServer({ maxHeaderSize: 8192 }, (request, response) => {
    void (async () => {
      const host = new URL(`http://${request.headers.host}`).hostname;
      if (!['localhost', '127.0.0.1', '[::1]'].includes(host) || request.headers.origin) {
        send(response, 403, { error: 'forbidden' });
        return;
      }
      if (request.method === 'GET' && request.url === '/issuer/.well-known/jwks.json') {
        send(response, 200, { keys: [jwk] });
        return;
      }
      if (request.method !== 'POST' || request.url !== '/issuer/token') {
        send(response, 404, { error: 'not_found' });
        return;
      }
      let size = 0;
      const chunks = [];
      for await (const chunk of request.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > 4096) {
          send(response, 413, { error: 'invalid_request' });
          return;
        }
        chunks.push(chunk);
      }
      const form = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
      if (form.get('grant_type') !== 'client_credentials') {
        send(response, 400, { error: 'unsupported_grant_type' });
        return;
      }
      const basic = /^Basic ([A-Za-z0-9+/=]+)$/.exec(request.headers.authorization ?? '');
      const credentials = basic ? Buffer.from(basic[1], 'base64').toString('utf8') : '';
      const split = credentials.indexOf(':');
      const decode = (v) => new URLSearchParams(`x=${v}`).get('x');
      const id = decode(credentials.slice(0, split));
      const secret = Buffer.from(decode(credentials.slice(split + 1)));
      const expected = Buffer.from(clients.get(id) ?? 'invalid-client');
      if (
        split < 0 ||
        !clients.has(id) ||
        secret.length !== expected.length ||
        !timingSafeEqual(secret, expected)
      ) {
        send(response, 401, { error: 'invalid_client' });
        return;
      }
      if (form.get('scope') !== scope) {
        send(response, 400, { error: 'invalid_scope' });
        return;
      }
      const accessToken = await new SignJWT({ client_id: id, token_use: 'access', scope })
        .setProtectedHeader({ alg: 'RS256', kid, typ: 'JWT' })
        .setIssuer(issuer)
        .setSubject(id)
        .setIssuedAt()
        .setExpirationTime(`${lifetimeSeconds}s`)
        .setJti(randomUUID())
        .sign(privateKey);
      send(response, 200, {
        access_token: accessToken,
        token_type: 'Bearer',
        expires_in: lifetimeSeconds,
      });
    })().catch(() => {
      if (!response.headersSent) send(response, 400, { error: 'invalid_request' });
      else response.destroy();
    });
  });
  server.requestTimeout = 5000;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, 'localhost', resolve);
  });
  issuer = `http://localhost:${server.address().port}/issuer`;
  return {
    issuer,
    tokenUrl: `${issuer}/token`,
    scope,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
      }),
  };
}
