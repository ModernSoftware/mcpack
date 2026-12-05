import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

export function createWorker(factory) {
  let calls = 0;
  async function probe(input, context) {
    calls++;
    const before = context.principal;
    if (input.gate) {
      writeFileSync(join(factory.projectRoot, `started-${input.gate}`), 'ready');
      while (!existsSync(join(factory.projectRoot, `release-${input.gate}`))) {
        context.signal.throwIfAborted();
        await sleep(5);
      }
    }
    if (input.crash) process.exit(1);
    await sleep(10);
    let immutable = true;
    if (before) {
      for (const mutate of [
        () => {
          context.principal = undefined;
        },
        () => {
          before.subject = 'forged';
        },
        () => {
          before.scopes.push('forged');
        },
      ]) {
        try {
          mutate();
          immutable = false;
        } catch {
          /* expected */
        }
      }
    }
    return {
      content: [],
      structuredContent: {
        principal: context.principal ?? null,
        same: before === context.principal,
        immutable,
        factoryHasPrincipal: Object.hasOwn(factory, 'principal'),
        calls,
        pid: process.pid,
      },
    };
  }
  return {
    tools: { probe },
    resources: {
      read: async (input, context) => ({
        contents: [
          {
            uri: input.uri,
            text: JSON.stringify((await probe({}, context)).structuredContent),
          },
        ],
      }),
    },
    prompts: {
      render: async (_input, context) => ({
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: JSON.stringify((await probe({}, context)).structuredContent),
            },
          },
        ],
      }),
    },
  };
}
