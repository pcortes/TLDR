import { JSDOM } from 'jsdom';
import { describe, expect, it, vi } from 'vitest';

import { extractArticleFromDocument } from '../src/content/extract-core';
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

describe('popup->sidebar launch flow', () => {
  it('extracts article and launches async summarize request for active tab', async () => {
    mountPopupDom();

    const articleDom = new JSDOM(
      `
        <html>
          <head>
            <meta property="og:title" content="City Announces New Policy Plan" />
            <title>Fallback title</title>
          </head>
          <body>
            <article>
              <p>${'The city announced a new policy framework today according to officials. '.repeat(18)}</p>
              <p>${'Leaders say implementation will begin next quarter with staged milestones. '.repeat(14)}</p>
            </article>
          </body>
        </html>
      `,
      { url: 'https://news.example.com/story/55' }
    );

    const extracted = extractArticleFromDocument(articleDom.window.document, articleDom.window.location.href);
    expect(extracted).not.toBeNull();

    const runtimeSendMessage = vi.fn().mockImplementation(async (message: { type: string; title: string; content: string; url: string; tabId: number }) => {
      expect(message.type).toBe('SUMMARIZE_FOR_TAB');
      expect((message as Record<string, unknown>).apiKey).toBeUndefined();
      expect(message.title).toBe('City Announces New Policy Plan');
      expect(message.tabId).toBe(77);
      return { success: true, queued: true };
    });

    const executeScript = vi
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ result: extracted }]);

    const tabsSendMessage = vi.fn().mockResolvedValue(undefined);

    const api = {
      tabs: {
        query: vi.fn().mockResolvedValue([{ id: 77 }]),
        sendMessage: tabsSendMessage
      },
      scripting: {
        executeScript
      },
      runtime: {
        sendMessage: runtimeSendMessage
      }
    };

    await initializePopup(document, api as never);

    expect((document.getElementById('ready-view') as HTMLElement).hidden).toBe(false);
    expect(runtimeSendMessage).toHaveBeenCalledTimes(1);
    expect(executeScript).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        files: ['sidebar.js']
      })
    );
    expect(tabsSendMessage).toHaveBeenCalledWith(
      77,
      expect.objectContaining({
        type: 'TLDR_SIDEBAR_SHOW_LOADING'
      })
    );
  });
});
