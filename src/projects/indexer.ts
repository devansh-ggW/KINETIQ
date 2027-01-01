import { createHash } from 'node:crypto';
import { constants, type Dirent } from 'node:fs';
import { lstat, open, opendir, realpath } from 'node:fs/promises';
import { basename, extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { KinetiqError } from '../core/errors.ts';

export interface ProjectFileRecord {
  path: string;
  bytes: number;
  modifiedAt: number;
  sha256: string;
}

export interface ProjectIndexDocument {
  version: 1;
  rootPath: string;
  indexedAt: number;
  totalBytes: number;
  files: ProjectFileRecord[];
}

export interface ProjectIndexStore {
  get(id: string): Promise<ProjectIndexDocument | undefined>;
  put(id: string, value: ProjectIndexDocument): Promise<void>;
}

export interface ProjectIndexSummary {
  indexedAt: number;
  filesIndexed: number;
  skippedFiles: number;
  totalBytes: number;
}

export interface ProjectSearchMatch {
  path: string;
  score: number;
  sha256: string;
  snippet: string;
}

const INDEX_ID = 'default';
const MAX_FILES = 500;
const MAX_FILE_BYTES = 128 * 1024;
const MAX_TOTAL_BYTES = 4 * 1024 * 1024;
const MAX_DEPTH = 10;
const MAX_DIRECTORIES = 2_000;
const MAX_DIRECTORY_ENTRIES = 2_000;
const MAX_ENTRIES_VISITED = 20_000;
const MAX_QUERY_LENGTH = 200;
const MAX_RESULTS = 20;

const TEXT_EXTENSIONS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json', '.jsonc', '.yaml', '.yml',
  '.toml', '.ini', '.md', '.mdx', '.txt', '.lua', '.luau', '.py', '.rs', '.go',
  '.java', '.kt', '.cs', '.cpp', '.c', '.h', '.hpp', '.gd', '.shader', '.glsl',
  '.vert', '.frag', '.xml', '.html', '.css', '.scss', '.sql', '.sh', '.ps1',
  '.bat', '.cmd', '.properties', '.rb', '.swift', '.rbxlx',
]);

const TEXT_FILENAMES = new Set([
  'readme', 'license', 'makefile', 'dockerfile', 'procfile', 'justfile',
  'cmakelists.txt', '.gitignore', '.dockerignore', '.editorconfig',
]);

const EXCLUDED_DIRS = new Set([
  '.git', '.kinetiq', '.next', '.nuxt', '.turbo', '.cache', '.idea', '.ssh', '.aws', '.azure', '.gnupg',
  'node_modules', 'bower_components', 'vendor', 'dist', 'build', 'out',
  'target', 'coverage', '.venv', 'venv', '__pycache__', 'bin', 'obj',
  'library', 'temp', 'logs', 'packages-cache',
]);

const SENSITIVE_NAMES = new Set([
  '.netrc', '.npmrc', '.pypirc', 'credentials', 'credential', 'secrets',
  'secret', 'tokens', 'token', 'passwords', 'password', 'id_rsa',
  'id_ed25519', 'known_hosts',
]);

const SENSITIVE_EXTENSIONS = new Set([
  '.pem', '.key', '.p12', '.pfx', '.p7b', '.p7c', '.jks', '.keystore', '.crt', '.cer', '.der', '.secret',
]);

function assertText(value: unknown, label: string, max: number): asserts value is string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > max) {
    throw new KinetiqError('invalid_input', label + ' must be a non-empty string of at most ' + max + ' characters');
  }
}

function isInside(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel));
}

function normalizeProjectPath(value: string): string {
  assertText(value, 'path', 300);
  const normalized = value.replace(/\\/g, '/');
  if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) {
    throw new KinetiqError('invalid_input', 'Project paths must be relative');
  }
  const parts = normalized.split('/');
  if (parts.some((part) => part === '' || part === '.' || part === '..')) {
    throw new KinetiqError('invalid_input', 'Project path contains an invalid segment');
  }
  return parts.join('/');
}

