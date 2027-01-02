import { randomUUID } from 'node:crypto';
import { KinetiqError } from '../core/errors.ts';

export type TaskState = 'pending' | 'running' | 'succeeded' | 'failed' | 'blocked' | 'cancelled';
export type TaskPlanState = 'active' | 'completed' | 'failed' | 'cancelled';

export interface TaskSpec {
  id: string;
  title: string;
  description: string;
  dependsOn?: string[];
  maxAttempts?: number;
}

export interface CreatePlanInput {
  id?: string;
  name: string;
  tasks: TaskSpec[];
}

export interface OrchestrationTask {
  id: string;
  title: string;
  description: string;
  dependsOn: string[];
  maxAttempts: number;
  attempts: number;
  state: TaskState;
  createdAt: number;
  updatedAt: number;
  leaseOwner?: string;
  leaseToken?: string;
  leaseExpiresAt?: number;
  result?: Record<string, unknown>;
  lastError?: string;
}

export interface TaskPlan {
  version: 1;
  id: string;
  name: string;
  state: TaskPlanState;
  createdAt: number;
  updatedAt: number;
  tasks: OrchestrationTask[];
}

export interface TaskPlanStore {
  get(id: string): Promise<TaskPlan | undefined>;
  put(id: string, value: TaskPlan): Promise<void>;
}

const PLAN_ID = /^[A-Za-z0-9_-]{1,100}$/;
const TASK_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const TASK_STATES = new Set<TaskState>(['pending', 'running', 'succeeded', 'failed', 'blocked', 'cancelled']);
const PLAN_STATES = new Set<TaskPlanState>(['active', 'completed', 'failed', 'cancelled']);
const MAX_TASKS = 100;
const MAX_DEPENDENCIES = 20;
const MAX_ATTEMPTS = 10;
const MAX_LEASE_MS = 3_600_000;
const DEFAULT_LEASE_MS = 120_000;
const MAX_RESULT_BYTES = 32_768;
const PLAN_LOCKS = new Map<string, Promise<void>>();

function assertText(value: unknown, label: string, max: number): asserts value is string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > max) {
    throw new KinetiqError('invalid_input', label + ' must be a non-empty string of at most ' + max + ' characters');
  }
}

function assertPlanId(value: unknown): asserts value is string {
  assertText(value, 'planId', 100);
  if (!PLAN_ID.test(value)) throw new KinetiqError('invalid_input', 'planId contains unsupported characters');
}

function assertWorkerId(value: unknown): asserts value is string {
  assertText(value, 'workerId', 100);
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function assertAcyclic(tasks: TaskSpec[]): void {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const indegree = new Map(tasks.map((task) => [task.id, task.dependsOn?.length ?? 0]));
  const dependents = new Map<string, string[]>();
  for (const task of tasks) {
    for (const dependency of task.dependsOn ?? []) {
      const list = dependents.get(dependency) ?? [];
      list.push(task.id);
      dependents.set(dependency, list);
    }
  }
  const ready = tasks.filter((task) => (indegree.get(task.id) ?? 0) === 0).map((task) => task.id);
  let visited = 0;
  while (ready.length > 0) {
    const id = ready.shift()!;
    visited += 1;
    for (const dependent of dependents.get(id) ?? []) {
      const next = (indegree.get(dependent) ?? 0) - 1;
      indegree.set(dependent, next);
      if (next === 0) ready.push(dependent);
    }
  }
  if (visited !== byId.size) throw new KinetiqError('invalid_input', 'Task dependencies must form an acyclic graph');
}

function validateTaskSpecs(tasks: unknown): asserts tasks is TaskSpec[] {
  if (!Array.isArray(tasks) || tasks.length < 1 || tasks.length > MAX_TASKS) {
    throw new KinetiqError('invalid_input', 'tasks must contain between 1 and ' + MAX_TASKS + ' tasks');
  }
  const ids = new Set<string>();
  for (const task of tasks) {
    if (!task || typeof task !== 'object' || Array.isArray(task)) {
      throw new KinetiqError('invalid_input', 'Each task must be an object');
    }
    assertText(task.id, 'task.id', 80);
    if (!TASK_ID.test(task.id)) throw new KinetiqError('invalid_input', 'Task ids must use lowercase kebab-case');
    if (ids.has(task.id)) throw new KinetiqError('invalid_input', 'Task ids must be unique');
    ids.add(task.id);
    assertText(task.title, 'task.title', 120);
    assertText(task.description, 'task.description', 4_000);
    const dependencies = task.dependsOn ?? [];
    if (!Array.isArray(dependencies) || dependencies.length > MAX_DEPENDENCIES) {
      throw new KinetiqError('invalid_input', 'Each task may have at most ' + MAX_DEPENDENCIES + ' dependencies');
    }
    const seen = new Set<string>();
    for (const dependency of dependencies) {
      assertText(dependency, 'dependency', 80);
      if (!TASK_ID.test(dependency)) throw new KinetiqError('invalid_input', 'Dependency ids must use lowercase kebab-case');
      if (seen.has(dependency)) throw new KinetiqError('invalid_input', 'Dependencies must be unique');
      seen.add(dependency);
    }
    const maxAttempts = task.maxAttempts ?? 2;
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > MAX_ATTEMPTS) {
      throw new KinetiqError('invalid_input', 'maxAttempts must be an integer from 1 to ' + MAX_ATTEMPTS);
    }
  }
  for (const task of tasks) {
    for (const dependency of task.dependsOn ?? []) {
      if (!ids.has(dependency)) {
        throw new KinetiqError('invalid_input', 'Task ' + task.id + ' depends on unknown task ' + dependency);
      }
      if (dependency === task.id) throw new KinetiqError('invalid_input', 'A task cannot depend on itself');
    }
  }
  assertAcyclic(tasks);
}

