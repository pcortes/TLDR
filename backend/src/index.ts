import 'dotenv/config';

import { createApp } from './app';
import { resolveOpenAIApiKey } from './api-key';
import { createOpenAISummarizer } from './openai-summarizer';

const port = Number(process.env.PORT || 8787);
const model = process.env.TLDR_OPENAI_MODEL?.trim() || 'gpt-5-mini';
const keyResolution = resolveOpenAIApiKey({
  env: process.env,
  startDir: process.cwd()
});
const apiKey = keyResolution.apiKey;

if (!apiKey) {
  throw new Error('OPENAI_API_KEY is not configured');
}

if (keyResolution.source === 'env_file' && keyResolution.path) {
  console.log(`Loaded OPENAI_API_KEY from ${keyResolution.path}`);
}

const summarizer = createOpenAISummarizer({
  fetchFn: fetch,
  apiKey,
  model
});

const app = createApp(summarizer);

app.listen(port, () => {
  console.log(`basic_news_v2 backend listening on http://localhost:${port} (model=${model})`);
});
