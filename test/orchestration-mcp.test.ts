import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/core/config.ts';
import { createLogger } from '../src/core/logger.ts';
import { Registry } from '../src/core/registry.ts';
import { FileStore } from '../src/core/store.ts';
import { createHttpServer } from '../src/mcp/http.ts';
import { TaskOrchestrator, type TaskPlan } from '../src/orchestration/engine.ts';
import { registerTaskTools } from '../src/orchestration/tools.ts';

const TOKEN = 'test-only-local-orchestration-token-00000000000000000000';

function send(port: number, method: string, params: Record<string, unknown> = {}) {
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
      res.on('end', () => resolve({
        status: res.statusCode ?? 0,
        body: raw ? JSON.parse(raw) : undefined,
      }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

test('local MCP exposes and executes persistent task orchestration tools', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kinetiq-task-tools-'));
  const registry = new Registry();
  const orchestrator = new TaskOrchestrator(new FileStore<TaskPlan>(dir));
  registerTaskTools(registry, orchestrator);
  const config = loadConfig({ KINETIQ_AUTH_TOKEN: TOKEN, KINETIQ_PORT: '0' });
  const server: Server = createHttpServer(config, {
    registry,
    logger: createLogger('error', () => {}),
    toolTimeoutMs: 1_000,
  });

  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const port = (server.address() as AddressInfo).port;

    const listed = await send(port, 'tools/list');
    assert.equal(listed.status, 200);
    const names = listed.body.result.tools.map((tool: { name: string }) => tool.name);
    assert.ok(names.includes('kinetiq_task_plan_create'));
    assert.ok(names.includes('kinetiq_task_claim'));
    assert.ok(names.includes('kinetiq_task_complete'));
    assert.ok(names.includes('kinetiq_task_recover'));

    const callTool = async (name: string, args: Record<string, unknown>) => {
      const response = await send(port, 'tools/call', { name, arguments: args });
      assert.equal(response.status, 200);
      return response.body.result;
    };

    const created = await callTool('kinetiq_task_plan_create', {
      name: 'MCP integration plan',
      tasks: [
        { id: 'inspect', title: 'Inspect', description: 'Inspect the sample project.' },
        { id: 'verify', title: 'Verify', description: 'Verify the inspection result.', dependsOn: ['inspect'] },
      ],
    });
    assert.notEqual(created.isError, true);
    const planId = created.structuredContent.plan.id as string;
    assert.ok(planId.length > 10);

    const firstClaim = await callTool('kinetiq_task_claim', { planId, workerId: 'sdk-agent' });
    assert.equal(firstClaim.structuredContent.task.id, 'inspect');
    const firstLeaseToken = firstClaim.structuredContent.task.leaseToken as string;
    assert.ok(firstLeaseToken);
    const denied = await callTool('kinetiq_task_complete', {
      planId, taskId: 'inspect', workerId: 'different-agent', leaseToken: firstLeaseToken,
    });
    assert.equal(denied.isError, true);

    const firstComplete = await callTool('kinetiq_task_complete', {
      planId, taskId: 'inspect', workerId: 'sdk-agent', leaseToken: firstLeaseToken, result: { inspected: true },
    });
    assert.equal(firstComplete.isError, undefined);

    const secondClaim = await callTool('kinetiq_task_claim', { planId, workerId: 'sdk-agent' });
    assert.equal(secondClaim.structuredContent.task.id, 'verify');
    const secondLeaseToken = secondClaim.structuredContent.task.leaseToken as string;
    assert.ok(secondLeaseToken);
    await callTool('kinetiq_task_complete', { planId, taskId: 'verify', workerId: 'sdk-agent', leaseToken: secondLeaseToken });

    const loaded = await callTool('kinetiq_task_plan_get', { planId });
    assert.equal(loaded.structuredContent.plan.state, 'completed');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  }
});
