import type { TLDRResponse } from '../shared/types';

type SidebarMessage =
  | { type: 'TLDR_SIDEBAR_SHOW_LOADING'; articleTitle?: string }
  | {
      type: 'TLDR_SIDEBAR_STREAM_PARTIAL';
      partial: {
        tldr?: string;
        articleType?: string;
        framingConfidence?: number;
        mainArguments?: string[];
        assumptions?: string[];
        conclusions?: string[];
        notableEvidence?: string[];
        unrepresentedPerspectives?: string[];
      };
    }
  | { type: 'TLDR_SIDEBAR_SHOW_SUMMARY'; summary: TLDRResponse }
  | { type: 'TLDR_SIDEBAR_SHOW_ERROR'; error: string }
  | { type: 'TLDR_SIDEBAR_CLOSE' };

declare global {
  interface Window {
    __TLDR_SIDEBAR__?: SidebarUI;
    __TLDR_SIDEBAR_LISTENER__?: boolean;
  }
}

const HOST_ID = 'tldr-sidebar-host';

function normalizeItems(items: string[]): string[] {
  const normalized: string[] = [];
  for (const item of items) {
    const lines = item
      .split(/\n+/)
      .map((line) => line.trim().replace(/^[*•-]\s+/, ''))
      .filter((line) => line.length > 0);

    if (lines.length === 0) {
      continue;
    }

    normalized.push(...lines);
  }

  return normalized;
}

function formatConfidence(value: number): string {
  if (Number.isNaN(value)) {
    return '0.00';
  }
  return value.toFixed(2);
}

class SidebarUI {
  private host: HTMLDivElement;
  private shadowRootNode: ShadowRoot;
  private status: HTMLDivElement;
  private content: HTMLDivElement;
  private copyButton: HTMLButtonElement;
  private closeButton: HTMLButtonElement;
  private lastSummary: TLDRResponse | null = null;

