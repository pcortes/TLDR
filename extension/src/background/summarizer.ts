import { validateTLDRResponse } from './schema';
import type { TLDRResponse } from '../shared/types';

const DEFAULT_TIMEOUT_MS = 120000;
const DEFAULT_BACKEND_URL = 'http://localhost:8787/api/v1/summarize';
const DEFAULT_BACKEND_STREAM_URL = 'http://localhost:8787/api/v1/summarize/stream';
const RATE_LIMIT_MAX_RETRIES = 2;
const SERVER_MAX_RETRIES = 1;
const SCHEMA_MAX_RETRIES = 1;

interface SSEFrame {
  event?: string;
  data: string;
}

export interface SummarizerDeps {
  fetchFn: typeof fetch;
  backendUrl?: string;
  streamBackendUrl?: string;
  sleepFn?: (ms: number) => Promise<void>;
  timeoutMs?: number;
}

export interface SummarizeInput {
  title: string;
  content: string;
  url: string;
}

export interface StreamHandlers {
  onDelta?: (accumulatedText: string) => void;
}

interface RetryState {
  rateLimitRetries: number;
  serverRetries: number;
  schemaRetries: number;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isAbortError(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && 'name' in error && (error as { name?: string }).name === 'AbortError');
}

function isNetworkFetchError(error: unknown): boolean {
  if (!error) {
    return false;
  }

  if (error instanceof TypeError) {
    return true;
  }

  if (error instanceof Error) {
    return /failed to fetch|networkerror/i.test(error.message);
  }

  return false;
}

function splitSSEFrames(input: string): { frames: SSEFrame[]; remainder: string } {
  const normalized = input.replace(/\r\n/g, '\n');
  const parts = normalized.split('\n\n');
  const remainder = parts.pop() ?? '';
  const frames: SSEFrame[] = [];

  for (const part of parts) {
    const lines = part.split('\n');
    let event: string | undefined;
    const dataLines: string[] = [];

    for (const rawLine of lines) {
      const line = rawLine.trimEnd();
      if (!line || line.startsWith(':')) {
        continue;
      }
      if (line.startsWith('event:')) {
        event = line.slice('event:'.length).trim();
        continue;
      }
      if (line.startsWith('data:')) {
        dataLines.push(line.slice('data:'.length).trimStart());
      }
    }

    if (dataLines.length > 0) {
      frames.push({
        event,
        data: dataLines.join('\n')
      });
    }
  }

  return { frames, remainder };
}

function readStringField(value: unknown, key: string): string | undefined {
  if (!value || typeof value !== 'object') {
    return undefined;
  }
  const fieldValue = (value as Record<string, unknown>)[key];
  return typeof fieldValue === 'string' ? fieldValue : undefined;
}

function parseEventPayload(frame: SSEFrame): unknown | undefined {
  const frameData = frame.data.trim();
  if (!frameData || frameData === '[DONE]') {
    return undefined;
  }
  return JSON.parse(frameData);
}

async function parseBackendResponse(data: unknown): Promise<unknown> {
  if (!data || typeof data !== 'object') {
    throw new Error('Invalid backend payload');
  }

  const record = data as Record<string, unknown>;
  if ('summary' in record) {
    return record.summary;
  }

  return record;
}

