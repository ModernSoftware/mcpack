// Local-only synthetic authentication, deliberately not a JWT verifier.
import { fileURLToPath } from 'node:url';
import { serveHttp } from '../../dist/index.js';

const users = new Map([
  ['Bearer demo-ana', 'ana'],
  ['Bearer demo-luis', 'luis'],
]);

const host = await serveHttp(fileURLToPath(new URL('./mcpack.json', import.meta.url)), {
  host: 'localhost',
  port: 5180,
  requirePrincipal: true,
  authorize: ({ headers }) => {
    const authorization = headers.get('authorization');
    // This deliberate negative case must be rejected by requirePrincipal.
    if (authorization === 'Bearer demo-service-only') return true;
    const subject = users.get(authorization);
    return subject
      ? {
          principal: {
            issuer: 'urn:mcpack:identity-lab',
            subject,
            clientId: 'identity-lab',
            scopes: ['identity:read'],
          },
        }
      : false;
  },
});

console.log('Laboratorio local: http://localhost:5180/mcp');
console.log('Usuarios ficticios: demo-ana / demo-luis. No son JWT. Ctrl+C termina.');
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, () => {
    void host.close();
  });
