// The client here is hand-written from the spec; it does not prove third-party client compatibility.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { registerBuiltins } from '../src/builtins.ts';
import { loadConfig } from '../src/core/config.ts';
import { createLogger } from '../src/core/logger.ts';
import { Registry } from '../src/core/registry.ts';
import { createHttpServer } from '../src/mcp/http.ts';
import { registerBuiltinSkills } from '../src/skills/builtins.ts';
import { SkillCatalog } from '../src/skills/catalog.ts';
import { registerSkillTools } from '../src/skills/tools.ts';

const TEST_TOKEN = 'test-only-kinetiq-token-00000000000000000000';
let server: Server;
let port: number;

before(async () => {
  const config = loadConfig({ KINETIQ_AUTH_TOKEN: TEST_TOKEN, KINETIQ_PORT: '0', KINETIQ_MAX_BODY_BYTES: '4096' });
  const registry = new Registry();
  registerBuiltins(registry);
  const skills = new SkillCatalog();
  registerBuiltinSkills(skills);
  registerSkillTools(registry, skills);
  registry.addTool({ name: 'slow', description: 'never ends', inputSchema: { type: 'object' }, handler: () => new Promise(() => {}) });
  registry.addTool({ name: 'boom', description: 'throws', inputSchema: { type: 'object' }, handler: async () => { throw new Error('secret detail'); } });
  server = createHttpServer(config, { registry, logger: createLogger('error', () => {}), toolTimeoutMs: 50 });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  port = (server.address() as AddressInfo).port;
});
after(() => new Promise((done) => server.close(done)));

