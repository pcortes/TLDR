import { SYSTEM_PROMPT, buildUserPrompt } from './prompts';
import { TLDR_SCHEMA, validateTLDRResponse } from './schema';
import type { SummarizeInput, TLDRResponse } from './types';

const OPENAI_API_URL = 'https://api.openai.com/v1/responses';
const DEFAULT_TIMEOUT_MS = 120000;
const RATE_LIMIT_MAX_RETRIES = 2;
const SERVER_MAX_RETRIES = 1;
const SCHEMA_MAX_RETRIES = 1;

interface RetryState {
  rateLimitRetries: number;
  serverRetries: number;
  schemaRetries: number;
}

interface SSEFrame {
  event?: string;
  data: string;
}

export interface OpenAISummarizerDeps {
  fetchFn: typeof fetch;
  apiKey: string;
  model?: string;
  sleepFn?: (ms: number) => Promise<void>;
  timeoutMs?: number;
}

export type StreamDeltaHandler = (delta: string, accumulatedText: string) => void;

export interface Summarizer {
  summarize(input: SummarizeInput): Promise<TLDRResponse>;
  summarizeStream?(input: SummarizeInput, onDelta?: StreamDeltaHandler): Promise<TLDRResponse>;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isAbortError(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && 'name' in error && (error as { name?: string }).name === 'AbortError');
}

function buildPayload(userPrompt: string, model: string, stream = false): object {
  return {
    model,
    instructions: SYSTEM_PROMPT,
    input: [{ role: 'user', content: [{ type: 'input_text', text: userPrompt }] }],
    reasoning: {
      effort: 'low'
    },
    text: {
      format: {
        type: 'json_schema',
        name: 'tldr_response',
        strict: true,
        schema: TLDR_SCHEMA
      },
      verbosity: 'low'
    },
    max_output_tokens: 1400,
    stream
  };
}

function parseJsonText(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    const firstBrace = text.indexOf('{');
    const lastBrace = text.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      return JSON.parse(text.slice(firstBrace, lastBrace + 1));
    }
    throw new Error('Unable to parse JSON text');
  }
}

async function parseOutput(data: unknown): Promise<unknown> {
  if (!data || typeof data !== 'object') {
    throw new Error('Invalid API payload');
  }

  const record = data as Record<string, unknown>;
  if (record.status && record.status !== 'completed') {
    throw new Error(`Response status: ${String(record.status)}`);
  }

  let outputText = typeof record.output_text === 'string' ? record.output_text : '';

  if (!outputText && Array.isArray(record.output)) {
    for (const item of record.output) {
      if (!item || typeof item !== 'object') {
        continue;
      }
      const content = (item as Record<string, unknown>).content;
      if (!Array.isArray(content)) {
        continue;
      }
      const textParts = content
        .filter((entry) => entry && typeof entry === 'object' && (entry as Record<string, unknown>).type === 'output_text')
        .map((entry) => String((entry as Record<string, unknown>).text ?? ''))
        .filter((text) => text.length > 0);

      if (textParts.length > 0) {
        outputText = textParts.join('\n');
        break;
      }
    }
  }

  if (!outputText) {
    throw new Error('Missing model output text');
  }

  return parseJsonText(outputText);
}

function readStringField(value: unknown, key: string): string | undefined {
  if (!value || typeof value !== 'object') {
    return undefined;
  }
  const fieldValue = (value as Record<string, unknown>)[key];
  return typeof fieldValue === 'string' ? fieldValue : undefined;
}

function getStreamEventType(frame: SSEFrame, payload: unknown): string {
  const fromPayload = readStringField(payload, 'type');
  if (fromPayload) {
    return fromPayload;
  }
  return frame.event ?? '';
}

