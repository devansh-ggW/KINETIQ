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
    args: ['/d', '/s', '/c', '"C:\\Users\\Developer\\AppData\\Local\\Roblox\\mcp.bat"'],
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


test('concurrent connect requests share one Studio process', async () => {
  const registry = new Registry();
  let creates = 0;
  let releaseList!: (value: { tools: { name: string; inputSchema: unknown }[] }) => void;
  const waitForList = new Promise<{ tools: { name: string; inputSchema: unknown }[] }>((resolve) => {
    releaseList = resolve;
  });

  const bridge = new RobloxStudioBridge(registry, {
    createClient: async () => {
      creates += 1;
      return {
        client: {
          connect: async () => {},
          close: async () => {},
          listTools: async () => waitForList,
          callTool: async () => ({ structuredContent: {} }),
        },
        close: async () => {},
      };
    },
  });

  const first = bridge.connect();
  const second = bridge.connect();
  await Promise.resolve();
  assert.equal(creates, 1);
  releaseList({ tools: [] });
  const [a, b] = await Promise.all([first, second]);
  assert.equal(a.state, 'connected');
  assert.equal(b.state, 'connected');
  assert.equal(creates, 1);
  await bridge.close();
});

test('failed Studio tool discovery closes the newly created process', async () => {
  const registry = new Registry();
  let closed = 0;
  const bridge = new RobloxStudioBridge(registry, {
    createClient: async () => ({
      client: {
        connect: async () => {},
        close: async () => {},
        listTools: async () => { throw new Error('tool discovery failed'); },
        callTool: async () => ({ structuredContent: {} }),
      },
      close: async () => { closed += 1; },
    }),
  });

  await assert.rejects(bridge.connect(), /tool discovery failed/);
  assert.equal(closed, 1);
  assert.equal(bridge.status().state, 'error');
  assert.equal(registry.tools.has('kinetiq_roblox_script_read'), false);
});

test('closing while Studio starts prevents late tool registration', async () => {
  const registry = new Registry();
  let releaseFactory!: (value: {
    client: {
      connect(): Promise<void>;
      listTools(): Promise<{ tools: { name: string; inputSchema: unknown }[] }>;
      callTool(input: { name: string; arguments: Record<string, unknown> }): Promise<{ structuredContent: unknown }>;
      close(): Promise<void>;
    };
    close(): Promise<void>;
  }) => void;
  const waitForFactory = new Promise<{
    client: {
      connect(): Promise<void>;
      listTools(): Promise<{ tools: { name: string; inputSchema: unknown }[] }>;
      callTool(input: { name: string; arguments: Record<string, unknown> }): Promise<{ structuredContent: unknown }>;
      close(): Promise<void>;
    };
    close(): Promise<void>;
  }>((resolve) => { releaseFactory = resolve; });
  let closed = 0;

  const bridge = new RobloxStudioBridge(registry, {
    createClient: () => waitForFactory,
  });

  const connecting = bridge.connect();
  await Promise.resolve();
  await bridge.close();
  releaseFactory({
    client: {
      connect: async () => {},
      listTools: async () => ({
        tools: [{
          name: 'script_read',
          inputSchema: {
            type: 'object',
            properties: { path: { type: 'string' } },
            required: ['path'],
            additionalProperties: false,
          },
        }],
      }),
      callTool: async () => ({ structuredContent: {} }),
      close: async () => {},
    },
    close: async () => { closed += 1; },
  });

  const status = await connecting;
  assert.equal(status.state, 'closed');
  assert.equal(closed, 1);
  assert.equal(registry.tools.has('kinetiq_roblox_script_read'), false);
});


test('Studio response size limit includes both structured content and text blocks', async () => {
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
              properties: { path: { type: 'string' } },
              required: ['path'],
              additionalProperties: false,
            },
          }],
        }),
        callTool: async () => ({
          structuredContent: { ok: true },
          content: Array.from({ length: 20 }, () => ({ type: 'text', text: 'x'.repeat(16_000) })),
        }),
      },
      close: async () => {},
    }),
  });
  await bridge.connect();
  const tool = registry.tools.get('kinetiq_roblox_script_read');
  assert.ok(tool);
  await assert.rejects(
    tool.handler({ path: 'ServerScriptService/Main' }, new AbortController().signal),
    /result-size limit/,
  );
  await bridge.close();
});


