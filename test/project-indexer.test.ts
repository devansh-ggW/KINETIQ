import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileStore } from '../src/core/store.ts';
import { KinetiqError } from '../src/core/errors.ts';
import { ProjectIndexer, type ProjectIndexDocument } from '../src/projects/indexer.ts';

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'kinetiq-project-root-'));
  const data = await mkdtemp(join(tmpdir(), 'kinetiq-project-data-'));
  await mkdir(join(root, 'src'), { recursive: true });
  await writeFile(join(root, 'README.md'), '# Game project\nA rendering and physics sample.\n');
  await writeFile(join(root, 'src', 'game.luau'), 'local function renderLoop()\n  -- physics update\nend\n');
  await writeFile(join(root, '.env'), 'ACCESS_TOKEN=never-index-this\n');
  await mkdir(join(root, 'node_modules', 'package'), { recursive: true });
  await writeFile(join(root, 'node_modules', 'package', 'index.js'), 'dependency renderLoop\n');
  await writeFile(join(root, 'private.pem'), 'PRIVATE KEY MATERIAL\n');

  const indexer = new ProjectIndexer(root, new FileStore<ProjectIndexDocument>(data), () => 123456);
  return {
    root,
    data,
    indexer,
    close: async () => {
      await rm(root, { recursive: true, force: true });
      await rm(data, { recursive: true, force: true });
    },
  };
}

test('project index includes allowed text and excludes secret and generated paths', async () => {
  const f = await fixture();
  try {
    const summary = await f.indexer.indexProject();
    assert.equal(summary.filesIndexed, 2);
    assert.ok(summary.skippedFiles >= 3);

    const search = await f.indexer.searchFiles('render loop');
    assert.equal(search.total, 1);
    assert.equal(search.matches[0]?.path, 'src/game.luau');
    assert.ok(!search.matches.some((match) => /node_modules|\\.env|private\\.pem/i.test(match.path)));

    const file = await f.indexer.readProjectFile('src/game.luau');
    assert.match(file.content, /physics update/);
    assert.equal(file.sha256.length, 64);

    await assert.rejects(
      f.indexer.readProjectFile('../outside.ts'),
      (error: unknown) => error instanceof KinetiqError && error.code === 'invalid_input',
    );
    await assert.rejects(
      f.indexer.readProjectFile('.env'),
      (error: unknown) => error instanceof KinetiqError && error.code === 'not_found',
    );
  } finally {
    await f.close();
  }
});

test('project index detects changed files and reindexes updated content', async () => {
  const f = await fixture();
  try {
    await f.indexer.indexProject();
    await writeFile(join(f.root, 'src', 'game.luau'), 'local function physicsKernel()\n return "broadphase"\nend\n');

    await assert.rejects(f.indexer.readProjectFile('src/game.luau'), /changed since indexing/);
    const stale = await f.indexer.searchFiles('broadphase');
    assert.equal(stale.total, 0);
    assert.equal(stale.staleFiles, 1);

    await f.indexer.indexProject();
    const refreshed = await f.indexer.searchFiles('broadphase');
    assert.equal(refreshed.total, 1);
    assert.equal(refreshed.matches[0]?.path, 'src/game.luau');
  } finally {
    await f.close();
  }
});

test('project index does not follow symbolic links outside the configured root', async (t) => {
  if (process.platform === 'win32') {
    t.skip('Symbolic-link creation may require elevated privileges on Windows');
    return;
  }

  const f = await fixture();
  const outside = join(f.data, 'outside.ts');
  await writeFile(outside, 'privateOutsideRoot()');

  try {
    await symlink(outside, join(f.root, 'src', 'external.ts'));
    const summary = await f.indexer.indexProject();
    assert.equal(summary.filesIndexed, 2);
    await assert.rejects(f.indexer.readProjectFile('src/external.ts'), /not present/);
  } finally {
    await f.close();
  }
});

