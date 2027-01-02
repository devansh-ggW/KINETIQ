import { Registry } from '../core/registry.ts';
import type { Schema } from '../core/validate.ts';
import { ProjectIndexer } from './indexer.ts';

const text = (maxLength: number): Schema => ({ type: 'string', maxLength });

export function registerProjectTools(registry: Registry, project: ProjectIndexer): void {
  registry.addTool({
    name: 'kinetiq_project_index',
    description: 'Index the explicitly configured local project root. Reads bounded text files only; skips secrets, binaries, symlinks, dependency directories and common build outputs. Does not execute files.',
    inputSchema: { type: 'object', additionalProperties: false },
    handler: async () => ({ summary: await project.indexProject() }),
  });

  registry.addTool({
    name: 'kinetiq_project_search',
    description: 'Search the latest local project index and return short ranked text excerpts. Reindex after adding or changing files. Stale files are skipped.',
    inputSchema: {
      type: 'object',
      properties: { query: text(200), limit: { type: 'integer' } },
      required: ['query'],
      additionalProperties: false,
    },
    handler: async (args) => ({ results: await project.searchFiles(
      args.query as string,
      typeof args.limit === 'number' ? args.limit : undefined,
    ) }),
  });

  registry.addTool({
    name: 'kinetiq_project_file_read',
    description: 'Read one exact file already present in the local project index. Paths are relative to the configured project root; traversal, symlinks, excluded files and changed content are rejected.',
    inputSchema: {
      type: 'object',
      properties: { path: text(300) },
      required: ['path'],
      additionalProperties: false,
    },
    handler: async (args) => ({ file: await project.readProjectFile(args.path as string) }),
  });
}