export function createSummarizer(deps: SummarizerDeps) {
  const sleepFn = deps.sleepFn ?? defaultSleep;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const backendUrl = deps.backendUrl ?? DEFAULT_BACKEND_URL;
  const streamBackendUrl = deps.streamBackendUrl ?? DEFAULT_BACKEND_STREAM_URL;

  async function fetchWithRetry(input: SummarizeInput, retryState: RetryState): Promise<TLDRResponse> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await deps.fetchFn(backendUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        signal: controller.signal,
        body: JSON.stringify(input)
      });

      if (response.status === 429) {
        if (retryState.rateLimitRetries < RATE_LIMIT_MAX_RETRIES) {
          const backoffMs = Math.pow(2, retryState.rateLimitRetries) * 1000;
          retryState.rateLimitRetries += 1;
          await sleepFn(backoffMs);
          return fetchWithRetry(input, retryState);
        }

        throw new Error('Rate limited. Please try again in a moment.');
      }

      if (response.status >= 500 && response.status < 600 && retryState.serverRetries < SERVER_MAX_RETRIES) {
        retryState.serverRetries += 1;
        await sleepFn(1000);
        return fetchWithRetry(input, retryState);
      }

      if (!response.ok) {
        const errText = await response.text();
        throw new Error(`Backend error ${response.status}: ${errText}`);
      }

      let summary: unknown;
      try {
        const data = await response.json();
        summary = await parseBackendResponse(data);
      } catch {
        if (retryState.schemaRetries < SCHEMA_MAX_RETRIES) {
          retryState.schemaRetries += 1;
          await sleepFn(500);
          return fetchWithRetry(input, retryState);
        }

        throw new Error('Malformed JSON from backend');
      }

      try {
        return validateTLDRResponse(summary);
      } catch (error) {
        if (retryState.schemaRetries < SCHEMA_MAX_RETRIES) {
          retryState.schemaRetries += 1;
          await sleepFn(500);
          return fetchWithRetry(input, retryState);
        }

        if (error instanceof Error) {
          throw error;
        }
        throw new Error('Invalid response schema');
      }
    } catch (error) {
      if (isAbortError(error)) {
        throw new Error(`Request timed out after ${timeoutMs / 1000}s. Please try again.`);
      }

      if (isNetworkFetchError(error)) {
        throw new Error(`Cannot reach backend at ${backendUrl}. Start backend and try again.`);
      }

      throw error;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  async function summarizeStream(input: SummarizeInput, handlers?: StreamHandlers): Promise<TLDRResponse> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await deps.fetchFn(streamBackendUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        signal: controller.signal,
        body: JSON.stringify(input)
      });

      if (response.status === 404) {
        return fetchWithRetry(input, {
          rateLimitRetries: 0,
          serverRetries: 0,
          schemaRetries: 0
        });
      }

      if (!response.ok) {
        const errText = await response.text();
        throw new Error(`Backend error ${response.status}: ${errText}`);
      }

      if (!response.body) {
        throw new Error('Missing streaming response body from backend');
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let finalSummary: TLDRResponse | undefined;

      while (true) {
        const { value, done } = await reader.read();
        if (done) {
          break;
        }

        buffer += decoder.decode(value, { stream: true });
        const { frames, remainder } = splitSSEFrames(buffer);
        buffer = remainder;

        for (const frame of frames) {
          let payload: unknown;
          try {
            payload = parseEventPayload(frame);
          } catch {
            continue;
          }

          if (!payload) {
            continue;
          }

          const type = frame.event ?? readStringField(payload, 'type') ?? '';
          if (type === 'tldr.delta') {
            const accumulated = readStringField(payload, 'accumulated') ?? readStringField(payload, 'delta') ?? '';
            if (accumulated) {
              handlers?.onDelta?.(accumulated);
            }
            continue;
          }

          if (type === 'tldr.summary') {
            const summaryCandidate =
              payload && typeof payload === 'object' && 'summary' in (payload as Record<string, unknown>)
                ? (payload as Record<string, unknown>).summary
                : payload;
            finalSummary = validateTLDRResponse(summaryCandidate);
            continue;
          }

          if (type === 'tldr.error') {
            const message = readStringField(payload, 'error') ?? 'Streaming summarization failed';
            throw new Error(message);
          }
        }
      }

      if (!finalSummary) {
        throw new Error('Streaming response ended without a final summary payload');
      }

      return finalSummary;
    } catch (error) {
      if (isAbortError(error)) {
        throw new Error(`Request timed out after ${timeoutMs / 1000}s. Please try again.`);
      }
      if (isNetworkFetchError(error)) {
        throw new Error(`Cannot reach backend at ${streamBackendUrl}. Start backend and try again.`);
      }
      throw error;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  return {
    summarize: async (input: SummarizeInput): Promise<TLDRResponse> => {
      return fetchWithRetry(input, {
        rateLimitRetries: 0,
        serverRetries: 0,
        schemaRetries: 0
      });
    },
    summarizeStream
  };
}
