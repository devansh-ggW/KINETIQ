import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Registry } from '../src/core/registry.ts';
import { KinetiqError } from '../src/core/errors.ts';
import {
  parseProjectChecks,
  ProjectCheckRunner,
  registerProjectCheckTools,
} from '../src/projects/checks.ts';

const NODE = process.execPath;

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'kinetiq-checks-'));
  return { root, close: () => rm(root, { recursive: true, force: true }) };
}

test('project check configuration requires an explicit absolute non-shell executable allowlist', () => {
  assert.deepEqual(parseProjectChecks(undefined), []);
  assert.deepEqual(parseProjectChecks(''), []);
  assert.throws(() => parseProjectChecks('{'), /valid JSON/);
  assert.throws(() => parseProjectChecks('{"id":"test"}'), /array/);
  assert.throws(
    () => parseProjectChecks(JSON.stringify([{ id: 'test', command: 'node', args: [] }])),
    /absolute executable path/,
  );
  assert.throws(
    () => parseProjectChecks(JSON.stringify([{ id: 'test', command: '/bin/sh', args: ['-c', 'echo hi'] }])),
    /Shell interpreters/,
  );
  assert.throws(
    () => parseProjectChecks(JSON.stringify([{ id: 'Test One', command: NODE, args: [] }])),
    /lowercase kebab-case/,
  );
  assert.throws(
    () => parseProjectChecks(JSON.stringify([{ id: 'test', command: NODE, args: [], timeoutMs: 10_000_000 }])),
    /timeoutMs/,
  );
});

test('runner executes only an allowlisted check with fixed arguments and no shell', async () => {
  const f = await fixture();
  try {
    const checks = parseProjectChecks(JSON.stringify([{
      id: 'print-proof',
      command: NODE,
      args: ['-e', 'process.stdout.write(process.cwd())'],
    }]));
    const runner = new ProjectCheckRunner(f.root, checks, { env: { PATH: process.env.PATH } });
    const available = runner.list();
    assert.deepEqual(available, [{ id: 'print-proof', timeoutMs: 30_000 }]);

    const result = await runner.run('print-proof', new AbortController().signal);
    assert.equal(result.status, 'passed');
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, f.root);
    await assert.rejects(
      runner.run('unlisted-command', new AbortController().signal),
      (error: unknown) => error instanceof KinetiqError && error.code === 'not_found',
    );
  } finally {
    await f.close();
  }
});

test('runner redacts credential output and bounds combined stdout/stderr', async () => {
  const f = await fixture();
  try {
    const checks = parseProjectChecks(JSON.stringify([{
      id: 'print-output',
      command: NODE,
      args: ['-e', 'console.log("Authorization: Bearer example-secret"); console.log("API_TOKEN=hidden-token"); console.error("x".repeat(70000))'],
    }]));
    const runner = new ProjectCheckRunner(f.root, checks);
    const result = await runner.run('print-output', new AbortController().signal);
    assert.equal(result.status, 'passed');
    assert.equal(result.outputTruncated, true);
    assert.ok(Buffer.byteLength(result.stdout) + Buffer.byteLength(result.stderr) <= 65_536);
    assert.doesNotMatch(result.stdout, /example-secret|hidden-token/);
  } finally {
    await f.close();
  }
});

test('runner returns failed and timed-out statuses for unsuccessful checks', async () => {
  const f = await fixture();
  try {
    const checks = parseProjectChecks(JSON.stringify([
      { id: 'exit-failure', command: NODE, args: ['-e', 'process.exit(7)'] },
      { id: 'long-run', command: NODE, args: ['-e', 'setInterval(() => {}, 1000)'], timeoutMs: 500 },
    ]));
    const runner = new ProjectCheckRunner(f.root, checks);
    const failed = await runner.run('exit-failure', new AbortController().signal);
    assert.equal(failed.status, 'failed');
    assert.equal(failed.exitCode, 7);

    const timedOut = await runner.run('long-run', new AbortController().signal);
    assert.equal(timedOut.status, 'timed_out');
    assert.equal(timedOut.timedOut, true);
  } finally {
    await f.close();
  }
});

test('runner cancels an active process when its MCP call is aborted', async () => {
  const f = await fixture();
  try {
    const checks = parseProjectChecks(JSON.stringify([{
      id: 'long-run',
      command: NODE,
      args: ['-e', 'setInterval(() => {}, 1000)'],
      timeoutMs: 10_000,
    }]));
    const runner = new ProjectCheckRunner(f.root, checks);
    const controller = new AbortController();
    const promise = runner.run('long-run', controller.signal);
    setTimeout(() => controller.abort(), 100);
    const result = await promise;
    assert.equal(result.status, 'cancelled');
    assert.equal(result.cancelled, true);
  } finally {
    await f.close();
  }
});

test('MCP check tools expose ids but never expose commands or arguments', async () => {
  const f = await fixture();
  try {
    const checks = new ProjectCheckRunner(f.root, parseProjectChecks(JSON.stringify([{
      id: 'safe-check',
      command: NODE,
      args: ['-e', 'process.stdout.write("safe")'],
    }])));
    const registry = new Registry();
    registerProjectCheckTools(registry, checks);

    const listed = registry.tools.get('kinetiq_project_check_list');
    const run = registry.tools.get('kinetiq_project_check_run');
    assert.ok(listed);
    assert.ok(run);
    assert.deepEqual(await listed.handler({}, new AbortController().signal), {
      checks: [{ id: 'safe-check', timeoutMs: 30_000 }],
    });
    const result = await run.handler({ checkId: 'safe-check' }, new AbortController().signal);
    assert.equal((result.result as { status: string }).status, 'passed');
    assert.equal((result as Record<string, unknown>).command, undefined);
  } finally {
    await f.close();
  }
});
