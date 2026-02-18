import { describe, expect, it, vi } from 'vitest';

import { createHealthHandler, createStreamSummarizeHandler, createSummarizeHandler, validateInput } from '../src/app';

const validInput = {
  title: 'A title',
  content: 'This is a long enough article body content to pass minimum validation length checks. '.repeat(3),
  url: 'https://example.com/story'
};

function createMockResponse() {
  const response = {
    statusCode: 200,
    payload: undefined as unknown,
    headers: {} as Record<string, string>,
    chunks: [] as string[],
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    setHeader(key: string, value: string) {
      this.headers[key] = value;
      return this;
    },
    flushHeaders() {
      return this;
    },
    write(chunk: string) {
      this.chunks.push(chunk);
      return true;
    },
    end() {
      return this;
    },
    json(body: unknown) {
      this.payload = body;
      return this;
    }
  };

  return response;
}

describe('validateInput', () => {
  it('accepts valid input', () => {
    expect(validateInput(validInput)).toEqual(validInput);
  });

  it('rejects short content', () => {
    expect(() => validateInput({ ...validInput, content: 'short' })).toThrow(/at least 100/);
  });

  it('rejects non-http url', () => {
    expect(() => validateInput({ ...validInput, url: 'ftp://example.com' })).toThrow(/absolute http/);
  });
});

describe('summarize handler', () => {
  it('returns summary when summarizer succeeds', async () => {
    const summarize = vi.fn().mockResolvedValue({
      tldr: 'summary',
      article_type: 'news',
      main_arguments: ['a'],
      key_assumptions: ['b'],
      conclusions: ['c'],
      notable_evidence: ['d'],
      unrepresented_perspectives: ['e'],
      framing_signals: { confidence: 0.5, flags: [{ quote: 'q', description: 'd' }] }
    });

    const handler = createSummarizeHandler({ summarize });
    const req = { body: validInput };
    const res = createMockResponse();

    await handler(req as never, res as never);

    expect(res.statusCode).toBe(200);
    expect((res.payload as Record<string, unknown>).summary).toBeDefined();
    expect(summarize).toHaveBeenCalledTimes(1);
  });

  it('returns 400 for invalid payload', async () => {
    const handler = createSummarizeHandler({ summarize: vi.fn() });
    const req = { body: { title: 'x', content: 'short', url: 'bad' } };
    const res = createMockResponse();

    await handler(req as never, res as never);

    expect(res.statusCode).toBe(400);
    expect((res.payload as Record<string, unknown>).error).toMatch(/at least 100/);
  });

  it('returns 500 for missing backend key configuration errors', async () => {
    const summarize = vi.fn().mockRejectedValue(new Error('OPENAI_API_KEY is not configured'));
    const handler = createSummarizeHandler({ summarize });
    const req = { body: validInput };
    const res = createMockResponse();

    await handler(req as never, res as never);

    expect(res.statusCode).toBe(500);
    expect((res.payload as Record<string, unknown>).error).toMatch(/not configured/);
  });

  it('returns 502 for upstream summarize failures', async () => {
    const summarize = vi.fn().mockRejectedValue(new Error('OpenAI error 429: rate limited'));
    const handler = createSummarizeHandler({ summarize });
    const req = { body: validInput };
    const res = createMockResponse();

    await handler(req as never, res as never);

    expect(res.statusCode).toBe(502);
    expect((res.payload as Record<string, unknown>).error).toMatch(/rate limited/);
  });
});

describe('stream summarize handler', () => {
  it('streams delta and summary events', async () => {
    const summarizeStream = vi
      .fn()
      .mockImplementation(async (_input: unknown, onDelta?: (delta: string, accumulated: string) => void) => {
      onDelta?.('partial', '{"tldr":"partial"}');
      return {
        tldr: 'summary',
        article_type: 'news',
        main_arguments: ['a'],
        key_assumptions: ['b'],
        conclusions: ['c'],
        notable_evidence: ['d'],
        unrepresented_perspectives: ['e'],
        framing_signals: { confidence: 0.5, flags: [{ quote: 'q', description: 'd' }] }
      };
      });

    const handler = createStreamSummarizeHandler({ summarize: vi.fn(), summarizeStream });
    const req = { body: validInput };
    const res = createMockResponse();

    await handler(req as never, res as never);

    const streamOutput = res.chunks.join('');
    expect(streamOutput).toContain('event: tldr.delta');
    expect(streamOutput).toContain('event: tldr.summary');
    expect(streamOutput).toContain('event: done');
  });
});


describe('health handler', () => {
  it('returns ok status', () => {
    const handler = createHealthHandler();
    const res = createMockResponse();

    handler({} as never, res as never);

    expect(res.statusCode).toBe(200);
    expect(res.payload).toEqual({ ok: true });
  });
});
