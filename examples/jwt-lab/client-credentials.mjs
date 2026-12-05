// Example agent-host code. Credentials stay here, outside prompts/tool arguments.
function checkedUrl(value, allowInsecureLoopback) {
  const url = new URL(value);
  if (
    (url.protocol !== 'https:' &&
      !(
        allowInsecureLoopback &&
        url.protocol === 'http:' &&
        ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
      )) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error('Configure HTTPS endpoints or explicit local loopback');
  }
  return url;
}

export async function requestAccessToken({
  tokenUrl,
  clientId,
  clientSecret,
  scope,
  allowInsecureLoopback = false,
}) {
  checkedUrl(tokenUrl, allowInsecureLoopback);
  if (!clientId || !clientSecret || !scope)
    throw new Error('Client credentials and scope are required');
  const formEncode = (value) => new URLSearchParams({ x: value }).toString().slice(2);
  const signal = AbortSignal.timeout(5000);
  try {
    const response = await fetch(tokenUrl, {
      method: 'POST',
      redirect: 'error',
      signal,
      headers: {
        authorization: `Basic ${Buffer.from(`${formEncode(clientId)}:${formEncode(clientSecret)}`).toString('base64')}`,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ grant_type: 'client_credentials', scope }),
    });
    if (!response.ok || Number(response.headers.get('content-length')) > 65536) {
      await response.body?.cancel();
      throw new Error();
    }
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > 65536) throw new Error();
        chunks.push(value);
      }
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
    const result = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (
      typeof result.access_token !== 'string' ||
      result.access_token.length > 8192 ||
      !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(result.access_token) ||
      result.token_type?.toLowerCase() !== 'bearer' ||
      typeof result.expires_in !== 'number' ||
      !Number.isFinite(result.expires_in) ||
      result.expires_in <= 0 ||
      result.expires_in > 86400
    )
      throw new Error();
    return { token: result.access_token, expiresIn: result.expires_in };
  } catch {
    throw new Error(
      'Token request failed. Check endpoint, client credentials and scope; no credentials are logged.',
    );
  }
}

/** Supply fetch to the MCP transport. Renew before expiry; never replay a rejected write. */
export function createClientCredentialsFetch(options) {
  const target = checkedUrl(options.mcpUrl, options.allowInsecureLoopback);
  checkedUrl(options.tokenUrl, options.allowInsecureLoopback);
  let cached,
    pending,
    requests = 0;
  async function credential() {
    if (cached && Date.now() < cached.renewAt) return cached.token;
    if (!pending) {
      pending = requestAccessToken(options)
        .then(({ token, expiresIn }) => {
          requests++;
          cached = {
            token,
            renewAt: Date.now() + (expiresIn - Math.min(30, Math.max(1, expiresIn / 10))) * 1000,
          };
          return token;
        })
        .finally(() => {
          pending = undefined;
        });
    }
    return pending;
  }
  return {
    tokenRequests: () => requests,
    fetch: async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (
        url.origin !== target.origin ||
        url.pathname !== target.pathname ||
        url.search ||
        url.hash
      ) {
        throw new Error('Refusing to attach credentials outside the configured MCP endpoint');
      }
      const token = await credential();
      const headers = new Headers(
        init?.headers ?? (input instanceof Request ? input.headers : undefined),
      );
      headers.set('authorization', `Bearer ${token}`);
      const response = await fetch(input, { ...init, headers, redirect: 'error' });
      // A later request obtains a new token. Do not silently replay a potentially mutating call.
      if (response.status === 401 && cached?.token === token) cached = undefined;
      return response;
    },
  };
}
