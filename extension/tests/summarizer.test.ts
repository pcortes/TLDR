import { describe, expect, it, vi } from 'vitest';

import { createSummarizer } from '../src/background/summarizer';

function makeValidSummary() {
  return {
    tldr: 'The article reports a concrete development and its implications.',
    article_type: 'news',
    main_arguments: ['Argument one'],
    key_assumptions: ['Assumption one'],
    conclusions: ['Conclusion one'],
    notable_evidence: ['Evidence one'],
    unrepresented_perspectives: ['Missing voice one'],
    framing_signals: {
      confidence: 0.65,
      flags: [{ quote: 'quoted phrase', description: 'framing note' }]
    }
  };
}

function makeBackendResponse(payload: object, status = 200): Response {
  return new Response(
    JSON.stringify({
      summary: payload
    }),
    {
      status,
      headers: {
        'Content-Type': 'application/json'
      }
    }
  );
}

function makeStreamResponse(frames: string[], status = 200): Response {
  return new Response(frames.join(''), {
    status,
    headers: {
      'Content-Type': 'text/event-stream'
    }
  });
}

describe('createSummarizer', () => {
  it('calls backend summarize endpoint without API key headers', async () => {
    const fetchFn = vi.fn().mockResolvedValue(makeBackendResponse(makeValidSummary()));

    const summarizer = createSummarizer({
      fetchFn: fetchFn as unknown as typeof fetch,
      backendUrl: 'http://localhost:8787/api/v1/summarize'
    });

    const result = await summarizer.summarize({
      title: 'Example title',
      content: 'Article content body',
      url: 'https://www.example.com/story'
    });

    expect(result.tldr).toContain('article');

    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://localhost:8787/api/v1/summarize');
    expect(init.method).toBe('POST');

    expect(init.headers).toMatchObject({
      'Content-Type': 'application/json'
    });
    expect(init.headers).not.toMatchObject({ Authorization: expect.any(String) });

    const body = JSON.parse(init.body as string);
    expect(body).toMatchObject({
      title: 'Example title',
      content: 'Article content body',
      url: 'https://www.example.com/story'
    });
  });

  it('retries on 429 with exponential backoff', async () => {
    const sleepFn = vi.fn().mockResolvedValue(undefined);
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(new Response('rate limit', { status: 429 }))
      .mockResolvedValueOnce(makeBackendResponse(makeValidSummary()));

    const summarizer = createSummarizer({
      fetchFn: fetchFn as unknown as typeof fetch,
      sleepFn
    });

    const result = await summarizer.summarize({
      title: 'x',
      content: 'y',
      url: 'https://example.com/a'
    });

    expect(result.article_type).toBe('news');
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(sleepFn).toHaveBeenCalledWith(1000);
  });

  it('retries once on malformed backend JSON', async () => {
    const sleepFn = vi.fn().mockResolvedValue(undefined);
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(
        new Response('not json', {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        })
      )
      .mockResolvedValueOnce(makeBackendResponse(makeValidSummary()));

    const summarizer = createSummarizer({
      fetchFn: fetchFn as unknown as typeof fetch,
      sleepFn
    });

    const result = await summarizer.summarize({
      title: 'x',
      content: 'y',
      url: 'https://example.com/b'
    });

    expect(result.article_type).toBe('news');
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(sleepFn).toHaveBeenCalledWith(500);
  });

  it('retries once on 5xx server errors', async () => {
    const sleepFn = vi.fn().mockResolvedValue(undefined);
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(new Response('server issue', { status: 500 }))
      .mockResolvedValueOnce(makeBackendResponse(makeValidSummary()));

    const summarizer = createSummarizer({
      fetchFn: fetchFn as unknown as typeof fetch,
      sleepFn
    });

    await summarizer.summarize({
      title: 'x',
      content: 'y',
      url: 'https://example.com/c'
    });

    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(sleepFn).toHaveBeenCalledWith(1000);
  });

  it('fails fast on non-429 4xx responses', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValue(new Response('bad request', { status: 400 }));

    const summarizer = createSummarizer({
      fetchFn: fetchFn as unknown as typeof fetch
    });

    await expect(
      summarizer.summarize({
        title: 'x',
        content: 'y',
        url: 'https://example.com/d'
      })
    ).rejects.toThrow(/Backend error 400/);

    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('throws timeout-specific error when request exceeds timeout', async () => {
    const fetchFn = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
      return new Promise((_resolve, reject) => {
        const signal = init?.signal as AbortSignal | undefined;
        signal?.addEventListener('abort', () => {
          const error = new Error('aborted');
          (error as Error & { name: string }).name = 'AbortError';
          reject(error);
        });
      });
    });

    const summarizer = createSummarizer({
      fetchFn: fetchFn as unknown as typeof fetch,
      timeoutMs: 10
    });

    await expect(
      summarizer.summarize({
        title: 'x',
        content: 'y',
        url: 'https://example.com/e'
      })
    ).rejects.toThrow(/timed out/i);
  });

  it('surfaces backend-unreachable errors with actionable guidance', async () => {
    const fetchFn = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));

    const summarizer = createSummarizer({
      fetchFn: fetchFn as unknown as typeof fetch,
      backendUrl: 'http://localhost:8787/api/v1/summarize'
    });

    await expect(
      summarizer.summarize({
        title: 'x',
        content: 'y',
        url: 'https://example.com/f'
      })
    ).rejects.toThrow(/Cannot reach backend/);
  });

  it('streams delta updates and returns final summary', async () => {
    const summary = makeValidSummary();
    const fetchFn = vi.fn().mockResolvedValue(
      makeStreamResponse([
        `event: tldr.delta\ndata: ${JSON.stringify({ accumulated: 'Draft summary...' })}\n\n`,
        `event: tldr.summary\ndata: ${JSON.stringify({ summary })}\n\n`,
        'event: done\ndata: {"ok":true}\n\n'
      ])
    );

    const onDelta = vi.fn();
    const summarizer = createSummarizer({
      fetchFn: fetchFn as unknown as typeof fetch,
      streamBackendUrl: 'http://localhost:8787/api/v1/summarize/stream'
    });

    const result = await summarizer.summarizeStream(
      {
        title: 'x',
        content: 'y',
        url: 'https://example.com/stream'
      },
      { onDelta }
    );

    expect(result.article_type).toBe('news');
    expect(onDelta).toHaveBeenCalledWith('Draft summary...');
    expect(fetchFn).toHaveBeenCalledWith(
      'http://localhost:8787/api/v1/summarize/stream',
      expect.objectContaining({
        method: 'POST'
      })
    );
  });

  it('falls back to non-stream endpoint when stream route is unavailable', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(new Response('missing', { status: 404 }))
      .mockResolvedValueOnce(makeBackendResponse(makeValidSummary()));

    const summarizer = createSummarizer({
      fetchFn: fetchFn as unknown as typeof fetch,
      streamBackendUrl: 'http://localhost:8787/api/v1/summarize/stream',
      backendUrl: 'http://localhost:8787/api/v1/summarize'
    });

    const result = await summarizer.summarizeStream({
      title: 'x',
      content: 'y',
      url: 'https://example.com/fallback'
    });

    expect(result.article_type).toBe('news');
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(fetchFn.mock.calls[0]?.[0]).toBe('http://localhost:8787/api/v1/summarize/stream');
    expect(fetchFn.mock.calls[1]?.[0]).toBe('http://localhost:8787/api/v1/summarize');
  });
});
