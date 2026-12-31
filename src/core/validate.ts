/** The JSON Schema subset KINETIQ enforces. Unsupported keywords are rejected, not ignored. */
export interface Schema {
  type: 'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean';
  description?: string;
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: false;
  items?: Schema;
  enum?: (string | number)[];
  maxLength?: number;
}

const KEYWORDS = new Set([
  'type', 'description', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'maxLength',
]);

export function assertSupported(schema: Schema): void {
  const unknown = Object.keys(schema).find((k) => !KEYWORDS.has(k));
  if (unknown) throw new Error(`Unsupported schema keyword: ${unknown}`);
  Object.values(schema.properties ?? {}).forEach(assertSupported);
  if (schema.items) assertSupported(schema.items);
}

export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Returns a list of problems; empty means valid. */
export function validate(schema: Schema, value: unknown, path = '$'): string[] {
  const typeOk = {
    object: isRecord(value),
    array: Array.isArray(value),
    string: typeof value === 'string',
    number: typeof value === 'number' && Number.isFinite(value),
    integer: Number.isInteger(value),
    boolean: typeof value === 'boolean',
  }[schema.type];
  if (!typeOk) return [`${path} must be of type ${schema.type}`];
  const errors: string[] = [];
  if (schema.enum && !schema.enum.includes(value as string | number)) {
    errors.push(`${path} must be one of ${schema.enum.join(', ')}`);
  }
  if (schema.maxLength !== undefined && typeof value === 'string' && value.length > schema.maxLength) {
    errors.push(`${path} is longer than ${schema.maxLength}`);
  }
  if (Array.isArray(value) && schema.items) {
    value.forEach((v, i) => errors.push(...validate(schema.items!, v, `${path}[${i}]`)));
  }
  if (isRecord(value)) {
    const props = schema.properties ?? {};
    for (const key of schema.required ?? []) {
      if (!Object.hasOwn(value, key)) errors.push(`${path}.${key} is required`);
    }
    for (const [key, v] of Object.entries(value)) {
      if (Object.hasOwn(props, key)) errors.push(...validate(props[key]!, v, `${path}.${key}`));
      else if (schema.additionalProperties === false) errors.push(`${path}.${key} is not allowed`);
    }
  }
  return errors;
}
