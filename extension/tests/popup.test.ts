import { beforeEach, describe, expect, it, vi } from 'vitest';

import { initializePopup } from '../src/popup/popup';

function mountPopupDom(): Document {
  document.body.innerHTML = `
    <main class="popup" id="app">
      <section id="loading-view" class="view" hidden>
        <p id="loading-message"></p>
      </section>
      <section id="error-view" class="view" hidden>
        <h2 id="error-title"></h2>
        <p id="error-message"></p>
        <button id="error-action" type="button" hidden>Retry</button>
      </section>
      <section id="ready-view" class="view" hidden>
        <button id="run-again" type="button">Run Again</button>
      </section>
    </main>
  `;

  return document;
}

function makeApiMocks(overrides?: Partial<{ extractedArticle: unknown; launchResult: unknown }>) {
  const extractedArticle =
    Object.prototype.hasOwnProperty.call(overrides ?? {}, 'extractedArticle')
      ? overrides?.extractedArticle
      : {
          title: 'Example title',
          content: 'Article body text is long enough to pass extraction.',
          url: 'https://example.com/article'
        };

  const launchResult =
    overrides?.launchResult ??
    ({
      success: true,
      queued: true
    } as const);

  const tabsQuery = vi.fn().mockResolvedValue([{ id: 42 }]);
  const tabsSendMessage = vi.fn().mockResolvedValue(undefined);
  const scriptingExecuteScript = vi
    .fn()
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([{ result: extractedArticle }]);
  const runtimeSendMessage = vi.fn().mockResolvedValue(launchResult);

  return {
    tabsQuery,
    tabsSendMessage,
    scriptingExecuteScript,
    runtimeSendMessage,
    api: {
      tabs: {
        query: tabsQuery,
        sendMessage: tabsSendMessage
      },
      scripting: {
        executeScript: scriptingExecuteScript
      },
      runtime: {
        sendMessage: runtimeSendMessage
      }
    }
  };
}

beforeEach(() => {
  mountPopupDom();
});

describe('initializePopup', () => {
  it('launches sidebar summary flow and reaches ready view', async () => {
    const mocks = makeApiMocks();

    await initializePopup(document, mocks.api as never);

    expect(mocks.scriptingExecuteScript).toHaveBeenCalledTimes(3);
    expect(mocks.scriptingExecuteScript).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        files: ['sidebar.js']
      })
    );
    expect(mocks.scriptingExecuteScript).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        files: ['extract.js']
      })
    );

    expect(mocks.runtimeSendMessage).toHaveBeenCalledWith({
      type: 'SUMMARIZE_FOR_TAB',
      tabId: 42,
      title: 'Example title',
      content: 'Article body text is long enough to pass extraction.',
      url: 'https://example.com/article'
    });

    expect((document.getElementById('ready-view') as HTMLElement).hidden).toBe(false);
  });

  it('shows no-article error when extraction returns null', async () => {
    const mocks = makeApiMocks({ extractedArticle: null });

    await initializePopup(document, mocks.api as never);

    expect((document.getElementById('error-view') as HTMLElement).hidden).toBe(false);
    expect(document.getElementById('error-title')?.textContent).toBe('No article detected');
    expect(mocks.runtimeSendMessage).not.toHaveBeenCalled();
    expect(mocks.tabsSendMessage).toHaveBeenCalledWith(
      42,
      expect.objectContaining({
        type: 'TLDR_SIDEBAR_SHOW_ERROR'
      })
    );
  });

  it('shows launch error when backend request cannot start', async () => {
    const mocks = makeApiMocks({
      launchResult: {
        success: false,
        error: 'Backend unavailable'
      }
    });

    await initializePopup(document, mocks.api as never);

    expect((document.getElementById('error-view') as HTMLElement).hidden).toBe(false);
    expect(document.getElementById('error-title')?.textContent).toBe("Couldn't summarize");
    expect(document.getElementById('error-message')?.textContent).toContain('Backend unavailable');
  });
});
