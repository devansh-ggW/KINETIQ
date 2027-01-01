import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileStore } from '../src/core/store.ts';
import { KinetiqError } from '../src/core/errors.ts';
import { TaskOrchestrator, type TaskPlan } from '../src/orchestration/engine.ts';

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'kinetiq-orchestration-'));
  let now = 10_000;
  const store = new FileStore<TaskPlan>(dir);
  const tasks = new TaskOrchestrator(store, { now: () => now, newId: () => 'generated-plan' });
  return {
    dir,
    tasks,
    advance: (milliseconds: number) => { now += milliseconds; },
    close: () => rm(dir, { recursive: true, force: true }),
  };
}

const twoTasks = [
  { id: 'inspect-project', title: 'Inspect project', description: 'Read project files and identify its structure.' },
  { id: 'plan-changes', title: 'Plan changes', description: 'Produce a testable change plan.', dependsOn: ['inspect-project'] },
];

test('plans persist and dependencies prevent premature task claims', async () => {
  const f = await fixture();
  try {
    const plan = await f.tasks.createPlan({ name: 'First workflow', tasks: twoTasks });
    assert.equal(plan.state, 'active');
    const first = await f.tasks.claimNextTask(plan.id, 'agent-a');
    assert.equal(first?.id, 'inspect-project');
    assert.equal(await f.tasks.claimNextTask(plan.id, 'agent-b'), undefined);

    assert.ok(first?.leaseToken);
    await f.tasks.completeTask(plan.id, 'inspect-project', 'agent-a', first.leaseToken, { filesInspected: 4 });
    const second = await f.tasks.claimNextTask(plan.id, 'agent-b');
    assert.equal(second?.id, 'plan-changes');
    assert.ok(second?.leaseToken);
    await f.tasks.completeTask(plan.id, 'plan-changes', 'agent-b', second.leaseToken, { planReady: true });

    const loaded = await new TaskOrchestrator(new FileStore<TaskPlan>(f.dir)).getPlan(plan.id);
    assert.equal(loaded.state, 'completed');
    assert.deepEqual(loaded.tasks.map((task) => task.state), ['succeeded', 'succeeded']);
    assert.deepEqual(loaded.tasks[0]?.result, { filesInspected: 4 });
  } finally {
    await f.close();
  }
});

test('graph validation rejects duplicate ids, unknown dependencies and cycles', async () => {
  const f = await fixture();
  try {
    await assert.rejects(
      f.tasks.createPlan({ name: 'duplicate', tasks: [twoTasks[0]!, twoTasks[0]!] }),
      (error: unknown) => error instanceof KinetiqError && error.code === 'invalid_input',
    );
    await assert.rejects(
      f.tasks.createPlan({ name: 'unknown', tasks: [{ ...twoTasks[0]!, dependsOn: ['missing'] }] }),
      /unknown task/,
    );
    await assert.rejects(
      f.tasks.createPlan({ name: 'cycle', tasks: [
        { id: 'task-a', title: 'A', description: 'Task A', dependsOn: ['task-b'] },
        { id: 'task-b', title: 'B', description: 'Task B', dependsOn: ['task-a'] },
      ] }),
      /acyclic/,
    );
  } finally {
    await f.close();
  }
});

test('only the lease owner can complete or fail a task', async () => {
  const f = await fixture();
  try {
    const plan = await f.tasks.createPlan({ name: 'Lease checks', tasks: [twoTasks[0]!] });
    const claim = await f.tasks.claimNextTask(plan.id, 'agent-a');
    assert.ok(claim?.leaseToken);
    await assert.rejects(f.tasks.completeTask(plan.id, 'inspect-project', 'agent-b', claim.leaseToken), /not leased/);
    await assert.rejects(f.tasks.failTask(plan.id, 'inspect-project', 'agent-b', claim.leaseToken, 'wrong owner'), /not leased/);
    await f.tasks.completeTask(plan.id, 'inspect-project', 'agent-a', claim.leaseToken);
  } finally {
    await f.close();
  }
});

test('expired leases recover pending tasks and retry limits eventually fail', async () => {
  const f = await fixture();
  try {
    const plan = await f.tasks.createPlan({
      name: 'Recovery',
      tasks: [{ ...twoTasks[0]!, maxAttempts: 2 }],
    });
    const first = await f.tasks.claimNextTask(plan.id, 'agent-a', 1_000);
    assert.equal(first?.attempts, 1);
    f.advance(1_001);
    assert.deepEqual(await f.tasks.recoverExpiredLeases(plan.id), ['inspect-project']);
    assert.equal((await f.tasks.getPlan(plan.id)).tasks[0]?.state, 'pending');

    const second = await f.tasks.claimNextTask(plan.id, 'agent-b', 1_000);
    assert.equal(second?.attempts, 2);
    f.advance(1_001);
    assert.deepEqual(await f.tasks.recoverExpiredLeases(plan.id), ['inspect-project']);
    assert.equal((await f.tasks.getPlan(plan.id)).state, 'failed');
    assert.equal((await f.tasks.claimNextTask(plan.id, 'agent-c')), undefined);
  } finally {
    await f.close();
  }
});

