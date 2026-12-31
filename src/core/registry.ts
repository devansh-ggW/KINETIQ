import { KinetiqError } from './errors.ts';
import { assertSupported, type Schema } from './validate.ts';

export interface Tool {
  name: string;
  description: string;
  inputSchema: Schema;
  outputSchema?: Schema;
  handler: (args: Record<string, unknown>, signal: AbortSignal) => Promise<Record<string, unknown>>;
}
export interface Resource {
  uri: string;
  name: string;
  description: string;
  mimeType: string;
  read: () => Promise<string>;
}
export interface Prompt {
  name: string;
  description: string;
  arguments: { name: string; description: string; required: boolean }[];
  render: (args: Record<string, string>) => string;
}

/** Where every module publishes what it offers. */
export class Registry {
  readonly tools = new Map<string, Tool>();
  readonly resources = new Map<string, Resource>();
  readonly prompts = new Map<string, Prompt>();

  addTool(tool: Tool): void {
    assertSupported(tool.inputSchema);
    if (tool.outputSchema) assertSupported(tool.outputSchema);
    this.#add(this.tools, tool.name, tool);
  }
  addResource(resource: Resource): void {
    this.#add(this.resources, resource.uri, resource);
  }
  addPrompt(prompt: Prompt): void {
    this.#add(this.prompts, prompt.name, prompt);
  }
  #add<T>(map: Map<string, T>, key: string, value: T): void {
    if (map.has(key)) throw new KinetiqError('conflict', `Already registered: ${key}`);
    map.set(key, value);
  }
}
