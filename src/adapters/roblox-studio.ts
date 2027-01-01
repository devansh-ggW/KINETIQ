import { constants } from 'node:fs';
import { access } from 'node:fs/promises';
import { join, win32 } from 'node:path';
import { KinetiqError } from '../core/errors.ts';
import { Registry } from '../core/registry.ts';
import type { Schema } from '../core/validate.ts';

type Platform = 'win32' | 'darwin' | string;

interface RemoteTool {
  name: string;
  inputSchema?: unknown;
}

interface RemoteResult {
  isError?: boolean;
  structuredContent?: unknown;
  content?: unknown[];
}

interface StudioClient {
  connect(transport: unknown): Promise<void>;
  listTools(): Promise<{ tools: RemoteTool[] }>;
  callTool(params: { name: string; arguments: Record<string, unknown> }): Promise<RemoteResult>;
  close(): Promise<void>;
}

interface ConnectedClient {
  client: StudioClient;
  close(): Promise<void>;
}

export type StudioClientFactory = () => Promise<ConnectedClient>;

export interface RobloxStudioBridgeOptions {
  createClient?: StudioClientFactory;
  platform?: Platform;
  env?: Record<string, string | undefined>;
}

export interface RobloxStudioStatus {
  state: 'disconnected' | 'connecting' | 'connected' | 'error' | 'closed';
  exposedTools: string[];
  skippedTools: string[];
  lastError?: string;
}

const READ_ONLY_TOOLS = new Set([
  'list_roblox_studios',
  'get_studio_state',
  'get_console_output',
  'script_read',
  'script_search',
  'script_grep',
  'search_game_tree',
  'inspect_instance',
]);

const SCHEMA_KEYS = new Set([
  'type', 'description', 'properties', 'required', 'additionalProperties',
  'items', 'enum', 'maxLength',
]);

const IGNORED_METADATA_KEYS = new Set(['$schema', '$id', 'title', 'default', 'examples']);

const MAX_RESULT_BYTES = 128 * 1024;
const MAX_CONTENT_BLOCKS = 20;
const MAX_CONTENT_TEXT = 16_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function resolveRobloxStudioCommand(
  platform: Platform = process.platform,
  env: Record<string, string | undefined> = process.env,
): { command: string; args: string[] } {
  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA;
    if (!localAppData) throw new KinetiqError('config', 'LOCALAPPDATA is unavailable; cannot locate Roblox Studio MCP');
    if (localAppData.includes('"') || localAppData.includes('\r') || localAppData.includes('\n')) {
      throw new KinetiqError('config', 'LOCALAPPDATA contains unsupported characters');
    }
    const batchPath = win32.join(localAppData, 'Roblox', 'mcp.bat');
    return {
      command: 'cmd.exe',
      args: ['/d', '/s', '/c', '"' + batchPath + '"'],
    };
  }

  if (platform === 'darwin') {
    return {
      command: '/Applications/RobloxStudio.app/Contents/MacOS/StudioMCP',
      args: [],
    };
  }

  throw new KinetiqError('config', 'The official Roblox Studio MCP connector supports Windows and macOS only');
}

