import { Registry } from '../core/registry.ts';
import type { Schema } from '../core/validate.ts';
import { SkillCatalog } from './catalog.ts';

const text = (maxLength: number): Schema => ({ type: 'string', maxLength });
const stringArray: Schema = { type: 'array', items: text(100) };
const objectResult: Schema = { type: 'object' };

export function registerSkillTools(registry: Registry, catalog: SkillCatalog): void {
  registry.addTool({
    name: 'kinetiq_skills_list',
    description: 'List registered KINETIQ skills and their metadata. Optional filters: platform, category, tags and limit (1–100). Does not return full instructions.',
    inputSchema: {
      type: 'object',
      properties: {
        platform: text(40),
        category: text(80),
        tags: stringArray,
        limit: { type: 'integer' },
      },
      additionalProperties: false,
    },
    outputSchema: objectResult,
    handler: async (args) => catalog.list({
      platform: typeof args.platform === 'string' ? args.platform : undefined,
      category: typeof args.category === 'string' ? args.category : undefined,
      tags: Array.isArray(args.tags) ? args.tags as string[] : undefined,
      limit: typeof args.limit === 'number' ? args.limit : undefined,
    }),
  });

  registry.addTool({
    name: 'kinetiq_skills_search',
    description: 'Search registered KINETIQ skill metadata by text. Optional platform/category filters and result limit (1–100). Returns summaries, not full instructions.',
    inputSchema: {
      type: 'object',
      properties: {
        query: text(240),
        platform: text(40),
        category: text(80),
        tags: stringArray,
        limit: { type: 'integer' },
      },
      required: ['query'],
      additionalProperties: false,
    },
    outputSchema: objectResult,
    handler: async (args) => catalog.search({
      query: args.query as string,
      platform: typeof args.platform === 'string' ? args.platform : undefined,
      category: typeof args.category === 'string' ? args.category : undefined,
      tags: Array.isArray(args.tags) ? args.tags as string[] : undefined,
      limit: typeof args.limit === 'number' ? args.limit : undefined,
    }),
  });

  registry.addTool({
    name: 'kinetiq_skill_get',
    description: 'Retrieve one registered skill by exact skillId, including complete instructions, prerequisites, supported tools and acceptance criteria.',
    inputSchema: {
      type: 'object',
      properties: { skillId: text(80) },
      required: ['skillId'],
      additionalProperties: false,
    },
    outputSchema: objectResult,
    handler: async (args) => ({ ...catalog.get(args.skillId as string) }),
  });

  registry.addTool({
    name: 'kinetiq_skill_check_compatibility',
    description: 'Check a skill against an explicitly supplied platform, task category and available tool inventory. Missing recommended tools are warnings; missing required tools or unsupported platforms/categories make it incompatible.',
    inputSchema: {
      type: 'object',
      properties: {
        skillId: text(80),
        platform: text(40),
        taskCategory: text(64),
        availableTools: stringArray,
      },
      required: ['skillId', 'platform'],
      additionalProperties: false,
    },
    outputSchema: objectResult,
    handler: async (args) => ({ ...catalog.checkCompatibility({
      skillId: args.skillId as string,
      platform: args.platform as string,
      taskCategory: typeof args.taskCategory === 'string' ? args.taskCategory : undefined,
      availableTools: Array.isArray(args.availableTools) ? args.availableTools as string[] : undefined,
    }) }),
  });
}
