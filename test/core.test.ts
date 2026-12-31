import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/core/config.ts';
import { StaticBearerTokenVerifier } from '../src/core/auth.ts';
import { createLogger } from '../src/core/logger.ts';
import { Registry } from '../src/core/registry.ts';
import { FileStore } from '../src/core/store.ts';
import { validate, type Schema } from '../src/core/validate.ts';

const TEST_TOKEN = 'test-only-kinetiq-token-00000000000000000000';
const testEnv = { KINETIQ_AUTH_TOKEN: TEST_TOKEN };

test('config: defaults and rejections', () => {
  assert.equal(loadConfig(testEnv).port, 3333);
  assert.equal(loadConfig(testEnv).host, '127.0.0.1');
  assert.equal(loadConfig(testEnv).authToken, TEST_TOKEN);
  assert.throws(() => loadConfig({}), /KINETIQ_AUTH_TOKEN/);
  assert.throws(() => loadConfig({ KINETIQ_AUTH_TOKEN: 'short' }), /at least 32/);
  assert.throws(() => loadConfig({ ...testEnv, KINETIQ_HOST: '0.0.0.0' }), /loopback/);
  assert.throws(() => loadConfig({ ...testEnv, KINETIQ_PORT: 'abc' }), /KINETIQ_PORT/);
  assert.throws(() => loadConfig({ ...testEnv, KINETIQ_LOG_LEVEL: 'loud' }), /LOG_LEVEL/);
});

test('bearer verifier rejects malformed and incorrect credentials', () => {
  const verifier = new StaticBearerTokenVerifier(TEST_TOKEN);
  assert.equal(verifier.verifyAuthorization(undefined), false);
  assert.equal(verifier.verifyAuthorization('Basic abc'), false);
  assert.equal(verifier.verifyAuthorization(`Bearer ${TEST_TOKEN.slice(0, -1)}x`), false);
  assert.equal(verifier.verifyAuthorization(`bearer ${TEST_TOKEN}`), true);
});

test('logger filters by level', () => {
  const lines: string[] = [];
  const log = createLogger('warn', (l) => lines.push(l));
  log.info('no');
  log.error('yes', { id: 1 });
  assert.equal(lines.length, 1);
  assert.equal(JSON.parse(lines[0]!).message, 'yes');
});

test('validate', () => {
  const schema: Schema = {
    type: 'object', required: ['a'], additionalProperties: false,
    properties: { a: { type: 'string', maxLength: 2 } },
  };
  assert.deepEqual(validate(schema, { a: 'ok' }), []);
  assert.equal(validate(schema, {}).length, 1);
  assert.equal(validate(schema, { a: 'long' }).length, 1);
  assert.equal(validate(schema, { a: 'ok', constructor: 1 }).length, 1);
  assert.equal(validate(schema, []).length, 1);
});

test('registry rejects duplicates and unenforceable schemas', () => {
  const registry = new Registry();
  const tool = { name: 't', description: 'd', inputSchema: { type: 'object' } as Schema, handler: async () => ({}) };
  registry.addTool(tool);
  assert.throws(() => registry.addTool(tool), /Already registered/);
  const bad = { type: 'object', minProperties: 1 } as unknown as Schema;
  assert.throws(() => registry.addTool({ ...tool, name: 'u', inputSchema: bad }), /Unsupported/);
});

test('store: round trip, traversal, corruption', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kq-'));
  try {
    const store = new FileStore<{ n: number }>(dir);
    assert.equal(await store.get('a'), undefined);
    await store.put('a', { n: 1 });
    assert.deepEqual(await new FileStore(dir).get('a'), { n: 1 });
    assert.deepEqual(await store.list(), ['a']);
    await assert.rejects(store.get('../etc'), /Invalid id/);
    await writeFile(join(dir, 'b.json'), '{');
    await assert.rejects(store.get('b'), SyntaxError);
    await store.delete('a');
    assert.equal(await store.get('a'), undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
