import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { parseOpenAIApiKey, resolveOpenAIApiKey } from '../src/api-key';

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  tempDirs.length = 0;
});

describe('parseOpenAIApiKey', () => {
  it('reads plain OPENAI_API_KEY assignments', () => {
    expect(parseOpenAIApiKey('OPENAI_API_KEY=sk-test-plain')).toBe('sk-test-plain');
  });

  it('supports quoted values and export syntax', () => {
    expect(parseOpenAIApiKey("export OPENAI_API_KEY='sk-test-quoted'")).toBe('sk-test-quoted');
    expect(parseOpenAIApiKey('OPENAI_API_KEY="sk-test-double"')).toBe('sk-test-double');
  });

  it('returns undefined when key is missing', () => {
    expect(parseOpenAIApiKey('FOO=bar')).toBeUndefined();
  });
});

describe('resolveOpenAIApiKey', () => {
  it('prioritizes process env key', () => {
    const result = resolveOpenAIApiKey({
      env: { OPENAI_API_KEY: 'sk-from-env' },
      candidateFiles: []
    });

    expect(result).toEqual({
      apiKey: 'sk-from-env',
      source: 'process_env'
    });
  });

  it('loads key from candidate .env files when process env is unset', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'basic-news-api-key-'));
    tempDirs.push(tempDir);
    const envPath = path.join(tempDir, '.env.local');
    fs.writeFileSync(envPath, "OPENAI_API_KEY='sk-from-file'\n");

    const result = resolveOpenAIApiKey({
      env: {},
      candidateFiles: [envPath]
    });

    expect(result).toEqual({
      apiKey: 'sk-from-file',
      source: 'env_file',
      path: envPath
    });
  });

  it('returns source none when no key is found', () => {
    const result = resolveOpenAIApiKey({
      env: {},
      candidateFiles: []
    });

    expect(result).toEqual({
      source: 'none'
    });
  });
});