function toSupportedSchema(value: unknown, depth = 0): Schema | undefined {
  if (!isRecord(value) || depth > 8 || typeof value.type !== 'string') return undefined;
  if (!['object', 'array', 'string', 'number', 'integer', 'boolean'].includes(value.type)) return undefined;

  for (const key of Object.keys(value)) {
    if (!SCHEMA_KEYS.has(key) && !IGNORED_METADATA_KEYS.has(key)) return undefined;
  }

  if (value.additionalProperties !== undefined && value.additionalProperties !== false) {
    return undefined;
  }

  const schema: Schema = { type: value.type as Schema['type'] };

  if (typeof value.description === 'string') schema.description = value.description.slice(0, 500);
  if (value.maxLength !== undefined) {
    if (!Number.isInteger(value.maxLength) || (value.maxLength as number) < 0 || (value.maxLength as number) > 100_000) {
      return undefined;
    }
    schema.maxLength = value.maxLength as number;
  }

  if (value.enum !== undefined) {
    if (!Array.isArray(value.enum) || value.enum.some((item) =>
      typeof item !== 'string' && typeof item !== 'number')) return undefined;
    schema.enum = value.enum as (string | number)[];
  }

  if (value.required !== undefined) {
    if (!Array.isArray(value.required) || value.required.some((item) => typeof item !== 'string')) return undefined;
    schema.required = value.required as string[];
  }

  if (value.type === 'object') {
    schema.additionalProperties = false;
    if (value.properties !== undefined) {
      if (!isRecord(value.properties) || Object.keys(value.properties).length > 80) return undefined;
      const properties = Object.create(null) as Record<string, Schema>;
      for (const [name, child] of Object.entries(value.properties)) {
        if (name === '__proto__' || name === 'prototype' || name === 'constructor') return undefined;
        const parsed = toSupportedSchema(child, depth + 1);
        if (!parsed) return undefined;
        properties[name] = parsed;
      }
      schema.properties = properties;
    }
    if ((schema.required ?? []).some((name) => !Object.hasOwn(schema.properties ?? {}, name))) return undefined;
  }

  if (value.type === 'array') {
    if (value.items === undefined) return undefined;
    const items = toSupportedSchema(value.items, depth + 1);
    if (!items) return undefined;
    schema.items = items;
  }

  return schema;
}

function sanitizeRemoteResult(result: RemoteResult): Record<string, unknown> {
  const content = (Array.isArray(result.content) ? result.content : [])
    .slice(0, MAX_CONTENT_BLOCKS)
    .map((block) => {
      if (!isRecord(block)) return { type: 'text', text: '[Unsupported Studio response block]' };
      if (block.type === 'text' && typeof block.text === 'string') {
        return { type: 'text', text: block.text.slice(0, MAX_CONTENT_TEXT) };
      }
      return { type: typeof block.type === 'string' ? block.type : 'unknown' };
    });

  const output: Record<string, unknown> = {
    isError: result.isError === true,
    content,
  };
  if (isRecord(result.structuredContent)) {
    output.structuredContent = result.structuredContent;
  }

  try {
    const serialized = JSON.stringify(output);
    if (new TextEncoder().encode(serialized).byteLength > MAX_RESULT_BYTES) {
      throw new KinetiqError('invalid_input', 'Roblox Studio response exceeded the KINETIQ result-size limit');
    }
  } catch (error) {
    if (error instanceof KinetiqError) throw error;
    throw new KinetiqError('invalid_input', 'Roblox Studio returned a non-serializable response');
  }

  return output;
}

async function createOfficialStudioClient(
  platform: Platform,
  env: Record<string, string | undefined>,
): Promise<ConnectedClient> {
  const command = resolveRobloxStudioCommand(platform, env);

  if (platform === 'win32') {
    const batchPath = command.args[1]!;
    try {
      await access(batchPath, constants.R_OK);
    } catch {
      throw new KinetiqError('config', 'Roblox Studio MCP launcher was not found at the official installation path');
    }
  } else {
    try {
      await access(command.command, constants.X_OK);
    } catch {
      throw new KinetiqError('config', 'Roblox Studio MCP executable was not found at the official application path');
    }
  }

  // Load Node-only MCP transport modules only after the owner explicitly connects.
  const [{ Client }, { StdioClientTransport }] = await Promise.all([
    import('@modelcontextprotocol/client'),
    import('@modelcontextprotocol/client/stdio'),
  ]);

  const transport = new StdioClientTransport({
    command: command.command,
    args: command.args,
  });

  const client = new Client({
    name: 'kinetiq-roblox-studio',
    version: '0.1.0',
  });

  try {
    await client.connect(transport);
  } catch (error) {
    await client.close().catch(() => undefined);
    throw error;
  }

  return { client, close: () => client.close() };
}

