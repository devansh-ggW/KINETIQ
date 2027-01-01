import { registerBuiltins } from '../src/builtins.ts';
import { KinetiqError } from '../src/core/errors.ts';
import type { Logger } from '../src/core/logger.ts';
import { Registry } from '../src/core/registry.ts';
import { errorReply, handle, type Deps, type Reply } from '../src/mcp/protocol.ts';
import { registerBuiltinSkills } from '../src/skills/builtins.ts';
import { SkillCatalog } from '../src/skills/catalog.ts';
import { registerSkillTools } from '../src/skills/tools.ts';

export interface WorkerEnv {
  ASSETS: {
    fetch(request: Request): Promise<Response>;
  };
  /** Set with a Cloudflare Worker secret. Never store this in source control. */
  KINETIQ_AUTH_TOKEN?: string;
  /** Optional comma-separated exact origins allowed to send MCP requests. */
  KINETIQ_ALLOWED_ORIGINS?: string;
  /** Optional integer from 1,024 through 16,777,216. Defaults to 1 MiB. */
  KINETIQ_MAX_BODY_BYTES?: string;
  /** Optional integer from 1 through 600,000. Defaults to 30 seconds. */
  KINETIQ_TOOL_TIMEOUT_MS?: string;
}

const DEFAULT_MAX_BODY_BYTES = 1_048_576;
const DEFAULT_TOOL_TIMEOUT_MS = 30_000;

function log(level: 'debug' | 'info' | 'warn' | 'error', message: string, fields: Record<string, unknown> = {}): void {
  const line = JSON.stringify({ ...fields, time: new Date().toISOString(), level, message });
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else if (level === 'info') console.info(line);
  else console.debug(line);
}

const logger: Logger = {
  debug: (message, fields) => log('debug', message, fields),
  info: (message, fields) => log('info', message, fields),
  warn: (message, fields) => log('warn', message, fields),
  error: (message, fields) => log('error', message, fields),
};

/** Register the existing, read-only core and skill tools once per Worker isolate. */
const registry = new Registry();
registerBuiltins(registry);
const skills = new SkillCatalog();
registerBuiltinSkills(skills);
registerSkillTools(registry, skills);

function boundedInteger(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number | undefined {
  if (raw === undefined) return fallback;
  if (!/^\d+$/.test(raw)) return undefined;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= min && value <= max ? value : undefined;
}

function jsonResponse(status: number, body?: unknown, extraHeaders: Record<string, string> = {}): Response {
  const headers = new Headers({
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...extraHeaders,
  });
  if (body !== undefined) {
    headers.set('content-type', 'application/json; charset=utf-8');
    return new Response(JSON.stringify(body), { status, headers });
  }
  return new Response(null, { status, headers });
}

function acceptsMcpResponse(value: string | null): boolean {
  if (!value) return false;
  const accepted = new Set<string>();
  for (const item of value.split(',')) {
    const [rawType, ...parameters] = item.trim().split(';');
    const type = rawType?.trim().toLowerCase();
    const quality = parameters.find((part) => /^\s*q\s*=/i.test(part));
    const q = quality ? Number(quality.split('=')[1]) : 1;
    if (type && Number.isFinite(q) && q > 0) accepted.add(type);
  }
  return accepted.has('application/json') && accepted.has('text/event-stream');
}

function hasAllowedOrigin(request: Request, configuredOrigins?: string): boolean {
  const origin = request.headers.get('origin');
  if (origin === null) return true;
  try {
    const requestOrigin = new URL(request.url).origin;
    const parsedOrigin = new URL(origin);
    if (parsedOrigin.origin !== origin) return false;
    const suppliedOrigin = parsedOrigin.origin;
    const allowed = new Set([requestOrigin]);

    for (const entry of configuredOrigins?.split(',') ?? []) {
      const candidate = entry.trim();
      if (!candidate) continue;
      try {
        const parsed = new URL(candidate);
        // Accept origins only, not paths, credentials or query strings.
        if (parsed.origin === candidate) allowed.add(parsed.origin);
      } catch {
        // Ignore malformed entries. A bad allowlist item must not widen access.
      }
    }

    return allowed.has(suppliedOrigin);
  } catch {
    return false;
  }
}

async function readBody(request: Request, limit: number): Promise<string | undefined> {
  if (request.body === null) return '';
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel().catch(() => undefined);
        return undefined;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

async function sha256(value: string): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return new Uint8Array(digest);
}

/** Fixed-length digest comparison avoids comparing bearer-token strings directly. */
function constantTimeEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false;
  let difference = 0;
  for (let index = 0; index < left.byteLength; index += 1) {
    difference |= left[index]! ^ right[index]!;
  }
  return difference === 0;
}

