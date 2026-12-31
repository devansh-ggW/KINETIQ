import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { KinetiqError } from './errors.ts';

const ID = /^[A-Za-z0-9_-]{1,100}$/;

/** JSON documents, one file per id, written atomically. Single process; last write wins. */
export class FileStore<T> {
  readonly dir: string;
  constructor(dir: string) {
    this.dir = dir;
  }
  #path(id: string): string {
    if (!ID.test(id)) throw new KinetiqError('invalid_input', 'Invalid id');
    return join(this.dir, `${id}.json`);
  }
  async put(id: string, value: T): Promise<void> {
    const path = this.#path(id);
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const temp = `${path}.${randomUUID()}.tmp`;
    await writeFile(temp, JSON.stringify(value), { mode: 0o600 });
    await rename(temp, path);
  }
  /** undefined when absent; throws on unreadable or corrupt data rather than hiding it. */
  async get(id: string): Promise<T | undefined> {
    try {
      return JSON.parse(await readFile(this.#path(id), 'utf8')) as T;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
  }
  async list(): Promise<string[]> {
    try {
      const files = await readdir(this.dir);
      return files.filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
  }
  async delete(id: string): Promise<void> {
    await rm(this.#path(id), { force: true });
  }
}
