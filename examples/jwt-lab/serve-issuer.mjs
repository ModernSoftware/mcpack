import { startLabIssuer } from './issuer.mjs';

const lab = await startLabIssuer();
console.log(`Emisor local de prueba: ${lab.issuer}`);
console.log(
  'JWT firmados con clave efímera; agentes ficticios agent-a y agent-b. Sin usuarios humanos.',
);
console.log(
  'Los tokens vencen en 8 segundos para probar su renovación. No se imprimen credenciales.',
);
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, () => {
    void lab.close();
  });