function isExcludedPath(path: string): boolean {
  const parts = path.split('/');
  if (parts.some((part) => EXCLUDED_DIRS.has(part.toLowerCase()))) return true;

  const name = parts[parts.length - 1]!.toLowerCase();
  if (name === '.env' || name.startsWith('.env.') || name.endsWith('.env')) return true;
  if (SENSITIVE_NAMES.has(name)) return true;
  if (/^(credentials?|secrets?|tokens?|passwords?)(?:[._-].*)?$/.test(name)) return true;
  if (/^(?:service[-_.]?account|client[-_.]?secret)(?:[._-].*)?$/.test(name)) return true;
  if (SENSITIVE_EXTENSIONS.has(extname(name))) return true;
  return false;
}

export function redactSensitiveContent(content: string): string {
  const assignment = /(["']?(?:api[_-]?(?:key|token)|github[_-]?token|npm[_-]?token|access[_-]?token|refresh[_-]?token|auth[_-]?token|authorization|bearer[_-]?token|client[_-]?secret|aws[_-]?secret[_-]?access[_-]?key|secret[_-]?(?:access[_-]?key|key)|signing[_-]?key|webhook[_-]?secret|jwt[_-]?secret|secret|password|private[_-]?key)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|Bearer\s+[^\s"',;]+|[^\s"'#;,]+)/gim;
  const redactedAssignments = content.replace(assignment, (match, prefix: string) => {
    const value = match.slice(prefix.length);
    const quote = value.startsWith('"') || value.startsWith("'") ? value[0] : '';
    return prefix + quote + '[REDACTED]' + quote;
  });
  return redactedAssignments.replace(
    /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    '[REDACTED PRIVATE KEY BLOCK]',
  );
}

function isTextFile(path: string): boolean {
  const name = basename(path).toLowerCase();
  return TEXT_FILENAMES.has(name) || TEXT_EXTENSIONS.has(extname(name).toLowerCase());
}

function digest(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function makeSnippet(content: string, terms: string[]): string {
  const lower = content.toLocaleLowerCase('en-US');
  let offset = -1;

  for (const term of terms) {
    const found = lower.indexOf(term);
    if (found >= 0 && (offset < 0 || found < offset)) offset = found;
  }

  if (offset < 0) offset = 0;
  const start = Math.max(0, offset - 120);
  const end = Math.min(content.length, start + 360);
  return (start > 0 ? '…' : '') + content.slice(start, end) + (end < content.length ? '…' : '');
}

export class ProjectIndexer {
  readonly #requestedRoot: string;
  readonly #store: ProjectIndexStore;
  readonly #now: () => number;

  constructor(projectRoot: string, store: ProjectIndexStore, now: () => number = Date.now) {
    assertText(projectRoot, 'KINETIQ_PROJECT_ROOT', 2_000);
    this.#requestedRoot = resolve(projectRoot);
    this.#store = store;
    this.#now = now;
  }

  async indexProject(): Promise<ProjectIndexSummary> {
    const root = await this.#resolveRoot();
    const files: ProjectFileRecord[] = [];
    let totalBytes = 0;
    let skippedFiles = 0;
    let visitedDirectories = 0;
    let visitedEntries = 0;

    const visit = async (directory: string, depth: number): Promise<void> => {
      if (visitedDirectories >= MAX_DIRECTORIES || visitedEntries >= MAX_ENTRIES_VISITED) {
        skippedFiles += 1;
        return;
      }
      visitedDirectories += 1;

      let handle;
      try {
        handle = await opendir(directory);
      } catch {
        skippedFiles += 1;
        return;
      }

      const entries: Dirent[] = [];
      try {
        for await (const entry of handle) {
          if (entries.length >= MAX_DIRECTORY_ENTRIES || visitedEntries >= MAX_ENTRIES_VISITED) {
            skippedFiles += 1;
            break;
          }
          entries.push(entry);
          visitedEntries += 1;
        }
      } catch {
        skippedFiles += 1;
        return;
      } finally {
        await handle.close().catch(() => undefined);
      }

      entries.sort((left, right) => left.name.localeCompare(right.name, 'en'));

      for (const entry of entries) {
        if (files.length >= MAX_FILES || totalBytes >= MAX_TOTAL_BYTES || visitedDirectories >= MAX_DIRECTORIES) {
          skippedFiles += 1;
          break;
        }

        const absolute = resolve(directory, entry.name);
        const relativePath = relative(root, absolute).split(sep).join('/');

        if (entry.isSymbolicLink() || isExcludedPath(relativePath)) {
          skippedFiles += 1;
          continue;
        }

        let info;
        try {
          info = await lstat(absolute);
        } catch {
          skippedFiles += 1;
          continue;
        }

        if (info.isSymbolicLink()) {
          skippedFiles += 1;
          continue;
        }

        if (info.isDirectory()) {
          if (depth >= MAX_DEPTH || visitedDirectories >= MAX_DIRECTORIES) {
            skippedFiles += 1;
            continue;
          }
          await visit(absolute, depth + 1);
          continue;
        }

        if (!info.isFile()) continue;
        if (!isTextFile(relativePath)) {
          skippedFiles += 1;
          continue;
        }

        if (info.size > MAX_FILE_BYTES || files.length >= MAX_FILES || totalBytes + info.size > MAX_TOTAL_BYTES) {
          skippedFiles += 1;
          continue;
        }

        try {
          const file = await this.#readSafeFile(root, relativePath);
          if (file.bytes.includes(0)) {
            skippedFiles += 1;
            continue;
          }

          files.push({
            path: relativePath,
            bytes: file.bytes.byteLength,
            modifiedAt: file.modifiedAt,
            sha256: digest(file.bytes),
          });
          totalBytes += file.bytes.byteLength;
        } catch {
          skippedFiles += 1;
        }
      }
    };

    await visit(root, 0);
    files.sort((left, right) => left.path.localeCompare(right.path, 'en'));

    const indexedAt = this.#now();
    const document: ProjectIndexDocument = {
      version: 1,
      rootPath: root,
      indexedAt,
      totalBytes,
      files,
    };
    await this.#store.put(INDEX_ID, document);

    return {
      indexedAt,
      filesIndexed: files.length,
      skippedFiles,
      totalBytes,
    };
  }

  async searchFiles(query: string, limit = 10): Promise<{
    query: string;
    total: number;
    staleFiles: number;
    matches: ProjectSearchMatch[];
  }> {
    assertText(query, 'query', MAX_QUERY_LENGTH);
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_RESULTS) {
      throw new KinetiqError('invalid_input', 'limit must be an integer from 1 to ' + MAX_RESULTS);
    }

    const terms = query.toLocaleLowerCase('en-US').split(/[^a-z0-9_]+/).filter(Boolean);
    if (terms.length === 0) throw new KinetiqError('invalid_input', 'query must contain searchable terms');

    const index = await this.#loadIndex();
    const root = await this.#resolveRoot();
    if (root !== index.rootPath) {
      throw new KinetiqError('conflict', 'The configured project root changed; reindex the project');
    }

    const matches: ProjectSearchMatch[] = [];
    let staleFiles = 0;

    for (const entry of index.files) {
      let file;
      try {
        file = await this.#readSafeFile(root, entry.path);
      } catch {
        staleFiles += 1;
        continue;
      }

      if (digest(file.bytes) !== entry.sha256) {
        staleFiles += 1;
        continue;
      }

      const lowerPath = entry.path.toLocaleLowerCase('en-US');
      const lowerContent = file.content.toLocaleLowerCase('en-US');
      const haystack = lowerPath + '\n' + lowerContent;
      if (!terms.every((term) => haystack.includes(term))) continue;

      let score = 0;
      for (const term of terms) {
        const pathCount = lowerPath.split(term).length - 1;
        const contentCount = lowerContent.split(term).length - 1;
        score += pathCount * 5 + Math.min(contentCount, 20);
      }

      matches.push({
        path: entry.path,
        score,
        sha256: entry.sha256,
        snippet: makeSnippet(file.content, terms),
      });
    }

    matches.sort((left, right) => right.score - left.score || left.path.localeCompare(right.path, 'en'));
    return { query, total: matches.length, staleFiles, matches: matches.slice(0, limit) };
  }

  async readProjectFile(path: string): Promise<{
    path: string;
    bytes: number;
    sha256: string;
    content: string;
  }> {
    const relativePath = normalizeProjectPath(path);
    const index = await this.#loadIndex();
    const entry = index.files.find((file) => file.path === relativePath);
    if (!entry) throw new KinetiqError('not_found', 'File is not present in the project index');

    const root = await this.#resolveRoot();
    if (root !== index.rootPath) {
      throw new KinetiqError('conflict', 'The configured project root changed; reindex the project');
    }

    const file = await this.#readSafeFile(root, relativePath);
    const fileHash = digest(file.bytes);
    if (fileHash !== entry.sha256) {
      throw new KinetiqError('conflict', 'File changed since indexing; run kinetiq_project_index again');
    }

    return {
      path: relativePath,
      bytes: file.bytes.byteLength,
      sha256: fileHash,
      content: file.content,
    };
  }

  async #resolveRoot(): Promise<string> {
    let requestedInfo;
    try {
      requestedInfo = await lstat(this.#requestedRoot);
    } catch {
      throw new KinetiqError('config', 'KINETIQ_PROJECT_ROOT does not exist or is not accessible');
    }

    if (requestedInfo.isSymbolicLink() || !requestedInfo.isDirectory()) {
      throw new KinetiqError('config', 'KINETIQ_PROJECT_ROOT must be a real directory, not a symbolic link');
    }

    const root = await realpath(this.#requestedRoot);
    const realInfo = await lstat(root);
    if (realInfo.isSymbolicLink() || !realInfo.isDirectory()) {
      throw new KinetiqError('config', 'KINETIQ_PROJECT_ROOT must resolve to a directory');
    }
    return root;
  }

  async #loadIndex(): Promise<ProjectIndexDocument> {
    const value = await this.#store.get(INDEX_ID);
    if (!value || value.version !== 1 || !Array.isArray(value.files) || typeof value.rootPath !== 'string') {
      throw new KinetiqError('not_found', 'Project has not been indexed; call kinetiq_project_index first');
    }
    return value;
  }

  async #readSafeFile(root: string, relativePath: string): Promise<{
    bytes: Buffer;
    content: string;
    modifiedAt: number;
  }> {
    const normalized = normalizeProjectPath(relativePath);
    if (isExcludedPath(normalized) || !isTextFile(normalized)) {
      throw new KinetiqError('invalid_input', 'File type or path is not available to the project index');
    }

    const absolute = resolve(root, ...normalized.split('/'));
    if (!isInside(root, absolute)) throw new KinetiqError('invalid_input', 'Project path escapes the configured root');

    const info = await lstat(absolute);
    if (info.isSymbolicLink() || !info.isFile()) {
      throw new KinetiqError('not_found', 'Indexed file is no longer a regular file');
    }

    const canonical = await realpath(absolute);
    if (!isInside(root, canonical)) {
      throw new KinetiqError('invalid_input', 'Project file resolves outside the configured root');
    }

    const flags = constants.O_RDONLY | (process.platform === 'win32' ? 0 : constants.O_NOFOLLOW);
    const handle = await open(absolute, flags);

    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > MAX_FILE_BYTES) {
        throw new KinetiqError('invalid_input', 'Project file exceeds the indexing limit');
      }

      const bytes = await handle.readFile();
      if (bytes.byteLength > MAX_FILE_BYTES || bytes.includes(0)) {
        throw new KinetiqError('invalid_input', 'Project file is not an allowed text file');
      }

      let content: string;
      try {
        content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      } catch {
        throw new KinetiqError('invalid_input', 'Project file is not valid UTF-8 text');
      }

      return { bytes, content: redactSensitiveContent(content), modifiedAt: stat.mtimeMs };
    } finally {
      await handle.close();
    }
  }
}
