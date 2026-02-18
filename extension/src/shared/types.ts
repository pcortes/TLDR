export type ArticleType =
  | 'news'
  | 'opinion'
  | 'analysis'
  | 'investigation'
  | 'press_release'
  | 'other';

export interface FramingFlag {
  quote: string;
  description: string;
}

export interface TLDRResponse {
  tldr: string;
  article_type: ArticleType;
  main_arguments: string[];
  key_assumptions: string[];
  conclusions: string[];
  notable_evidence: string[];
  unrepresented_perspectives: string[];
  framing_signals: {
    confidence: number;
    flags: FramingFlag[];
  };
}

export interface ExtractedArticle {
  title: string;
  content: string;
  url: string;
}
