// Intentionally echoes only synthetic identity for this local teaching example.
function identity(call) {
  if (!call.principal) throw new Error('Trusted identity required');
  return { synthetic: true, runtime: 'node', principal: call.principal };
}

export function createWorker() {
  return {
    tools: {
      whoami(_args, call) {
        const result = identity(call);
        return {
          content: [{ type: 'text', text: JSON.stringify(result) }],
          structuredContent: result,
        };
      },
    },
    resources: {
      identity({ uri }, call) {
        return {
          contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(identity(call)) }],
        };
      },
    },
    prompts: {
      identity(_args, call) {
        return {
          messages: [
            { role: 'user', content: { type: 'text', text: JSON.stringify(identity(call)) } },
          ],
        };
      },
    },
  };
}
