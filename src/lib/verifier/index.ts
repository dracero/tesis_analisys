import pLimit from 'p-limit';
import type {
  BibliographyEntry,
  BulkCheckSummary,
  FieldLiteratureItem,
  ParsedThesis,
  VerificationResults,
  VerificationStatus,
  VerifiedReference,
} from '../schemas';
import {
  checkUrlAlive,
  getContactEmail,
  httpGetJson,
  normalizeForMatch,
  queryCrossref,
  queryOpenAlex,
  querySemanticScholar,
  reconstructOpenAlexAbstract,
  titleSimilarity,
  type OpenAlexWork,
} from './academic-apis';
import { crawlUrlsForEvidence } from './content-extractor';
import { searchFieldDebatesWeb, searchReferenceOnWeb } from './web-search';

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

function extractSearchKeywords(topic: string): string {
  const words = topic.match(/[a-zA-ZáéíóúñÁÉÍÓÚÑ0-9\-]{3,}/g) ?? [];
  const filtered = words.filter((w) => !STOPWORDS.has(w.toLowerCase()));
  return (filtered.length > 0 ? filtered : words).slice(0, 8).join(' ').slice(0, 100);
}

function isInThesisBibliography(
  title: string,
  authors: string,
  entries: BibliographyEntry[]
): boolean {
  const firstAuthorPart = authors ? authors.split(',')[0].trim() : '';
  const firstSurname = firstAuthorPart
    ? normalizeForMatch(firstAuthorPart.split(/\s+/).pop() ?? '')
    : '';

  for (const e of entries) {
    const eTitle = e.title || '';
    if (title && eTitle && titleSimilarity(title, eTitle) >= 0.6) {
      return true;
    }
    const rawNorm = normalizeForMatch(e.raw_text || '');
    if (firstSurname && firstSurname.length >= 4 && rawNorm.includes(firstSurname)) {
      const titleWords = normalizeForMatch(title)
        .split(' ')
        .slice(0, 3)
        .filter((w) => w.length >= 4);
      if (titleWords.some((w) => rawNorm.includes(w))) {
        return true;
      }
    }
  }
  return false;
}