function extractStreamError(payload: unknown): string {
  if (!payload || typeof payload !== 'object') {
    return 'OpenAI stream failed';
  }

  const record = payload as Record<string, unknown>;
  const message =
    readStringField(record.error, 'message') ??
    readStringField(record.response, 'error') ??
    readStringField(record, 'message');

  return message ?? 'OpenAI stream failed';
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

function finalizeFrames(input: string): SSEFrame[] {
  if (!input.trim()) {
    return [];
  }
  const { frames } = splitSSEFrames(`${input}\n\n`);
  return frames;
}

export function createOpenAISummarizer(deps: OpenAISummarizerDeps): Summarizer {
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const model = deps.model ?? 'gpt-5-mini';
  const sleepFn = deps.sleepFn ?? sleep;

  async function fetchWithRetry(userPrompt: string, retryState: RetryState): Promise<TLDRResponse> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await deps.fetchFn(OPENAI_API_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${deps.apiKey}`
        },
        signal: controller.signal,
        body: JSON.stringify(buildPayload(userPrompt, model))
      });

      if (response.status === 429) {
        if (retryState.rateLimitRetries < RATE_LIMIT_MAX_RETRIES) {
          const backoffMs = Math.pow(2, retryState.rateLimitRetries) * 1000;
          retryState.rateLimitRetries += 1;
          await sleepFn(backoffMs);
          return fetchWithRetry(userPrompt, retryState);
        }

        throw new Error('Rate limited. Please try again in a moment.');
      }

      if (response.status >= 500 && response.status < 600 && retryState.serverRetries < SERVER_MAX_RETRIES) {
        retryState.serverRetries += 1;
        await sleepFn(1000);
        return fetchWithRetry(userPrompt, retryState);
      }

      if (!response.ok) {
        const text = await response.text();
        throw new Error(`OpenAI error ${response.status}: ${text}`);
      }

      let parsed: unknown;
      try {
        const data = await response.json();
        parsed = await parseOutput(data);
      } catch {
        if (retryState.schemaRetries < SCHEMA_MAX_RETRIES) {
          retryState.schemaRetries += 1;
          await sleepFn(500);
          return fetchWithRetry(userPrompt, retryState);
        }

        throw new Error('Malformed JSON in model response');
      }

      try {
        return validateTLDRResponse(parsed);
      } catch (error) {
        if (retryState.schemaRetries < SCHEMA_MAX_RETRIES) {
          retryState.schemaRetries += 1;
          await sleepFn(500);
          return fetchWithRetry(userPrompt, retryState);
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

      throw error;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  async function fetchStreamWithRetry(
    userPrompt: string,
    retryState: RetryState,
    onDelta?: StreamDeltaHandler
  ): Promise<TLDRResponse> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await deps.fetchFn(OPENAI_API_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${deps.apiKey}`
        },
        signal: controller.signal,
        body: JSON.stringify(buildPayload(userPrompt, model, true))
      });

      if (response.status === 429) {
        if (retryState.rateLimitRetries < RATE_LIMIT_MAX_RETRIES) {
          const backoffMs = Math.pow(2, retryState.rateLimitRetries) * 1000;
          retryState.rateLimitRetries += 1;
          await sleepFn(backoffMs);
          return fetchStreamWithRetry(userPrompt, retryState, onDelta);
        }
        throw new Error('Rate limited. Please try again in a moment.');
      }

      if (response.status >= 500 && response.status < 600 && retryState.serverRetries < SERVER_MAX_RETRIES) {
        retryState.serverRetries += 1;
        await sleepFn(1000);
        return fetchStreamWithRetry(userPrompt, retryState, onDelta);
      }

      if (!response.ok) {
        const text = await response.text();
        throw new Error(`OpenAI error ${response.status}: ${text}`);
      }

      if (!response.body) {
        throw new Error('Missing streaming response body');
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let accumulatedText = '';
      let completedPayload: unknown;

      while (true) {
        const { value, done } = await reader.read();
        if (done) {
          break;
        }

        buffer += decoder.decode(value, { stream: true });
        const { frames, remainder } = splitSSEFrames(buffer);
        buffer = remainder;

        for (const frame of frames) {
          const frameData = frame.data.trim();
          if (!frameData || frameData === '[DONE]') {
            continue;
          }

          let payload: unknown;
          try {
            payload = JSON.parse(frameData);
          } catch {
            continue;
          }

          const eventType = getStreamEventType(frame, payload);
          if (eventType === 'response.output_text.delta') {
            const delta = readStringField(payload, 'delta');
            if (delta) {
              accumulatedText += delta;
              onDelta?.(delta, accumulatedText);
            }
            continue;
          }

          if (eventType === 'response.output_text.done') {
            const fullText = readStringField(payload, 'text');
            if (fullText) {
              accumulatedText = fullText;
              onDelta?.('', accumulatedText);
            }
            continue;
          }

          if (eventType === 'response.completed') {
            if (payload && typeof payload === 'object' && 'response' in (payload as Record<string, unknown>)) {
              completedPayload = (payload as Record<string, unknown>).response;
            } else {
              completedPayload = payload;
            }
            continue;
          }

          if (eventType === 'response.failed' || eventType === 'error') {
            throw new Error(extractStreamError(payload));
          }
        }
      }

      for (const frame of finalizeFrames(buffer)) {
        const frameData = frame.data.trim();
        if (!frameData || frameData === '[DONE]') {
          continue;
        }
        try {
          const payload = JSON.parse(frameData);
          const eventType = getStreamEventType(frame, payload);
          if (eventType === 'response.completed') {
            completedPayload =
              payload && typeof payload === 'object' && 'response' in (payload as Record<string, unknown>)
                ? (payload as Record<string, unknown>).response
                : payload;
          }
        } catch {
          // Ignore trailing malformed tail and rely on accumulated text parse.
        }
      }

      let parsed: unknown;
      try {
        if (completedPayload) {
          parsed = await parseOutput(completedPayload);
        } else if (accumulatedText.trim().length > 0) {
          parsed = parseJsonText(accumulatedText);
        } else {
          throw new Error('Missing model output text');
        }
      } catch {
        if (retryState.schemaRetries < SCHEMA_MAX_RETRIES) {
          retryState.schemaRetries += 1;
          await sleepFn(500);
          return fetchStreamWithRetry(userPrompt, retryState, onDelta);
        }

        throw new Error('Malformed JSON in streamed model response');
      }

      try {
        return validateTLDRResponse(parsed);
      } catch (error) {
        if (retryState.schemaRetries < SCHEMA_MAX_RETRIES) {
          retryState.schemaRetries += 1;
          await sleepFn(500);
          return fetchStreamWithRetry(userPrompt, retryState, onDelta);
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
      throw error;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  return {
    summarize: async (input: SummarizeInput): Promise<TLDRResponse> => {
      const userPrompt = buildUserPrompt(input.title, input.content, input.url);
      return fetchWithRetry(userPrompt, {
        rateLimitRetries: 0,
        serverRetries: 0,
        schemaRetries: 0
      });
    },
    summarizeStream: async (input: SummarizeInput, onDelta?: StreamDeltaHandler): Promise<TLDRResponse> => {
      const userPrompt = buildUserPrompt(input.title, input.content, input.url);
      return fetchStreamWithRetry(
        userPrompt,
        {
          rateLimitRetries: 0,
          serverRetries: 0,
          schemaRetries: 0
        },
        onDelta
      );
    }
  };
}
