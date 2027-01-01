import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KinetiqError } from '../src/core/errors.ts';
import { SkillCatalog } from '../src/skills/catalog.ts';
import { registerBuiltinSkills } from '../src/skills/builtins.ts';

function makeCatalog(): SkillCatalog {
  const catalog = new SkillCatalog();
  registerBuiltinSkills(catalog);
  return catalog;
}

test('built-in skills register with valid metadata and searchable summaries', () => {
  const catalog = makeCatalog();
  const all = catalog.list();
  assert.equal(all.total, 2);
  assert.deepEqual(all.skills.map((skill) => skill.id), [
    'roblox-debugging-diagnosis',
    'roblox-luau-engineering',
  ]);
  assert.equal(catalog.list({ platform: 'ROBLOX' }).total, 2);
  assert.equal(catalog.list({ category: 'debugging' }).skills[0]?.id, 'roblox-debugging-diagnosis');
  assert.deepEqual(catalog.list({ tags: ['luau'] }).skills.map((skill) => skill.id), [
    'roblox-debugging-diagnosis',
    'roblox-luau-engineering',
  ]);
  assert.equal(catalog.search({ query: 'server-authoritative state', platform: 'roblox' }).total, 1);
  assert.equal(catalog.search({ query: 'nonexistent-skill-term' }).total, 0);
});

test('skill retrieval returns complete instructions and defensive copies', () => {
  const catalog = makeCatalog();
  const first = catalog.get('roblox-luau-engineering');
  assert.match(first.instructions, /Required workflow/);
  assert.ok(first.instructions.length > 1000);
  first.tags.push('mutated');
  assert.equal(catalog.get('roblox-luau-engineering').tags.includes('mutated'), false);
  assert.throws(() => catalog.get('missing-skill'), (error: unknown) => error instanceof KinetiqError && error.code === 'not_found');
});

test('skill registration rejects duplicates and invalid definitions', () => {
  const catalog = makeCatalog();
  const existing = catalog.get('roblox-luau-engineering');
  assert.throws(() => catalog.add(existing), (error: unknown) => error instanceof KinetiqError && error.code === 'conflict');
  assert.throws(() => catalog.add({ ...existing, id: 'Not Valid' }), /lowercase kebab-case/);
  assert.throws(() => catalog.add({ ...existing, version: 'one' }), /semantic versioning/);
  assert.throws(() => catalog.add({ ...existing, instructions: 'too short' }), /at least 120/);
  assert.throws(() => catalog.add({ ...existing, requiredTools: ['missing-tool'] }), /supportedTools/);
});

test('compatibility check distinguishes platform, task and recommended-tool gaps', () => {
  const catalog = makeCatalog();
  const full = catalog.checkCompatibility({
    skillId: 'roblox-luau-engineering',
    platform: 'roblox',
    taskCategory: 'luau-implementation',
    availableTools: ['Roblox_Studio', 'browse'],
  });
  assert.equal(full.compatible, true);
  assert.deepEqual(full.missingRecommendedTools, []);
  assert.deepEqual(full.warnings, []);

  const missing = catalog.checkCompatibility({ skillId: 'roblox-luau-engineering', platform: 'roblox' });
  assert.equal(missing.compatible, true);
  assert.deepEqual(missing.missingRecommendedTools, ['Roblox_Studio', 'browse']);
  assert.ok(missing.warnings.some((warning) => warning.includes('No available-tool inventory')));

  const wrongPlatform = catalog.checkCompatibility({ skillId: 'roblox-luau-engineering', platform: 'unity' });
  assert.equal(wrongPlatform.compatible, false);
  const wrongTask = catalog.checkCompatibility({ skillId: 'roblox-luau-engineering', platform: 'roblox', taskCategory: 'financial-analysis' });
  assert.equal(wrongTask.compatible, false);
  assert.throws(() => catalog.checkCompatibility({ skillId: 'missing', platform: 'roblox' }), /Skill not found/);
});
