import { Readability } from '@mozilla/readability';
import { parseHTML } from 'linkedom';
import pLimit from 'p-limit';
import { getEnv } from '../env';
import type { VerifiedReference } from '../schemas';
import { getUserAgentHeaders, normalizeForMatch } from './academic-apis';

const BAD_PAGE_PATTERNS = [
  '404 not found',
  'page not found',
  'página no encontrada',
  'error 404',
  'access denied',
  'enable javascript',
  'just a moment...',
  'cloudflare',
  'captcha',
  'sign in to continue',
  '403 forbidden',
  '502 bad gateway',
];

const STOPWORDS = new Set([
  'para',
  'como',
  'sobre',
  'desde',
  'entre',
  'hacia',
  'mediante',
  'estudio',
  'analisis',
  'análisis',
  'tesis',
  'sistema',
  'aplicacion',
  'aplicación',
  'desarrollo',
  'evaluacion',
  'evaluación',
  'propuesta',
  'modelo',
  'diseño',
  'implementacion',
  'implementación',
  'with',
  'from',
  'that',
  'this',
  'using',
  'based',
  'study',
  'analysis',
  'system',
]);

export function getCrawl4AiBaseUrl(): string | null {
  const internalUrl = getEnv('CRAWL4AI_INTERNAL_URL')?.trim();
  const explicitUrl = getEnv('CRAWL4AI_API_URL')?.trim();
  return internalUrl || explicitUrl || null;
}

export function isValidCrawledContent(cleanText: string, ref: VerifiedReference): boolean {
  if (!cleanText || cleanText.length < 120) return false;
  const low = normalizeForMatch(cleanText);
  if (BAD_PAGE_PATTERNS.some((pat) => low.includes(normalizeForMatch(pat)))) {
    return false;
  }

  const refNormalized = normalizeForMatch(ref.reference_text || '');
  const tokens = refNormalized
    .split(' ')
    .filter((w) => w.length >= 4 && !STOPWORDS.has(w))
    .slice(0, 8);

  if (tokens.length > 0 && !tokens.some((t) => low.includes(t))) {
    return false;
  }
  return true;
}

export function extractReadableTextFromHtml(html: string, url: string): string {
  const { document } = parseHTML(html);
  try {
    Object.defineProperty(document, 'documentURI', { value: url, configurable: true });
  } catch {
    // ignorar
  }

  const reader = new Readability(document as unknown as Document);
  const article = reader.parse();
  const rawText = article?.textContent || document.body?.textContent || '';
  return rawText.replace(/\s+/g, ' ').trim().slice(0, 1000);
}

async function extractTier1Readability(
  url: string
): Promise<{ text: string | null; statusCode: number | null }> {
  try {
    const resp = await fetch(url, {
      headers: {
        ...getUserAgentHeaders(),
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(10000),
    });

    if (resp.status >= 400) {
      return { text: null, statusCode: resp.status };
    }

    const contentType = (resp.headers.get('content-type') ?? '').toLowerCase();
    if (
      contentType &&
      !contentType.includes('text/html') &&
      !contentType.includes('application/xhtml+xml') &&
      !contentType.includes('text/plain')
    ) {
      return { text: null, statusCode: resp.status };
    }

    const html = await resp.text();
    if (!html) return { text: null, statusCode: resp.status };

    if (contentType.includes('text/plain')) {
      return { text: html.replace(/\s+/g, ' ').trim().slice(0, 1000), statusCode: resp.status };
    }

    const cleanText = extractReadableTextFromHtml(html, url);
    return { text: cleanText || null, statusCode: resp.status };
  } catch {
    return { text: null, statusCode: null };
  }
}

export async function extractBatchWithCrawl4Ai(
  urls: string[]
): Promise<Map<string, { markdown: string; statusCode: number | null }>> {
  const resultMap = new Map<string, { markdown: string; statusCode: number | null }>();
  const baseUrl = getCrawl4AiBaseUrl();
  if (!baseUrl || urls.length === 0) return resultMap;

  try {
    const endpoint = new URL('/crawl', baseUrl).toString();
    const token = getEnv('CRAWL4AI_API_TOKEN')?.trim();
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    const resp = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        urls: urls.slice(0, 10),
        timeout_ms: 18000,
        delay_before_return_html: 1.5,
        max_chars: 1000,
      }),
      signal: AbortSignal.timeout(45000),
    });

    if (!resp.ok) return resultMap;

    const data = (await resp.json()) as {
      results?: Array<{
        url?: string;
        success?: boolean;
        status_code?: number | null;
        markdown?: string;
      }>;
    };

    for (const item of data.results ?? []) {
      if (!item.url) continue;
      resultMap.set(item.url, {
        markdown: item.success && item.markdown ? item.markdown.replace(/\s+/g, ' ').trim().slice(0, 1000) : '',
        statusCode: item.status_code ?? null,
      });
    }
  } catch {
    // Fallback silencioso a otros extractores si Crawl4AI no responde
  }

  return resultMap;
}

