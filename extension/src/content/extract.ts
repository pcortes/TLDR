import { extractArticleFromDocument } from './extract-core';

declare global {
  interface Window {
    __TLDR_EXTRACT_ARTICLE__?: () => unknown;
  }
}

window.__TLDR_EXTRACT_ARTICLE__ = () => extractArticleFromDocument(document, window.location.href);
