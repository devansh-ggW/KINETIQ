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

const server = createHttpServer(config, { registry, logger, toolTimeoutMs: config.toolTimeoutMs });
server.on('error', (error) => {
  logger.error('server error', { error: String(error) });
  process.exitCode = 1;
});
server.listen(config.port, config.host, () => logger.info('listening', { host: config.host, port: config.port }));
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => server.close());
