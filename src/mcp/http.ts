import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Config } from '../core/config.ts';
import { StaticBearerTokenVerifier, type AccessTokenVerifier } from '../core/auth.ts';
import { errorReply, handle, type Deps, type Reply } from './protocol.ts';

/** Rejects foreign web pages, including ones using DNS rebinding to reach loopback. */
function allowed(req: IncomingMessage, config: Config): boolean {
  const host = (req.headers.host ?? '').replace(/:\d+$/, '');
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(host)) return false;
  const origin = req.headers.origin;
  return origin === undefined || config.allowedOrigins.includes(origin);
}

/** undefined when the body exceeds the limit. */
async function readBody(req: IncomingMessage, limit: number): Promise<string | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size <= limit) chunks.push(chunk as Buffer); // keep draining so the reply can be sent
  }
  return size > limit ? undefined : Buffer.concat(chunks).toString('utf8');
}

function acceptsMcpResponse(value: string | undefined): boolean {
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

function send(res: ServerResponse, { status, body }: Reply, headers: Record<string, string> = {}): void {
  if (body !== undefined) headers['content-type'] = 'application/json';
  res.writeHead(status, headers).end(body === undefined ? undefined : JSON.stringify(body));
}

async function serve(req: IncomingMessage, res: ServerResponse, config: Config, deps: Deps, auth: AccessTokenVerifier): Promise<void> {
  if (!allowed(req, config)) return send(res, errorReply(403, -32600, 'Forbidden origin or host'));
  const path = (req.url ?? '').split('?')[0];
  if (path === '/healthz' && req.method === 'GET') return send(res, { status: 200, body: { status: 'ok' } });
  if (path !== '/mcp') return send(res, { status: 404 });
  if (!auth.verifyAuthorization(req.headers.authorization)) {
    res.writeHead(401, {
      'content-type': 'application/json',
      'www-authenticate': 'Bearer realm=\"kinetiq\", error=\"invalid_token\"',
      'cache-control': 'no-store',
    }).end(JSON.stringify({ error: 'unauthorized' }));
    return;
  }
  if (req.method !== 'POST') return send(res, { status: 405 }, { allow: 'POST' });
  const contentType = (req.headers['content-type'] ?? '').split(';', 1)[0]?.trim().toLowerCase();
  if (contentType !== 'application/json') return send(res, { status: 415 });
  if (!acceptsMcpResponse(req.headers.accept)) return send(res, { status: 406 });
  const raw = await readBody(req, config.maxBodyBytes);
  if (raw === undefined) return send(res, errorReply(413, -32600, 'Request too large'));
  let message: unknown;
  try {
    message = JSON.parse(raw);
  } catch {
    return send(res, errorReply(400, -32700, 'Parse error'));
  }
  const gone = new AbortController();
  res.on('close', () => gone.abort());
  const reply = await handle(message, req.headers, deps, gone.signal);
  deps.logger.debug('request', { status: reply.status });
  send(res, reply);
}

export function createHttpServer(config: Config, deps: Deps): Server {
  const auth: AccessTokenVerifier = new StaticBearerTokenVerifier(config.authToken);
  return createServer((req, res) => {
    serve(req, res, config, deps, auth).catch((error: unknown) => {
      deps.logger.error('http failure', { error: String(error) });
      if (!res.headersSent) send(res, errorReply(500, -32603, 'Internal error'));
      else res.destroy();
    });
  });
}
