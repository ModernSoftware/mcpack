// Example agent-host code. Credentials stay here, outside prompts/tool arguments.
const oauthErrors = new Set([
  'invalid_request',
  'invalid_client',
  'invalid_grant',
  'unauthorized_client',
  'unsupported_grant_type',
  'invalid_scope',
  'server_error',
  'temporarily_unavailable',
]);
const networkErrors = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_SOCKET',
  'CERT_HAS_EXPIRED',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
]);

function networkCode(error) {
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') return 'timeout';
  const code = error?.cause?.code ?? error?.code;
  return networkErrors.has(code) ? code : 'network_error';
}

// Never retain the provider's body, description, headers, URL, token or raw exception.
class TokenRequestError extends Error {
  constructor(code, httpStatus) {
    super(
      'Token request failed. Check endpoint, client credentials and scope; no credentials are logged.',
    );
    this.diagnostic = Object.freeze({ code, ...(httpStatus ? { httpStatus } : {}) });
  }
}

async function boundedJson(response) {
  if (Number(response.headers.get('content-length')) > 65536 || !response.body) {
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
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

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
  try {
    checkedUrl(tokenUrl, allowInsecureLoopback);
    if (!clientId || !clientSecret || !scope) throw new Error();
  } catch {
    throw new TokenRequestError('configuration_error');
  }
  const formEncode = (value) => new URLSearchParams({ x: value }).toString().slice(2);
  const signal = AbortSignal.timeout(5000);
  let response;
  try {
    response = await fetch(tokenUrl, {
      method: 'POST',
      redirect: 'error',
      signal,
      headers: {
        authorization: `Basic ${Buffer.from(`${formEncode(clientId)}:${formEncode(clientSecret)}`).toString('base64')}`,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ grant_type: 'client_credentials', scope }),
    });
  } catch (error) {
    throw new TokenRequestError(networkCode(error));
  }
  let result;
  try {
    result = await boundedJson(response);
  } catch {
    throw new TokenRequestError(response.ok ? 'invalid_response' : 'http_error', response.status);
  }
  if (!response.ok) {
    throw new TokenRequestError(
      oauthErrors.has(result?.error) ? result.error : 'http_error',
      response.status,
    );
  }
  try {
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
    throw new TokenRequestError('invalid_response', response.status);
  }
}

/** Supply fetch to the MCP transport. Renew before expiry; never replay a rejected write. */
export function createClientCredentialsFetch(options) {
  const target = checkedUrl(options.mcpUrl, options.allowInsecureLoopback);
  checkedUrl(options.tokenUrl, options.allowInsecureLoopback);
  let cached,
    pending,
    requests = 0;
  let tokenDiagnostic = { code: 'not_requested' };
  let mcpDiagnostic = { code: 'not_requested' };
  async function credential() {
    if (cached && Date.now() < cached.renewAt) return cached.token;
    if (!pending) {
      tokenDiagnostic = { code: 'requesting' };
      pending = requestAccessToken(options)
        .then(({ token, expiresIn }) => {
          requests++;
          tokenDiagnostic = { code: 'obtained' };
          cached = {
            token,
            renewAt: Date.now() + (expiresIn - Math.min(30, Math.max(1, expiresIn / 10))) * 1000,
          };
          return token;
        })
        .catch((error) => {
          tokenDiagnostic =
            error instanceof TokenRequestError ? error.diagnostic : { code: 'request_failed' };
          throw error;
        })
        .finally(() => {
          pending = undefined;
        });
    }
    return pending;
  }
  return {
    tokenRequests: () => requests,
    diagnostics: () => ({ token: { ...tokenDiagnostic }, mcp: { ...mcpDiagnostic } }),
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
      let response;
      try {
        response = await fetch(input, { ...init, headers, redirect: 'error' });
        mcpDiagnostic = {
          code: response.ok ? 'responded' : 'http_error',
          httpStatus: response.status,
        };
      } catch (error) {
        mcpDiagnostic = { code: networkCode(error) };
        throw new Error('MCP request failed; no credentials are logged.');
      }
      // A later request obtains a new token. Do not silently replay a potentially mutating call.
      if (response.status === 401 && cached?.token === token) cached = undefined;
      return response;
    },
  };
}
