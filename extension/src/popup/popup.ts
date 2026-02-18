import type { ExtractedArticle } from '../shared/types';

type ViewId = 'loading-view' | 'error-view' | 'ready-view';

type SidebarLaunchResult = {
  success: boolean;
  queued?: boolean;
  error?: string;
};

interface PopupChrome {
  tabs: Pick<typeof chrome.tabs, 'query' | 'sendMessage'>;
  scripting: Pick<typeof chrome.scripting, 'executeScript'>;
  runtime: Pick<typeof chrome.runtime, 'sendMessage'>;
}

function hideAllViews(root: Document): void {
  const views = root.querySelectorAll<HTMLElement>('.view');
  views.forEach((view) => {
    view.hidden = true;
  });
}

function showView(root: Document, id: ViewId): void {
  hideAllViews(root);
  const view = root.getElementById(id);
  if (view) {
    view.hidden = false;
  }
}

function setLoading(root: Document, message: string): void {
  showView(root, 'loading-view');
  const loadingMessage = root.getElementById('loading-message');
  if (loadingMessage) {
    loadingMessage.textContent = message;
  }
}

function setReady(root: Document): void {
  showView(root, 'ready-view');
}

function setError(root: Document, title: string, message: string): void {
  showView(root, 'error-view');
  const titleEl = root.getElementById('error-title');
  const messageEl = root.getElementById('error-message');
  const retryButton = root.getElementById('error-action') as HTMLButtonElement | null;

  if (titleEl) {
    titleEl.textContent = title;
  }

  if (messageEl) {
    messageEl.textContent = message;
  }

  if (retryButton) {
    retryButton.hidden = false;
  }
}

async function getActiveTabId(api: PopupChrome): Promise<number | null> {
  const [tab] = await api.tabs.query({ active: true, currentWindow: true });
  return typeof tab?.id === 'number' ? tab.id : null;
}

async function extractArticle(api: PopupChrome, tabId: number): Promise<ExtractedArticle | null> {
  await api.scripting.executeScript({
    target: { tabId },
    files: ['extract.js']
  });

  const results = await api.scripting.executeScript({
    target: { tabId },
    func: () => {
      const fn = (window as Window & { __TLDR_EXTRACT_ARTICLE__?: () => unknown }).__TLDR_EXTRACT_ARTICLE__;
      return typeof fn === 'function' ? fn() : null;
    }
  });

  return (results[0]?.result ?? null) as ExtractedArticle | null;
}

async function safeSendSidebarMessage(api: PopupChrome, tabId: number, payload: Record<string, unknown>): Promise<void> {
  try {
    await api.tabs.sendMessage(tabId, payload);
  } catch {
    // Ignore if tab changed before message delivery.
  }
}

async function runSummaryFlow(root: Document, api: PopupChrome): Promise<void> {
  setLoading(root, 'Launching sidebar on this page...');

  const tabId = await getActiveTabId(api);
  if (!tabId) {
    setError(root, 'No active tab', 'Open an article tab and try again.');
    return;
  }

  await api.scripting.executeScript({
    target: { tabId },
    files: ['sidebar.js']
  });

  await safeSendSidebarMessage(api, tabId, { type: 'TLDR_SIDEBAR_SHOW_LOADING' });

  setLoading(root, 'Extracting article text...');
  const article = await extractArticle(api, tabId);
  if (!article) {
    const message = 'Could not find enough article text on this page. Try a full article page.';
    await safeSendSidebarMessage(api, tabId, {
      type: 'TLDR_SIDEBAR_SHOW_ERROR',
      error: message
    });
    setError(root, 'No article detected', message);
    return;
  }

  await safeSendSidebarMessage(api, tabId, {
    type: 'TLDR_SIDEBAR_SHOW_LOADING',
    articleTitle: article.title
  });

  setLoading(root, 'Sending article to backend...');
  const launchResult = (await api.runtime.sendMessage({
    type: 'SUMMARIZE_FOR_TAB',
    tabId,
    title: article.title,
    content: article.content,
    url: article.url
  })) as SidebarLaunchResult;

  if (!launchResult.success) {
    const message = launchResult.error ?? 'Failed to start summary request.';
    await safeSendSidebarMessage(api, tabId, {
      type: 'TLDR_SIDEBAR_SHOW_ERROR',
      error: message
    });
    setError(root, "Couldn't summarize", message);
    return;
  }

  setReady(root);
}

export async function initializePopup(root: Document, api: PopupChrome): Promise<void> {
  const startSummaryFlow = async (): Promise<void> => {
    try {
      await runSummaryFlow(root, api);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unexpected popup error';
      setError(root, "Couldn't summarize", message);
    }
  };

  const retryButton = root.getElementById('error-action') as HTMLButtonElement | null;
  if (retryButton) {
    retryButton.addEventListener('click', () => {
      void startSummaryFlow();
    });
  }

  const runAgainButton = root.getElementById('run-again') as HTMLButtonElement | null;
  if (runAgainButton) {
    runAgainButton.addEventListener('click', () => {
      void startSummaryFlow();
    });
  }

  await startSummaryFlow();
}

if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', () => {
    void initializePopup(document, {
      tabs: chrome.tabs,
      scripting: chrome.scripting,
      runtime: chrome.runtime
    });
  });
}
