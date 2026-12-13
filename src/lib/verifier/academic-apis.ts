import { getEnv } from '../env';

export function getContactEmail(): string {
  return getEnv('ACADEMIC_CONTACT_EMAIL')?.trim() || 'tutor@fi.uba.ar';
}

export function getUserAgentHeaders(): Record<string, string> {
  return {
    'User-Agent': `TesisAnalisys/2.0 (mailto:${getContactEmail()})`,
  };
}

export function stripAccents(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

export function normalizeForMatch(value: string): string {
  return stripAccents((value || '').toLowerCase())
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Similitud robusta entre títulos normalizados (sin diacríticos), combinando
 * coeficiente Dice de bigramas de caracteres y solapamiento de tokens.
 */
export function titleSimilarity(a: string, b: string): number {
  const na = normalizeForMatch(a);
  const nb = normalizeForMatch(b);
  if (!na || !nb) return 0.0;
  if (na === nb) return 1.0;

  const bigrams = (s: string): Map<string, number> => {
    const map = new Map<string, number>();
    if (s.length < 2) {
      map.set(s, 1);
      return map;
    }
    for (let i = 0; i < s.length - 1; i++) {
      const bg = s.slice(i, i + 2);
      map.set(bg, (map.get(bg) ?? 0) + 1);
    }
    return map;
  };

  const bgA = bigrams(na);
  const bgB = bigrams(nb);
  let intersection = 0;
  for (const [bg, countA] of bgA.entries()) {
    const countB = bgB.get(bg) ?? 0;
    intersection += Math.min(countA, countB);
  }
  const totalBigrams = Math.max(1, na.length - 1) + Math.max(1, nb.length - 1);
  const diceScore = (2 * intersection) / totalBigrams;

  const tokensA = new Set(na.split(' ').filter((w) => w.length >= 3));
  const tokensB = new Set(nb.split(' ').filter((w) => w.length >= 3));
  if (tokensA.size === 0 || tokensB.size === 0) return diceScore;

  let tokenHits = 0;
  for (const t of tokensA) {
    if (tokensB.has(t)) tokenHits += 1;
  }
  const tokenDice = (2 * tokenHits) / (tokensA.size + tokensB.size);

  return Math.round(((diceScore * 0.65 + tokenDice * 0.35) * 1000)) / 1000;
}

export async function httpGetJson<T = Record<string, unknown>>(
  url: string,
  options: { timeoutMs?: number; headers?: Record<string, string> } = {}
): Promise<T | null> {
  const timeoutMs = options.timeoutMs ?? 8000;
  const headers = {
    ...getUserAgentHeaders(),
    Accept: 'application/json',
    ...(options.headers ?? {}),
  };

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const resp = await fetch(url, {
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (resp.ok) {
        return (await resp.json()) as T;
      }
      if ((resp.status === 429 || resp.status === 503) && attempt === 0) {
        await new Promise((r) => setTimeout(r, 1000));
        continue;
      }
      return null;
    } catch {
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 400));
        continue;
      }
      return null;
    }
  }
  return null;
}

export function reconstructOpenAlexAbstract(
  invIndex: Record<string, number[]> | null | undefined
): string {
  if (!invIndex) return '';
  const words = new Map<number, string>();
  for (const [word, positions] of Object.entries(invIndex)) {
    for (const pos of positions) {
      words.set(pos, word);
    }
  }
  return Array.from(words.keys())
    .sort((a, b) => a - b)
    .map((pos) => words.get(pos) ?? '')
    .join(' ')
    .slice(0, 800);
}

export interface CrossrefWork {
  DOI?: string;
  URL?: string;
  title?: string[];
  author?: Array<{ family?: string; given?: string }>;
  abstract?: string;
  publisher?: string;
  type?: string;
  'container-title'?: string[];
  'is-referenced-by-count'?: number;
  'published-print'?: { 'date-parts'?: number[][] };
  'published-online'?: { 'date-parts'?: number[][] };
  issued?: { 'date-parts'?: number[][] };
  created?: { 'date-parts'?: number[][] };
  'update-to'?: Array<{ type?: string }>;
}

export async function queryCrossref(
  doi: string | null | undefined,
  title: string,
  firstAuthor: string
): Promise<CrossrefWork | null> {
  if (doi) {
    const cleanDoi = encodeURIComponent(doi.trim());
    const data = await httpGetJson<{ message?: CrossrefWork }>(
      `https://api.crossref.org/works/${cleanDoi}`
    );
    if (data?.message) return data.message;
  }

  const qParts = [title.slice(0, 120), firstAuthor].filter((p) => Boolean(p) && p !== 'Desconocido');
  if (qParts.length === 0) return null;
  const q = encodeURIComponent(qParts.join(' '));
  const data = await httpGetJson<{ message?: { items?: CrossrefWork[] } }>(
    `https://api.crossref.org/works?query.bibliographic=${q}&rows=2`
  );
  const items = data?.message?.items ?? [];
  return items[0] ?? null;
}

export interface OpenAlexWork {
  id?: string;
  doi?: string;
  title?: string;
  publication_year?: number;
  type?: string;
  cited_by_count?: number;
  is_retracted?: boolean;
  abstract_inverted_index?: Record<string, number[]>;
  authorships?: Array<{ author?: { display_name?: string } }>;
  primary_location?: { source?: { display_name?: string } };
}