export async function verifySingleReference(entry: BibliographyEntry): Promise<VerifiedReference> {
  const raw = entry.raw_text || '';
  const title = entry.title || '';
  const author = entry.first_author || '';
  const year = entry.year ?? null;
  const doi = entry.doi ?? null;
  const url = entry.url ?? null;
  const contexts = entry.context_snippets ?? [];
  const claimCtx =
    contexts.length > 0 ? contexts.slice(0, 2).join(' | ') : '(Sin contexto directo extraído en el cuerpo)';

  const normAuthor = normalizeForMatch(author);

  // 1. Crossref
  const cr = await queryCrossref(doi, title, author);
  if (cr) {
    const crTitle = (cr.title ?? [''])[0] ?? '';
    const crAuthors = (cr.author ?? [])
      .slice(0, 4)
      .map((a) => (a.family ?? '').trim())
      .filter(Boolean)
      .join(', ');

    let crYear: number | null = null;
    for (const dateField of ['published-print', 'published-online', 'issued', 'created'] as const) {
      const parts = cr[dateField]?.['date-parts'] ?? [[]];
      if (parts[0] && typeof parts[0][0] === 'number') {
        crYear = parts[0][0];
        break;
      }
    }

    const crUrl = cr.URL || (cr.DOI ? `https://doi.org/${cr.DOI}` : '');
    let crAbstract = (cr.abstract ?? '').replace(/<[^>]+>/g, ' ').trim().slice(0, 1000);
    const crVenue = ((cr['container-title'] ?? [''])[0] || cr.publisher || '').trim();
    const crType = cr.type || '';
    const crCites = cr['is-referenced-by-count'] ?? null;
    const crRetracted = (cr['update-to'] ?? []).some(
      (u) => (u.type ?? '').toLowerCase() === 'retraction'
    );

    const sim = titleSimilarity(title, crTitle);
    const authorMatch =
      !author || author === 'Desconocido' || normalizeForMatch(crAuthors).includes(normAuthor);
    const yearMatch = year === null || crYear === null || Math.abs(year - crYear) <= 1;

    if (doi || (sim >= 0.55 && authorMatch)) {
      const doiTitleMismatch = Boolean(doi && title && title.length > 15 && sim < 0.35);
      let status: VerificationStatus =
        yearMatch && !doiTitleMismatch && (sim >= 0.45 || Boolean(doi))
          ? 'VERIFICADA'
          : 'PARCIAL';
      let notes = 'Coincide en Crossref.';

      if (crRetracted) {
        status = 'SOSPECHOSA';
        notes = 'ALERTA: Artículo marcado como RETRACTADO en Crossref.';
      } else if (doiTitleMismatch) {
        status = 'SOSPECHOSA';
        notes = `El DOI existe en Crossref pero corresponde a otro título ('${crTitle.slice(0, 80)}'). Posible error de DOI.`;
      } else if (!yearMatch) {
        notes = `Título/autor encontrados en Crossref, pero el año difiere (${year} vs ${crYear}).`;
      } else if (!authorMatch) {
        status = 'SOSPECHOSA';
        notes = `Título similar en Crossref pero autor distinto (${author} vs ${crAuthors}). Posible error de atribución.`;
      }

      if (!crAbstract) {
        const oaExtra = await queryOpenAlex(doi || cr.DOI, crTitle, author);
        if (oaExtra) {
          crAbstract = reconstructOpenAlexAbstract(oaExtra.abstract_inverted_index).slice(0, 1000);
        }
        if (!crAbstract) {
          const s2Extra = await querySemanticScholar(doi || cr.DOI, crTitle, author);
          if (s2Extra) {
            crAbstract = (s2Extra.abstract ?? '').trim().slice(0, 1000);
          }
        }
      }

      return {
        reference_text: raw,
        first_author: author,
        year,
        doi: doi || cr.DOI || null,
        url,
        status,
        matched_title: crTitle,
        matched_authors: crAuthors,
        matched_year: crYear,
        matched_url: crUrl,
        verification_source: 'Crossref',
        venue: crVenue,
        source_type: crType,
        cited_by_count: crCites,
        is_retracted: crRetracted,
        abstract_or_excerpt: crAbstract,
        thesis_claim_context: claimCtx,
        alignment_notes: notes,
      };
    }
  }

  // 2. OpenAlex
  const oa = await queryOpenAlex(doi, title, author);
  if (oa) {
    const oaTitle = oa.title ?? '';
    const oaYear = oa.publication_year ?? null;
    const oaAuthors = (oa.authorships ?? [])
      .slice(0, 4)
      .map((a) => a.author?.display_name ?? '')
      .filter(Boolean)
      .join(', ');
    const oaUrl = oa.doi || oa.id || '';
    const oaAbstract = reconstructOpenAlexAbstract(oa.abstract_inverted_index);
    const oaVenue = (oa.primary_location?.source?.display_name ?? '').trim();
    const oaType = oa.type ?? '';
    const oaCites = oa.cited_by_count ?? null;
    const oaRetracted = Boolean(oa.is_retracted);
    const sim = titleSimilarity(title, oaTitle);
    const authorMatch =
      !author || author === 'Desconocido' || normalizeForMatch(oaAuthors).includes(normAuthor);

    if ((doi || sim >= 0.52) && authorMatch) {
      const yearMatch = year === null || oaYear === null || Math.abs(year - oaYear) <= 1;
      let status: VerificationStatus = yearMatch ? 'VERIFICADA' : 'PARCIAL';
      let notes = yearMatch
        ? 'Verificada en OpenAlex.'
        : `Año difiere en OpenAlex (${year} vs ${oaYear}).`;

      if (oaRetracted) {
        status = 'SOSPECHOSA';
        notes = 'ALERTA: Artículo marcado como RETRACTADO en OpenAlex.';
      }

      return {
        reference_text: raw,
        first_author: author,
        year,
        doi,
        url,
        status,
        matched_title: oaTitle,
        matched_authors: oaAuthors,
        matched_year: oaYear,
        matched_url: oaUrl,
        verification_source: 'OpenAlex',
        venue: oaVenue,
        source_type: oaType,
        cited_by_count: oaCites,
        is_retracted: oaRetracted,
        abstract_or_excerpt: oaAbstract,
        thesis_claim_context: claimCtx,
        alignment_notes: notes,
      };
    }
  }

  // 3. Semantic Scholar
  const s2 = await querySemanticScholar(doi, title, author);
  if (s2) {
    const s2Title = s2.title ?? '';
    const s2Year = s2.year ?? null;
    const s2Authors = (s2.authors ?? [])
      .slice(0, 4)
      .map((a) => a.name ?? '')
      .filter(Boolean)
      .join(', ');
    const s2Url = s2.url ?? '';
    const s2Abstract = (s2.abstract ?? '').trim().slice(0, 1000);
    const s2Venue = (s2.venue ?? '').trim();
    const s2Types = (s2.publicationTypes ?? []).join(', ');
    const s2Cites = s2.citationCount ?? null;
    const sim = titleSimilarity(title, s2Title);
    const authorMatch =
      !author || author === 'Desconocido' || normalizeForMatch(s2Authors).includes(normAuthor);

    if ((doi || sim >= 0.52) && authorMatch) {
      const yearMatch = year === null || s2Year === null || Math.abs(year - s2Year) <= 1;
      return {
        reference_text: raw,
        first_author: author,
        year,
        doi: doi || s2.externalIds?.DOI || null,
        url,
        status: yearMatch ? 'VERIFICADA' : 'PARCIAL',
        matched_title: s2Title,
        matched_authors: s2Authors,
        matched_year: s2Year,
        matched_url: s2Url,
        verification_source: 'Semantic Scholar',
        venue: s2Venue,
        source_type: s2Types,
        cited_by_count: s2Cites,
        is_retracted: false,
        abstract_or_excerpt: s2Abstract,
        thesis_claim_context: claimCtx,
        alignment_notes: yearMatch
          ? 'Verificada en Semantic Scholar.'
          : `Año difiere en Semantic Scholar (${year} vs ${s2Year}).`,
      };
    }
  }

  // 4. Búsqueda web de alta precisión (Tavily / Serper / Exa / Brave)
  const webHits = await searchReferenceOnWeb(title, author, year);
  for (const hit of webHits) {
    const sim = titleSimilarity(title, hit.title);
    const hitHaystack = normalizeForMatch(`${hit.title} ${hit.snippet}`);
    const authorInHit =
      !author || author === 'Desconocido' ? true : hitHaystack.includes(normAuthor);
    const firstTitleWords = normalizeForMatch(title)
      .split(' ')
      .filter((w) => w.length >= 4)
      .slice(0, 3);
    const titleHitInHit =
      title.length > 15 &&
      firstTitleWords.length > 0 &&
      firstTitleWords.some((w) => normalizeForMatch(hit.title).includes(w));

    if (sim >= 0.45 || (authorInHit && titleHitInHit)) {
      return {
        reference_text: raw,
        first_author: author,
        year,
        doi,
        url,
        status: authorInHit ? 'VERIFICADA' : 'PARCIAL',
        matched_title: hit.title,
        matched_authors: author,
        matched_year: year,
        matched_url: hit.url,
        verification_source: `Web (${hit.provider})`,
        venue: '',
        source_type: '',
        cited_by_count: null,
        is_retracted: false,
        abstract_or_excerpt: hit.snippet.slice(0, 600),
        thesis_claim_context: claimCtx,
        alignment_notes: `Localizada en búsqueda web de alta precisión (${hit.provider}).`,
      };
    }
  }

  return {
    reference_text: raw,
    first_author: author,
    year,
    doi,
    url,
    status: !url && title.length > 25 ? 'SOSPECHOSA' : 'NO_ENCONTRADA',
    matched_title: '',
    matched_authors: '',
    matched_year: null,
    matched_url: url || '',
    verification_source: 'Sin coincidencia',
    venue: '',
    source_type: '',
    cited_by_count: null,
    is_retracted: false,
    abstract_or_excerpt: '',
    thesis_claim_context: claimCtx,
    alignment_notes:
      'No se hallaron coincidencias en Crossref, OpenAlex, Semantic Scholar ni búsqueda web. Verificar existencia real.',
  };
}

