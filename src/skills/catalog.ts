import { KinetiqError } from '../core/errors.ts';

export interface SkillDefinition {
  id: string;
  name: string;
  version: string;
  summary: string;
  description: string;
  category: string;
  tags: string[];
  platforms: string[];
  taskCategories: string[];
  supportedTools: string[];
  requiredTools: string[];
  recommendedTools: string[];
  prerequisites: string[];
  acceptanceCriteria: string[];
  instructions: string;
}

export type SkillSummary = Omit<SkillDefinition, 'instructions'>;

export interface SkillFilters {
  platform?: string;
  category?: string;
  tags?: string[];
  limit?: number;
}

export interface SkillSearchInput extends SkillFilters {
  query: string;
}

export interface SkillCompatibilityInput {
  skillId: string;
  platform: string;
  taskCategory?: string;
  availableTools?: string[];
}

export interface SkillCompatibilityResult {
  skillId: string;
  platform: string;
  compatible: boolean;
  missingRequiredTools: string[];
  missingRecommendedTools: string[];
  taskCategorySupported: boolean | null;
  warnings: string[];
}

const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const MAX_RESULTS = 100;

function normalize(value: string): string {
  return value.trim().toLocaleLowerCase('en-US');
}

function assertText(value: unknown, label: string, max: number): asserts value is string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > max) {
    throw new KinetiqError('invalid_input', `${label} must be a non-empty string of at most ${max} characters`);
  }
}

function assertStringList(value: unknown, label: string, maxItems: number, maxItemLength = 120): asserts value is string[] {
  if (!Array.isArray(value) || value.length > maxItems) {
    throw new KinetiqError('invalid_input', `${label} must be an array with at most ${maxItems} entries`);
  }
  const seen = new Set<string>();
  for (const item of value) {
    assertText(item, `${label} entry`, maxItemLength);
    const key = normalize(item);
    if (seen.has(key)) throw new KinetiqError('invalid_input', `${label} entries must be unique`);
    seen.add(key);
  }
}

function validateSkill(skill: SkillDefinition): void {
  if (!skill || typeof skill !== 'object') throw new KinetiqError('invalid_input', 'Skill must be an object');
  assertText(skill.id, 'Skill id', 80);
  if (!ID.test(skill.id)) throw new KinetiqError('invalid_input', 'Skill id must use lowercase kebab-case');
  assertText(skill.name, 'Skill name', 100);
  assertText(skill.version, 'Skill version', 32);
  if (!VERSION.test(skill.version)) throw new KinetiqError('invalid_input', 'Skill version must use semantic versioning');
  assertText(skill.summary, 'Skill summary', 240);
  assertText(skill.description, 'Skill description', 1200);
  assertText(skill.category, 'Skill category', 80);
  assertText(skill.instructions, 'Skill instructions', 32_000);
  if (skill.instructions.trim().length < 120) throw new KinetiqError('invalid_input', 'Skill instructions must contain at least 120 characters');
  assertStringList(skill.tags, 'Skill tags', 20, 48);
  assertStringList(skill.platforms, 'Skill platforms', 10, 40);
  assertStringList(skill.taskCategories, 'Skill task categories', 20, 64);
  assertStringList(skill.supportedTools, 'Skill supported tools', 30, 80);
  assertStringList(skill.requiredTools, 'Skill required tools', 20, 80);
  assertStringList(skill.recommendedTools, 'Skill recommended tools', 20, 80);
  assertStringList(skill.prerequisites, 'Skill prerequisites', 20, 240);
  assertStringList(skill.acceptanceCriteria, 'Skill acceptance criteria', 20, 240);
  const supported = new Set(skill.supportedTools.map(normalize));
  for (const tool of [...skill.requiredTools, ...skill.recommendedTools]) {
    if (!supported.has(normalize(tool))) {
      throw new KinetiqError('invalid_input', `Tool "${tool}" must also appear in supportedTools`);
    }
  }
}

function summarize(skill: SkillDefinition): SkillSummary {
  const { instructions: _instructions, ...summary } = skill;
  return structuredClone(summary);
}

export class SkillCatalog {
  readonly #skills = new Map<string, SkillDefinition>();

  add(skill: SkillDefinition): void {
    validateSkill(skill);
    if (this.#skills.has(skill.id)) {
      throw new KinetiqError('conflict', `Skill already registered: ${skill.id}`);
    }
    this.#skills.set(skill.id, structuredClone(skill));
  }

