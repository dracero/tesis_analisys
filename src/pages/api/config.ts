import type { APIRoute } from 'astro';
import { getEnv } from '../../lib/env';
import { DEFAULT_MODEL } from '../../lib/evaluator';
import { getHarnessMetadata } from '../../lib/harness/loader';
import { jsonOk } from '../../lib/http/body';
import { getKeyRotator } from '../../lib/key-manager';
import { getExtractorStatus } from '../../lib/verifier/content-extractor';
import { getWebSearchStatus } from '../../lib/verifier/web-search';

export const prerender = false;

export const GET: APIRoute = async () => {
  const keyStatus = getKeyRotator().getStatus();
  const model = getEnv('GEMINI_MODEL')?.trim() || DEFAULT_MODEL;

  return jsonOk({
    gemini_configured: keyStatus.total_keys > 0,
    gemini_keys_count: keyStatus.total_keys,
    gemini_key_status: keyStatus,
    model,
    harness: getHarnessMetadata(),
    web_search: getWebSearchStatus(),
    content_extractor: getExtractorStatus(),
  });
};
