import type { Registry } from './core/registry.ts';
import { VERSION } from './core/version.ts';

/** Small capabilities for checking that a client connection works. */
export function registerBuiltins(registry: Registry): void {
  registry.addTool({
    name: 'kinetiq_ping',
    description: 'Check the KINETIQ connection. Returns the message and server version.',
    inputSchema: {
      type: 'object',
      properties: { message: { type: 'string', maxLength: 500 } },
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      required: ['message', 'version'],
      properties: { message: { type: 'string' }, version: { type: 'string' } },
    },
    handler: async (args) => ({ message: (args.message as string | undefined) ?? 'pong', version: VERSION }),
  });
  registry.addResource({
    uri: 'kinetiq://server/info',
    name: 'server-info',
    description: 'KINETIQ version and implemented features.',
    mimeType: 'application/json',
    read: async () => JSON.stringify({ version: VERSION, features: ['mcp', 'skill-catalog'] }),
  });
  registry.addPrompt({
    name: 'connection_test',
    description: 'Ask the assistant to verify the KINETIQ connection.',
    arguments: [],
    render: () => 'Call kinetiq_ping and report the server version.',
  });
}