async function extractTier2Firecrawl(url: string): Promise<string | null> {
  const apiKey = getEnv('FIRECRAWL_API_KEY')?.trim();
  if (!apiKey) return null;

  try {
    const resp = await fetch('https://api.firecrawl.dev/v1/scrape', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        url,
        formats: ['markdown'],
        onlyMainContent: true,
      }),
      signal: AbortSignal.timeout(15000),
    });
    if (!resp.ok) return null;
    const data = (await resp.json()) as { success?: boolean; data?: { markdown?: string } };
    const md = data?.data?.markdown ?? '';
    return md ? md.replace(/\s+/g, ' ').trim().slice(0, 1000) : null;
  } catch {
    return null;
  }
}

async function extractTier2JinaReader(url: string): Promise<string | null> {
  if (getEnv('ENABLE_JINA_READER')?.trim().toLowerCase() === 'false') {
    return null;
  }

  const apiKey = getEnv('JINA_API_KEY')?.trim();
  const headers: Record<string, string> = {
    Accept: 'text/plain',
    ...getUserAgentHeaders(),
  };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }

  try {
    const resp = await fetch(`https://r.jina.ai/${url}`, {
      headers,
      signal: AbortSignal.timeout(14000),
    });
    if (!resp.ok) return null;
    const text = await resp.text();
    return text ? text.replace(/\s+/g, ' ').trim().slice(0, 1000) : null;
  } catch {
    return null;
  }
}

export function getExtractorStatus(): {
  tier1: string;
  tier2_provider: 'crawl4ai' | 'firecrawl' | 'jina' | 'none';
  crawl4ai_configured: boolean;
} {
  const hasCrawl4Ai = Boolean(getCrawl4AiBaseUrl());
  if (hasCrawl4Ai) {
    return { tier1: 'readability', tier2_provider: 'crawl4ai', crawl4ai_configured: true };
  }
  if (getEnv('FIRECRAWL_API_KEY')?.trim()) {
    return { tier1: 'readability', tier2_provider: 'firecrawl', crawl4ai_configured: false };
  }
  if (getEnv('ENABLE_JINA_READER')?.trim().toLowerCase() !== 'false') {
    return { tier1: 'readability', tier2_provider: 'jina', crawl4ai_configured: false };
  }
  return { tier1: 'readability', tier2_provider: 'none', crawl4ai_configured: false };
}

function applyExtractedEvidence(
  ref: VerifiedReference,
  cleanText: string,
  sourceLabel: string,
  noteText: string
): void {
  ref.abstract_or_excerpt = cleanText;
  if (ref.status === 'NO_ENCONTRADA') {
    ref.status = 'VERIFICADA';
    ref.verification_source = sourceLabel;
    ref.alignment_notes = noteText;
  }
}

