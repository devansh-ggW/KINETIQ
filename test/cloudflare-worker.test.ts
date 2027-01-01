import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker, { type WorkerEnv } from '../cloudflare/worker.ts';

const TOKEN = 'test-only-cloudflare-worker-token-00000000000000000000';

function makeEnv(overrides: Partial<WorkerEnv> = {}): WorkerEnv {
  return {
    KINETIQ_AUTH_TOKEN: TOKEN,
    ASSETS: {
      fetch: async () => new Response('website-homepage', {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8', 'x-site-test': 'preserved' },
      }),
    },
    ...overrides,
  };
}

function modernRequest(
  method: string,
  params: Record<string, unknown> = {},
  options: { token?: string; url?: string; origin?: string; body?: string; headers?: Record<string, string> } = {},
): Request {
  const version = '2026-07-28';
  const meta = {
    'io.modelcontextprotocol/protocolVersion': version,
    'io.modelcontextprotocol/clientCapabilities': {},
  };
  const body = options.body ?? JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method,
    params: { ...params, _meta: meta },
  });
  const headers: Record<string, string> = {
    authorization: `Bearer ${options.token ?? TOKEN}`,
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    'mcp-protocol-version': version,
    'mcp-method': method,
    ...options.headers,
  };
  const name = params.name ?? params.uri;
  if (typeof name === 'string') headers['mcp-name'] = name;
  if (options.origin) headers.origin = options.origin;
  return new Request(options.url ?? 'https://kinetiq.dewify.shop/mcp', {
    method: 'POST',
    headers,
    body,
  });
}

test('non-MCP requests are passed through to the existing website assets', async () => {
  let called = 0;
  let receivedUrl = '';
  const env = makeEnv({
    ASSETS: {
      fetch: async (request) => {
        called += 1;
        receivedUrl = request.url;
        return new Response('existing-site', { status: 200, headers: { 'x-site': 'same-worker' } });
      },
    },
  });
  const response = await worker.fetch(new Request('https://kinetiq.dewify.shop/'), env);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'existing-site');
  assert.equal(response.headers.get('x-site'), 'same-worker');
  assert.equal(called, 1);
  assert.equal(receivedUrl, 'https://kinetiq.dewify.shop/');
});

test('health check does not invoke static assets', async () => {
  let called = 0;
  const env = makeEnv({
    ASSETS: { fetch: async () => { called += 1; return new Response('unexpected'); } },
  });
  const response = await worker.fetch(new Request('https://kinetiq.dewify.shop/healthz'), env);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: 'ok' });
  assert.equal(called, 0);
});

test('MCP endpoint requires a valid bearer token and fails closed when unconfigured', async () => {
  const missing = await worker.fetch(
    new Request('https://kinetiq.dewify.shop/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: '{}',
    }),
    makeEnv(),
  );
  assert.equal(missing.status, 401);
  assert.match(missing.headers.get('www-authenticate') ?? '', /Bearer/);
  assert.deepEqual(await missing.json(), { error: 'unauthorized' });

  const invalid = await worker.fetch(
    modernRequest('tools/list', {}, { token: 'wrong-token' }),
    makeEnv(),
  );
  assert.equal(invalid.status, 401);

  const unconfigured = await worker.fetch(
    modernRequest('tools/list'),
    makeEnv({ KINETIQ_AUTH_TOKEN: undefined }),
  );
  assert.equal(unconfigured.status, 503);
  assert.deepEqual(await unconfigured.json(), { error: 'server_not_configured' });
});

test('MCP protocol serves discovery, tools and the existing skill catalogue', async () => {
  const discover = await worker.fetch(modernRequest('server/discover'), makeEnv());
  assert.equal(discover.status, 200);
  const discovery = await discover.json() as { result: { supportedVersions: string[] } };
  assert.ok(discovery.result.supportedVersions.includes('2026-07-28'));

  const listed = await worker.fetch(modernRequest('tools/list'), makeEnv());
  assert.equal(listed.status, 200);
  const toolList = await listed.json() as { result: { tools: { name: string }[] } };
  const names = toolList.result.tools.map((tool) => tool.name);
  assert.ok(names.includes('kinetiq_ping'));
  assert.ok(names.includes('kinetiq_skills_list'));
  assert.ok(names.includes('kinetiq_skills_search'));
  assert.ok(names.includes('kinetiq_skill_get'));
  assert.ok(names.includes('kinetiq_skill_check_compatibility'));

  const call = await worker.fetch(
    modernRequest('tools/call', { name: 'kinetiq_ping', arguments: { message: 'worker-online' } }),
    makeEnv(),
  );
  assert.equal(call.status, 200);
  const result = await call.json() as { result: { structuredContent: { message: string; version: string } } };
  assert.deepEqual(result.result.structuredContent, { message: 'worker-online', version: '0.1.0' });
});