  constructor(private readonly doc: Document) {
    const existingHost = doc.getElementById(HOST_ID) as HTMLDivElement | null;
    if (existingHost?.shadowRoot) {
      this.host = existingHost;
      this.shadowRootNode = existingHost.shadowRoot;
      this.status = this.shadowRootNode.querySelector('[data-slot="status"]') as HTMLDivElement;
      this.content = this.shadowRootNode.querySelector('[data-slot="content"]') as HTMLDivElement;
      this.copyButton = this.shadowRootNode.querySelector('[data-action="copy"]') as HTMLButtonElement;
      this.closeButton = this.shadowRootNode.querySelector('[data-action="close"]') as HTMLButtonElement;
      return;
    }

    this.host = doc.createElement('div');
    this.host.id = HOST_ID;
    this.host.style.all = 'initial';
    this.host.style.position = 'fixed';
    this.host.style.top = '0';
    this.host.style.right = '0';
    this.host.style.bottom = '0';
    this.host.style.width = 'clamp(320px, 36vw, 480px)';
    this.host.style.zIndex = '2147483647';

    this.shadowRootNode = this.host.attachShadow({ mode: 'open' });
    this.shadowRootNode.innerHTML = `
      <style>
        :host {
          all: initial;
        }

        * {
          box-sizing: border-box;
        }

        .panel {
          height: 100%;
          background: linear-gradient(180deg, #fffdf7 0%, #f6f4ee 100%);
          color: #1c1c18;
          border-left: 1px solid #d8d3c4;
          box-shadow: -10px 0 30px rgba(18, 20, 16, 0.14);
          display: grid;
          grid-template-rows: auto auto 1fr;
          font-family: Charter, "Iowan Old Style", "Palatino Linotype", "Book Antiqua", Palatino, Georgia, serif;
        }

        .header {
          display: flex;
          justify-content: space-between;
          gap: 12px;
          align-items: start;
          padding: 14px 16px 12px;
          border-bottom: 1px solid #e6e1d4;
          background: rgba(255, 252, 242, 0.9);
          backdrop-filter: blur(6px);
        }

        .kicker {
          margin: 0;
          color: #6a6558;
          font-size: 11px;
          letter-spacing: 0.08em;
          text-transform: uppercase;
          font-family: "Avenir Next", "Segoe UI", sans-serif;
        }

        .title {
          margin: 4px 0 0;
          font-size: 18px;
          line-height: 1.2;
          font-weight: 700;
        }

        .actions {
          display: flex;
          gap: 8px;
          align-items: center;
        }

        button {
          border: 1px solid #d3ccbb;
          background: #fff;
          color: #2f2d27;
          border-radius: 999px;
          padding: 6px 10px;
          cursor: pointer;
          font-family: "Avenir Next", "Segoe UI", sans-serif;
          font-size: 12px;
          font-weight: 600;
        }

        button:hover {
          background: #f4f1e6;
        }

        .status {
          margin: 12px 16px 0;
          border: 1px solid #e6decb;
          background: #fffaf0;
          border-radius: 12px;
          padding: 12px;
          display: grid;
          gap: 10px;
          font-family: "Avenir Next", "Segoe UI", sans-serif;
        }

        .status[hidden] {
          display: none !important;
        }

        .status.error {
          border-color: #e6b6b6;
          background: #fff3f3;
          color: #7a1e1e;
        }

        .spinner {
          width: 22px;
          height: 22px;
          border: 3px solid #e5ddca;
          border-top-color: #6f7f54;
          border-radius: 50%;
          animation: spin 0.9s linear infinite;
        }

        @keyframes spin {
          from { transform: rotate(0deg); }
          to { transform: rotate(360deg); }
        }

        .status-title {
          margin: 0;
          font-size: 14px;
          font-weight: 600;
        }

        .status-note {
          margin: 0;
          color: #6a6558;
          font-size: 12px;
          line-height: 1.5;
        }

        .content {
          overflow-y: auto;
          padding: 14px 16px 22px;
          display: grid;
          gap: 14px;
        }

        .card {
          border: 1px solid #ddd5c3;
          background: #fff;
          border-radius: 12px;
          padding: 12px;
          display: grid;
          gap: 10px;
        }

        .card h3 {
          margin: 0;
          font-size: 12px;
          letter-spacing: 0.08em;
          text-transform: uppercase;
          color: #7a7363;
          font-family: "Avenir Next", "Segoe UI", sans-serif;
        }

        .card p {
          margin: 0;
          line-height: 1.55;
          font-size: 15px;
        }

        .meta {
          display: flex;
          flex-wrap: wrap;
          gap: 8px;
          font-family: "Avenir Next", "Segoe UI", sans-serif;
          font-size: 12px;
          color: #524d41;
        }

        .chip {
          border: 1px solid #ddd5c3;
          background: #faf7ee;
          border-radius: 999px;
          padding: 4px 8px;
        }

        .section {
          border: 1px solid #e4ddce;
          background: #fffef8;
          border-radius: 12px;
          padding: 10px 12px 12px;
          opacity: 0;
          transform: translateY(8px);
          transition: opacity 220ms ease, transform 220ms ease;
        }

        .section.visible {
          opacity: 1;
          transform: translateY(0);
        }

        .section h4 {
          margin: 0 0 8px;
          font-size: 12px;
          letter-spacing: 0.08em;
          text-transform: uppercase;
          color: #6f695d;
          font-family: "Avenir Next", "Segoe UI", sans-serif;
        }

        .section ul {
          margin: 0;
          padding-left: 18px;
          display: grid;
          gap: 8px;
        }

        .section li {
          font-size: 14px;
          line-height: 1.5;
          white-space: normal;
          overflow-wrap: anywhere;
        }

        @media (max-width: 900px) {
          :host {
            width: min(100vw, 430px);
          }
        }
      </style>
      <aside class="panel" aria-label="TLDR article summary sidebar">
        <header class="header">
          <div>
            <p class="kicker">TLDR</p>
            <h2 class="title">Article Breakdown</h2>
          </div>
          <div class="actions">
            <button type="button" data-action="copy" hidden>Copy</button>
            <button type="button" data-action="close">Close</button>
          </div>
        </header>
        <div class="status" data-slot="status"></div>
        <div class="content" data-slot="content" hidden></div>
      </aside>
    `;

    this.status = this.shadowRootNode.querySelector('[data-slot="status"]') as HTMLDivElement;
    this.content = this.shadowRootNode.querySelector('[data-slot="content"]') as HTMLDivElement;
    this.copyButton = this.shadowRootNode.querySelector('[data-action="copy"]') as HTMLButtonElement;
    this.closeButton = this.shadowRootNode.querySelector('[data-action="close"]') as HTMLButtonElement;

    this.copyButton.addEventListener('click', () => {
      void this.copySummary();
    });

    this.closeButton.addEventListener('click', () => {
      this.close();
    });

    this.doc.body.appendChild(this.host);
  }

