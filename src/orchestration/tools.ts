import { Registry } from '../core/registry.ts';
import type { Schema } from '../core/validate.ts';
import { TaskOrchestrator } from './engine.ts';

const text = (maxLength: number): Schema => ({ type: 'string', maxLength });
const taskSpec: Schema = {
  type: 'object',
  properties: {
    id: text(80),
    title: text(120),
    description: text(4_000),
    dependsOn: { type: 'array', items: text(80) },
    maxAttempts: { type: 'integer' },
  },
  required: ['id', 'title', 'description'],
  additionalProperties: false,
};

export function registerTaskTools(registry: Registry, tasks: TaskOrchestrator): void {
  registry.addTool({
    name: 'kinetiq_task_plan_create',
    description: 'Create a persistent local task plan with explicit task dependencies and bounded retry counts. This records and schedules work; it does not execute game-engine operations.',
    inputSchema: {
      type: 'object',
      properties: { name: text(160), tasks: { type: 'array', items: taskSpec } },
      required: ['name', 'tasks'],
      additionalProperties: false,
    },
    handler: async (args) => ({ plan: await tasks.createPlan({
      name: args.name as string,
      tasks: args.tasks as Parameters<TaskOrchestrator['createPlan']>[0]['tasks'],
    }) }),
  });

  registry.addTool({
    name: 'kinetiq_task_plan_get',
    description: 'Read a local task plan, its dependency graph, states, attempts and recorded results.',
    inputSchema: { type: 'object', properties: { planId: text(100) }, required: ['planId'], additionalProperties: false },
    handler: async (args) => ({ plan: await tasks.getPlan(args.planId as string) }),
  });

  registry.addTool({
    name: 'kinetiq_task_claim',
    description: 'Claim the next pending task whose dependencies have succeeded. Returns null when no task is currently ready. A claim has a bounded lease.',
    inputSchema: {
      type: 'object',
      properties: { planId: text(100), workerId: text(100), leaseMs: { type: 'integer' } },
      required: ['planId', 'workerId'],
      additionalProperties: false,
    },
    handler: async (args) => ({
      task: (await tasks.claimNextTask(
        args.planId as string,
        args.workerId as string,
        typeof args.leaseMs === 'number' ? args.leaseMs : undefined,
      )) ?? null,
    }),
  });

  registry.addTool({
    name: 'kinetiq_task_complete',
    description: 'Mark a leased task successful and optionally store a small JSON result. Requires the exact leaseToken returned by the current claim; stale attempts cannot complete a newer lease.',
    inputSchema: {
      type: 'object',
      properties: {
        planId: text(100),
        taskId: text(80),
        workerId: text(100),
        leaseToken: text(100),
        result: { type: 'object' },
      },
      required: ['planId', 'taskId', 'workerId', 'leaseToken'],
      additionalProperties: false,
    },
    handler: async (args) => ({ task: await tasks.completeTask(
      args.planId as string,
      args.taskId as string,
      args.workerId as string,
      args.leaseToken as string,
      (args.result ?? {}) as Record<string, unknown>,
    ) }),
  });

  registry.addTool({
    name: 'kinetiq_task_fail',
    description: 'Record a task failure using the exact leaseToken returned by the current claim. Stale attempts cannot fail a newer lease.',
    inputSchema: {
      type: 'object',
      properties: { planId: text(100), taskId: text(80), workerId: text(100), leaseToken: text(100), reason: text(2_000) },
      required: ['planId', 'taskId', 'workerId', 'leaseToken', 'reason'],
      additionalProperties: false,
    },
    handler: async (args) => ({ task: await tasks.failTask(
      args.planId as string,
      args.taskId as string,
      args.workerId as string,
      args.leaseToken as string,
      args.reason as string,
    ) }),
  });

  registry.addTool({
    name: 'kinetiq_task_recover',
    description: 'Recover expired worker leases in a local task plan. Retryable tasks return to pending; exhausted tasks fail and block their dependents.',
    inputSchema: { type: 'object', properties: { planId: text(100) }, required: ['planId'], additionalProperties: false },
    handler: async (args) => ({ recoveredTaskIds: await tasks.recoverExpiredLeases(args.planId as string) }),
  });

  registry.addTool({
    name: 'kinetiq_task_plan_cancel',
    description: 'Cancel a non-terminal local task plan and clear pending/running leases. This changes orchestration state; it cannot stop an external process already running.',
    inputSchema: { type: 'object', properties: { planId: text(100) }, required: ['planId'], additionalProperties: false },
    handler: async (args) => ({ plan: await tasks.cancelPlan(args.planId as string) }),
  });
}
