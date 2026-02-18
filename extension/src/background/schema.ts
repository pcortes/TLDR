import type { TLDRResponse } from '../shared/types';

const ARTICLE_TYPES = ['news', 'opinion', 'analysis', 'investigation', 'press_release', 'other'] as const;

export const TLDR_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    tldr: { type: 'string', maxLength: 500 },
    article_type: { type: 'string', enum: ARTICLE_TYPES },
    main_arguments: { type: 'array', items: { type: 'string' }, maxItems: 4 },
    key_assumptions: { type: 'array', items: { type: 'string' }, maxItems: 3 },
    conclusions: { type: 'array', items: { type: 'string' }, maxItems: 3 },
    notable_evidence: { type: 'array', items: { type: 'string' }, maxItems: 3 },
    unrepresented_perspectives: { type: 'array', items: { type: 'string' }, maxItems: 3 },
    framing_signals: {
      type: 'object',
      additionalProperties: false,
      properties: {
        confidence: { type: 'number', minimum: 0, maximum: 1 },
        flags: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              quote: { type: 'string' },
              description: { type: 'string' }
            },
            required: ['quote', 'description']
          },
          maxItems: 4
        }
      },
      required: ['confidence', 'flags']
    }
  },
  required: [
    'tldr',
    'article_type',
    'main_arguments',
    'key_assumptions',
    'conclusions',
    'notable_evidence',
    'unrepresented_perspectives',
    'framing_signals'
  ]
} as const;

function assertObject(value: unknown, path: string): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${path} must be an object`);
  }
}

function assertAllowedKeys(obj: Record<string, unknown>, allowed: readonly string[], path: string): void {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(obj)) {
    if (!allowedSet.has(key)) {
      throw new Error(`Unexpected field at ${path}: ${key}`);
    }
  }
}

function assertString(value: unknown, path: string): asserts value is string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${path} must be a non-empty string`);
  }
}

function assertStringArray(value: unknown, path: string, maxItems: number): asserts value is string[] {
  if (!Array.isArray(value)) {
    throw new Error(`${path} must be an array`);
  }

  if (value.length > maxItems) {
    throw new Error(`${path} exceeds max items (${maxItems})`);
  }

  for (let index = 0; index < value.length; index += 1) {
    assertString(value[index], `${path}[${index}]`);
  }
}

function assertFramingFlags(value: unknown): asserts value is Array<{ quote: string; description: string }> {
  if (!Array.isArray(value)) {
    throw new Error('framing_signals.flags must be an array');
  }

  if (value.length > 4) {
    throw new Error('framing_signals.flags exceeds max items (4)');
  }

  value.forEach((entry, index) => {
    assertObject(entry, `framing_signals.flags[${index}]`);
    assertAllowedKeys(entry, ['quote', 'description'], `framing_signals.flags[${index}]`);
    assertString(entry.quote, `framing_signals.flags[${index}].quote`);
    assertString(entry.description, `framing_signals.flags[${index}].description`);
  });
}

export function validateTLDRResponse(value: unknown): TLDRResponse {
  assertObject(value, 'response');

  const requiredKeys = TLDR_SCHEMA.required;
  assertAllowedKeys(value, requiredKeys, 'response');

  for (const key of requiredKeys) {
    if (!(key in value)) {
      throw new Error(`Missing required field: ${key}`);
    }
  }

  assertString(value.tldr, 'tldr');
  if (value.tldr.length > 500) {
    throw new Error('tldr exceeds max length (500)');
  }

  if (typeof value.article_type !== 'string' || !ARTICLE_TYPES.includes(value.article_type as (typeof ARTICLE_TYPES)[number])) {
    throw new Error('article_type must be one of the allowed values');
  }

  assertStringArray(value.main_arguments, 'main_arguments', 4);
  assertStringArray(value.key_assumptions, 'key_assumptions', 3);
  assertStringArray(value.conclusions, 'conclusions', 3);
  assertStringArray(value.notable_evidence, 'notable_evidence', 3);
  assertStringArray(value.unrepresented_perspectives, 'unrepresented_perspectives', 3);

  assertObject(value.framing_signals, 'framing_signals');
  assertAllowedKeys(value.framing_signals, ['confidence', 'flags'], 'framing_signals');

  const confidence = value.framing_signals.confidence;
  if (typeof confidence !== 'number' || Number.isNaN(confidence) || confidence < 0 || confidence > 1) {
    throw new Error('framing_signals.confidence must be a number between 0 and 1');
  }

  assertFramingFlags(value.framing_signals.flags);

  return value as unknown as TLDRResponse;
}