  private setStatusMarkup(title: string, note: string, isError = false): void {
    this.status.hidden = false;
    this.status.classList.toggle('error', isError);
    this.status.innerHTML = isError
      ? `
        <p class="status-title">${title}</p>
        <p class="status-note">${note}</p>
      `
      : `
        <div class="spinner" aria-hidden="true"></div>
        <p class="status-title">${title}</p>
        <p class="status-note">${note}</p>
      `;
  }

  private setOpenLayout(open: boolean): void {
    const root = this.doc.documentElement;

    if (open) {
      if (!root.dataset.tldrPrevMarginRight) {
        root.dataset.tldrPrevMarginRight = root.style.marginRight || '';
      }
      root.style.marginRight = `${Math.ceil(this.host.getBoundingClientRect().width)}px`;
      return;
    }

    const previousMargin = root.dataset.tldrPrevMarginRight;
    if (previousMargin !== undefined) {
      root.style.marginRight = previousMargin;
      delete root.dataset.tldrPrevMarginRight;
    }
  }

  private clearContent(): void {
    this.content.innerHTML = '';
    this.content.hidden = true;
  }

  private ensureStreamingLayout(): void {
    const existing = this.content.querySelector('[data-stream-root="true"]');
    if (existing) {
      return;
    }

    this.content.hidden = false;
    this.content.innerHTML = `
      <section class="card" data-stream-root="true">
        <h3>TLDR</h3>
        <p data-slot="stream-tldr"></p>
        <div class="meta">
          <span class="chip" data-slot="stream-article-type" hidden></span>
          <span class="chip" data-slot="stream-framing-confidence" hidden></span>
        </div>
      </section>
      <section class="section visible" data-section="main_arguments" hidden>
        <h4>Main Arguments</h4>
        <ul data-stream-list="main_arguments"></ul>
      </section>
      <section class="section visible" data-section="assumptions" hidden>
        <h4>Assumptions</h4>
        <ul data-stream-list="assumptions"></ul>
      </section>
      <section class="section visible" data-section="conclusions" hidden>
        <h4>Conclusions</h4>
        <ul data-stream-list="conclusions"></ul>
      </section>
      <section class="section visible" data-section="notable_evidence" hidden>
        <h4>Notable Evidence</h4>
        <ul data-stream-list="notable_evidence"></ul>
      </section>
      <section class="section visible" data-section="unrepresented_perspectives" hidden>
        <h4>Unrepresented Perspectives</h4>
        <ul data-stream-list="unrepresented_perspectives"></ul>
      </section>
    `;
  }

  private setStreamList(sectionKey: string, items: string[]): void {
    const normalized = normalizeItems(items);
    const section = this.content.querySelector<HTMLElement>(`[data-section="${sectionKey}"]`);
    const list = this.content.querySelector<HTMLElement>(`[data-stream-list="${sectionKey}"]`);
    if (!section || !list) {
      return;
    }

    if (normalized.length === 0) {
      section.hidden = true;
      list.innerHTML = '';
      return;
    }

    section.hidden = false;
    list.innerHTML = '';
    for (const item of normalized) {
      const li = this.doc.createElement('li');
      li.textContent = item;
      list.appendChild(li);
    }
  }

  private createSection(title: string, sectionKey: string, items: string[]): HTMLElement {
    const section = this.doc.createElement('section');
    section.className = 'section';
    section.dataset.section = sectionKey;

    const heading = this.doc.createElement('h4');
    heading.textContent = title;
    section.appendChild(heading);

    const list = this.doc.createElement('ul');
    for (const item of items) {
      const li = this.doc.createElement('li');
      li.textContent = item;
      list.appendChild(li);
    }
    section.appendChild(list);
    return section;
  }

