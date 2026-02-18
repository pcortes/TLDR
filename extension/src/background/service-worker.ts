import { createSummarizer, type SummarizeInput } from './summarizer';

const BACKEND_SUMMARIZE_URL = 'http://localhost:8787/api/v1/summarize';
const BACKEND_SUMMARIZE_STREAM_URL = 'http://localhost:8787/api/v1/summarize/stream';

const summarizer = createSummarizer({
  fetchFn: fetch.bind(globalThis),
  backendUrl: BACKEND_SUMMARIZE_URL,
  streamBackendUrl: BACKEND_SUMMARIZE_STREAM_URL
});

interface ExtractedArticle {
  title: string;
  content: string;
  url: string;
}

interface SummarizeMessage {
  type: 'SUMMARIZE';
  title: string;
  content: string;
  url: string;
}

interface SummarizeForTabMessage {
  type: 'SUMMARIZE_FOR_TAB';
  tabId: number;
  title: string;
  content: string;
  url: string;
}

interface StartSidebarMessage {
  type: 'START_SUMMARY_ACTIVE_TAB';
}

type RuntimeMessage = SummarizeMessage | SummarizeForTabMessage | StartSidebarMessage;

interface StreamPartialUpdate {
  tldr?: string;
  articleType?: string;
  framingConfidence?: number;
  mainArguments?: string[];
  assumptions?: string[];
  conclusions?: string[];
  notableEvidence?: string[];
  unrepresentedPerspectives?: string[];
}

function isSummarizeForTabMessage(message: unknown): message is SummarizeForTabMessage {
  if (!message || typeof message !== 'object') {
    return false;
  }

  const record = message as Record<string, unknown>;
  return (
    record.type === 'SUMMARIZE_FOR_TAB' &&
    typeof record.tabId === 'number' &&
    typeof record.title === 'string' &&
    typeof record.content === 'string' &&
    typeof record.url === 'string'
  );
}

function isSummarizeMessage(message: unknown): message is SummarizeMessage {
  if (!message || typeof message !== 'object') {
    return false;
  }

  const record = message as Record<string, unknown>;
  return (
    record.type === 'SUMMARIZE' &&
    typeof record.title === 'string' &&
    typeof record.content === 'string' &&
    typeof record.url === 'string'
  );
}

function isStartSidebarMessage(message: unknown): message is StartSidebarMessage {
  if (!message || typeof message !== 'object') {
    return false;
  }
  const record = message as Record<string, unknown>;
  return record.type === 'START_SUMMARY_ACTIVE_TAB';
}

async function sendSidebarMessage(tabId: number, payload: Record<string, unknown>): Promise<void> {
  try {
    await chrome.tabs.sendMessage(tabId, payload);
  } catch {
    // Tab may have navigated or sidebar content script may no longer be available.
  }
}

async function injectSidebar(tabId: number): Promise<void> {
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ['sidebar.js']
  });
}

async function extractArticle(tabId: number): Promise<ExtractedArticle | null> {
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ['extract.js']
  });

  const results = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => {
      const fn = (window as Window & { __TLDR_EXTRACT_ARTICLE__?: () => unknown }).__TLDR_EXTRACT_ARTICLE__;
      return typeof fn === 'function' ? fn() : null;
    }
  });

  return (results[0]?.result ?? null) as ExtractedArticle | null;
}

function decodeEscapedChar(ch: string): string {
  if (ch === 'n') {
    return '\n';
  }
  if (ch === 'r') {
    return '\r';
  }
  if (ch === 't') {
    return '\t';
  }
  return ch;
}

function extractStringField(accumulatedText: string, key: string): string {
  const keyIndex = accumulatedText.indexOf(`"${key}"`);
  if (keyIndex < 0) {
    return '';
  }

  const colonIndex = accumulatedText.indexOf(':', keyIndex);
  if (colonIndex < 0) {
    return '';
  }

  const openingQuoteIndex = accumulatedText.indexOf('"', colonIndex);
  if (openingQuoteIndex < 0) {
    return '';
  }

  let preview = '';
  let escaped = false;

  for (let i = openingQuoteIndex + 1; i < accumulatedText.length; i += 1) {
    const ch = accumulatedText[i];
    if (escaped) {
      preview += decodeEscapedChar(ch);
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      break;
    }
    preview += ch;
  }

  return preview.trim();
}

