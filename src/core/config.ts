import { KinetiqError } from './errors.ts';
import { LOG_LEVELS, type LogLevel } from './logger.ts';

export interface Config {
  host: string;
  port: number;
  logLevel: LogLevel;
  allowedOrigins: string[];
  maxBodyBytes: number;
  toolTimeoutMs: number;
  authToken: string;
}

const LOOPBACK = ['127.0.0.1', '::1', 'localhost'];

export function loadConfig(env: Record<string, string | undefined>): Config {
  const int = (name: string, fallback: number, min: number, max: number): number => {
    const raw = env[name];
    if (raw === undefined || raw === '') return fallback;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < min || n > max) {
      throw new KinetiqError('config', `${name} must be an integer from ${min} to ${max}`);
    }
    return n;
  };
  const host = env.KINETIQ_HOST || '127.0.0.1';
  // Authentication is configured, but direct network binding remains disabled until TLS deployment is supported.
  if (!LOOPBACK.includes(host)) {
    throw new KinetiqError('config', 'KINETIQ_HOST must be loopback; direct network binding is not supported');
  }
  const authToken = env.KINETIQ_AUTH_TOKEN ?? '';
  if (authToken.length < 32) {
    throw new KinetiqError('config', 'KINETIQ_AUTH_TOKEN is required and must contain at least 32 characters; run npm run auth:generate');
  }
  const logLevel = (env.KINETIQ_LOG_LEVEL || 'info') as LogLevel;
  if (!LOG_LEVELS.includes(logLevel)) {
    throw new KinetiqError('config', `KINETIQ_LOG_LEVEL must be one of ${LOG_LEVELS.join(', ')}`);
  }
  return {
    host,
    logLevel,
    port: int('KINETIQ_PORT', 3333, 0, 65535),
    allowedOrigins: (env.KINETIQ_ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    maxBodyBytes: int('KINETIQ_MAX_BODY_BYTES', 1_048_576, 1024, 16_777_216),
    toolTimeoutMs: int('KINETIQ_TOOL_TIMEOUT_MS', 30_000, 1, 600_000),
    authToken,
  };
}