test('Studio observation normalizes read-only state and console output', async () => {
  const registry = new Registry();
  const calls: { name: string; arguments: Record<string, unknown> }[] = [];
  const bridge = new RobloxStudioBridge(registry, {
    createClient: async () => ({
      client: {
        connect: async () => {},
        close: async () => {},
        listTools: async () => ({
          tools: [
            {
              name: 'get_studio_state',
              inputSchema: {
                type: 'object',
                properties: { studio_id: { type: 'string' } },
                required: ['studio_id'],
                additionalProperties: false,
              },
            },
            {
              name: 'get_console_output',
              inputSchema: {
                type: 'object',
                properties: { studio_id: { type: 'string' } },
                required: ['studio_id'],
                additionalProperties: false,
              },
            },
          ],
        }),
        callTool: async (input) => {
          calls.push(input);
          return {
            structuredContent: input.name === 'get_studio_state'
              ? { placeName: 'Test Place', isPlaying: false }
              : { entries: [{ level: 'error', message: 'Example diagnostic' }] },
          };
        },
      },
      close: async () => {},
    }),
  });

  await bridge.connect();
  const observe = registry.tools.get('kinetiq_roblox_studio_observe');
  assert.ok(observe);
  const snapshot = await observe.handler(
    { studioId: 'studio-123' },
    new AbortController().signal,
  );

  assert.equal(snapshot.studioId, 'studio-123');
  assert.equal(typeof snapshot.observedAt, 'string');
  assert.deepEqual(snapshot.unavailable, []);
  assert.deepEqual(
    (snapshot.observations as Record<string, { structuredContent: unknown }>).studioState.structuredContent,
    { placeName: 'Test Place', isPlaying: false },
  );
  assert.deepEqual(
    (snapshot.observations as Record<string, { structuredContent: unknown }>).consoleOutput.structuredContent,
    { entries: [{ level: 'error', message: 'Example diagnostic' }] },
  );
  assert.deepEqual(calls, [
    { name: 'get_studio_state', arguments: { studio_id: 'studio-123' } },
    { name: 'get_console_output', arguments: { studio_id: 'studio-123' } },
  ]);
  await bridge.close();
});

test('Studio observation reports tools with unsupported required arguments as unavailable', async () => {
  const registry = new Registry();
  const bridge = new RobloxStudioBridge(registry, {
    createClient: async () => ({
      client: {
        connect: async () => {},
        close: async () => {},
        listTools: async () => ({
          tools: [
            {
              name: 'get_studio_state',
              inputSchema: {
                type: 'object',
                properties: {
                  studio_id: { type: 'string' },
                  detail_level: { type: 'string' },
                },
                required: ['studio_id', 'detail_level'],
                additionalProperties: false,
              },
            },
          ],
        }),
        callTool: async () => ({ structuredContent: { unexpected: true } }),
      },
      close: async () => {},
    }),
  });

  await bridge.connect();
  const observe = registry.tools.get('kinetiq_roblox_studio_observe');
  assert.ok(observe);
  const snapshot = await observe.handler(
    { studioId: 'studio-123' },
    new AbortController().signal,
  );
  assert.deepEqual(snapshot.observations, {});
  assert.deepEqual(snapshot.unavailable, ['get_studio_state', 'get_console_output']);
  await bridge.close();
});


test('Studio bridge remains closed and clears connection status when shutdown throws', async () => {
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
              properties: { path: { type: 'string' } },
              required: ['path'],
              additionalProperties: false,
            },
          }],
        }),
        callTool: async () => ({ structuredContent: {} }),
      },
      close: async () => { throw new Error('shutdown failed'); },
    }),
  });

  await bridge.connect();
  await assert.rejects(bridge.close(), /shutdown failed/);
  assert.equal(bridge.status().state, 'closed');
  await assert.rejects(bridge.connect(), /closed/);
  const readTool = registry.tools.get('kinetiq_roblox_script_read');
  assert.ok(readTool);
  await assert.rejects(
    readTool.handler({ path: 'ServerScriptService/Main' }, new AbortController().signal),
    /not connected/,
  );
});
