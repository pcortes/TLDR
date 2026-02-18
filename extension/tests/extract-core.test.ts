import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';

import { extractArticleFromDocument, smartTruncate } from '../src/content/extract-core';

describe('smartTruncate', () => {
  it('returns original text when under limit', () => {
    expect(smartTruncate('short text', 100)).toBe('short text');
  });

  it('keeps head and tail when text exceeds limit', () => {
    const text = `HEAD-${'a'.repeat(120)}-TAIL`;
    const truncated = smartTruncate(text, 100);

    expect(truncated).toContain('[...middle section omitted for length...]');
    expect(truncated.startsWith('HEAD-')).toBe(true);
    expect(truncated.endsWith('TAIL')).toBe(true);
    expect(truncated.length).toBeLessThan(text.length);
  });
});

describe('extractArticleFromDocument', () => {
  it('extracts from preferred article selectors and removes boilerplate', () => {
    const html = `
      <html>
        <head>
          <title>Fallback Title</title>
          <meta property="og:title" content="OG Headline" />
        </head>
        <body>
          <article>
            <nav>Nav noise</nav>
            <p>${'Primary paragraph '.repeat(20)}</p>
            <aside>Sidebar noise</aside>
            <p>${'Second paragraph '.repeat(15)}</p>
            <script>alert('noise')</script>
          </article>
        </body>
      </html>
    `;

    const dom = new JSDOM(html, { url: 'https://news.example.com/story/123' });
    const result = extractArticleFromDocument(dom.window.document, dom.window.location.href);

    expect(result).not.toBeNull();
    expect(result?.title).toBe('OG Headline');
    expect(result?.url).toBe('https://news.example.com/story/123');
    expect(result?.content).toContain('Primary paragraph');
    expect(result?.content).toContain('Second paragraph');
    expect(result?.content).not.toContain('Nav noise');
    expect(result?.content).not.toContain('Sidebar noise');
  });

  it('falls back to substantive paragraphs when no preferred selector exists', () => {
    const html = `
      <html>
        <head><title>Paragraph fallback title</title></head>
        <body>
          <div id="layout">header</div>
          <p>${'First substantial paragraph text '.repeat(6)}</p>
          <p>${'Second substantial paragraph text '.repeat(6)}</p>
          <p>tiny</p>
        </body>
      </html>
    `;

    const dom = new JSDOM(html, { url: 'https://example.com/post' });
    const result = extractArticleFromDocument(dom.window.document, dom.window.location.href);

    expect(result).not.toBeNull();
    expect(result?.title).toBe('Paragraph fallback title');
    expect(result?.content).toContain('First substantial paragraph text');
    expect(result?.content).toContain('Second substantial paragraph text');
    expect(result?.content).not.toContain('tiny');
  });

  it('returns null when extracted content is too short', () => {
    const html = '<html><head><title>x</title></head><body><article><p>too short</p></article></body></html>';
    const dom = new JSDOM(html, { url: 'https://example.com/short' });

    const result = extractArticleFromDocument(dom.window.document, dom.window.location.href);

    expect(result).toBeNull();
  });
});
