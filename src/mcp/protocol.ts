import { KinetiqError } from '../core/errors.ts';
import type { Logger } from '../core/logger.ts';
import type { Registry, Tool } from '../core/registry.ts';
import { isRecord, validate } from '../core/validate.ts';
import { VERSION } from '../core/version.ts';

export const MODERN = '2026-07-28';
export const LEGACY = ['2025-11-25', '2025-06-18'];
const SUPPORTED = [MODERN, ...LEGACY];
const META = 'io.modelcontextprotocol/';
const SERVER = { name: 'kinetiq', version: VERSION };
const CAPABILITIES = { tools: {}, resources: {}, prompts: {} };

export interface Reply {
  status: number;
  body?: unknown;
}
export interface Deps {
  registry: Registry;
  logger: Logger;
  toolTimeoutMs: number;
}
type Headers = Record<string, string | string[] | undefined>;
type Params = Record<string, unknown>;
type Id = string | number | null;

class RpcError extends Error {
  readonly code: number;
  readonly status: number;
  readonly data: unknown;
  constructor(code: number, message: string, status = 200, data?: unknown) {
    super(message);
    this.code = code;
    this.status = status;
    this.data = data;
  }
}

export const errorReply = (status: number, code: number, message: string, id: Id = null, data?: unknown): Reply => ({
  status,
  body: { jsonrpc: '2.0', id, error: { code, message, ...(data === undefined ? {} : { data }) } },
});

function decodeHeader(value: string): string {
  const match = /^=\?base64\?(.*)\?=$/.exec(value);
  if (!match) return value;
  try {
    const binary = atob(match[1]!);
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    return value;
  }
}

/** Checks the 2026-07-28 per-request metadata and its mirrored headers. */
function checkModern(method: string, params: Params, meta: Params | undefined, headers: Headers): void {
  const mismatch = (what: string) => new RpcError(-32020, `Header mismatch: ${what}`, 400);
  const version = meta?.[`${META}protocolVersion`];
  if (headers['mcp-protocol-version'] !== version) throw mismatch('MCP-Protocol-Version');
  if (headers['mcp-method'] !== method) throw mismatch('Mcp-Method');
  const named = { 'tools/call': 'name', 'prompts/get': 'name', 'resources/read': 'uri' }[method];
  if (named) {
    const header = headers['mcp-name'];
    if (typeof header !== 'string' || decodeHeader(header) !== params[named]) throw mismatch('Mcp-Name');
  }
  if (version !== MODERN) {
    throw new RpcError(-32022, 'Unsupported protocol version', 400, { supported: SUPPORTED, requested: version });
  }
  if (!isRecord(meta?.[`${META}clientCapabilities`])) {
    throw new RpcError(-32602, 'Missing clientCapabilities in _meta', 400);
  }
}

async function callTool(tool: Tool, args: unknown, deps: Deps, client: AbortSignal) {
  const failure = (text: string) => ({ content: [{ type: 'text', text }], isError: true });
  const problems = validate(tool.inputSchema, args);
  if (problems.length) return failure(`Invalid arguments: ${problems.join('; ')}`);
  const signal = AbortSignal.any([client, AbortSignal.timeout(deps.toolTimeoutMs)]);
  try {
    const aborted = new Promise<never>((_, reject) => {
      const stop = () => reject(new KinetiqError('timeout', 'Tool call timed out or was cancelled'));
      if (signal.aborted) stop();
      else signal.addEventListener('abort', stop, { once: true });
    });
    const out = await Promise.race([tool.handler(args as Params, signal), aborted]);
    if (tool.outputSchema && validate(tool.outputSchema, out).length) {
      throw new Error('Tool output does not match its schema');
    }
    return { content: [{ type: 'text', text: JSON.stringify(out) }], structuredContent: out };
  } catch (error) {
    deps.logger.error('tool failed', { tool: tool.name, error: String(error) });
    return failure(error instanceof KinetiqError ? error.message : 'Tool failed; see server log');
  }
}