export async function crawlUrlsForEvidence(refs: VerifiedReference[]): Promise<void> {
  const targets = refs
    .filter((r) => Boolean(r.url || r.matched_url) && !r.abstract_or_excerpt)
    .slice(0, 10);

  if (targets.length === 0) return;

  const limit = pLimit(4);
  const hasCrawl4Ai = Boolean(getCrawl4AiBaseUrl());
  const preferCrawl4AiFirst =
    hasCrawl4Ai && getEnv('CRAWL4AI_PREFER_FIRST')?.trim().toLowerCase() === 'true';

  const statusCodes = new Map<VerifiedReference, number | null>();
  let remaining = targets;

  // Modo opcional: Crawl4AI primero sobre todo el lote
  if (preferCrawl4AiFirst) {
    const batchUrls = Array.from(
      new Set(remaining.map((r) => r.url || r.matched_url).filter(Boolean))
    );
    const crawlMap = await extractBatchWithCrawl4Ai(batchUrls);
    const unresolved: VerifiedReference[] = [];

    for (const ref of remaining) {
      const targetUrl = ref.url || ref.matched_url;
      const hit = targetUrl ? crawlMap.get(targetUrl) : undefined;
      if (hit?.statusCode !== undefined) statusCodes.set(ref, hit.statusCode);
      if (hit?.markdown && isValidCrawledContent(hit.markdown, ref)) {
        applyExtractedEvidence(
          ref,
          hit.markdown,
          'Crawl4AI (Playwright)',
          'Enlace accesible y contenido coincidente extraído vía Crawl4AI + Playwright.'
        );
      } else {
        unresolved.push(ref);
      }
    }
    remaining = unresolved;
    if (remaining.length === 0) return;
  }

  // Nivel 1: fetch + Readability en paralelo para HTML estático rápido
  const afterTier1: VerifiedReference[] = [];
  await Promise.all(
    remaining.map((ref) =>
      limit(async () => {
        const targetUrl = ref.url || ref.matched_url;
        if (!targetUrl) return;
        const tier1 = await extractTier1Readability(targetUrl);
        if (tier1.statusCode !== null) statusCodes.set(ref, tier1.statusCode);
        if (tier1.text && isValidCrawledContent(tier1.text, ref)) {
          applyExtractedEvidence(
            ref,
            tier1.text,
            'Readability (URL directa)',
            'Enlace accesible y contenido coincidente extraído vía Readability.'
          );
        } else {
          afterTier1.push(ref);
        }
      })
    )
  );

  if (afterTier1.length === 0) return;

  // Nivel 2A: Lote único al servicio privado Crawl4AI + Playwright (Vercel Services)
  let afterCrawl4Ai = afterTier1;
  if (hasCrawl4Ai && !preferCrawl4AiFirst) {
    const batchUrls = Array.from(
      new Set(afterTier1.map((r) => r.url || r.matched_url).filter(Boolean))
    );
    const crawlMap = await extractBatchWithCrawl4Ai(batchUrls);
    const unresolved: VerifiedReference[] = [];

    for (const ref of afterTier1) {
      const targetUrl = ref.url || ref.matched_url;
      const hit = targetUrl ? crawlMap.get(targetUrl) : undefined;
      if (hit?.statusCode !== undefined && hit.statusCode !== null) {
        statusCodes.set(ref, hit.statusCode);
      }
      if (hit?.markdown && isValidCrawledContent(hit.markdown, ref)) {
        applyExtractedEvidence(
          ref,
          hit.markdown,
          'Crawl4AI (Playwright)',
          'Enlace accesible y contenido coincidente extraído vía Crawl4AI + Playwright.'
        );
      } else {
        unresolved.push(ref);
      }
    }
    afterCrawl4Ai = unresolved;
  }

  if (afterCrawl4Ai.length === 0) return;

  // Nivel 2B: Fallback externo opcional (Firecrawl / Jina Reader) si Crawl4AI no está disponible o no resolvió
  await Promise.all(
    afterCrawl4Ai.map((ref) =>
      limit(async () => {
        const targetUrl = ref.url || ref.matched_url;
        if (!targetUrl) return;

        const fallbackText =
          (await extractTier2Firecrawl(targetUrl)) ?? (await extractTier2JinaReader(targetUrl));

        if (fallbackText && isValidCrawledContent(fallbackText, ref)) {
          applyExtractedEvidence(
            ref,
            fallbackText,
            getEnv('FIRECRAWL_API_KEY')?.trim()
              ? 'Firecrawl (URL directa)'
              : 'Jina Reader (URL directa)',
            'Enlace accesible y contenido coincidente extraído vía lector web alternativo.'
          );
          return;
        }

        if (ref.status === 'NO_ENCONTRADA') {
          const code = statusCodes.get(ref) ?? null;
          if (code !== null && code >= 400) {
            ref.alignment_notes = `URL inaccesible (HTTP ${code}).`;
          } else {
            ref.alignment_notes =
              'URL respondió pero sin contenido válido o coincidente (posible 404/muro de acceso/JS protegido).';
          }
        }
      })
    )
  );
}