export async function searchFieldLiterature(
  topic: string,
  entries: BibliographyEntry[] = []
): Promise<FieldLiteratureItem[]> {
  const items: FieldLiteratureItem[] = [];
  const cleanTopic = extractSearchKeywords(topic);
  if (!cleanTopic) return items;

  const q = encodeURIComponent(cleanTopic);
  const mailto = encodeURIComponent(getContactEmail());
  const currentYear = new Date().getFullYear();
  const minYear = currentYear - 5;

  const [oaFound, oaRecent, webDebates] = await Promise.all([
    httpGetJson<{ results?: OpenAlexWork[] }>(
      `https://api.openalex.org/works?search=${q}&sort=cited_by_count:desc&per-page=5&mailto=${mailto}`
    ),
    httpGetJson<{ results?: OpenAlexWork[] }>(
      `https://api.openalex.org/works?search=${q}&filter=publication_year:${minYear}-${currentYear}&sort=cited_by_count:desc&per-page=5&mailto=${mailto}`
    ),
    searchFieldDebatesWeb(cleanTopic, currentYear),
  ]);

  for (const w of oaFound?.results ?? []) {
    const wTitle = w.title || 'Sin título';
    const authors = (w.authorships ?? [])
      .slice(0, 3)
      .map((a) => a.author?.display_name ?? '')
      .filter(Boolean)
      .join(', ');
    items.push({
      title: wTitle,
      authors,
      year: w.publication_year ?? null,
      source: w.primary_location?.source?.display_name || 'OpenAlex',
      url: w.doi || w.id || '',
      snippet:
        `Citado ${w.cited_by_count ?? 0} veces. ` +
        reconstructOpenAlexAbstract(w.abstract_inverted_index).slice(0, 240),
      category: 'fundacional',
      already_in_thesis: isInThesisBibliography(wTitle, authors, entries),
    });
  }

  for (const w of oaRecent?.results ?? []) {
    const wTitle = w.title || 'Sin título';
    const authors = (w.authorships ?? [])
      .slice(0, 3)
      .map((a) => a.author?.display_name ?? '')
      .filter(Boolean)
      .join(', ');
    items.push({
      title: wTitle,
      authors,
      year: w.publication_year ?? null,
      source: w.primary_location?.source?.display_name || 'OpenAlex',
      url: w.doi || w.id || '',
      snippet:
        `Publicado en ${w.publication_year ?? 'reciente'}. ` +
        reconstructOpenAlexAbstract(w.abstract_inverted_index).slice(0, 240),
      category: 'debate_actual',
      already_in_thesis: isInThesisBibliography(wTitle, authors, entries),
    });
  }

  for (const hit of webDebates) {
    items.push({
      title: hit.title,
      authors: 'Web / Académico',
      year: currentYear,
      source: hit.provider,
      url: hit.url,
      snippet: hit.snippet.slice(0, 240),
      category: 'debate_actual',
      already_in_thesis: false,
    });
  }

  return items;
}