export async function queryOpenAlex(
  doi: string | null | undefined,
  title: string,
  firstAuthor: string
): Promise<OpenAlexWork | null> {
  const mailto = encodeURIComponent(getContactEmail());

  if (doi) {
    const cleanDoi = encodeURIComponent(`https://doi.org/${doi.trim()}`);
    const data = await httpGetJson<OpenAlexWork>(
      `https://api.openalex.org/works/${cleanDoi}?mailto=${mailto}`
    );
    if (data?.id) return data;
  }

  const qParts = [title.slice(0, 110), firstAuthor].filter((p) => Boolean(p) && p !== 'Desconocido');
  if (qParts.length === 0) return null;
  const q = encodeURIComponent(qParts.join(' '));
  const data = await httpGetJson<{ results?: OpenAlexWork[] }>(
    `https://api.openalex.org/works?search=${q}&per-page=2&mailto=${mailto}`
  );
  const results = data?.results ?? [];
  return results[0] ?? null;
}

export interface SemanticScholarWork {
  title?: string;
  year?: number;
  abstract?: string;
  citationCount?: number;
  venue?: string;
  publicationTypes?: string[];
  url?: string;
  externalIds?: { DOI?: string };
  authors?: Array<{ name?: string }>;
}

export async function querySemanticScholar(
  doi: string | null | undefined,
  title: string,
  firstAuthor: string
): Promise<SemanticScholarWork | null> {
  const fields = 'title,authors,year,abstract,citationCount,venue,publicationTypes,externalIds,url';
  const apiKey = getEnv('SEMANTIC_SCHOLAR_API_KEY')?.trim();
  const headers: Record<string, string> = apiKey ? { 'x-api-key': apiKey } : {};

  if (doi) {
    const cleanDoi = encodeURIComponent(doi.trim());
    const data = await httpGetJson<SemanticScholarWork>(
      `https://api.semanticscholar.org/graph/v1/paper/DOI:${cleanDoi}?fields=${fields}`,
      { timeoutMs: 7000, headers }
    );
    if (data?.title) return data;
  }

  const qParts = [title.slice(0, 110), firstAuthor].filter((p) => Boolean(p) && p !== 'Desconocido');
  if (qParts.length === 0) return null;
  const q = encodeURIComponent(qParts.join(' '));
  const data = await httpGetJson<{ data?: SemanticScholarWork[] }>(
    `https://api.semanticscholar.org/graph/v1/paper/search?query=${q}&limit=2&fields=${fields}`,
    { timeoutMs: 7000, headers }
  );
  const items = data?.data ?? [];
  return items[0] ?? null;
}

export async function checkUrlAlive(
  url: string,
  timeoutMs = 6000
): Promise<{ alive: boolean; httpCode: number | null }> {
  for (const method of ['HEAD', 'GET'] as const) {
    try {
      const resp = await fetch(url, {
        method,
        headers: getUserAgentHeaders(),
        redirect: 'follow',
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (resp.status < 400) {
        return { alive: true, httpCode: resp.status };
      }
      if (method === 'HEAD' && (resp.status === 403 || resp.status === 405 || resp.status === 501)) {
        continue;
      }
      return { alive: false, httpCode: resp.status };
    } catch {
      if (method === 'HEAD') continue;
      return { alive: false, httpCode: null };
    }
  }
  return { alive: false, httpCode: null };
}

export interface SingleRefVerificationResult {
  query: string;
  doi: string;
  found: boolean;
  source: 'crossref' | 'openalex' | 'semantic_scholar' | null;
  title: string | null;
  year: number | null;
  retracted: boolean;
  citation_count: number | null;
  url: string | null;
}

export async function verifySingleReferenceLight(
  query: string,
  doi = ''
): Promise<SingleRefVerificationResult> {
  const result: SingleRefVerificationResult = {
    query,
    doi,
    found: false,
    source: null,
    title: null,
    year: null,
    retracted: false,
    citation_count: null,
    url: null,
  };

  const cleanDoi = doi.trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '');

  if (cleanDoi) {
    const cr = await queryCrossref(cleanDoi, '', '');
    if (cr) {
      const issued = cr.issued?.['date-parts'] ?? [[null]];
      const updates = cr['update-to'] ?? [];
      const retracted = updates.some((u) => String(u.type ?? '').toLowerCase() === 'retraction');
      return {
        ...result,
        found: true,
        source: 'crossref',
        title: cr.title?.[0] ?? null,
        year: typeof issued[0]?.[0] === 'number' ? issued[0][0] : null,
        retracted,
        citation_count: cr['is-referenced-by-count'] ?? null,
        url: cr.URL ?? null,
      };
    }
  }

  if (query.trim()) {
    const oa = await queryOpenAlex(cleanDoi || null, query.trim(), '');
    if (oa) {
      return {
        ...result,
        found: true,
        source: 'openalex',
        title: oa.title ?? null,
        year: oa.publication_year ?? null,
        retracted: Boolean(oa.is_retracted),
        citation_count: oa.cited_by_count ?? null,
        url: oa.doi ?? oa.id ?? null,
      };
    }

    const s2 = await querySemanticScholar(cleanDoi || null, query.trim(), '');
    if (s2) {
      return {
        ...result,
        found: true,
        source: 'semantic_scholar',
        title: s2.title ?? null,
        year: s2.year ?? null,
        retracted: false,
        citation_count: s2.citationCount ?? null,
        url: s2.url ?? null,
      };
    }
  }

  return result;
}
