import { registerBuiltins } from './builtins.ts';
import { loadConfig } from './core/config.ts';
import { createLogger } from './core/logger.ts';
import { Registry } from './core/registry.ts';
import { createHttpServer } from './mcp/http.ts';

const config = loadConfig(process.env);
const logger = createLogger(config.logLevel);
const registry = new Registry();
registerBuiltins(registry);

const server = createHttpServer(config, { registry, logger, toolTimeoutMs: config.toolTimeoutMs });
server.on('error', (error) => {
  logger.error('server error', { error: String(error) });
  process.exitCode = 1;
});
server.listen(config.port, config.host, () => logger.info('listening', { host: config.host, port: config.port }));
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => server.close());