  showLoading(articleTitle?: string): void {
    this.setOpenLayout(true);
    this.lastSummary = null;
    this.copyButton.hidden = true;
    this.copyButton.textContent = 'Copy';
    this.clearContent();
    const titleText = articleTitle ? `Analyzing: ${articleTitle}` : 'Analyzing article';
    this.setStatusMarkup(titleText, 'Building TLDR now. Long pages can take around 8-12 seconds.');
  }

  showStreamingPartial(partial: {
    tldr?: string;
    articleType?: string;
    framingConfidence?: number;
    mainArguments?: string[];
    assumptions?: string[];
    conclusions?: string[];
    notableEvidence?: string[];
    unrepresentedPerspectives?: string[];
  }): void {
    this.setOpenLayout(true);
    this.ensureStreamingLayout();
    this.status.hidden = true;

    const tldrEl = this.content.querySelector<HTMLElement>('[data-slot="stream-tldr"]');
    const articleTypeEl = this.content.querySelector<HTMLElement>('[data-slot="stream-article-type"]');
    const confidenceEl = this.content.querySelector<HTMLElement>('[data-slot="stream-framing-confidence"]');

    if (partial.tldr && tldrEl) {
      tldrEl.textContent = partial.tldr;
    }

    if (partial.articleType && articleTypeEl) {
      articleTypeEl.hidden = false;
      articleTypeEl.textContent = `Type: ${partial.articleType}`;
    }

    if (typeof partial.framingConfidence === 'number' && confidenceEl) {
      confidenceEl.hidden = false;
      confidenceEl.textContent = `Framing confidence: ${formatConfidence(partial.framingConfidence)}`;
    }

    this.setStreamList('main_arguments', partial.mainArguments ?? []);
    this.setStreamList('assumptions', partial.assumptions ?? []);
    this.setStreamList('conclusions', partial.conclusions ?? []);
    this.setStreamList('notable_evidence', partial.notableEvidence ?? []);
    this.setStreamList('unrepresented_perspectives', partial.unrepresentedPerspectives ?? []);
  }

  showError(message: string): void {
    this.setOpenLayout(true);
    this.lastSummary = null;
    this.copyButton.hidden = true;
    this.copyButton.textContent = 'Copy';
    this.clearContent();
    this.setStatusMarkup("Couldn't summarize this page", message, true);
  }

  showSummary(summary: TLDRResponse): void {
    this.setOpenLayout(true);
    this.lastSummary = summary;
    this.copyButton.hidden = false;
    this.copyButton.textContent = 'Copy';

    this.status.hidden = true;
    this.status.classList.remove('error');
    this.status.innerHTML = '';

    this.content.hidden = false;
    this.content.innerHTML = '';

    const hero = this.doc.createElement('section');
    hero.className = 'card';
    hero.innerHTML = `
      <h3>TLDR</h3>
      <p data-slot="tldr"></p>
      <div class="meta">
        <span class="chip">Type: ${summary.article_type}</span>
        <span class="chip">Framing confidence: ${formatConfidence(summary.framing_signals.confidence)}</span>
      </div>
    `;
    const tldrEl = hero.querySelector('[data-slot="tldr"]') as HTMLParagraphElement;
    tldrEl.textContent = summary.tldr;
    this.content.appendChild(hero);

    const mainArguments = normalizeItems(summary.main_arguments);
    const assumptions = normalizeItems(summary.key_assumptions);
    const conclusions = normalizeItems(summary.conclusions);
    const notableEvidence = normalizeItems(summary.notable_evidence);
    const missingPerspectives = normalizeItems(summary.unrepresented_perspectives);
    const framingSignals = normalizeItems(
      summary.framing_signals.flags.map((flag) => `"${flag.quote}" - ${flag.description}`)
    );

    const sections: Array<{ title: string; key: string; items: string[] }> = [
      { title: 'Main Arguments', key: 'main_arguments', items: mainArguments },
      { title: 'Assumptions', key: 'assumptions', items: assumptions },
      { title: 'Conclusions', key: 'conclusions', items: conclusions },
      { title: 'Notable Evidence', key: 'notable_evidence', items: notableEvidence },
      { title: 'Unrepresented Perspectives', key: 'unrepresented_perspectives', items: missingPerspectives },
      { title: 'Framing Signals', key: 'framing_signals', items: framingSignals }
    ];

    const nonEmptySections = sections.filter((section) => section.items.length > 0);
    nonEmptySections.forEach((section, index) => {
      const sectionNode = this.createSection(section.title, section.key, section.items);
      this.content.appendChild(sectionNode);
      window.setTimeout(() => {
        sectionNode.classList.add('visible');
      }, 70 * (index + 1));
    });
  }