function validateLoadedPlan(value: unknown, expectedId: string): asserts value is TaskPlan {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new KinetiqError('config', 'Stored task plan is not a valid object');
  }
  const plan = value as Partial<TaskPlan>;
  if (plan.version !== 1 || plan.id !== expectedId || typeof plan.name !== 'string'
    || !PLAN_STATES.has(plan.state as TaskPlanState) || !Array.isArray(plan.tasks)) {
    throw new KinetiqError('config', 'Stored task plan has an unsupported or corrupt format');
  }
  const ids = new Set<string>();
  for (const task of plan.tasks) {
    if (!task || typeof task !== 'object' || typeof task.id !== 'string' || ids.has(task.id)
      || !TASK_STATES.has(task.state) || !Array.isArray(task.dependsOn)
      || !Number.isInteger(task.attempts) || !Number.isInteger(task.maxAttempts)) {
      throw new KinetiqError('config', 'Stored task plan contains an invalid task record');
    }
    ids.add(task.id);
  }
}

export class TaskOrchestrator {
  readonly #store: TaskPlanStore;
  readonly #now: () => number;
  readonly #newId: () => string;

  constructor(store: TaskPlanStore, options: { now?: () => number; newId?: () => string } = {}) {
    this.#store = store;
    this.#now = options.now ?? Date.now;
    this.#newId = options.newId ?? randomUUID;
  }

