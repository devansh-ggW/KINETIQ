import { spawn } from 'node:child_process';
import { lstat } from 'node:fs/promises';
import { basename, extname, isAbsolute, resolve } from 'node:path';
import { realpath } from 'node:fs/promises';
import { KinetiqError } from '../core/errors.ts';
import { Registry } from '../core/registry.ts';
import type { Schema } from '../core/validate.ts';
import { redactSensitiveContent } from './indexer.ts';

export interface ProjectCheckDefinition {
  id: string;
  command: string;
  args: string[];
  timeoutMs: number;
}

export interface ProjectCheckResult {
  checkId: string;
  status: 'passed' | 'failed' | 'timed_out' | 'cancelled' | 'launch_failed';
  exitCode: number | null;
  exitSignal: NodeJS.Signals | null;
  elapsedMs: number;
  timedOut: boolean;
  cancelled: boolean;
  outputTruncated: boolean;
  stdout: string;
  stderr: string;
  message?: string;
}

const CHECK_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_CHECKS = 12;
const MAX_ARGS = 40;
const MAX_ARG_LENGTH = 2_000;
const MAX_OUTPUT_BYTES = 64 * 1024;
const DEFAULT_TIMEOUT_MS = 30_000;
const MIN_TIMEOUT_MS = 500;
const MAX_TIMEOUT_MS = 120_000;

const FORBIDDEN_EXECUTABLES = new Set([
  'cmd', 'cmd.exe', 'powershell', 'powershell.exe', 'pwsh', 'pwsh.exe',
  'sh', 'bash', 'zsh', 'fish', 'dash', 'ksh', 'csh', 'tcsh',
]);

const ENV_ALLOWLIST = [
  'PATH', 'Path', 'PATHEXT', 'SystemRoot', 'WINDIR',
  'TEMP', 'TMP', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA',
] as const;

function assertRecord(value: unknown): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new KinetiqError('config', 'Each project check must be an object');
  }
}

function safeEnvironment(source: Record<string, string | undefined>): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {};
  for (const name of ENV_ALLOWLIST) {
    const value = source[name];
    if (typeof value === 'string') result[name] = value;
  }
  return result;
}

/**
 * Parses a local owner-controlled command allowlist. MCP callers never supply
 * executables, arguments, environment variables or working directories.
 */
export function parseProjectChecks(raw: string | undefined): ProjectCheckDefinition[] {
  if (raw === undefined || raw.trim() === '') return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new KinetiqError('config', 'KINETIQ_PROJECT_CHECKS must be valid JSON');
  }

  if (!Array.isArray(parsed) || parsed.length > MAX_CHECKS) {
    throw new KinetiqError('config', 'KINETIQ_PROJECT_CHECKS must be an array with at most ' + MAX_CHECKS + ' entries');
  }

  const ids = new Set<string>();
  const checks: ProjectCheckDefinition[] = [];

  for (const value of parsed) {
    assertRecord(value);
    const id = value.id;
    const command = value.command;
    const args = value.args ?? [];
    const timeoutMs = value.timeoutMs ?? DEFAULT_TIMEOUT_MS;

    if (typeof id !== 'string' || !CHECK_ID.test(id) || ids.has(id)) {
      throw new KinetiqError('config', 'Project check ids must be unique lowercase kebab-case strings');
    }
    if (typeof command !== 'string' || !isAbsolute(command)) {
      throw new KinetiqError('config', 'Project check commands must use an absolute executable path');
    }
    if (command.includes('\0') || command.includes('\r') || command.includes('\n')) {
      throw new KinetiqError('config', 'Project check command contains unsupported characters');
    }
    const executable = basename(command).toLowerCase();
    if (FORBIDDEN_EXECUTABLES.has(executable) || ['.bat', '.cmd', '.ps1', '.sh'].includes(extname(command).toLowerCase())) {
      throw new KinetiqError('config', 'Shell interpreters and shell scripts are not allowed as project checks');
    }
    if (!Array.isArray(args) || args.length > MAX_ARGS
      || args.some((arg) => typeof arg !== 'string' || arg.length > MAX_ARG_LENGTH || arg.includes('\0'))) {
      throw new KinetiqError('config', 'Project check args must be a bounded array of strings');
    }
    if (!Number.isInteger(timeoutMs) || (timeoutMs as number) < MIN_TIMEOUT_MS || (timeoutMs as number) > MAX_TIMEOUT_MS) {
      throw new KinetiqError('config', 'Project check timeoutMs must be from ' + MIN_TIMEOUT_MS + ' to ' + MAX_TIMEOUT_MS);
    }

    ids.add(id);
    checks.push({
      id,
      command: resolve(command),
      args: [...args] as string[],
      timeoutMs: timeoutMs as number,
    });
  }

  return checks;
}

export class ProjectCheckRunner {
  readonly #root: string;
  readonly #checks: Map<string, ProjectCheckDefinition>;
  readonly #env: NodeJS.ProcessEnv;

  constructor(
    projectRoot: string,
    checks: ProjectCheckDefinition[],
    options: { env?: Record<string, string | undefined> } = {},
  ) {
    if (!isAbsolute(projectRoot)) throw new KinetiqError('config', 'Project root must be an absolute path');
    this.#root = resolve(projectRoot);
    this.#checks = new Map(checks.map((check) => [check.id, structuredClone(check)]));
    this.#env = safeEnvironment(options.env ?? process.env);
  }