test('project search validates query and result bounds', async () => {
  const f = await fixture();
  try {
    await f.indexer.indexProject();
    await assert.rejects(f.indexer.searchFiles(''), /non-empty/);
    await assert.rejects(f.indexer.searchFiles('render', 21), /limit/);
    assert.equal((await f.indexer.searchFiles('render', 1)).matches.length, 1);
  } finally {
    await f.close();
  }
});


test('project index redacts credential-like assignments and private key blocks from reads', async () => {
  const f = await fixture();
  try {
    await writeFile(join(f.root, 'src', 'config.ts'), [
      'export const apiKey = "example-super-secret-token";',
      'export const config = {',
      '  client_secret: "another-secret-value",',
      '};',
      '-----BEGIN PRIVATE KEY-----',
      'PRIVATE KEY MATERIAL',
      '-----END PRIVATE KEY-----',
    ].join('\n'));
    await f.indexer.indexProject();
    const file = await f.indexer.readProjectFile('src/config.ts');
    assert.doesNotMatch(file.content, /example-super-secret-token|another-secret-value|PRIVATE KEY MATERIAL/);
    assert.match(file.content, /apiKey = \"\[REDACTED\]\"/);
    assert.match(file.content, /client_secret: \"\[REDACTED\]\"/);
    assert.match(file.content, /\[REDACTED PRIVATE KEY BLOCK\]/);
    assert.equal((await f.indexer.searchFiles('example-super-secret-token')).total, 0);
    assert.equal((await f.indexer.searchFiles('another-secret-value')).total, 0);
  } finally {
    await f.close();
  }
});

test('project index excludes credential bundle filenames', async () => {
  const f = await fixture();
  try {
    await writeFile(join(f.root, 'credentials.json'), '{"token":"hiddenvalue"}');
    await writeFile(join(f.root, 'production.env'), 'API_TOKEN=hiddenvalue');
    await writeFile(join(f.root, 'service-account.json'), '{"private_key":"hiddenvalue"}');
    await writeFile(join(f.root, 'secrets.dev.json'), '{"apiKey":"hiddenvalue"}');
    const summary = await f.indexer.indexProject();
    assert.equal(summary.filesIndexed, 2);
    const result = await f.indexer.searchFiles('hiddenvalue');
    assert.equal(result.total, 0);
  } finally {
    await f.close();
  }
});


test('project index redacts complete Authorization Bearer values and common API tokens', async () => {
  const f = await fixture();
  try {
    await writeFile(join(f.root, 'src', 'headers.ts'), [
      'Authorization: Bearer example-bearer-secret',
      'API_TOKEN=example-api-token',
      'GITHUB_TOKEN: "example-github-token"',
      'WEBHOOK_SECRET=example-webhook-secret',
    ].join('\n'));
    await f.indexer.indexProject();
    const file = await f.indexer.readProjectFile('src/headers.ts');
    assert.doesNotMatch(
      file.content,
      /example-bearer-secret|example-api-token|example-github-token|example-webhook-secret/,
    );
    assert.match(file.content, /Authorization: \\[REDACTED\\]/);
    assert.equal((await f.indexer.searchFiles('example-bearer-secret')).total, 0);
    assert.equal((await f.indexer.searchFiles('example-api-token')).total, 0);
  } finally {
    await f.close();
  }
});

test('project index enforces the global file-count cap', async () => {
  const f = await fixture();
  try {
    const files = Array.from({ length: 505 }, (_, index) =>
      writeFile(join(f.root, 'src', 'generated-' + String(index).padStart(4, '0') + '.ts'), 'export const value = ' + index + ';'),
    );
    await Promise.all(files);
    const summary = await f.indexer.indexProject();
    assert.equal(summary.filesIndexed, 500);
    assert.ok(summary.skippedFiles >= 7);
    assert.ok(summary.totalBytes <= 4 * 1024 * 1024);
  } finally {
    await f.close();
  }
});
