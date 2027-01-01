import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Registry } from '../src/core/registry.ts';
import { KinetiqError } from '../src/core/errors.ts';
import {
  RobloxStudioBridge,
  resolveRobloxStudioCommand,
  type StudioClientFactory,
} from '../src/adapters/roblox-studio.ts';

test('official Roblox Studio MCP command resolution is fixed to supported install paths', () => {
  assert.deepEqual(resolveRobloxStudioCommand('win32', {
    LOCALAPPDATA: 'C:\\Users\\Developer\\AppData\\Local',
  }), {
    command: 'cmd.exe',
    args: ['/c', 'C:\\Users\\Developer\\AppData\\Local\\Roblox\\mcp.bat'],
  });

  assert.deepEqual(resolveRobloxStudioCommand('darwin', {}), {
    command: '/Applications/RobloxStudio.app/Contents/MacOS/StudioMCP',
    args: [],
  });

  assert.throws(
    () => resolveRobloxStudioCommand('linux', {}),
    (error: unknown) => error instanceof KinetiqError && error.code === 'config',
  );
  assert.throws(
    () => resolveRobloxStudioCommand('win32', {}),
    /LOCALAPPDATA/,
  );
});

test('Roblox bridge exposes only the explicit read-only allowlist and proxies bounded calls', async () => {
  const registry = new Registry();
  const calls: { name: string; arguments: Record<string, unknown> }[] = [];
  let closed = 0;

  const createClient: StudioClientFactory = async () => ({
    client: {
      connect: async () => {},
      close: async () => { closed += 1; },
      listTools: async () => ({
        tools: [
          {
            name: 'list_roblox_studios',
            inputSchema: { type: 'object', properties: {}, additionalProperties: false },
          },
          {
            name: 'script_read',
            inputSchema: {
              type: 'object',
              properties: {
                studio_id: { type: 'string', maxLength: 80 },
                script_path: { type: 'string', maxLength: 500 },
              },
              required: ['studio_id', 'script_path'],
              additionalProperties: false,
            },
          },
          {
            name: 'multi_edit',
            inputSchema: { type: 'object', properties: {}, additionalProperties: false },
          },
          {
            name: 'execute_luau',
            inputSchema: { type: 'object', properties: {}, additionalProperties: false },
          },
          {
            name: 'unknown_tool',
            inputSchema: { type: 'object', properties: {}, additionalProperties: false },
          },
          {
            name: 'inspect_instance',
            inputSchema: {
              type: 'object',
              properties: { studio_id: { type: 'string' }, path: { type: 'string' } },
              required: ['studio_id', 'path'],
              additionalProperties: false,
            },
          },
        ],
      }),
      callTool: async (input) => {
        calls.push(input);
        return { structuredContent: { source: 'studio', instance: input.arguments.script_path ?? input.arguments.path } };
      },
    },
    close: async () => { closed += 1; },
  });

  const bridge = new RobloxStudioBridge(registry, { createClient });
  assert.equal(bridge.status().state, 'disconnected');

  const connected = await bridge.connect();
  assert.equal(connected.state, 'connected');
  assert.deepEqual(connected.exposedTools, [
    'kinetiq_roblox_list_roblox_studios',
    'kinetiq_roblox_script_read',
    'kinetiq_roblox_inspect_instance',
  ]);
  assert.ok(connected.skippedTools.includes('multi_edit'));
  assert.ok(connected.skippedTools.includes('execute_luau'));
  assert.ok(connected.skippedTools.includes('unknown_tool'));

  const scriptRead = registry.tools.get('kinetiq_roblox_script_read');
  assert.ok(scriptRead);
  const result = await scriptRead.handler({
    studio_id: 'studio-1',
    script_path: 'ServerScriptService/Game',
  }, new AbortController().signal);
  assert.deepEqual(result.structuredContent, {
    source: 'studio',
    instance: 'ServerScriptService/Game',
  });
  assert.deepEqual(calls, [{
    name: 'script_read',
    arguments: { studio_id: 'studio-1', script_path: 'ServerScriptService/Game' },
  }]);

  const edit = registry.tools.get('kinetiq_roblox_multi_edit');
  assert.equal(edit, undefined);

  await bridge.close();
  assert.equal(bridge.status().state, 'closed');
  assert.equal(closed, 1);
  await assert.rejects(bridge.connect(), /closed/);
});

test('Roblox bridge rejects schemas with constraints KINETIQ cannot enforce', async () => {
  const registry = new Registry();
  const bridge = new RobloxStudioBridge(registry, {
    createClient: async () => ({
      client: {
        connect: async () => {},
        close: async () => {},
        listTools: async () => ({
          tools: [{
            name: 'script_read',
            inputSchema: {
              type: 'object',
              properties: { path: { type: 'string', pattern: '^ServerScriptService/' } },
              required: ['path'],
              additionalProperties: false,
            },
          }],
        }),
        callTool: async () => ({ structuredContent: {} }),
      },
      close: async () => {},
    }),
  });

  const status = await bridge.connect();
  assert.deepEqual(status.exposedTools, []);
  assert.deepEqual(status.skippedTools, ['script_read']);
  await bridge.close();
});

test('Roblox bridge handles startup failure without registering partial tools', async () => {
  const registry = new Registry();
  const bridge = new RobloxStudioBridge(registry, {
    createClient: async () => { throw new Error('Studio process is unavailable'); },
  });

  await assert.rejects(bridge.connect(), /Studio process is unavailable/);
  assert.equal(bridge.status().state, 'error');
  assert.equal(registry.tools.has('kinetiq_roblox_script_read'), false);
});