  list(): { id: string; timeoutMs: number }[] {
    return [...this.#checks.values()]
      .map(({ id, timeoutMs }) => ({ id, timeoutMs }))
      .sort((a, b) => a.id.localeCompare(b.id, 'en'));
  }

  async run(checkId: string, signal: AbortSignal): Promise<ProjectCheckResult> {
    if (typeof checkId !== 'string' || !CHECK_ID.test(checkId)) {
      throw new KinetiqError('invalid_input', 'Invalid project check id');
    }
    const check = this.#checks.get(checkId);
    if (!check) throw new KinetiqError('not_found', 'Project check is not in the local allowlist');
    if (signal.aborted) throw new KinetiqError('timeout', 'Project check was cancelled');

    let rootInfo;
    try {
      rootInfo = await lstat(this.#root);
    } catch {
      throw new KinetiqError('config', 'Configured project root is unavailable');
    }
    if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) {
      throw new KinetiqError('config', 'Configured project root must be a real directory');
    }
    const canonicalRoot = await realpath(this.#root);
    const canonicalInfo = await lstat(canonicalRoot);
    if (canonicalInfo.isSymbolicLink() || !canonicalInfo.isDirectory()) {
      throw new KinetiqError('config', 'Configured project root must resolve to a real directory');
    }

    return new Promise<ProjectCheckResult>((resolveResult) => {
      const startedAt = Date.now();
      let stdout = '';
      let stderr = '';
      let outputBytes = 0;
      let outputTruncated = false;
      let timedOut = false;
      let cancelled = false;
      let launchFailed = false;
      let finished = false;
      let killTimer: NodeJS.Timeout | undefined;

      const child = spawn(check.command, [...check.args], {
        cwd: canonicalRoot,
        env: this.#env,
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      const append = (target: 'stdout' | 'stderr', chunk: Buffer | string): void => {
        const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        const remaining = Math.max(0, MAX_OUTPUT_BYTES - outputBytes);
        const accepted = data.subarray(0, remaining);
        if (target === 'stdout') stdout += accepted.toString('utf8');
        else stderr += accepted.toString('utf8');
        outputBytes += accepted.byteLength;
        if (accepted.byteLength < data.byteLength) outputTruncated = true;
      };

      const cleanup = (): void => {
        clearTimeout(timeoutTimer);
        if (killTimer) clearTimeout(killTimer);
        signal.removeEventListener('abort', onAbort);
      };

      const finish = (exitCode: number | null, exitSignal: NodeJS.Signals | null): void => {
        if (finished) return;
        finished = true;
        cleanup();

        const status: ProjectCheckResult['status'] = launchFailed
          ? 'launch_failed'
          : cancelled
            ? 'cancelled'
            : timedOut
              ? 'timed_out'
              : exitCode === 0
                ? 'passed'
                : 'failed';

        resolveResult({
          checkId,
          status,
          exitCode,
          exitSignal,
          elapsedMs: Date.now() - startedAt,
          timedOut,
          cancelled,
          outputTruncated,
          stdout: redactSensitiveContent(stdout),
          stderr: redactSensitiveContent(stderr),
          ...(launchFailed ? { message: 'Configured check executable could not be launched' } : {}),
        });
      };

      const terminate = (): void => {
        if (finished) return;
        try {
          child.kill('SIGTERM');
        } catch {
          // The process may already be exiting.
        }
        killTimer = setTimeout(() => {
          if (finished) return;
          try {
            child.kill('SIGKILL');
          } catch {
            // The process may already be exiting.
          }
          finish(null, 'SIGKILL');
        }, 1_000);
      };

      const onAbort = (): void => {
        cancelled = true;
        terminate();
      };

      child.stdout?.on('data', (chunk: Buffer | string) => append('stdout', chunk));
      child.stderr?.on('data', (chunk: Buffer | string) => append('stderr', chunk));
      child.once('error', () => {
        launchFailed = true;
        finish(null, null);
      });
      child.once('close', (code, closeSignal) => {
        finish(code, closeSignal);
      });

      const timeoutTimer = setTimeout(() => {
        timedOut = true;
        terminate();
      }, check.timeoutMs);

      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) onAbort();
    });
  }
}

export function registerProjectCheckTools(registry: Registry, checks: ProjectCheckRunner): void {
  const text: Schema = { type: 'string', maxLength: 80 };
  registry.addTool({
    name: 'kinetiq_project_check_list',
    description: 'List the local project checks that the machine owner explicitly configured. Executable paths and arguments are not returned.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    handler: async () => ({ checks: checks.list() }),
  });
  registry.addTool({
    name: 'kinetiq_project_check_run',
    description: 'Run one exact owner-configured local project check. The caller can select only a check id; it cannot supply a command, arguments, environment or working directory. Runs without a shell and returns bounded, redacted output.',
    inputSchema: {
      type: 'object',
      properties: { checkId: text },
      required: ['checkId'],
      additionalProperties: false,
    },
    handler: async (args, signal) => ({ result: await checks.run(args.checkId as string, signal) }),
  });
}