function extractNumericField(accumulatedText: string, key: string): number | undefined {
  const keyIndex = accumulatedText.indexOf(`"${key}"`);
  if (keyIndex < 0) {
    return undefined;
  }

  const colonIndex = accumulatedText.indexOf(':', keyIndex);
  if (colonIndex < 0) {
    return undefined;
  }

  let i = colonIndex + 1;
  while (i < accumulatedText.length && /\s/.test(accumulatedText[i])) {
    i += 1;
  }

  let token = '';
  while (i < accumulatedText.length && /[0-9.+-]/.test(accumulatedText[i])) {
    token += accumulatedText[i];
    i += 1;
  }

  if (!token) {
    return undefined;
  }

  const parsed = Number(token);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function extractStringArrayField(accumulatedText: string, key: string, maxItems = 6): string[] {
  const keyIndex = accumulatedText.indexOf(`"${key}"`);
  if (keyIndex < 0) {
    return [];
  }

  const colonIndex = accumulatedText.indexOf(':', keyIndex);
  if (colonIndex < 0) {
    return [];
  }

  const arrayStart = accumulatedText.indexOf('[', colonIndex);
  if (arrayStart < 0) {
    return [];
  }

  const items: string[] = [];
  let inString = false;
  let escaped = false;
  let current = '';

  for (let i = arrayStart + 1; i < accumulatedText.length; i += 1) {
    const ch = accumulatedText[i];
    if (!inString) {
      if (ch === '"') {
        inString = true;
        current = '';
      } else if (ch === ']') {
        break;
      }
      continue;
    }

    if (escaped) {
      current += decodeEscapedChar(ch);
      escaped = false;
      continue;
    }

    if (ch === '\\') {
      escaped = true;
      continue;
    }

    if (ch === '"') {
      const normalized = current.trim();
      if (normalized.length > 0) {
        items.push(normalized);
      }
      if (items.length >= maxItems) {
        break;
      }
      inString = false;
      current = '';
      continue;
    }

    current += ch;
  }

  return items;
}

function buildStreamPartial(accumulatedText: string): StreamPartialUpdate {
  const tldr = extractStringField(accumulatedText, 'tldr');
  const articleType = extractStringField(accumulatedText, 'article_type');
  const framingConfidence = extractNumericField(accumulatedText, 'confidence');
  const mainArguments = extractStringArrayField(accumulatedText, 'main_arguments', 4);
  const assumptions = extractStringArrayField(accumulatedText, 'key_assumptions', 3);
  const conclusions = extractStringArrayField(accumulatedText, 'conclusions', 3);
  const notableEvidence = extractStringArrayField(accumulatedText, 'notable_evidence', 3);
  const unrepresentedPerspectives = extractStringArrayField(accumulatedText, 'unrepresented_perspectives', 3);

  const partial: StreamPartialUpdate = {};
  if (tldr) {
    partial.tldr = tldr;
  }
  if (articleType) {
    partial.articleType = articleType;
  }
  if (framingConfidence !== undefined) {
    partial.framingConfidence = framingConfidence;
  }
  if (mainArguments.length > 0) {
    partial.mainArguments = mainArguments;
  }
  if (assumptions.length > 0) {
    partial.assumptions = assumptions;
  }
  if (conclusions.length > 0) {
    partial.conclusions = conclusions;
  }
  if (notableEvidence.length > 0) {
    partial.notableEvidence = notableEvidence;
  }
  if (unrepresentedPerspectives.length > 0) {
    partial.unrepresentedPerspectives = unrepresentedPerspectives;
  }

  return partial;
}

async function summarizeForTab(tabId: number, input: SummarizeInput): Promise<void> {
  let lastPartialHash = '';
  let lastSendTs = 0;

  const summary = await summarizer.summarizeStream(input, {
    onDelta: (accumulatedText) => {
      const partial = buildStreamPartial(accumulatedText);
      if (Object.keys(partial).length === 0) {
        return;
      }

      const partialHash = JSON.stringify(partial);
      const now = Date.now();
      if (partialHash === lastPartialHash && now - lastSendTs < 400) {
        return;
      }
      if (now - lastSendTs < 120) {
        return;
      }

      lastPartialHash = partialHash;
      lastSendTs = now;

      void sendSidebarMessage(tabId, {
        type: 'TLDR_SIDEBAR_STREAM_PARTIAL',
        partial
      });
    }
  });

  await sendSidebarMessage(tabId, {
    type: 'TLDR_SIDEBAR_SHOW_SUMMARY',
    summary
  });
}

async function launchSidebarSummary(tabId: number): Promise<void> {
  await injectSidebar(tabId);
  await sendSidebarMessage(tabId, {
    type: 'TLDR_SIDEBAR_SHOW_LOADING'
  });

  const article = await extractArticle(tabId);
  if (!article) {
    await sendSidebarMessage(tabId, {
      type: 'TLDR_SIDEBAR_SHOW_ERROR',
      error: 'Could not find enough article text on this page. Try a full article page.'
    });
    return;
  }

  await sendSidebarMessage(tabId, {
    type: 'TLDR_SIDEBAR_SHOW_LOADING',
    articleTitle: article.title
  });

  try {
    await summarizeForTab(tabId, {
      title: article.title,
      content: article.content,
      url: article.url
    });
  } catch (error) {
    await sendSidebarMessage(tabId, {
      type: 'TLDR_SIDEBAR_SHOW_ERROR',
      error: error instanceof Error ? error.message : 'Unexpected summarization error'
    });
  }
}

chrome.action.onClicked.addListener((tab) => {
  if (typeof tab.id !== 'number') {
    return;
  }
  void launchSidebarSummary(tab.id);
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const runtimeMessage = message as RuntimeMessage;

  if (isSummarizeMessage(runtimeMessage)) {
    summarizer
      .summarize({
        title: runtimeMessage.title,
        content: runtimeMessage.content,
        url: runtimeMessage.url
      })
      .then((summary) => sendResponse({ success: true, summary }))
      .catch((error: Error) => sendResponse({ success: false, error: error.message }));
    return true;
  }

  if (isSummarizeForTabMessage(runtimeMessage)) {
    sendResponse({ success: true, queued: true });

    void summarizeForTab(runtimeMessage.tabId, {
      title: runtimeMessage.title,
      content: runtimeMessage.content,
      url: runtimeMessage.url
    }).catch((error: Error) =>
      sendSidebarMessage(runtimeMessage.tabId, {
        type: 'TLDR_SIDEBAR_SHOW_ERROR',
        error: error.message
      })
    );

    return true;
  }

  if (isStartSidebarMessage(runtimeMessage)) {
    const tabId = sender.tab?.id;
    if (typeof tabId !== 'number') {
      sendResponse({ success: false, error: 'No active tab context available' });
      return false;
    }
    void launchSidebarSummary(tabId);
    sendResponse({ success: true, queued: true });
    return true;
  }

  return false;
});
