import fs from 'node:fs';
import path from 'node:path';

const ENV_FILE_NAMES = ['.env.local', '.env', '.env.development', '.env.production'] as const;
const SKIP_DIR_NAMES = new Set([
  '.git',
  '.next',
  '.turbo',
  '.venv',
  'build',
  'coverage',
  'dist',
  'node_modules'
]);

export type ApiKeySource = 'process_env' | 'env_file' | 'none';

export interface ResolveOpenAIApiKeyResult {
  apiKey?: string;
  source: ApiKeySource;
  path?: string;
}

export interface ResolveOpenAIApiKeyOptions {
  env?: NodeJS.ProcessEnv;
  startDir?: string;
  candidateFiles?: string[];
  maxSearchDepth?: number;
}

function normalizeKeyValue(rawValue: string): string | undefined {
  let value = rawValue.trim();
  if (!value) {
    return undefined;
  }

  const hasSingleQuotes = value.startsWith("'") && value.endsWith("'");
  const hasDoubleQuotes = value.startsWith('"') && value.endsWith('"');
  if (hasSingleQuotes || hasDoubleQuotes) {
    value = value.slice(1, -1).trim();
  } else {
    const inlineCommentIndex = value.indexOf(' #');
    if (inlineCommentIndex >= 0) {
      value = value.slice(0, inlineCommentIndex).trim();
    }
  }

  return value.length > 0 ? value : undefined;
}

export function parseOpenAIApiKey(envFileContent: string): string | undefined {
  const lines = envFileContent.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }

    const match = /^(?:export\s+)?OPENAI_API_KEY\s*=\s*(.+)$/.exec(trimmed);
    if (!match) {
      continue;
    }

    const normalized = normalizeKeyValue(match[1]);
    if (normalized) {
      return normalized;
    }
  }

  return undefined;
}

function addEnvFilesForDirectory(dirPath: string, seen: Set<string>, results: string[]): void {
  for (const fileName of ENV_FILE_NAMES) {
    const candidate = path.join(dirPath, fileName);
    if (seen.has(candidate)) {
      continue;
    }
    try {
      const stats = fs.statSync(candidate);
      if (stats.isFile()) {
        seen.add(candidate);
        results.push(candidate);
      }
    } catch {
      // Ignore missing/unreadable files.
    }
  }
}

function findAncestorNamed(startDir: string, dirName: string): string | undefined {
  let current = path.resolve(startDir);
  while (true) {
    if (path.basename(current) === dirName) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return undefined;
    }
    current = parent;
  }
}

function walkEnvFiles(rootDir: string, maxDepth: number, seen: Set<string>, results: string[], depth = 0): void {
  addEnvFilesForDirectory(rootDir, seen, results);
  if (depth >= maxDepth) {
    return;
  }

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(rootDir, { withFileTypes: true });
  } catch {
    return;
  }

  const childDirs = entries
    .filter((entry) => entry.isDirectory() && !SKIP_DIR_NAMES.has(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));

  for (const childDir of childDirs) {
    walkEnvFiles(path.join(rootDir, childDir), maxDepth, seen, results, depth + 1);
  }
}

export function discoverCandidateEnvFiles(startDir: string, maxDepth = 3): string[] {
  const resolvedStart = path.resolve(startDir);
  const results: string[] = [];
  const seen = new Set<string>();

  const localDirs = [
    resolvedStart,
    path.resolve(resolvedStart, '..'),
    path.resolve(resolvedStart, '..', '..')
  ];

  for (const dirPath of localDirs) {
    addEnvFilesForDirectory(dirPath, seen, results);
  }

  const catchallRoot = findAncestorNamed(resolvedStart, '_catchall');
  if (catchallRoot) {
    walkEnvFiles(catchallRoot, maxDepth, seen, results);
  }

  return results;
}

export function resolveOpenAIApiKey(options: ResolveOpenAIApiKeyOptions = {}): ResolveOpenAIApiKeyResult {
  const env = options.env ?? process.env;
  const fromEnv = env.OPENAI_API_KEY?.trim();
  if (fromEnv) {
    return {
      apiKey: fromEnv,
      source: 'process_env'
    };
  }

  const startDir = options.startDir ?? process.cwd();
  const candidateFiles = options.candidateFiles ?? discoverCandidateEnvFiles(startDir, options.maxSearchDepth ?? 3);

  for (const envFilePath of candidateFiles) {
    let content: string;
    try {
      content = fs.readFileSync(envFilePath, 'utf8');
    } catch {
      continue;
    }

    const key = parseOpenAIApiKey(content);
    if (key) {
      return {
        apiKey: key,
        source: 'env_file',
        path: envFilePath
      };
    }
  }

  return { source: 'none' };
}