export async function verifyAllBibliographyLight(
  entries: BibliographyEntry[]
): Promise<BulkCheckSummary> {
  const targets = entries.filter((e) => Boolean(e.doi || e.url)).slice(0, 60);
  if (targets.length === 0) {
    return {
      total_entries: entries.length,
      checked_entries: 0,
      dois_checked: 0,
      invalid_dois: [],
      retracted_papers: [],
      urls_checked: 0,
      broken_urls: [],
      venues_detected: [],
    };
  }

  const limit = pLimit(8);
  const mailto = encodeURIComponent(getContactEmail());

  interface BulkRow {
    doiOk: boolean | null;
    retracted: boolean;
    venue: string;
    urlOk: boolean | null;
    httpCode: number | null;
    label: string;
    doi: string | null;
    url: string | null;
  }

  const results = await Promise.all(
    targets.map((e) =>
      limit(async (): Promise<BulkRow> => {
        const doi = e.doi ?? null;
        const url = e.url ?? null;
        const label = `${e.first_author || 'Autor'} (${e.year ?? 's/f'})`;
        const row: BulkRow = {
          doiOk: null,
          retracted: false,
          venue: '',
          urlOk: null,
          httpCode: null,
          label,
          doi,
          url,
        };

        if (doi) {
          const cleanDoi = encodeURIComponent(`https://doi.org/${doi.trim()}`);
          const oa = await httpGetJson<OpenAlexWork>(
            `https://api.openalex.org/works/${cleanDoi}?select=id,is_retracted,primary_location&mailto=${mailto}`,
            { timeoutMs: 6000 }
          );
          if (oa?.id) {
            row.doiOk = true;
            row.retracted = Boolean(oa.is_retracted);
            row.venue = (oa.primary_location?.source?.display_name ?? '').trim();
          } else {
            const crDoi = encodeURIComponent(doi.trim());
            const cr = await httpGetJson<{
              message?: { 'container-title'?: string[]; 'update-to'?: Array<{ type?: string }> };
            }>(`https://api.crossref.org/works/${crDoi}`, { timeoutMs: 6000 });
            if (cr?.message) {
              row.doiOk = true;
              row.venue = (cr.message['container-title']?.[0] ?? '').trim();
              row.retracted = (cr.message['update-to'] ?? []).some(
                (u) => (u.type ?? '').toLowerCase() === 'retraction'
              );
            } else {
              row.doiOk = false;
            }
          }
        }

        if (url && !(doi && row.doiOk)) {
          const { alive, httpCode } = await checkUrlAlive(url, 6000);
          row.urlOk = alive;
          row.httpCode = httpCode;
        }

        return row;
      })
    )
  );

  const invalidDois = results
    .filter((r) => r.doiOk === false)
    .map((r) => `${r.label} -> DOI:${r.doi}`)
    .slice(0, 15);
  const retractedPapers = results
    .filter((r) => r.retracted)
    .map((r) => `${r.label} -> DOI:${r.doi}`)
    .slice(0, 10);
  const brokenUrls = results
    .filter((r) => r.urlOk === false)
    .map((r) => `${r.label} -> ${r.url} (HTTP ${r.httpCode ?? 'timeout'})`)
    .slice(0, 15);
  const venuesDetected = Array.from(new Set(results.map((r) => r.venue).filter(Boolean))).slice(
    0,
    15
  );

  return {
    total_entries: entries.length,
    checked_entries: targets.length,
    dois_checked: results.filter((r) => r.doiOk !== null).length,
    invalid_dois: invalidDois,
    retracted_papers: retractedPapers,
    urls_checked: results.filter((r) => r.urlOk !== null).length,
    broken_urls: brokenUrls,
    venues_detected: venuesDetected,
  };
}