test('exhausted dependency failure blocks downstream tasks', async () => {
  const f = await fixture();
  try {
    const plan = await f.tasks.createPlan({
      name: 'Failure propagation',
      tasks: [
        { id: 'root-task', title: 'Root', description: 'Root task', maxAttempts: 1 },
        { id: 'dependent-task', title: 'Dependent', description: 'Depends on root', dependsOn: ['root-task'] },
        { id: 'final-task', title: 'Final', description: 'Depends on dependent', dependsOn: ['dependent-task'] },
      ],
    });
    const claim = await f.tasks.claimNextTask(plan.id, 'agent-a');
    assert.ok(claim?.leaseToken);
    await f.tasks.failTask(plan.id, 'root-task', 'agent-a', claim.leaseToken, 'Root failed');
    const loaded = await f.tasks.getPlan(plan.id);
    assert.equal(loaded.state, 'failed');
    assert.deepEqual(loaded.tasks.map((task) => task.state), ['failed', 'blocked', 'blocked']);
  } finally {
    await f.close();
  }
});

test('concurrent claims cannot lease the same task twice', async () => {
  const f = await fixture();
  try {
    const plan = await f.tasks.createPlan({ name: 'Concurrent claims', tasks: [twoTasks[0]!] });
    const claims = await Promise.all([
      f.tasks.claimNextTask(plan.id, 'agent-a'),
      f.tasks.claimNextTask(plan.id, 'agent-b'),
    ]);
    assert.equal(claims.filter(Boolean).length, 1);
    assert.ok(['agent-a', 'agent-b'].includes((await f.tasks.getPlan(plan.id)).tasks[0]?.leaseOwner ?? ''));
  } finally {
    await f.close();
  }
});

test('stale leases cannot complete after their expiry', async () => {
  const f = await fixture();
  try {
    const plan = await f.tasks.createPlan({ name: 'Stale lease', tasks: [twoTasks[0]!] });
    const claim = await f.tasks.claimNextTask(plan.id, 'agent-a', 1_000);
    assert.ok(claim?.leaseToken);
    f.advance(1_000);
    await assert.rejects(
      f.tasks.completeTask(plan.id, 'inspect-project', 'agent-a', claim.leaseToken),
      /lease has expired/,
    );
  } finally {
    await f.close();
  }
});

test('task plans can be cancelled and reject later claims', async () => {
  const f = await fixture();
  try {
    const plan = await f.tasks.createPlan({ name: 'Cancel', tasks: twoTasks });
    await f.tasks.claimNextTask(plan.id, 'agent-a');
    const cancelled = await f.tasks.cancelPlan(plan.id);
    assert.equal(cancelled.state, 'cancelled');
    assert.deepEqual(cancelled.tasks.map((task) => task.state), ['cancelled', 'cancelled']);
    assert.equal(await f.tasks.claimNextTask(plan.id, 'agent-b'), undefined);
  } finally {
    await f.close();
  }
});

test('task result must be bounded JSON data and missing plans return not found', async () => {
  const f = await fixture();
  try {
    const plan = await f.tasks.createPlan({ name: 'Result bounds', tasks: [twoTasks[0]!] });
    const claim = await f.tasks.claimNextTask(plan.id, 'agent-a');
    assert.ok(claim?.leaseToken);
    await assert.rejects(
      f.tasks.completeTask(plan.id, 'inspect-project', 'agent-a', claim.leaseToken, { huge: 'x'.repeat(40_000) }),
      /exceeds/,
    );
    await assert.rejects(
      f.tasks.getPlan('missing-plan'),
      (error: unknown) => error instanceof KinetiqError && error.code === 'not_found',
    );
  } finally {
    await f.close();
  }
});


test('a terminal failure does not stop independent pending tasks', async () => {
  const f = await fixture();
  try {
    const plan = await f.tasks.createPlan({
      name: 'Independent work',
      tasks: [
        { id: 'failing-task', title: 'Failing task', description: 'This task fails permanently.', maxAttempts: 1 },
        { id: 'independent-task', title: 'Independent task', description: 'This task can still run.' },
      ],
    });
    const failedClaim = await f.tasks.claimNextTask(plan.id, 'agent-a');
    assert.ok(failedClaim?.leaseToken);
    await f.tasks.failTask(plan.id, 'failing-task', 'agent-a', failedClaim.leaseToken, 'Expected failure');
    assert.equal((await f.tasks.getPlan(plan.id)).state, 'active');

    const independent = await f.tasks.claimNextTask(plan.id, 'agent-b');
    assert.equal(independent?.id, 'independent-task');
    assert.ok(independent?.leaseToken);
    await f.tasks.completeTask(plan.id, 'independent-task', 'agent-b', independent.leaseToken);
    assert.equal((await f.tasks.getPlan(plan.id)).state, 'failed');
  } finally {
    await f.close();
  }
});


test('a stale claim token cannot complete a later retry even for the same worker id', async () => {
  const f = await fixture();
  try {
    const plan = await f.tasks.createPlan({
      name: 'Fencing tokens',
      tasks: [{ ...twoTasks[0]!, maxAttempts: 2 }],
    });
    const first = await f.tasks.claimNextTask(plan.id, 'reused-agent', 1_000);
    assert.ok(first?.leaseToken);
    f.advance(1_001);
    await f.tasks.recoverExpiredLeases(plan.id);

    const second = await f.tasks.claimNextTask(plan.id, 'reused-agent', 1_000);
    assert.ok(second?.leaseToken);
    assert.notEqual(second.leaseToken, first.leaseToken);

    await assert.rejects(
      f.tasks.completeTask(plan.id, 'inspect-project', 'reused-agent', first.leaseToken),
      /not leased/,
    );
    await f.tasks.completeTask(plan.id, 'inspect-project', 'reused-agent', second.leaseToken);
    assert.equal((await f.tasks.getPlan(plan.id)).state, 'completed');
  } finally {
    await f.close();
  }
});
