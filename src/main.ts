import { registerBuiltins } from './builtins.ts';
import { loadConfig } from './core/config.ts';
import { createLogger } from './core/logger.ts';
import { Registry } from './core/registry.ts';
import { createHttpServer } from './mcp/http.ts';
import { registerBuiltinSkills } from './skills/builtins.ts';
import { SkillCatalog } from './skills/catalog.ts';
import { registerSkillTools } from './skills/tools.ts';
import { join } from 'node:path';
import { FileStore } from './core/store.ts';
import { TaskOrchestrator, type TaskPlan } from './orchestration/engine.ts';
import { registerTaskTools } from './orchestration/tools.ts';
import { ProjectIndexer, type ProjectIndexDocument } from './projects/indexer.ts';
import { registerProjectTools } from './projects/tools.ts';
import { parseProjectChecks, ProjectCheckRunner, registerProjectCheckTools } from './projects/checks.ts';
import { RobloxStudioBridge } from './adapters/roblox-studio.ts';

const config = loadConfig(process.env);
const logger = createLogger(config.logLevel);
const registry = new Registry();
registerBuiltins(registry);
const skills = new SkillCatalog();
registerBuiltinSkills(skills);
registerSkillTools(registry, skills);
const dataDir = process.env.KINETIQ_DATA_DIR || '.kinetiq';
const taskOrchestrator = new TaskOrchestrator(new FileStore<TaskPlan>(join(dataDir, 'tasks')));
registerTaskTools(registry, taskOrchestrator);
const projectRoot = process.env.KINETIQ_PROJECT_ROOT?.trim();
if (projectRoot) {
  const projectIndexer = new ProjectIndexer(projectRoot, new FileStore<ProjectIndexDocument>(join(dataDir, 'projects')));
  registerProjectTools(registry, projectIndexer);
  const configuredChecks = parseProjectChecks(process.env.KINETIQ_PROJECT_CHECKS);
  if (configuredChecks.length > 0) {
    registerProjectCheckTools(registry, new ProjectCheckRunner(projectRoot, configuredChecks));
  }
}

const robloxStudioBridge = process.env.KINETIQ_ROBLOX_STUDIO_ENABLED === 'true'
  ? new RobloxStudioBridge(registry)
  : undefined;

const server = createHttpServer(config, { registry, logger, toolTimeoutMs: config.toolTimeoutMs });
server.on('error', (error) => {
  logger.error('server error', { error: String(error) });
  process.exitCode = 1;
});
server.listen(config.port, config.host, () => logger.info('listening', { host: config.host, port: config.port }));
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => {
  server.close();
  void robloxStudioBridge?.close().catch((error: unknown) => {
    logger.error('Roblox Studio bridge shutdown failed', { error: String(error) });
  });
});