export function selectSampleReferences(
  entries: BibliographyEntry[],
  sampleSize: number
): BibliographyEntry[] {
  if (entries.length === 0) return [];
  const targetN = Math.max(1, Math.min(entries.length, sampleSize));
  const scored = entries.map((e) => {
    let score = 0;
    if (e.cited_in_text) score += 5;
    score += Math.min(3, e.citation_count_in_text ?? 0);
    if (e.doi || e.url) score += 2;
    if (e.formal_issues.length > 0) score += 1;
    return { score, entry: e };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, targetN).map((s) => s.entry);
}

export async function verifyReferencesAndField(
  parsedThesis: ParsedThesis,
  sampleSize = 8
): Promise<VerificationResults> {
  const entries = parsedThesis.bibliography_entries ?? [];
  const topic = parsedThesis.topic_hint || parsedThesis.title_guess || 'Investigación académica';
  const sampled = selectSampleReferences(entries, sampleSize);

  const sampleLimit = pLimit(4);

  const [verifiedRefs, fieldLit, bulkCheck] = await Promise.all([
    Promise.all(sampled.map((entry) => sampleLimit(() => verifySingleReference(entry)))),
    searchFieldLiterature(topic, entries),
    verifyAllBibliographyLight(entries),
  ]);

  await crawlUrlsForEvidence(verifiedRefs);

  const verifiedCount = verifiedRefs.filter((r) => r.status === 'VERIFICADA').length;
  const partialCount = verifiedRefs.filter((r) => r.status === 'PARCIAL').length;
  const suspectCount = verifiedRefs.filter(
    (r) => r.status === 'SOSPECHOSA' || r.status === 'NO_ENCONTRADA'
  ).length;

  return {
    sampled_count: verifiedRefs.length,
    verified_count: verifiedCount,
    partial_count: partialCount,
    suspect_or_missing_count: suspectCount,
    verified_references: verifiedRefs,
    field_literature: fieldLit,
    bulk_check_summary: bulkCheck,
  };
}
