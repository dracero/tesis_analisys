import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BibliographyEntry, VerifiedReference } from '../src/lib/schemas';
import { selectSampleReferences, verifySingleReference } from '../src/lib/verifier';
import { titleSimilarity } from '../src/lib/verifier/academic-apis';
import {
  crawlUrlsForEvidence,
  extractReadableTextFromHtml,
  getExtractorStatus,
  isValidCrawledContent,
} from '../src/lib/verifier/content-extractor';

function makeEntry(overrides: Partial<BibliographyEntry> = {}): BibliographyEntry {
  return {
    index_num: null,
    raw_text: 'García, M. (2022). Deep learning for clinical imaging. Journal of Medical AI.',
    first_author: 'García',
    year: 2022,
    title: 'Deep learning for clinical imaging',
    doi: null,
    url: null,
    source_category: 'primaria_paper',
    formal_issues: [],
    cited_in_text: true,
    citation_count_in_text: 2,
    cited_sections: ['Introducción'],
    has_secondary_citation: false,
    context_snippets: ['[Introducción] Según García (2022) el tamizaje mejora.'],
    ...overrides,
  };
}

describe('verifier', () => {
  const originalFetch = globalThis.fetch;
  const originalEnv = { ...process.env };

  afterEach(() => {
    globalThis.fetch = originalFetch;
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  it('computes accent-insensitive title similarity accurately', () => {
    expect(
      titleSimilarity(
        'Optimización de catalizadores en reactores químicos',
        'Optimizacion de catalizadores en reactores quimicos'
      )
    ).toBe(1.0);
    expect(titleSimilarity('Hydrogen production', 'Quantum entanglement in black holes')).toBeLessThan(
      0.35
    );
  });

  it('prioritizes in-text cited references with DOI/URL in selectSampleReferences', () => {
    const entries = [
      makeEntry({ first_author: 'Uncited', cited_in_text: false, citation_count_in_text: 0 }),
      makeEntry({
        first_author: 'TopCited',
        cited_in_text: true,
        citation_count_in_text: 5,
        doi: '10.1000/top',
      }),
    ];
    const sampled = selectSampleReferences(entries, 1);
    expect(sampled).toHaveLength(1);
    expect(sampled[0].first_author).toBe('TopCited');
  });

  it('detects retracted papers and DOI-title mismatches from Crossref', async () => {
    // 1. Retracted paper
    globalThis.fetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          message: {
            DOI: '10.1000/retracted',
            title: ['Deep learning for clinical imaging'],
            author: [{ family: 'García' }],
            issued: { 'date-parts': [[2022]] },
            abstract: '<p>Sample abstract</p>',
            'update-to': [{ type: 'retraction' }],
          },
        }),
        { status: 200 }
      );
    }) as unknown as typeof fetch;

    const retracted = await verifySingleReference(makeEntry({ doi: '10.1000/retracted' }));
    expect(retracted.status).toBe('SOSPECHOSA');
    expect(retracted.is_retracted).toBe(true);
    expect(retracted.alignment_notes).toContain('RETRACTADO');

    // 2. DOI-title mismatch
    globalThis.fetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          message: {
            DOI: '10.1000/other',
            title: ['Completely unrelated botany study on orchids'],
            author: [{ family: 'García' }],
            issued: { 'date-parts': [[2022]] },
            abstract: 'Botany abstract',
          },
        }),
        { status: 200 }
      );
    }) as unknown as typeof fetch;

    const mismatch = await verifySingleReference(makeEntry({ doi: '10.1000/other' }));
    expect(mismatch.status).toBe('SOSPECHOSA');
    expect(mismatch.alignment_notes).toContain('corresponde a otro título');
  });

  it('falls back to Tavily high-precision web search for non-indexed references', async () => {
    process.env.TAVILY_API_KEY = 'tvly-test-key';

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('api.tavily.com/search')) {
        return new Response(
          JSON.stringify({
            results: [
              {
                title: 'Manual Técnico de Hidrógeno Verde - García (2022)',
                url: 'https://repo.edu.ar/hidrogeno-verde',
                content: 'Documento técnico de García publicado en 2022 sobre producción limpia.',
                score: 0.94,
              },
            ],
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({}), { status: 404 });
    }) as unknown as typeof fetch;

    const ref = await verifySingleReference(
      makeEntry({
        raw_text: 'García, M. (2022). Manual Técnico de Hidrógeno Verde. Repositorio Institucional.',
        title: 'Manual Técnico de Hidrógeno Verde',
        doi: null,
      })
    );

    expect(ref.status).toBe('VERIFICADA');
    expect(ref.verification_source).toBe('Web (Tavily)');
    expect(ref.matched_url).toBe('https://repo.edu.ar/hidrogeno-verde');
  });

  it('extracts clean text via Readability and filters Cloudflare/404 pages', () => {
    const html = `
      <html><head><title>Clinical AI</title></head>
      <body>
        <nav>Home | Login | Menu</nav>
        <article>
          <h1>Deep learning for clinical imaging</h1>
          <p>García et al. demonstrated in 2022 that convolutional neural networks significantly improve clinical screening accuracy across multi-center hospital cohorts.</p>
        </article>
      </body></html>
    `;
    const extracted = extractReadableTextFromHtml(html, 'https://example.org/paper');
    expect(extracted).toContain('convolutional neural networks');

    const baseRef: VerifiedReference = {
      reference_text: 'García (2022) Deep learning for clinical imaging',
      first_author: 'García',
      year: 2022,
      doi: null,
      url: 'https://example.org/paper',
      status: 'NO_ENCONTRADA',
      matched_title: '',
      matched_authors: '',
      matched_year: null,
      matched_url: '',
      verification_source: '',
      venue: '',
      source_type: '',
      cited_by_count: null,
      is_retracted: false,
      abstract_or_excerpt: '',
      thesis_claim_context: '',
      alignment_notes: '',
    };

    expect(isValidCrawledContent(extracted, baseRef)).toBe(true);
    expect(isValidCrawledContent('Just a moment... Enable JavaScript and cookies to continue Cloudflare', baseRef)).toBe(
      false
    );
  });

  it('calls Crawl4AI internal binding in a batch when Tier 1 Readability fails and upgrades NO_ENCONTRADA', async () => {
    process.env.CRAWL4AI_INTERNAL_URL = 'http://crawler.internal:80';
    process.env.CRAWL4AI_API_TOKEN = 'secret-service-token';

    expect(getExtractorStatus()).toEqual({
      tier1: 'readability',
      tier2_provider: 'crawl4ai',
      crawl4ai_configured: true,
    });

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === 'http://crawler.internal/crawl') {
        const auth = (init?.headers as Record<string, string>)?.Authorization;
        expect(auth).toBe('Bearer secret-service-token');
        const body = JSON.parse(String(init?.body));
        expect(body.urls).toEqual(['https://spa-journal.org/paper-1']);
        return new Response(
          JSON.stringify({
            results: [
              {
                url: 'https://spa-journal.org/paper-1',
                success: true,
                status_code: 200,
                markdown:
                  'Deep learning for clinical imaging by García (2022) evaluates convolutional neural networks across hospital cohorts with reproducible accuracy metrics.',
              },
            ],
          }),
          { status: 200 }
        );
      }
      // Tier 1 Readability receives Cloudflare challenge page
      return new Response('<html><body>Just a moment... Cloudflare</body></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      });
    });

    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const ref: VerifiedReference = {
      reference_text: 'García (2022). Deep learning for clinical imaging.',
      first_author: 'García',
      year: 2022,
      doi: null,
      url: 'https://spa-journal.org/paper-1',
      status: 'NO_ENCONTRADA',
      matched_title: '',
      matched_authors: '',
      matched_year: null,
      matched_url: 'https://spa-journal.org/paper-1',
      verification_source: 'Sin coincidencia',
      venue: '',
      source_type: '',
      cited_by_count: null,
      is_retracted: false,
      abstract_or_excerpt: '',
      thesis_claim_context: '',
      alignment_notes: '',
    };

    await crawlUrlsForEvidence([ref]);

    expect(ref.status).toBe('VERIFICADA');
    expect(ref.verification_source).toBe('Crawl4AI (Playwright)');
    expect(ref.abstract_or_excerpt).toContain('convolutional neural networks');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