test('MCP endpoint enforces method, content type, Accept, origin, path and body-size limits', async () => {
  const env = makeEnv({ KINETIQ_MAX_BODY_BYTES: '1024' });

  const get = await worker.fetch(
    new Request('https://kinetiq.dewify.shop/mcp', { method: 'GET', headers: { authorization: `Bearer ${TOKEN}` } }),
    env,
  );
  assert.equal(get.status, 405);
  assert.equal(get.headers.get('allow'), 'POST');

  const unsupportedType = await worker.fetch(
    modernRequest('tools/list', {}, { headers: { 'content-type': 'text/plain' } }),
    env,
  );
  assert.equal(unsupportedType.status, 415);

  const unsupportedAccept = await worker.fetch(
    modernRequest('tools/list', {}, { headers: { accept: 'application/json' } }),
    env,
  );
  assert.equal(unsupportedAccept.status, 406);

  const forbiddenOrigin = await worker.fetch(
    modernRequest('tools/list', {}, { origin: 'https://evil.example' }),
    env,
  );
  assert.equal(forbiddenOrigin.status, 403);

  const tooLarge = await worker.fetch(
    modernRequest('tools/list', {}, { body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: { padding: 'x'.repeat(2048) } }) }),
    env,
  );
  assert.equal(tooLarge.status, 413);

  const unknownPath = await worker.fetch(
    modernRequest('tools/list', {}, { url: 'https://kinetiq.dewify.shop/mcp/other' }),
    env,
  );
  assert.equal(unknownPath.status, 404);
});

test('MCP endpoint allows only explicitly configured external origins', async () => {
  const allowed = await worker.fetch(
    modernRequest('tools/list', {}, { origin: 'https://trusted-client.example' }),
    makeEnv({ KINETIQ_ALLOWED_ORIGINS: 'https://trusted-client.example' }),
  );
  assert.equal(allowed.status, 200);

  const denied = await worker.fetch(
    modernRequest('tools/list', {}, { origin: 'https://unlisted-client.example' }),
    makeEnv({ KINETIQ_ALLOWED_ORIGINS: 'https://trusted-client.example' }),
  );
  assert.equal(denied.status, 403);

  const malformedAllowlist = await worker.fetch(
    modernRequest('tools/list', {}, { origin: 'https://trusted-client.example' }),
    makeEnv({ KINETIQ_ALLOWED_ORIGINS: 'not-an-origin,https://trusted-client.example/path' }),
  );
  assert.equal(malformedAllowlist.status, 403);
});

test('MCP accepts encoded name headers and the site origin', async () => {
  const uri = 'kinetiq://server/info';
  const encodedUri = btoa(uri);
  const version = '2026-07-28';
  const response = await worker.fetch(
    new Request('https://kinetiq.dewify.shop/mcp', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${TOKEN}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        origin: 'https://kinetiq.dewify.shop',
        'mcp-protocol-version': version,
        'mcp-method': 'resources/read',
        'mcp-name': `=?base64?${encodedUri}?=`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 7,
        method: 'resources/read',
        params: {
          uri,
          _meta: {
            'io.modelcontextprotocol/protocolVersion': version,
            'io.modelcontextprotocol/clientCapabilities': {},
          },
        },
      }),
    }),
    makeEnv(),
  );

  assert.equal(response.status, 200);
  const body = await response.json() as { result: { contents: { uri: string; text: string }[] } };
  assert.equal(body.result.contents[0]?.uri, uri);
  assert.match(body.result.contents[0]?.text ?? '', /version/);
});

test('malformed JSON returns a JSON-RPC parse error', async () => {
  const response = await worker.fetch(
    modernRequest('tools/list', {}, { body: '{' }),
    makeEnv(),
  );
  assert.equal(response.status, 400);
  const body = await response.json() as { error: { code: number } };
  assert.equal(body.error.code, -32700);
});