async function verifyBearerToken(header: string | null, expectedToken: string): Promise<boolean> {
  if (!header || header.length > 4096) return false;
  const match = /^Bearer ([^\s,]+)$/i.exec(header);
  if (!match) return false;
  const [expected, actual] = await Promise.all([sha256(expectedToken), sha256(match[1]!)]);
  return constantTimeEqual(expected, actual);
}

function toProtocolHeaders(headers: Headers): Record<string, string> {
  const result: Record<string, string> = Object.create(null) as Record<string, string>;
  headers.forEach((value, name) => {
    result[name.toLowerCase()] = value;
  });
  return result;
}

async function handleMcp(request: Request, env: WorkerEnv): Promise<Response> {
  if (!hasAllowedOrigin(request, env.KINETIQ_ALLOWED_ORIGINS)) {
    return jsonResponse(403, { error: 'forbidden_origin' });
  }

  if (request.method !== 'POST') {
    return jsonResponse(405, undefined, { allow: 'POST' });
  }

  const token = env.KINETIQ_AUTH_TOKEN;
  if (typeof token !== 'string' || token.length < 32) {
    log('error', 'MCP endpoint is not configured: KINETIQ_AUTH_TOKEN is missing or too short');
    return jsonResponse(503, { error: 'server_not_configured' });
  }

  if (!(await verifyBearerToken(request.headers.get('authorization'), token))) {
    return jsonResponse(401, { error: 'unauthorized' }, {
      'www-authenticate': 'Bearer realm="kinetiq", error="invalid_token"',
    });
  }

  const contentType = (request.headers.get('content-type') ?? '').split(';', 1)[0]?.trim().toLowerCase();
  if (contentType !== 'application/json') return jsonResponse(415);
  if (!acceptsMcpResponse(request.headers.get('accept'))) return jsonResponse(406);

  const maxBodyBytes = boundedInteger(env.KINETIQ_MAX_BODY_BYTES, DEFAULT_MAX_BODY_BYTES, 1024, 16_777_216);
  const toolTimeoutMs = boundedInteger(env.KINETIQ_TOOL_TIMEOUT_MS, DEFAULT_TOOL_TIMEOUT_MS, 1, 600_000);
  if (maxBodyBytes === undefined || toolTimeoutMs === undefined) {
    log('error', 'MCP endpoint has invalid runtime configuration');
    return jsonResponse(503, { error: 'server_not_configured' });
  }

  const contentLength = request.headers.get('content-length');
  if (contentLength !== null) {
    if (!/^\d+$/.test(contentLength)) return jsonResponse(400, { error: 'invalid_content_length' });
    if (Number(contentLength) > maxBodyBytes) {
      return jsonResponse(413, errorReply(413, -32600, 'Request too large').body);
    }
  }

  const raw = await readBody(request, maxBodyBytes);
  if (raw === undefined) {
    return jsonResponse(413, errorReply(413, -32600, 'Request too large').body);
  }

  let message: unknown;
  try {
    message = JSON.parse(raw);
  } catch {
    return jsonResponse(400, errorReply(400, -32700, 'Parse error').body);
  }

  const deps: Deps = { registry, logger, toolTimeoutMs };
  const reply: Reply = await handle(message, toProtocolHeaders(request.headers), deps, request.signal);
  logger.debug('request', { status: reply.status });
  return jsonResponse(reply.status, reply.body);
}

const worker = {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    try {
      const url = new URL(request.url);

      if (url.pathname === '/healthz' && request.method === 'GET') {
        return jsonResponse(200, { status: 'ok' });
      }

      if (url.pathname === '/mcp') return await handleMcp(request, env);
      if (url.pathname.startsWith('/mcp')) return jsonResponse(404, { error: 'not_found' });

      if (!env.ASSETS || typeof env.ASSETS.fetch !== 'function') {
        log('error', 'Static assets binding is unavailable');
        return new Response('Static assets unavailable', { status: 500 });
      }
      return await env.ASSETS.fetch(request);
    } catch (error) {
      log('error', 'Worker request failed', {
        error: error instanceof KinetiqError ? error.message : String(error),
      });
      return jsonResponse(500, { error: 'internal_error' });
    }
  },
};

export default worker;
