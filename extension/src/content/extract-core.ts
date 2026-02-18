import type { ExtractedArticle } from '../shared/types';

const SELECTORS = [
  '[itemprop="articleBody"]',
  'article',
  '[role="main"] article',
  'main article',
  '.article-body',
  '.article-content',
  '.post-content',
  '.entry-content',
  '.story-body',
  '.caas-body',
  'section[name="articleBody"]',
  '.StoryBodyCompanionColumn',
  '[data-qa="article-body"]',
  'main',
  '[role="main"]'
];

const OMITTED_MARKER = '[...middle section omitted for length...]';
const MAX_ARTICLE_CHARS = 14000;

export function smartTruncate(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text;
  }

  const headChars = Math.floor(maxChars * 0.6);
  const tailChars = Math.floor(maxChars * 0.2);
  const head = text.substring(0, headChars);
  const tail = text.substring(text.length - tailChars);

  return `${head}\n\n${OMITTED_MARKER}\n\n${tail}`;
}

function cleanText(element: Element): string {
  const clone = element.cloneNode(true) as Element;
  clone
    .querySelectorAll(
      'script, style, nav, header, footer, aside, .ad, .advertisement, .social-share, .comments, .related-articles'
    )
    .forEach((node) => node.remove());

  return (clone.textContent || '').replace(/\s+/g, ' ').trim();
}

function extractContent(doc: Document): string {
  for (const selector of SELECTORS) {
    const element = doc.querySelector(selector);
    if (!element) {
      continue;
    }

    const text = cleanText(element);
    if (text.length > 200) {
      return text;
    }
  }

  return Array.from(doc.querySelectorAll('p'))
    .map((paragraph) => paragraph.textContent?.trim() || '')
    .filter((text) => text.length > 40)
    .join('\n\n');
}

export function extractArticleFromDocument(doc: Document, url: string): ExtractedArticle | null {
  const title =
    doc.querySelector('meta[property="og:title"]')?.getAttribute('content') ||
    doc.querySelector('h1')?.textContent?.trim() ||
    doc.title ||
    'Untitled';

  const content = extractContent(doc);
  if (!content || content.length < 100) {
    return null;
  }

  return {
    title,
    url,
    content: smartTruncate(content, MAX_ARTICLE_CHARS)
  };
}