  list(filters: SkillFilters = {}): { total: number; skills: SkillSummary[] } {
    const platform = filters.platform ? normalize(filters.platform) : undefined;
    const category = filters.category ? normalize(filters.category) : undefined;
    const tags = (filters.tags ?? []).map(normalize);
    const limit = filters.limit ?? MAX_RESULTS;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_RESULTS) {
      throw new KinetiqError('invalid_input', `limit must be an integer from 1 to ${MAX_RESULTS}`);
    }
    const matches = [...this.#skills.values()]
      .filter((skill) => !platform || skill.platforms.some((value) => normalize(value) === platform))
      .filter((skill) => !category || normalize(skill.category) === category)
      .filter((skill) => tags.every((tag) => skill.tags.some((value) => normalize(value) === tag)))
      .sort((a, b) => a.name.localeCompare(b.name, 'en'));
    return { total: matches.length, skills: matches.slice(0, limit).map(summarize) };
  }

  search(input: SkillSearchInput): { total: number; skills: SkillSummary[] } {
    assertText(input.query, 'query', 240);
    const terms = normalize(input.query).split(/\s+/).filter(Boolean);
    const matching = [...this.#skills.values()].filter((skill) => {
      const searchable = normalize([
        skill.id, skill.name, skill.summary, skill.description, skill.category,
        ...skill.tags, ...skill.platforms, ...skill.taskCategories,
        ...skill.prerequisites, ...skill.acceptanceCriteria,
      ].join(' '));
      return terms.every((term) => searchable.includes(term));
    });
    const filtered = this.#filterMatches(matching, input);
    return { total: filtered.total, skills: filtered.skills };
  }

  get(skillId: string): SkillDefinition {
    assertText(skillId, 'skillId', 80);
    const skill = this.#skills.get(skillId);
    if (!skill) throw new KinetiqError('not_found', `Skill not found: ${skillId}`);
    return structuredClone(skill);
  }

  checkCompatibility(input: SkillCompatibilityInput): SkillCompatibilityResult {
    assertText(input.skillId, 'skillId', 80);
    assertText(input.platform, 'platform', 40);
    if (input.taskCategory !== undefined) assertText(input.taskCategory, 'taskCategory', 64);
    if (input.availableTools !== undefined) assertStringList(input.availableTools, 'availableTools', 100, 100);
    const skill = this.#skills.get(input.skillId);
    if (!skill) throw new KinetiqError('not_found', `Skill not found: ${input.skillId}`);
    const platform = normalize(input.platform);
    const platformSupported = skill.platforms.some((value) => normalize(value) === platform);
    const available = new Set((input.availableTools ?? []).map(normalize));
    const missingRequiredTools = skill.requiredTools.filter((tool) => !available.has(normalize(tool)));
    const missingRecommendedTools = skill.recommendedTools.filter((tool) => !available.has(normalize(tool)));
    const taskCategorySupported = input.taskCategory === undefined
      ? null
      : skill.taskCategories.some((value) => normalize(value) === normalize(input.taskCategory!));
    const warnings: string[] = [];
    if (!platformSupported) warnings.push(`Skill does not support platform "${input.platform}".`);
    if (missingRequiredTools.length) warnings.push(`Missing required tools: ${missingRequiredTools.join(', ')}.`);
    if (missingRecommendedTools.length) warnings.push(`Recommended tools are unavailable: ${missingRecommendedTools.join(', ')}.`);
    if (input.availableTools === undefined) warnings.push('No available-tool inventory was supplied; tool compatibility could not be fully assessed.');
    if (taskCategorySupported === false) warnings.push(`Task category "${input.taskCategory}" is not listed as supported by this skill.`);
    return {
      skillId: skill.id,
      platform: input.platform,
      compatible: platformSupported && missingRequiredTools.length === 0 && taskCategorySupported !== false,
      missingRequiredTools,
      missingRecommendedTools,
      taskCategorySupported,
      warnings,
    };
  }

  #filterMatches(skills: SkillDefinition[], input: SkillFilters): { total: number; skills: SkillSummary[] } {
    const platform = input.platform ? normalize(input.platform) : undefined;
    const category = input.category ? normalize(input.category) : undefined;
    const tags = (input.tags ?? []).map(normalize);
    const limit = input.limit ?? MAX_RESULTS;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_RESULTS) {
      throw new KinetiqError('invalid_input', `limit must be an integer from 1 to ${MAX_RESULTS}`);
    }
    const filtered = skills
      .filter((skill) => !platform || skill.platforms.some((value) => normalize(value) === platform))
      .filter((skill) => !category || normalize(skill.category) === category)
      .filter((skill) => tags.every((tag) => skill.tags.some((value) => normalize(value) === tag)))
      .sort((a, b) => a.name.localeCompare(b.name, 'en'));
    return { total: filtered.length, skills: filtered.slice(0, limit).map(summarize) };
  }
}
