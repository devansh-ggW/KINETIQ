import assert from 'node:assert/strict';

const origin = process.env.KINETIQ_WORKER_ORIGIN ?? 'http://127.0.0.1:8787';
const token = process.env.KINETIQ_AUTH_TOKEN;
assert.ok(token && token.length >= 32, 'CI must provide a test-only Worker token');

const home = await fetch(`${origin}/`);
assert.equal(home.status, 200, 'root page should be served by Static Assets');
assert.match(await home.text(), /<title>KINETIQ — Agent Engineering System<\/title>/);

const spaFallback = await fetch(`${origin}/runtime-smoke-route`);
assert.equal(spaFallback.status, 200, 'SPA fallback should remain enabled for website routes');
assert.match(await spaFallback.text(), /<title>KINETIQ — Agent Engineering System<\/title>/);

const health = await fetch(`${origin}/healthz`);
assert.equal(health.status, 200);
assert.deepEqual(await health.json(), { status: 'ok' });

const version = '2026-07-28';
const meta = {
  'io.modelcontextprotocol/protocolVersion': version,
  'io.modelcontextprotocol/clientCapabilities': {},
};
const headers = {
  authorization: `Bearer ${token}`,
  'content-type': 'application/json',
  accept: 'application/json, text/event-stream',
  'mcp-protocol-version': version,
};

const listed = await fetch(`${origin}/mcp`, {
  method: 'POST',
  headers: { ...headers, 'mcp-method': 'tools/list' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: { _meta: meta } }),
});
assert.equal(listed.status, 200, 'MCP tools/list should succeed through local workerd');
const listing = await listed.json();
const names = listing.result?.tools?.map((tool) => tool.name) ?? [];
for (const name of [
  'kinetiq_ping',
  'kinetiq_skills_list',
  'kinetiq_skills_search',
  'kinetiq_skill_get',
  'kinetiq_skill_check_compatibility',
]) {
  assert.ok(names.includes(name), `expected MCP tool ${name}`);
}

const called = await fetch(`${origin}/mcp`, {
  method: 'POST',
  headers: { ...headers, 'mcp-method': 'tools/call', 'mcp-name': 'kinetiq_ping' },
  body: JSON.stringify({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name: 'kinetiq_ping', arguments: { message: 'workerd-smoke' }, _meta: meta },
  }),
});
assert.equal(called.status, 200, 'MCP tools/call should succeed through local workerd');
const callResult = await called.json();
assert.equal(callResult.result?.structuredContent?.message, 'workerd-smoke');

const unauthorized = await fetch(`${origin}/mcp`, {
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    'mcp-protocol-version': version,
    'mcp-method': 'tools/list',
  },
  body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list', params: { _meta: meta } }),
});
assert.equal(unauthorized.status, 401, 'MCP must reject requests without bearer credentials');

console.log(JSON.stringify({
  status: 'passed',
  website: 'root + SPA fallback',
  health: 'passed',
  mcp: 'tools/list + tools/call',
  authentication: 'missing token rejected',
}, null, 2));
