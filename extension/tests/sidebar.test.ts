import { describe, expect, it } from 'vitest';

import { formatConfidence, handleSidebarMessage, normalizeItems } from '../src/content/sidebar';

function getSidebarRoot(doc: Document): ShadowRoot {
  const host = doc.getElementById('tldr-sidebar-host');
  if (!host?.shadowRoot) {
    throw new Error('Sidebar host is missing');
  }
  return host.shadowRoot;
}

describe('sidebar helpers', () => {
  it('normalizes multiline items into separate bullets', () => {
    expect(normalizeItems(['One\nTwo', '  - Three  ', '', 'Four'])).toEqual(['One', 'Two', 'Three', 'Four']);
  });

  it('formats framing confidence as fixed precision', () => {
    expect(formatConfidence(0.8)).toBe('0.80');
  });
});

describe('handleSidebarMessage', () => {
  it('shows loading without summary sections', () => {
    document.body.innerHTML = '';

    handleSidebarMessage({ type: 'TLDR_SIDEBAR_SHOW_LOADING', articleTitle: 'Example' }, document);

    const root = getSidebarRoot(document);
    expect(root.querySelector('[data-slot="status"]')?.hasAttribute('hidden')).toBe(false);
    expect(root.querySelectorAll('.section').length).toBe(0);
  });

  it('renders only non-empty sections in summary view', () => {
    document.body.innerHTML = '';

    handleSidebarMessage(
      {
        type: 'TLDR_SIDEBAR_SHOW_SUMMARY',
        summary: {
          tldr: 'Summary text',
          article_type: 'news',
          main_arguments: ['Argument 1'],
          key_assumptions: [],
          conclusions: ['Conclusion 1'],
          notable_evidence: [],
          unrepresented_perspectives: ['Missing perspective 1'],
          framing_signals: {
            confidence: 0.77,
            flags: [{ quote: 'quote text', description: 'framing detail' }]
          }
        }
      },
      document
    );

    const root = getSidebarRoot(document);
    const sectionKeys = Array.from(root.querySelectorAll<HTMLElement>('.section')).map((section) => section.dataset.section);
    expect(sectionKeys).toContain('main_arguments');
    expect(sectionKeys).toContain('conclusions');
    expect(sectionKeys).toContain('unrepresented_perspectives');
    expect(sectionKeys).toContain('framing_signals');
    expect(sectionKeys).not.toContain('assumptions');
    expect(sectionKeys).not.toContain('notable_evidence');
  });

  it('renders streaming partial sections and hides waiting status', () => {
    document.body.innerHTML = '';

    handleSidebarMessage(
      {
        type: 'TLDR_SIDEBAR_SHOW_LOADING',
        articleTitle: 'Example article'
      },
      document
    );

    handleSidebarMessage(
      {
        type: 'TLDR_SIDEBAR_STREAM_PARTIAL',
        partial: {
          tldr: 'Live TLDR draft',
          articleType: 'opinion',
          framingConfidence: 0.81,
          mainArguments: ['Argument A'],
          conclusions: ['Conclusion A']
        }
      },
      document
    );

    const root = getSidebarRoot(document);
    const status = root.querySelector<HTMLElement>('[data-slot="status"]');
    const tldr = root.querySelector<HTMLElement>('[data-slot="stream-tldr"]');
    const mainSection = root.querySelector<HTMLElement>('[data-section="main_arguments"]');
    const conclusionSection = root.querySelector<HTMLElement>('[data-section="conclusions"]');

    expect(status?.hidden).toBe(true);
    expect(tldr?.textContent).toBe('Live TLDR draft');
    expect(mainSection?.hidden).toBe(false);
    expect(conclusionSection?.hidden).toBe(false);
  });
});