  close(): void {
    this.setOpenLayout(false);
    this.host.remove();
  }

  isConnected(): boolean {
    return this.host.isConnected;
  }

  private async copySummary(): Promise<void> {
    if (!this.lastSummary) {
      return;
    }

    const text = [
      'TLDR',
      this.lastSummary.tldr,
      '',
      `Type: ${this.lastSummary.article_type}`,
      `Framing confidence: ${formatConfidence(this.lastSummary.framing_signals.confidence)}`,
      '',
      'Main Arguments',
      ...normalizeItems(this.lastSummary.main_arguments),
      '',
      'Assumptions',
      ...normalizeItems(this.lastSummary.key_assumptions),
      '',
      'Conclusions',
      ...normalizeItems(this.lastSummary.conclusions),
      '',
      'Notable Evidence',
      ...normalizeItems(this.lastSummary.notable_evidence),
      '',
      'Unrepresented Perspectives',
      ...normalizeItems(this.lastSummary.unrepresented_perspectives),
      '',
      'Framing Signals',
      ...normalizeItems(this.lastSummary.framing_signals.flags.map((flag) => `"${flag.quote}" - ${flag.description}`))
    ].join('\n');

    try {
      await navigator.clipboard.writeText(text);
      this.copyButton.textContent = 'Copied';
      window.setTimeout(() => {
        this.copyButton.textContent = 'Copy';
      }, 1000);
    } catch {
      this.copyButton.textContent = 'Copy failed';
      window.setTimeout(() => {
        this.copyButton.textContent = 'Copy';
      }, 1000);
    }
  }
}

function ensureSidebar(doc: Document): SidebarUI {
  if (!window.__TLDR_SIDEBAR__ || !window.__TLDR_SIDEBAR__.isConnected()) {
    window.__TLDR_SIDEBAR__ = new SidebarUI(doc);
  }
  return window.__TLDR_SIDEBAR__;
}

function handleSidebarMessage(message: unknown, doc: Document): void {
  if (!message || typeof message !== 'object' || !('type' in message)) {
    return;
  }

  const msg = message as SidebarMessage;
  const sidebar = ensureSidebar(doc);

  if (msg.type === 'TLDR_SIDEBAR_SHOW_LOADING') {
    sidebar.showLoading(msg.articleTitle);
    return;
  }

  if (msg.type === 'TLDR_SIDEBAR_SHOW_SUMMARY') {
    sidebar.showSummary(msg.summary);
    return;
  }

  if (msg.type === 'TLDR_SIDEBAR_STREAM_PARTIAL') {
    sidebar.showStreamingPartial(msg.partial);
    return;
  }

  if (msg.type === 'TLDR_SIDEBAR_SHOW_ERROR') {
    sidebar.showError(msg.error);
    return;
  }

  if (msg.type === 'TLDR_SIDEBAR_CLOSE') {
    sidebar.close();
    delete window.__TLDR_SIDEBAR__;
  }
}

if (typeof window !== 'undefined' && typeof chrome !== 'undefined') {
  if (!window.__TLDR_SIDEBAR_LISTENER__) {
    chrome.runtime.onMessage.addListener((message) => {
      handleSidebarMessage(message, document);
      return false;
    });
    window.__TLDR_SIDEBAR_LISTENER__ = true;
  }
}

export { SidebarUI, formatConfidence, handleSidebarMessage, normalizeItems };
