import cors from 'cors';
import express, { type Request, type Response } from 'express';

import type { Summarizer } from './openai-summarizer';
import type { SummarizeInput } from './types';

export function validateInput(body: unknown): SummarizeInput {
  if (!body || typeof body !== 'object') {
    throw new Error('Request body must be an object');
  }

  const record = body as Record<string, unknown>;
  const title = record.title;
  const content = record.content;
  const url = record.url;

  if (typeof title !== 'string' || title.trim().length === 0) {
    throw new Error('title must be a non-empty string');
  }

  if (typeof content !== 'string' || content.trim().length < 100) {
    throw new Error('content must be at least 100 characters');
  }

  if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) {
    throw new Error('url must be an absolute http(s) URL');
  }

  return {
    title: title.trim(),
    content,
    url
  };
}

export function createApp(summarizer: Summarizer) {
  const app = express();
  const summarizeHandler = createSummarizeHandler(summarizer);
  const streamSummarizeHandler = createStreamSummarizeHandler(summarizer);
  const healthHandler = createHealthHandler();

  app.use(cors());
  app.use(express.json({ limit: '1mb' }));

  app.get('/e2e/article', (_req, res) => {
    res.type('html').send(`<!doctype html>
<html>
  <head>
    <title>Policy Update</title>
    <meta property="og:title" content="City Announces New Policy Plan" />
  </head>
  <body>
    <article>
      <p>${'The city announced a new policy framework today, according to officials. '.repeat(20)}</p>
      <p>${'Leaders say implementation will begin next quarter with staged milestones. '.repeat(15)}</p>
      <p>${'Supporters called it a major victory while critics asked for direct resident testimony. '.repeat(12)}</p>
    </article>
  </body>
</html>`);
  });

  app.get('/api/v1/health', healthHandler);
  app.post('/api/v1/summarize', summarizeHandler);
  app.post('/api/v1/summarize/stream', streamSummarizeHandler);

  return app;
}

export function createHealthHandler() {
  return (_req: Request, res: Response): void => {
    res.json({ ok: true });
  };
}

export function createSummarizeHandler(summarizer: Summarizer) {
  return async (req: Request, res: Response): Promise<void> => {
    let input: SummarizeInput;

    try {
      input = validateInput(req.body);
    } catch (error) {
      res.status(400).json({ error: (error as Error).message });
      return;
    }

    try {
      const summary = await summarizer.summarize(input);
      res.json({ summary });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unexpected server error';
      if (/not configured/i.test(message)) {
        res.status(500).json({ error: message });
        return;
      }

      res.status(502).json({ error: message });
    }
  };
}

function writeSSEEvent(res: Response, event: string, payload: object): void {
  res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

export function createStreamSummarizeHandler(summarizer: Summarizer) {
  return async (req: Request, res: Response): Promise<void> => {
    let input: SummarizeInput;

    try {
      input = validateInput(req.body);
    } catch (error) {
      res.status(400).json({ error: (error as Error).message });
      return;
    }

    if (typeof summarizer.summarizeStream !== 'function') {
      res.status(500).json({ error: 'Streaming summarizer is not available' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    try {
      const summary = await summarizer.summarizeStream(input, (delta, accumulated) => {
        writeSSEEvent(res, 'tldr.delta', { delta, accumulated });
      });

      writeSSEEvent(res, 'tldr.summary', { summary });
      writeSSEEvent(res, 'done', { ok: true });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unexpected server error';
      writeSSEEvent(res, 'tldr.error', { error: message });
      writeSSEEvent(res, 'done', { ok: false });
    } finally {
      res.end();
    }
  };
}
