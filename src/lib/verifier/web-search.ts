import { getEnv } from '../env';

export interface WebSearchHit {
  title: string;
  url: string;
  snippet: string;
  rawContent?: string;
  score?: number;
  provider: string;
}

export interface WebSearchOptions {
  maxResults?: number;
  timeoutMs?: number;
}

export interface WebSearchProvider {
  readonly name: 'tavily' | 'serper' | 'exa' | 'brave';
  isConfigured(): boolean;
  search(query: string, options?: WebSearchOptions): Promise<WebSearchHit[]>;
}

const tavilyProvider: WebSearchProvider = {
  name: 'tavily',
  isConfigured: () => Boolean(getEnv('TAVILY_API_KEY')?.trim()),
  async search(query: string, options: WebSearchOptions = {}): Promise<WebSearchHit[]> {
    const apiKey = getEnv('TAVILY_API_KEY')?.trim();
    if (!apiKey) return [];

    const resp = await fetch('https://api.tavily.com/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_key: apiKey,
        query,
        search_depth: 'advanced',
        max_results: options.maxResults ?? 4,
        include_answer: false,
        include_raw_content: false,
      }),
      signal: AbortSignal.timeout(options.timeoutMs ?? 9000),
    });

    if (!resp.ok) {
      throw new Error(`Tavily HTTP ${resp.status}`);
    }

    const data = (await resp.json()) as {
      results?: Array<{ title?: string; url?: string; content?: string; score?: number }>;
    };

    return (data.results ?? [])
      .filter((r) => Boolean(r.title && r.url))
      .map((r) => ({
        title: r.title ?? '',
        url: r.url ?? '',
        snippet: (r.content ?? '').slice(0, 600),
        score: r.score,
        provider: 'Tavily',
      }));
  },
};

const serperProvider: WebSearchProvider = {
  name: 'serper',
  isConfigured: () => Boolean(getEnv('SERPER_API_KEY')?.trim()),
  async search(query: string, options: WebSearchOptions = {}): Promise<WebSearchHit[]> {
    const apiKey = getEnv('SERPER_API_KEY')?.trim();
    if (!apiKey) return [];

    const resp = await fetch('https://google.serper.dev/search', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-API-KEY': apiKey,
      },
      body: JSON.stringify({
        q: query,
        num: options.maxResults ?? 4,
      }),
      signal: AbortSignal.timeout(options.timeoutMs ?? 8000),
    });

    if (!resp.ok) {
      throw new Error(`Serper HTTP ${resp.status}`);
    }

    const data = (await resp.json()) as {
      organic?: Array<{ title?: string; link?: string; snippet?: string }>;
    };

    return (data.organic ?? [])
      .filter((r) => Boolean(r.title && r.link))
      .map((r) => ({
        title: r.title ?? '',
        url: r.link ?? '',
        snippet: (r.snippet ?? '').slice(0, 600),
        provider: 'Serper (Google)',
      }));
  },
};

const exaProvider: WebSearchProvider = {
  name: 'exa',
  isConfigured: () => Boolean(getEnv('EXA_API_KEY')?.trim()),
  async search(query: string, options: WebSearchOptions = {}): Promise<WebSearchHit[]> {
    const apiKey = getEnv('EXA_API_KEY')?.trim();
    if (!apiKey) return [];

    const resp = await fetch('https://api.exa.ai/search', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
      },
      body: JSON.stringify({
        query,
        numResults: options.maxResults ?? 4,
        contents: {
          text: { maxCharacters: 600 },
        },
      }),
      signal: AbortSignal.timeout(options.timeoutMs ?? 9000),
    });

    if (!resp.ok) {
      throw new Error(`Exa HTTP ${resp.status}`);
    }

    const data = (await resp.json()) as {
      results?: Array<{ title?: string; url?: string; text?: string; score?: number }>;
    };

    return (data.results ?? [])
      .filter((r) => Boolean(r.title && r.url))
      .map((r) => ({
        title: r.title ?? '',
        url: r.url ?? '',
        snippet: (r.text ?? '').slice(0, 600),
        score: r.score,
        provider: 'Exa',
      }));
  },
};

const braveProvider: WebSearchProvider = {
  name: 'brave',
  isConfigured: () => Boolean(getEnv('BRAVE_SEARCH_API_KEY')?.trim()),
  async search(query: string, options: WebSearchOptions = {}): Promise<WebSearchHit[]> {
    const apiKey = getEnv('BRAVE_SEARCH_API_KEY')?.trim();
    if (!apiKey) return [];

    const count = options.maxResults ?? 4;
    const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${count}`;
    const resp = await fetch(url, {
      headers: {
        Accept: 'application/json',
        'X-Subscription-Token': apiKey,
      },
      signal: AbortSignal.timeout(options.timeoutMs ?? 8000),
    });

    if (!resp.ok) {
      throw new Error(`Brave HTTP ${resp.status}`);
    }

    const data = (await resp.json()) as {
      web?: { results?: Array<{ title?: string; url?: string; description?: string }> };
    };

    return (data.web?.results ?? [])
      .filter((r) => Boolean(r.title && r.url))
      .map((r) => ({
        title: r.title ?? '',
        url: r.url ?? '',
        snippet: (r.description ?? '').slice(0, 600),
        provider: 'Brave Search',
      }));
  },
};

const ALL_PROVIDERS: WebSearchProvider[] = [
  tavilyProvider,
  serperProvider,
  exaProvider,
  braveProvider,
];

export function getConfiguredWebSearchProviders(): WebSearchProvider[] {
  const preferred = getEnv('WEB_SEARCH_PROVIDER')?.trim().toLowerCase();
  const configured = ALL_PROVIDERS.filter((p) => p.isConfigured());
  if (!preferred) return configured;

  return configured.sort((a, b) => {
    if (a.name === preferred) return -1;
    if (b.name === preferred) return 1;
    return 0;
  });
}

export function getWebSearchStatus(): {
  configured: boolean;
  primary_provider: string | null;
  available_providers: string[];
} {
  const providers = getConfiguredWebSearchProviders();
  return {
    configured: providers.length > 0,
    primary_provider: providers[0]?.name ?? null,
    available_providers: providers.map((p) => p.name),
  };
}

export async function searchWeb(
  query: string,
  options: WebSearchOptions = {}
): Promise<WebSearchHit[]> {
  if (!query.trim()) return [];
  const providers = getConfiguredWebSearchProviders();
  if (providers.length === 0) return [];

  for (const provider of providers) {
    try {
      const hits = await provider.search(query, options);
      if (hits.length > 0) return hits;
    } catch {
      continue;
    }
  }
  return [];
}

export async function searchReferenceOnWeb(
  title: string,
  firstAuthor: string,
  year: number | null
): Promise<WebSearchHit[]> {
  const parts = [
    title.length > 20 ? `"${title.slice(0, 90)}"` : title,
    firstAuthor && firstAuthor !== 'Desconocido' ? firstAuthor : '',
    year ? String(year) : '',
  ].filter(Boolean);

  if (parts.length === 0) return [];
  return searchWeb(parts.join(' '), { maxResults: 3 });
}

export async function searchFieldDebatesWeb(
  cleanTopic: string,
  currentYear: number
): Promise<WebSearchHit[]> {
  if (!cleanTopic) return [];
  const query = `${cleanTopic} estado del arte revisión bibliográfica ${currentYear - 2} ${currentYear}`;
  return searchWeb(query, { maxResults: 3 });
}