/**
 * An explicitly enabled, local-only, read-only adapter for Roblox Studio's built-in MCP server.
 * It never registers write or execution tools such as multi_edit or execute_luau.
 */
export class RobloxStudioBridge {
  readonly #registry: Registry;
  readonly #factory: StudioClientFactory;
  readonly #remoteSchemas = new Map<string, Schema>();
  #connection: ConnectedClient | undefined;
  #connectPromise: Promise<RobloxStudioStatus> | undefined;
  #closed = false;
  #status: RobloxStudioStatus = {
    state: 'disconnected',
    exposedTools: [],
    skippedTools: [],
  };

  constructor(registry: Registry, options: RobloxStudioBridgeOptions = {}) {
    this.#registry = registry;
    const platform = options.platform ?? process.platform;
    const env = options.env ?? process.env;
    this.#factory = options.createClient ?? (() => createOfficialStudioClient(platform, env));
    this.#registerControlTools();
  }

  status(): RobloxStudioStatus {
    return structuredClone(this.#status);
  }

  async connect(): Promise<RobloxStudioStatus> {
    if (this.#connection) return this.status();
    if (this.#closed) {
      throw new KinetiqError('conflict', 'Roblox Studio bridge has been closed');
    }
    if (this.#connectPromise) return this.#connectPromise;

    const attempt = this.#connectInternal();
    this.#connectPromise = attempt;
    try {
      return await attempt;
    } finally {
      if (this.#connectPromise === attempt) this.#connectPromise = undefined;
    }
  }

  async #connectInternal(): Promise<RobloxStudioStatus> {
    this.#status = { state: 'connecting', exposedTools: [], skippedTools: [] };
    let connection: ConnectedClient | undefined;

    try {
      connection = await this.#factory();
      if (this.#closed) {
        await connection.close();
        return this.status();
      }

      const listed = await connection.client.listTools();
      if (this.#closed) {
        await connection.close();
        return this.status();
      }

      const exposed: string[] = [];
      const skipped: string[] = [];
      this.#remoteSchemas.clear();

      for (const tool of listed.tools) {
        if (!READ_ONLY_TOOLS.has(tool.name)) {
          skipped.push(tool.name);
          continue;
        }
        const schema = toSupportedSchema(tool.inputSchema);
        if (!schema || schema.type !== 'object') {
          skipped.push(tool.name);
          continue;
        }

        const localName = 'kinetiq_roblox_' + tool.name;
        if (this.#registry.tools.has(localName)) {
          skipped.push(tool.name);
          continue;
        }

        this.#remoteSchemas.set(tool.name, schema);
        this.#registry.addTool({
          name: localName,
          description: this.#descriptionFor(tool.name),
          inputSchema: schema,
          handler: async (args) => {
            if (!this.#connection) throw new KinetiqError('conflict', 'Roblox Studio is not connected');
            const result = await this.#connection.client.callTool({
              name: tool.name,
              arguments: args,
            });
            return sanitizeRemoteResult(result);
          },
        });
        exposed.push(localName);
      }

      this.#connection = connection;
      connection = undefined;
      this.#status = { state: 'connected', exposedTools: exposed, skippedTools: skipped };
      return this.status();
    } catch (error) {
      await connection?.close().catch(() => undefined);
      this.#remoteSchemas.clear();
      if (!this.#closed) {
        this.#status = {
          state: 'error',
          exposedTools: [],
          skippedTools: [],
          lastError: error instanceof Error ? error.message.slice(0, 300) : 'Studio connection failed',
        };
      }
      if (this.#closed) return this.status();
      throw new KinetiqError('config', this.#status.lastError ?? 'Studio connection failed');
    }
  }

  async close(): Promise<void> {
    this.#closed = true;
    if (!this.#connection) {
      this.#status = { state: 'closed', exposedTools: [], skippedTools: [] };
      return;
    }

    const connection = this.#connection;
    this.#connection = undefined;
    await connection.close();
    this.#status = { state: 'closed', exposedTools: [], skippedTools: [] };
  }

  #descriptionFor(name: string): string {
    const descriptions: Record<string, string> = {
      list_roblox_studios: 'List Roblox Studio sessions connected to the official local Studio MCP server.',
      get_studio_state: 'Read the current state of a Roblox Studio session. This tool does not modify the place.',
      get_console_output: 'Read recent Roblox Studio console output for diagnosis.',
      script_read: 'Read a script or ModuleScript from the currently open Roblox place.',
      script_search: 'Search script contents in the currently open Roblox place.',
      script_grep: 'Search script text using the official Studio MCP read-only search operation.',
      search_game_tree: 'Search the current Roblox place hierarchy without modifying instances.',
      inspect_instance: 'Inspect properties and hierarchy information for a Roblox instance.',
    };
    return descriptions[name] ?? 'Read-only Roblox Studio inspection operation.';
  }

  async #observe(studioId: string): Promise<Record<string, unknown>> {
    if (typeof studioId !== 'string' || studioId.trim().length === 0 || studioId.length > 100) {
      throw new KinetiqError('invalid_input', 'studioId must be a non-empty string of at most 100 characters');
    }
    if (!this.#connection) throw new KinetiqError('conflict', 'Roblox Studio is not connected');

    const observations: Record<string, unknown> = {};
    const unavailable: string[] = [];

    const requests = [
      { toolName: 'get_studio_state', outputKey: 'studioState' },
      { toolName: 'get_console_output', outputKey: 'consoleOutput' },
    ];

    for (const request of requests) {
      const schema = this.#remoteSchemas.get(request.toolName);
      const studioIdSchema = schema?.properties?.studio_id;
      const required = schema?.required ?? [];
      if (schema?.type !== 'object' || studioIdSchema?.type !== 'string'
        || required.some((name) => name !== 'studio_id')) {
        unavailable.push(request.toolName);
        continue;
      }

      try {
        const result = await this.#connection.client.callTool({
          name: request.toolName,
          arguments: { studio_id: studioId },
        });
        observations[request.outputKey] = sanitizeRemoteResult(result);
      } catch {
        observations[request.outputKey] = {
          status: 'error',
          message: 'The Studio observation request failed',
        };
      }
    }

    const snapshot = {
      studioId,
      observedAt: new Date().toISOString(),
      observations,
      unavailable,
    };

    if (new TextEncoder().encode(JSON.stringify(snapshot)).byteLength > MAX_RESULT_BYTES) {
      throw new KinetiqError('invalid_input', 'Combined Roblox Studio observation exceeded the KINETIQ result-size limit');
    }

    return snapshot;
  }

  #registerControlTools(): void {
    this.#registry.addTool({
      name: 'kinetiq_roblox_studio_connect',
      description: 'Connect this local KINETIQ process to the official Roblox Studio MCP server. Requires KINETIQ_ROBLOX_STUDIO_ENABLED=true and Roblox Studio installed on this same machine. Only read-only tools are exposed.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      handler: async () => ({ status: await this.connect() }),
    });

    this.#registry.addTool({
      name: 'kinetiq_roblox_studio_status',
      description: 'Read the local Roblox Studio MCP connection status and the names of read-only tools exposed by KINETIQ.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      handler: async () => ({ status: this.status() }),
    });

    this.#registry.addTool({
      name: 'kinetiq_roblox_studio_observe',
      description: 'Capture a normalized read-only snapshot of Roblox Studio session state and console output for one studio_id. Fields unavailable from the installed Studio MCP schema are explicitly listed.',
      inputSchema: {
        type: 'object',
        properties: { studioId: { type: 'string', maxLength: 100 } },
        required: ['studioId'],
        additionalProperties: false,
      },
      handler: async (args) => this.#observe(args.studioId as string),
    });
  }
}

