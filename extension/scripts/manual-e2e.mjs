import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const cwd = process.cwd();
const extensionPath = path.resolve(cwd, 'dist');
const userDataDir = path.resolve(cwd, '.tmp-e2e-profile');
const backendUrl = process.env.TLDR_BACKEND_URL ?? 'http://localhost:8787/api/v1/summarize';
const articleUrl = process.env.TLDR_E2E_ARTICLE_URL ?? 'http://localhost:8787/e2e/article';
const useRealBackend = process.env.TLDR_E2E_REAL_BACKEND === '1';

if (!fs.existsSync(extensionPath)) {
  throw new Error('Build output missing. Run `npm run build` first.');
}

if (fs.existsSync(userDataDir)) {
  fs.rmSync(userDataDir, { recursive: true, force: true });
}

const summaryPayload = {
  tldr: 'The article describes a policy shift and outlines expected short-term effects.',
  article_type: 'news',
  main_arguments: ['The policy expands funding for local programs.'],
  key_assumptions: ['The funding timeline remains on schedule.'],
  conclusions: ['The rollout begins next quarter.'],
  notable_evidence: ['A city budget memo cites a $20M allocation.'],
  unrepresented_perspectives: ['No direct quotes from affected residents are included.'],
  framing_signals: {
    confidence: 0.68,
    flags: [{ quote: 'major victory', description: 'Value-laden framing appears in the headline.' }]
  }
};

const browserContext = await chromium.launchPersistentContext(userDataDir, {
  channel: 'chromium',
  headless: false,
  args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`]
});

try {
  let serviceWorker = browserContext.serviceWorkers()[0];
  if (!serviceWorker) {
    serviceWorker = await browserContext.waitForEvent('serviceworker', { timeout: 15000 });
  }

  const extensionId = new URL(serviceWorker.url()).hostname;

  if (!useRealBackend) {
    await browserContext.route(backendUrl, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ summary: summaryPayload })
      });
    });
  }

  const articlePage = await browserContext.newPage();
  await articlePage.goto(articleUrl, { waitUntil: 'domcontentloaded' });

  const popupPage = await browserContext.newPage();
  await popupPage.goto(`chrome-extension://${extensionId}/popup.html`, { waitUntil: 'domcontentloaded' });

  // Keep the article tab active, then reload popup so tabs.query resolves to the article tab.
  await articlePage.bringToFront();
  await popupPage.reload({ waitUntil: 'domcontentloaded' });

  const popupTimeoutAt = Date.now() + 30000;
  let popupSnapshot = null;
  while (Date.now() < popupTimeoutAt) {
    popupSnapshot = await popupPage.evaluate(() => {
      const getHidden = (id) => {
        const element = document.getElementById(id);
        return element ? element.hidden : true;
      };
      const text = (id) => document.getElementById(id)?.textContent?.trim() ?? '';
      return {
        loadingHidden: getHidden('loading-view'),
        errorHidden: getHidden('error-view'),
        readyHidden: getHidden('ready-view'),
        errorTitle: text('error-title'),
        errorMessage: text('error-message')
      };
    });

    if (!popupSnapshot.readyHidden) {
      break;
    }

    if (!popupSnapshot.errorHidden) {
      throw new Error(`Popup error state: ${popupSnapshot.errorTitle} :: ${popupSnapshot.errorMessage}`);
    }

    await popupPage.waitForTimeout(250);
  }

  if (!popupSnapshot || popupSnapshot.readyHidden) {
    throw new Error(`Popup did not reach ready state. Snapshot: ${JSON.stringify(popupSnapshot)}`);
  }

  const sidebarTimeoutAt = Date.now() + 70000;
  let sidebarSnapshot = null;
  while (Date.now() < sidebarTimeoutAt) {
    sidebarSnapshot = await articlePage.evaluate(() => {
      const host = document.getElementById('tldr-sidebar-host');
      const root = host?.shadowRoot;
      if (!host || !root) {
        return { hasHost: false };
      }

      const status = root.querySelector('[data-slot="status"]');
      const statusText = status?.textContent?.trim() ?? '';
      const isError = status ? !status.hasAttribute('hidden') && status.classList.contains('error') : false;
      const tldr = root.querySelector('[data-slot="tldr"]')?.textContent?.trim() ?? '';
      const firstMainArgument =
        root.querySelector('[data-section="main_arguments"] li')?.textContent?.trim() ?? '';

      return {
        hasHost: true,
        isError,
        statusText,
        tldr,
        firstMainArgument
      };
    });

    if (!sidebarSnapshot.hasHost) {
      await articlePage.waitForTimeout(250);
      continue;
    }

    if (sidebarSnapshot.isError) {
      throw new Error(`Sidebar error state: ${sidebarSnapshot.statusText}`);
    }

    if (sidebarSnapshot.tldr) {
      break;
    }

    await articlePage.waitForTimeout(250);
  }

  if (!sidebarSnapshot || !sidebarSnapshot.tldr) {
    throw new Error(`Sidebar did not reach summary state. Snapshot: ${JSON.stringify(sidebarSnapshot)}`);
  }

  console.log('E2E_MANUAL_OK');
  console.log(`mode=${useRealBackend ? 'real_backend' : 'mock_backend'}`);
  console.log(`extension_id=${extensionId}`);
  console.log(`tldr=${sidebarSnapshot.tldr}`);
  console.log(`main_argument=${sidebarSnapshot.firstMainArgument}`);
} finally {
  await browserContext.close();
}