async function dispatch(method: string, params: Params, modern: boolean, deps: Deps, signal: AbortSignal) {
  const { registry } = deps;
  const invalid = (message: string) => new RpcError(-32602, message);
  const cached = <T extends object>(result: T) => (modern ? { ...result, ttlMs: 0, cacheScope: 'private' } : result);
  const list = <T extends object>(key: string, items: T[]) => {
    if (params.cursor !== undefined) throw invalid('Invalid cursor');
    return cached({ [key]: items });
  };
  switch (method) {
    case 'server/discover':
      if (!modern) break;
      return cached({ supportedVersions: SUPPORTED, capabilities: CAPABILITIES });
    case 'initialize': {
      if (modern) break;
      const asked = params.protocolVersion;
      const protocolVersion = typeof asked === 'string' && LEGACY.includes(asked) ? asked : LEGACY[0];
      return { protocolVersion, capabilities: CAPABILITIES, serverInfo: SERVER };
    }
    case 'ping':
      if (modern) break;
      return {};
    case 'tools/list':
      return list('tools', [...registry.tools.values()].map(({ handler: _, ...tool }) => tool));
    case 'tools/call': {
      const tool = registry.tools.get(String(params.name));
      if (!tool) throw invalid(`Unknown tool: ${String(params.name)}`);
      return callTool(tool, params.arguments ?? {}, deps, signal);
    }
    case 'resources/list':
      return list('resources', [...registry.resources.values()].map(({ read: _, ...resource }) => resource));
    case 'resources/templates/list':
      return list('resourceTemplates', []);
    case 'resources/read': {
      const resource = registry.resources.get(String(params.uri));
      if (!resource) throw new RpcError(modern ? -32602 : -32002, 'Resource not found', 200, { uri: params.uri });
      const { uri, mimeType } = resource;
      return cached({ contents: [{ uri, mimeType, text: await resource.read() }] });
    }
    case 'prompts/list':
      return list('prompts', [...registry.prompts.values()].map(({ render: _, ...prompt }) => prompt));
    case 'prompts/get': {
      const prompt = registry.prompts.get(String(params.name));
      if (!prompt) throw invalid(`Unknown prompt: ${String(params.name)}`);
      const args = params.arguments ?? {};
      if (!isRecord(args) || Object.values(args).some((v) => typeof v !== 'string')) {
        throw invalid('Prompt arguments must be strings');
      }
      const missing = prompt.arguments.find((a) => a.required && !Object.hasOwn(args, a.name));
      if (missing) throw invalid(`Missing argument: ${missing.name}`);
      const text = prompt.render(args as Record<string, string>);
      return { description: prompt.description, messages: [{ role: 'user', content: { type: 'text', text } }] };
    }
  }
  throw new RpcError(-32601, 'Method not found', modern ? 404 : 200);
}

/** Handles one parsed JSON-RPC message. Keeps no state between requests. */
export async function handle(message: unknown, headers: Headers, deps: Deps, signal: AbortSignal): Promise<Reply> {
  if (!isRecord(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
    return errorReply(400, -32600, 'Invalid request');
  }
  const { method, id } = message;
  if (id === undefined) return { status: 202 };
  if (typeof id !== 'string' && typeof id !== 'number') return errorReply(400, -32600, 'Invalid id');
  const params = isRecord(message.params) ? message.params : {};
  const meta = isRecord(params._meta) ? params._meta : undefined;
  const header = headers['mcp-protocol-version'];
  const modern = meta?.[`${META}protocolVersion`] !== undefined || header === MODERN;
  try {
    if (modern) checkModern(method, params, meta, headers);
    else if (method !== 'initialize' && header !== undefined && !LEGACY.includes(String(header))) {
      throw new RpcError(-32022, 'Unsupported protocol version', 400, { supported: SUPPORTED, requested: header });
    }
    let result: object = await dispatch(method, params, modern, deps, signal);
    if (modern) result = { ...result, resultType: 'complete', _meta: { [`${META}serverInfo`]: SERVER } };
    return { status: 200, body: { jsonrpc: '2.0', id, result } };
  } catch (error) {
    if (error instanceof RpcError) return errorReply(error.status, error.code, error.message, id, error.data);
    deps.logger.error('request failed', { method, error: String(error) });
    return errorReply(500, -32603, 'Internal error', id);
  }
}
