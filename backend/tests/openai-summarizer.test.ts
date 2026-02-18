import { describe, expect, it, vi } from 'vitest';

import { createOpenAISummarizer } from '../src/openai-summarizer';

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

function makeCompletedResponse(payload: object, status = 200): Response {
  return new Response(
    JSON.stringify({
      status: 'completed',
      output_text: JSON.stringify(payload)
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

describe('createOpenAISummarizer', () => {
  it('calls OpenAI Responses API with schema and article delimiters', async () => {
    const fetchFn = vi.fn().mockResolvedValue(makeCompletedResponse(makeValidSummary()));

    const summarizer = createOpenAISummarizer({
      fetchFn: fetchFn as unknown as typeof fetch,
      apiKey: 'sk-test'
    });

    const result = await summarizer.summarize({
      title: 'Example title',
      content: 'Article content body',
      url: 'https://www.example.com/story'
    });

    expect(result.tldr).toContain('article');

    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.openai.com/v1/responses');
    expect(init.method).toBe('POST');
    expect(init.headers).toMatchObject({
      'Content-Type': 'application/json',
      Authorization: 'Bearer sk-test'
    });

    const body = JSON.parse(init.body as string);
    expect(body.model).toBe('gpt-5-mini');
    expect(body.text.format.type).toBe('json_schema');
    expect(body.instructions).toMatch(/senior editorial analyst/i);

    const promptText = body.input[0].content[0].text;
    expect(promptText).toContain('ARTICLE_START');
    expect(promptText).toContain('ARTICLE_END');
    expect(promptText).toContain('Article content body');
  });

  it('retries on 429 with exponential backoff', async () => {
    const sleepFn = vi.fn().mockResolvedValue(undefined);
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(new Response('rate limit', { status: 429 }))
      .mockResolvedValueOnce(makeCompletedResponse(makeValidSummary()));

    const summarizer = createOpenAISummarizer({
      fetchFn: fetchFn as unknown as typeof fetch,
      apiKey: 'sk-test',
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

  it('retries once on malformed JSON output', async () => {
    const sleepFn = vi.fn().mockResolvedValue(undefined);
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            status: 'completed',
            output_text: '{not json'
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      )
      .mockResolvedValueOnce(makeCompletedResponse(makeValidSummary()));

    const summarizer = createOpenAISummarizer({
      fetchFn: fetchFn as unknown as typeof fetch,
      apiKey: 'sk-test',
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

  it('fails fast on non-429 4xx responses', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValue(new Response('bad request', { status: 400 }));

    const summarizer = createOpenAISummarizer({
      fetchFn: fetchFn as unknown as typeof fetch,
      apiKey: 'sk-test'
    });

    await expect(
      summarizer.summarize({
        title: 'x',
        content: 'y',
        url: 'https://example.com/d'
      })
    ).rejects.toThrow(/OpenAI error 400/);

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

    const summarizer = createOpenAISummarizer({
      fetchFn: fetchFn as unknown as typeof fetch,
      apiKey: 'sk-test',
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

  it('parses JSON when output is returned via output.content[].text', async () => {
    const fetchFn = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          status: 'completed',
          output: [
            {
              content: [
                {
                  type: 'output_text',
                  text: JSON.stringify(makeValidSummary())
                }
              ]
            }
          ]
        }),
        {
          status: 200,
          headers: {
            'Content-Type': 'application/json'
          }
        }
      )
    );

    const summarizer = createOpenAISummarizer({
      fetchFn: fetchFn as unknown as typeof fetch,
      apiKey: 'sk-test'
    });

    const result = await summarizer.summarize({
      title: 'x',
      content: 'y',
      url: 'https://example.com/z'
    });

    expect(result.article_type).toBe('news');
  });

  it('uses configured model override when provided', async () => {
    const fetchFn = vi.fn().mockResolvedValue(makeCompletedResponse(makeValidSummary()));

    const summarizer = createOpenAISummarizer({
      fetchFn: fetchFn as unknown as typeof fetch,
      apiKey: 'sk-test',
      model: 'gpt-5'
    });

    await summarizer.summarize({
      title: 'x',
      content: 'y',
      url: 'https://example.com/model'
    });

    const [, init] = fetchFn.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(body.model).toBe('gpt-5');
  });

  it('streams output_text events and returns final summary', async () => {
    const summary = makeValidSummary();
    const jsonText = JSON.stringify(summary);

    const fetchFn = vi.fn().mockResolvedValue(
      makeStreamResponse([
        `event: response.output_text.delta\ndata: ${JSON.stringify({
          type: 'response.output_text.delta',
          delta: '{"tldr":"Draft'
        })}\n\n`,
        `event: response.output_text.done\ndata: ${JSON.stringify({
          type: 'response.output_text.done',
          text: jsonText
        })}\n\n`,
        'data: [DONE]\n\n'
      ])
    );

    const onDelta = vi.fn();
    const summarizer = createOpenAISummarizer({
      fetchFn: fetchFn as unknown as typeof fetch,
      apiKey: 'sk-test'
    });

    const result = await summarizer.summarizeStream(
      {
        title: 'x',
        content: 'y',
        url: 'https://example.com/stream'
      },
      onDelta
    );

    expect(result.article_type).toBe('news');
    expect(onDelta).toHaveBeenCalled();

    const [, init] = fetchFn.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(body.stream).toBe(true);
  });
});