function http(body: string, headers: Record<string, string> = {}, method = 'POST', path = '/mcp') {
  return new Promise<{ status: number; body: any; headers: import('node:http').IncomingHttpHeaders }>((resolve, reject) => {
    const all = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${TEST_TOKEN}`, ...headers };
    const req = request({ host: '127.0.0.1', port, path, method, headers: all }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode!, body: data ? JSON.parse(data) : undefined, headers: res.headers }));
    });
    req.on('error', reject);
    req.end(body);
  });
}
const legacy = (method: string, params: object = {}, headers = {}) =>
  http(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), headers);
function modern(method: string, params: any = {}, headers = {}, version = '2026-07-28') {
  const _meta = { 'io.modelcontextprotocol/protocolVersion': version, 'io.modelcontextprotocol/clientCapabilities': {} };
  const name = params.name ?? params.uri;
  return http(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { ...params, _meta } }), {
    'mcp-protocol-version': version, 'mcp-method': method, ...(name ? { 'mcp-name': name } : {}), ...headers,
  });
}

test('modern: discover, list, call, read, prompt', async () => {
  const found = await modern('server/discover');
  assert.equal(found.status, 200);
  assert.ok(found.body.result.supportedVersions.includes('2026-07-28'));
  assert.equal(found.body.result.resultType, 'complete');
  const tools = (await modern('tools/list')).body.result;
  assert.ok(tools.tools.some((t: any) => t.name === 'kinetiq_ping'));
  assert.equal(tools.cacheScope, 'private');
  const call = await modern('tools/call', { name: 'kinetiq_ping', arguments: { message: 'hi' } });
  assert.equal(call.body.result.structuredContent.message, 'hi');
  const read = await modern('resources/read', { uri: 'kinetiq://server/info' });
  assert.match(read.body.result.contents[0].text, /version/);
  const prompt = await modern('prompts/get', { name: 'connection_test' });
  assert.match(prompt.body.result.messages[0].content.text, /kinetiq_ping/);
});

test('legacy: initialize, initialized, call', async () => {
  const init = await legacy('initialize', { protocolVersion: '2025-06-18', capabilities: {} });
  assert.equal(init.body.result.protocolVersion, '2025-06-18');
  const note = await http(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }));
  assert.equal(note.status, 202);
  const call = await legacy('tools/call', { name: 'kinetiq_ping' }, { 'mcp-protocol-version': '2025-06-18' });
  assert.equal(call.body.result.structuredContent.message, 'pong');
  assert.equal(call.body.result.resultType, undefined);
});

test('protocol errors', async () => {
  const header = await modern('tools/list', {}, { 'mcp-method': 'tools/call' });
  assert.deepEqual([header.status, header.body.error.code], [400, -32020]);
  const version = await modern('tools/list', {}, {}, '1900-01-01');
  assert.deepEqual([version.status, version.body.error.code], [400, -32022]);
  const method = await modern('nope');
  assert.deepEqual([method.status, method.body.error.code], [404, -32601]);
  assert.equal((await modern('tools/call', { name: 'missing' })).body.error.code, -32602);
  assert.equal((await http('{')).body.error.code, -32700);
  assert.equal((await http('[]')).body.error.code, -32600);
});

test('tool failures are reported without leaking detail', async () => {
  const bad = await legacy('tools/call', { name: 'kinetiq_ping', arguments: { extra: 1 } });
  assert.equal(bad.body.result.isError, true);
  const slow = await legacy('tools/call', { name: 'slow' });
  assert.match(slow.body.result.content[0].text, /timed out/);
  const boom = await legacy('tools/call', { name: 'boom' });
  assert.equal(boom.body.result.isError, true);
  assert.doesNotMatch(JSON.stringify(boom.body), /secret/);
});

test('authentication is required for MCP but not health checks', async () => {
  const missing = await http('{malformed-json', { authorization: '' });
  assert.equal(missing.status, 401);
  assert.equal(missing.body.error, 'unauthorized');
  assert.match(missing.headers?.['www-authenticate'] ?? '', /Bearer/);
  assert.equal((await http('{}', { authorization: 'Basic bad' })).status, 401);
  assert.equal((await http('{}', { authorization: 'Bearer wrong-token' })).status, 401);
  assert.equal((await http('{}', { authorization: `Bearer ${TEST_TOKEN}`, origin: 'https://evil.example' })).status, 403);
  const valid = await http(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }));
  assert.equal(valid.status, 200);
});

test('transport guards', async () => {
  assert.equal((await http('{}', { origin: 'https://evil.example' })).status, 403);
  assert.equal((await http('{}', { host: 'evil.example' })).status, 403);
  assert.equal((await http('', {}, 'GET')).status, 405);
  assert.equal((await http('x', { 'content-type': 'text/plain' })).status, 415);
  assert.equal((await http('{}', { accept: 'application/json' })).status, 406);
  assert.equal((await http('{}', { accept: 'application/json, text/event-stream;q=0' })).status, 406);
  assert.equal((await http('{}', { 'content-type': 'application/jsonx' })).status, 415);
  assert.equal((await http(JSON.stringify('x'.repeat(5000)))).status, 413);
  assert.equal((await http('', { authorization: '' }, 'GET', '/healthz')).status, 200);
});


test('skill tools list, search, retrieve instructions and check compatibility', async () => {
  const listed = await modern('tools/list');
  const names = listed.body.result.tools.map((tool: any) => tool.name);
  assert.ok(names.includes('kinetiq_skills_list'));
  assert.ok(names.includes('kinetiq_skills_search'));
  assert.ok(names.includes('kinetiq_skill_get'));
  assert.ok(names.includes('kinetiq_skill_check_compatibility'));

  const search = await modern('tools/call', { name: 'kinetiq_skills_search', arguments: { query: 'server-authoritative state' } });
  assert.equal(search.body.result.structuredContent.total, 1);
  assert.equal(search.body.result.structuredContent.skills[0].id, 'roblox-luau-engineering');
  assert.equal('instructions' in search.body.result.structuredContent.skills[0], false);

  const retrieved = await modern('tools/call', { name: 'kinetiq_skill_get', arguments: { skillId: 'roblox-luau-engineering' } });
  assert.match(retrieved.body.result.structuredContent.instructions, /Required workflow/);
  assert.ok(retrieved.body.result.structuredContent.instructions.length > 1000);

  const compatibility = await modern('tools/call', { name: 'kinetiq_skill_check_compatibility', arguments: {
    skillId: 'roblox-debugging-diagnosis', platform: 'roblox', taskCategory: 'error-diagnosis', availableTools: ['Roblox_Studio', 'browse'],
  } });
  assert.equal(compatibility.body.result.structuredContent.compatible, true);
  assert.deepEqual(compatibility.body.result.structuredContent.warnings, []);
});
