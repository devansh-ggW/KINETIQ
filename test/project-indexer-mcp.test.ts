import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { loadConfig } from '../src/core/config.ts';
import { createLogger } from '../src/core/logger.ts';
import { Registry } from '../src/core/registry.ts';
import { FileStore } from '../src/core/store.ts';
import { createHttpServer } from '../src/mcp/http.ts';
import { ProjectIndexer, type ProjectIndexDocument } from '../src/projects/indexer.ts';
import { registerProjectTools } from '../src/projects/tools.ts';

const TOKEN = 'test-only-project-context-token-00000000000000000000';

function call(port: number, method: string, params: Record<string, unknown> = {}) {
  return new Promise<{ status: number; body: any }>((resolve, reject) => {
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method, params });
    const req = request({
      host: '127.0.0.1',
      port,
      path: '/mcp',
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + TOKEN,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'content-length': Buffer.byteLength(body),
      },
    }, (res) => {
      let raw = '';
      res.on('data', (chunk) => { raw += chunk; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: raw ? JSON.parse(raw) : undefined }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

test('local MCP exposes bounded read-only project context tools', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kinetiq-project-mcp-root-'));
  const data = await mkdtemp(join(tmpdir(), 'kinetiq-project-mcp-data-'));
  await mkdir(join(root, 'src'), { recursive: true });
  await writeFile(join(root, 'README.md'), 'A sample local project.');
  await writeFile(join(root, 'src', 'game.luau'), 'local function renderLoop() end');
  await writeFile(join(root, '.env'), 'TOKEN=never-return-this');

  const registry = new Registry();
  const indexer = new ProjectIndexer(root, new FileStore<ProjectIndexDocument>(data));
  registerProjectTools(registry, indexer);
  const server: Server = createHttpServer(
    loadConfig({ KINETIQ_AUTH_TOKEN: TOKEN, KINETIQ_PORT: '0' }),
    { registry, logger: createLogger('error', () => {}), toolTimeoutMs: 1_000 },
  );

  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const port = (server.address() as AddressInfo).port;
    const listed = await call(port, 'tools/list');
    assert.equal(listed.status, 200);
    const names = listed.body.result.tools.map((tool: { name: string }) => tool.name);
    assert.ok(names.includes('kinetiq_project_index'));
    assert.ok(names.includes('kinetiq_project_search'));
    assert.ok(names.includes('kinetiq_project_file_read'));

    const invoke = async (name: string, args: Record<string, unknown>) => {
      const response = await call(port, 'tools/call', { name, arguments: args });
      assert.equal(response.status, 200);
      return response.body.result;
    };

    const indexed = await invoke('kinetiq_project_index', {});
    assert.equal(indexed.structuredContent.summary.filesIndexed, 2);
    const searched = await invoke('kinetiq_project_search', { query: 'renderLoop' });
    assert.equal(searched.structuredContent.results.total, 1);
    assert.equal(searched.structuredContent.results.matches[0].path, 'src/game.luau');

    const read = await invoke('kinetiq_project_file_read', { path: 'src/game.luau' });
    assert.match(read.structuredContent.file.content, /renderLoop/);
    const denied = await invoke('kinetiq_project_file_read', { path: '../outside.ts' });
    assert.equal(denied.isError, true);
    const hidden = await invoke('kinetiq_project_file_read', { path: '.env' });
    assert.equal(hidden.isError, true);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
    await rm(data, { recursive: true, force: true });
  }
});