  async createPlan(input: CreatePlanInput): Promise<TaskPlan> {
    if (!input || typeof input !== 'object') throw new KinetiqError('invalid_input', 'Plan input must be an object');
    assertText(input.name, 'name', 160);
    validateTaskSpecs(input.tasks);
    const id = input.id ?? this.#newId();
    assertPlanId(id);
    const now = this.#now();
    const plan: TaskPlan = {
      version: 1,
      id,
      name: input.name.trim(),
      state: 'active',
      createdAt: now,
      updatedAt: now,
      tasks: input.tasks.map((spec) => ({
        id: spec.id,
        title: spec.title.trim(),
        description: spec.description.trim(),
        dependsOn: [...(spec.dependsOn ?? [])],
        maxAttempts: spec.maxAttempts ?? 2,
        attempts: 0,
        state: 'pending',
        createdAt: now,
        updatedAt: now,
      })),
    };
    return this.#withLock(id, async () => {
      if (await this.#store.get(id)) throw new KinetiqError('conflict', 'Task plan already exists: ' + id);
      await this.#store.put(id, plan);
      return clone(plan);
    });
  }

  async getPlan(planId: string): Promise<TaskPlan> {
    assertPlanId(planId);
    return this.#withLock(planId, async () => clone(await this.#load(planId)));
  }

  async claimNextTask(planId: string, workerId: string, leaseMs = DEFAULT_LEASE_MS): Promise<OrchestrationTask | undefined> {
    assertPlanId(planId);
    assertWorkerId(workerId);
    if (!Number.isInteger(leaseMs) || leaseMs < 1_000 || leaseMs > MAX_LEASE_MS) {
      throw new KinetiqError('invalid_input', 'leaseMs must be an integer from 1000 to ' + MAX_LEASE_MS);
    }
    return this.#withLock(planId, async () => {
      const plan = await this.#load(planId);
      if (plan.state !== 'active') return undefined;
      const before = JSON.stringify(plan);
      this.#recoverExpiredInPlan(plan);
      const ready = plan.tasks.find((task) => task.state === 'pending'
        && task.dependsOn.every((dependency) => plan.tasks.some((candidate) => candidate.id === dependency && candidate.state === 'succeeded')));
      if (ready) {
        const now = this.#now();
        ready.state = 'running';
        ready.attempts += 1;
        ready.leaseOwner = workerId;
        ready.leaseToken = randomUUID();
        ready.leaseExpiresAt = now + leaseMs;
        ready.updatedAt = now;
        this.#refreshPlanState(plan);
        await this.#persist(plan);
        return clone(ready);
      }
      this.#refreshPlanState(plan);
      if (JSON.stringify(plan) !== before) await this.#persist(plan);
      return undefined;
    });
  }

  async completeTask(
    planId: string,
    taskId: string,
    workerId: string,
    leaseToken: string,
    result: Record<string, unknown> = {},
  ): Promise<OrchestrationTask> {
    assertPlanId(planId);
    assertText(taskId, 'taskId', 80);
    assertWorkerId(workerId);
    assertText(leaseToken, 'leaseToken', 100);
    const safeResult = this.#cloneResult(result);
    return this.#withLock(planId, async () => {
      const plan = await this.#load(planId);
      const task = this.#findTask(plan, taskId);
      this.#assertActiveLease(task, workerId, leaseToken);
      const now = this.#now();
      task.state = 'succeeded';
      task.result = safeResult;
      task.lastError = undefined;
      this.#clearLease(task);
      task.updatedAt = now;
      this.#refreshPlanState(plan);
      await this.#persist(plan);
      return clone(task);
    });
  }

  async failTask(planId: string, taskId: string, workerId: string, leaseToken: string, reason: string): Promise<OrchestrationTask> {
    assertPlanId(planId);
    assertText(taskId, 'taskId', 80);
    assertWorkerId(workerId);
    assertText(leaseToken, 'leaseToken', 100);
    assertText(reason, 'reason', 2_000);
    return this.#withLock(planId, async () => {
      const plan = await this.#load(planId);
      const task = this.#findTask(plan, taskId);
      this.#assertActiveLease(task, workerId, leaseToken);
      const now = this.#now();
      task.lastError = reason;
      task.state = task.attempts < task.maxAttempts ? 'pending' : 'failed';
      this.#clearLease(task);
      task.updatedAt = now;
      if (task.state === 'failed') this.#cascadeBlocked(plan);
      this.#refreshPlanState(plan);
      await this.#persist(plan);
      return clone(task);
    });
  }

  async recoverExpiredLeases(planId: string): Promise<string[]> {
    assertPlanId(planId);
    return this.#withLock(planId, async () => {
      const plan = await this.#load(planId);
      const recovered = this.#recoverExpiredInPlan(plan);
      if (recovered.length > 0) {
        this.#cascadeBlocked(plan);
        this.#refreshPlanState(plan);
        await this.#persist(plan);
      }
      return recovered;
    });
  }

  async cancelPlan(planId: string): Promise<TaskPlan> {
    assertPlanId(planId);
    return this.#withLock(planId, async () => {
      const plan = await this.#load(planId);
      if (plan.state === 'completed' || plan.state === 'failed') {
        throw new KinetiqError('conflict', 'A terminal task plan cannot be cancelled');
      }
      const now = this.#now();
      for (const task of plan.tasks) {
        if (task.state === 'pending' || task.state === 'running') {
          task.state = 'cancelled';
          this.#clearLease(task);
          task.updatedAt = now;
        }
      }
      plan.state = 'cancelled';
      await this.#persist(plan);
      return clone(plan);
    });
  }

  #cloneResult(result: Record<string, unknown>): Record<string, unknown> {
    if (!result || typeof result !== 'object' || Array.isArray(result)) {
      throw new KinetiqError('invalid_input', 'Task result must be an object');
    }
    let serialized: string;
    try {
      serialized = JSON.stringify(result);
    } catch {
      throw new KinetiqError('invalid_input', 'Task result must be JSON-serializable');
    }
    if (typeof serialized !== 'string' || new TextEncoder().encode(serialized).byteLength > MAX_RESULT_BYTES) {
      throw new KinetiqError('invalid_input', 'Task result exceeds the ' + MAX_RESULT_BYTES + '-byte limit');
    }
    try {
      return JSON.parse(serialized) as Record<string, unknown>;
    } catch {
      throw new KinetiqError('invalid_input', 'Task result must be JSON-serializable');
    }
  }

  #findTask(plan: TaskPlan, taskId: string): OrchestrationTask {
    const task = plan.tasks.find((candidate) => candidate.id === taskId);
    if (!task) throw new KinetiqError('not_found', 'Task not found: ' + taskId);
    return task;
  }

  #assertActiveLease(task: OrchestrationTask, workerId: string, leaseToken: string): void {
    if (task.state !== 'running' || task.leaseOwner !== workerId || task.leaseToken !== leaseToken || typeof task.leaseExpiresAt !== 'number') {
      throw new KinetiqError('conflict', 'Task is not leased to this worker');
    }
    if (task.leaseExpiresAt <= this.#now()) {
      throw new KinetiqError('conflict', 'Task lease has expired; recover the plan before completing the task');
    }
  }

  #clearLease(task: OrchestrationTask): void {
    delete task.leaseOwner;
    delete task.leaseToken;
    delete task.leaseExpiresAt;
  }

  #recoverExpiredInPlan(plan: TaskPlan): string[] {
    const now = this.#now();
    const recovered: string[] = [];
    for (const task of plan.tasks) {
      if (task.state !== 'running' || typeof task.leaseExpiresAt !== 'number' || task.leaseExpiresAt > now) continue;
      task.state = task.attempts < task.maxAttempts ? 'pending' : 'failed';
      task.lastError = 'Worker lease expired before task completion';
      task.updatedAt = now;
      this.#clearLease(task);
      recovered.push(task.id);
    }
    if (recovered.some((id) => plan.tasks.find((task) => task.id === id)?.state === 'failed')) {
      this.#cascadeBlocked(plan);
    }
    return recovered;
  }

  #cascadeBlocked(plan: TaskPlan): void {
    let changed = true;
    while (changed) {
      changed = false;
      for (const task of plan.tasks) {
        if (task.state !== 'pending' && task.state !== 'running') continue;
        const failedDependency = task.dependsOn.find((dependency) => {
          const candidate = plan.tasks.find((item) => item.id === dependency);
          return candidate?.state === 'failed' || candidate?.state === 'blocked' || candidate?.state === 'cancelled';
        });
        if (failedDependency) {
          task.state = 'blocked';
          task.lastError = 'Blocked by dependency ' + failedDependency;
          task.updatedAt = this.#now();
          this.#clearLease(task);
          changed = true;
        }
      }
    }
  }

  #refreshPlanState(plan: TaskPlan): void {
    if (plan.state === 'cancelled') return;
    if (plan.tasks.every((task) => task.state === 'succeeded')) plan.state = 'completed';
    else if (plan.tasks.every((task) => ['succeeded', 'failed', 'blocked', 'cancelled'].includes(task.state))
      && plan.tasks.some((task) => task.state === 'failed' || task.state === 'blocked')) plan.state = 'failed';
    else plan.state = 'active';
  }

  async #load(planId: string): Promise<TaskPlan> {
    const value = await this.#store.get(planId);
    if (!value) throw new KinetiqError('not_found', 'Task plan not found: ' + planId);
    validateLoadedPlan(value, planId);
    return value;
  }

  async #persist(plan: TaskPlan): Promise<void> {
    plan.updatedAt = this.#now();
    await this.#store.put(plan.id, plan);
  }

  async #withLock<T>(id: string, action: () => Promise<T>): Promise<T> {
    const previous = PLAN_LOCKS.get(id) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => { release = resolve; });
    PLAN_LOCKS.set(id, current);
    await previous;
    try {
      return await action();
    } finally {
      release();
      if (PLAN_LOCKS.get(id) === current) PLAN_LOCKS.delete(id);
    }
  }
}
