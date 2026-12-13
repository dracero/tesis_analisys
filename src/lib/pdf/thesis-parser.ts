import type {
  BibAnalytics,
  BibliographyEntry,
  CitationCrossCheck,
  DetectedStyle,
  ParsedThesis,
  SourceCategory,
} from '../schemas';

const BIB_HEADING_RE =
  /^\s*(?:\d+(?:\.\d+)*\.?\s+)?(bibliograf[ií]a|referencias(?:\s+bibliogr[aá]ficas)?|fuentes\s+bibliogr[aá]ficas|references|works\s+cited)\s*$/gim;

const APPENDIX_HEADING_RE = /^\s*(?:anexo|ap[eé]ndice|appendix)\b/im;

const YEAR_RE = /\b(19\d{2}|20[0-2]\d)\b/g;
const DOI_RE = /(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)(10\.\d{4,9}\/[^\s,;\]\)]+)/i;
const URL_RE = /https?:\/\/[^\s,;\)\]>]+/i;

const SECONDARY_CITE_RE =
  /\b(citado\s+(?:por|en)|cited\s+(?:by|in)|apud|seg[uú]n\s+[^,]{2,30},\s*citado)\b/i;

const SECTION_PATTERNS: Array<[string, RegExp]> = [
  ['Resumen / Abstract', /^\s*(?:\d+(?:\.\d+)*\.?\s+)?(resumen|abstract)\s*$/gim],
  [
    'Introducción / Objetivos',
    /^\s*(?:cap[ií]tulo\s+\d+[:.\s-]*)?(?:\d+(?:\.\d+)*\.?\s+)?(introducci[oó]n|planteamiento\s+del\s+problema|objetivos)\b.*$/gim,
  ],
  [
    'Marco Teórico / Estado del Arte',
    /^\s*(?:cap[ií]tulo\s+\d+[:.\s-]*)?(?:\d+(?:\.\d+)*\.?\s+)?(marco\s+te[oó]rico|estado\s+del\s+arte|revisi[oó]n\s+(?:de\s+la\s+)?literatura|antecedentes|fundamentaci[oó]n\s+te[oó]rica|theoretical\s+framework|literature\s+review|related\s+work)\b.*$/gim,
  ],
  [
    'Metodología / Diseño',
    /^\s*(?:cap[ií]tulo\s+\d+[:.\s-]*)?(?:\d+(?:\.\d+)*\.?\s+)?(metodolog[ií]a|dise[nñ]o\s+metodol[oó]gico|materiales\s+y\s+m[eé]todos|dise[nñ]o\s+experimental|architecture|methodology|methods)\b.*$/gim,
  ],
  [
    'Resultados',
    /^\s*(?:cap[ií]tulo\s+\d+[:.\s-]*)?(?:\d+(?:\.\d+)*\.?\s+)?(resultados(?:\s+y\s+an[aá]lisis)?|an[aá]lisis\s+de\s+resultados|evaluaci[oó]n|results)\b.*$/gim,
  ],
  [
    'Discusión y Conclusiones',
    /^\s*(?:cap[ií]tulo\s+\d+[:.\s-]*)?(?:\d+(?:\.\d+)*\.?\s+)?(discusi[oó]n|conclusiones(?:\s+y\s+trabajos?\s+futuros?)?|discussion|conclusions)\b.*$/gim,
  ],
];

function findAllMatches(regex: RegExp, text: string, startPos = 0): RegExpExecArray[] {
  const flags = regex.flags.includes('g') ? regex.flags : `${regex.flags}g`;
  const re = new RegExp(regex.source, flags);
  re.lastIndex = startPos;
  const results: RegExpExecArray[] = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    results.push(match);
    if (match[0].length === 0) {
      re.lastIndex += 1;
    }
  }
  return results;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function collapseWhitespace(text: string): string {
  return text.trim().split(/\s+/).filter(Boolean).join(' ');
}

export function splitBodyAndBibliography(pagesText: string[]): [string, string] {
  const totalPages = pagesText.length;
  const fullText = pagesText.join('\n\n');

  const searchStart = totalPages > 4 ? Math.floor(fullText.length * 0.45) : 0;
  let matches = findAllMatches(BIB_HEADING_RE, fullText, searchStart);

  if (matches.length === 0) {
    matches = findAllMatches(BIB_HEADING_RE, fullText, 0);
  }
  if (matches.length === 0) {
    return [fullText, ''];
  }

  const bibMatch = matches[matches.length - 1];
  const bibStart = bibMatch.index ?? 0;
  const bibEnd = bibStart + bibMatch[0].length;
  const bodyText = fullText.slice(0, bibStart).trim();
  let bibRaw = fullText.slice(bibEnd).trim();

  const appMatch = APPENDIX_HEADING_RE.exec(bibRaw);
  if (appMatch && appMatch.index > 200) {
    bibRaw = bibRaw.slice(0, appMatch.index).trim();
  }

  return [bodyText, bibRaw];
}

export function splitBibliographyEntries(bibText: string): string[] {
  if (!bibText.trim()) return [];

  const lines = bibText.split(/\r?\n/).map((ln) => ln.replace(/\s+$/, ''));
  const cleanedLines = lines.filter((ln) => !/^\s*\d{1,4}\s*$/.test(ln));

  const ieeeStarts = cleanedLines.filter((ln) => /^\s*\[\d+\]\s+/.test(ln)).length;
  const numDotStarts = cleanedLines.filter((ln) =>
    /^\s*\d{1,3}\.\s+[A-ZÁÉÍÓÚÑ]/.test(ln)
  ).length;

  const entries: string[] = [];
  let current: string[] = [];

  if (ieeeStarts >= 3) {
    for (const ln of cleanedLines) {
      if (/^\s*\[\d+\]\s+/.test(ln)) {
        if (current.length > 0) entries.push(current.join(' ').trim());
        current = [ln.trim()];
      } else if (ln.trim()) {
        current.push(ln.trim());
      }
    }
    if (current.length > 0) entries.push(current.join(' ').trim());
    return entries;
  }

  if (numDotStarts >= 3) {
    for (const ln of cleanedLines) {
      if (/^\s*\d{1,3}\.\s+[A-ZÁÉÍÓÚÑ]/.test(ln)) {
        if (current.length > 0) entries.push(current.join(' ').trim());
        current = [ln.trim()];
      } else if (ln.trim()) {
        current.push(ln.trim());
      }
    }
    if (current.length > 0) entries.push(current.join(' ').trim());
    return entries;
  }

  const apaStartRe =
    /^\s*(?:[A-ZÁÉÍÓÚÑ][A-Za-zÁÉÍÓÚÑáéíóúñ\-']{1,25},\s+[A-ZÁÉÍÓÚÑ]|[A-ZÁÉÍÓÚÑ]{2,}(?:\s+[A-ZÁÉÍÓÚÑ]{2,})*\s*\(\d{4}\))/;

  for (const ln of cleanedLines) {
    const s = ln.trim();
    if (!s) {
      if (current.length > 0) {
        entries.push(current.join(' ').trim());
        current = [];
      }
      continue;
    }
    const currentJoined = current.join(' ');
    const hasYearInCurrent = new RegExp(YEAR_RE.source).test(currentJoined);
    if (current.length > 0 && apaStartRe.test(s) && hasYearInCurrent) {
      entries.push(currentJoined.trim());
      current = [s];
    } else {
      current.push(s);
    }
  }

  if (current.length > 0) {
    entries.push(current.join(' ').trim());
  }

  return entries.filter((e) => e.length >= 20);
}

export function classifySourceHierarchy(
  rawText: string,
  doi: string | null,
  url: string | null
): SourceCategory {
  const low = rawText.toLowerCase();
  if (
    [
      'wikipedia',
      'blogspot',
      'wordpress',
      'medium.com',
      'rincondelvago',
      'monografias.com',
      'youtube.com',
      'youtu.be',
      'tiktok.com',
      'blog',
    ].some((w) => low.includes(w))
  ) {
    return 'web_blog_wiki';
  }
  if (
    [
      'iso ',
      'iso.org',
      'ieee std',
      'ietf.org',
      'w3.org',
      'ley n',
      'ley ',
      'decreto',
      'resolución',
      'resolucion',
      'rfc ',
      'dataset',
      'kaggle',
      'huggingface',
      'github.com',
      'norma ',
      'who.int',
      'gob.',
      '.gov',
    ].some((w) => low.includes(w))
  ) {
    return 'primaria_norma_dataset';
  }
  if (
    doi ||
    [
      'journal',
      'revista',
      'proceedings',
      'conference',
      'symposium',
      'ieee ',
      'ieeexplore',
      'acm ',
      'dl.acm.org',
      'springer',
      'elsevier',
      'sciencedirect',
      'nature',
      'science',
      'arxiv',
      'biorxiv',
      'medrxiv',
      'openreview',
      'scielo',
      'redalyc',
      'dialnet',
      'pubmed',
      'ncbi.nlm.nih.gov',
      'vol.',
      'pp.',
      'issn',
      'tesis',
      'thesis',
      'repositorio',
      '.edu',
    ].some((w) => low.includes(w))
  ) {
    return 'primaria_paper';
  }
  if (
    [
      'editorial',
      'press',
      'edition',
      'edición',
      'edicion',
      'handbook',
      'manual',
      'isbn',
      'mcgraw',
      'pearson',
      'wiley',
      'oreilly',
      "o'reilly",
      'capítulo',
      'capitulo',
    ].some((w) => low.includes(w))
  ) {
    return 'secundaria_libro_manual';
  }
  if (url) {
    return 'web_blog_wiki';
  }
  return 'otra';
}

export function extractFirstAuthor(raw: string): string {
  const cleaned = raw.replace(/^\s*(?:\[\d+\]|\d{1,3}\.)\s*/, '').trim();
  const m = /^([A-ZÁÉÍÓÚÑ][A-Za-zÁÉÍÓÚÑáéíóúñ\-'\s]{1,30}),/.exec(cleaned);
  if (m) return m[1].trim();

  const m2 = /^([A-ZÁÉÍÓÚÑ][^,(]{2,35}?)(?:,|\band\b|\by\b|\(\d{4}\))/.exec(cleaned);
  if (m2) {
    const tokens = m2[1].trim().split(/\s+/).filter(Boolean);
    return tokens.length > 0 ? tokens[tokens.length - 1] : m2[1].trim();
  }

  const firstWord = cleaned.split(/\s+/).filter(Boolean)[0];
  return firstWord ? firstWord.slice(0, 25) : 'Desconocido';
}

export function extractTitleGuess(raw: string): string {
  const mQ = /["“«]([^"”»]{10,200})["”»]/.exec(raw);
  if (mQ) return mQ[1].trim();

  const mApa = /\(\d{4}[a-z]?\)\.?\s+([^\.]{10,200})\./.exec(raw);
  if (mApa) return mApa[1].trim();

  const cleaned = raw.replace(/^\s*(?:\[\d+\]|\d{1,3}\.)\s*/, '').trim();
  return cleaned.slice(0, 140);
}

export function parseSingleEntry(raw: string): BibliographyEntry {
  const idxMatch = /^\s*(?:\[(\d+)\]|(\d{1,3})\.)\s+/.exec(raw);
  const indexNum = idxMatch ? Number.parseInt(idxMatch[1] ?? idxMatch[2], 10) : null;

  const doiMatch = DOI_RE.exec(raw);
  const doi = doiMatch ? doiMatch[1].replace(/\.+$/, '') : null;

  const urlMatch = URL_RE.exec(raw);
  const url = urlMatch ? urlMatch[0].replace(/[.,;)]+$/, '') : null;

  const currentYear = new Date().getFullYear();
  const years = Array.from(raw.matchAll(YEAR_RE)).map((m) => Number.parseInt(m[1], 10));
  const validYears = years.filter((y) => y >= 1900 && y <= currentYear + 1);
  const year = validYears.length > 0 ? validYears[0] : null;

  const firstAuthor = extractFirstAuthor(raw);
  const title = extractTitleGuess(raw);
  const category = classifySourceHierarchy(raw, doi, url);

  const formalIssues: string[] = [];
  if (year === null) formalIssues.push('Falta año de publicación');
  if (!firstAuthor || firstAuthor === 'Desconocido') formalIssues.push('Falta autoría clara');
  if (
    url &&
    !['accedido', 'recuperado', 'consultado', 'accessed', 'retrieved', 'fecha de acceso'].some(
      (k) => raw.toLowerCase().includes(k)
    )
  ) {
    formalIssues.push('URL sin fecha de acceso/consulta');
  }
  if (category === 'primaria_paper' && !doi && !url) {
    formalIssues.push('Artículo sin DOI ni URL');
  }

  return {
    index_num: indexNum,
    raw_text: raw,
    first_author: firstAuthor,
    year,
    title,
    doi,
    url,
    source_category: category,
    formal_issues: formalIssues,
    cited_in_text: false,
    citation_count_in_text: 0,
    cited_sections: [],
    has_secondary_citation: false,
    context_snippets: [],
  };
}

export function extractThesisSections(
  bodyText: string
): [Array<[number, string]>, Record<string, string>] {
  if (!bodyText.trim()) return [[], {}];

  const hits: Array<[number, string]> = [];
  for (const [label, pat] of SECTION_PATTERNS) {
    const matches = findAllMatches(pat, bodyText, 0);
    if (matches.length > 0) {
      const firstPos = matches[0].index ?? 0;
      const chosen =
        matches.length > 1 && firstPos < 3500 ? matches[matches.length - 1] : matches[0];
      hits.push([chosen.index ?? 0, label]);
    }
  }

  hits.sort((a, b) => a[0] - b[0]);

  const sectionsSummary: Record<string, string> = {};
  for (let idx = 0; idx < hits.length; idx++) {
    const [startPos, label] = hits[idx];
    const endPos = idx + 1 < hits.length ? hits[idx + 1][0] : bodyText.length;
    const chunk = collapseWhitespace(bodyText.slice(startPos, endPos));
    if (chunk.length > 80) {
      sectionsSummary[label] = chunk.slice(0, 3500);
    }
  }

  return [hits, sectionsSummary];
}

function sectionAtOffset(offset: number, sectionSpans: Array<[number, string]>): string {
  let current = 'Cuerpo';
  for (const [pos, label] of sectionSpans) {
    if (pos <= offset) {
      current = label;
    } else {
      break;
    }
  }
  return current;
}

export function detectBibliographyConsistency(
  entries: BibliographyEntry[],
  style: string
): [string[], string[]] {
  const duplicates: string[] = [];
  const notes: string[] = [];

  const seenKeys = new Map<string, string>();
  const authorYearCounts = new Map<string, number>();

  for (const e of entries) {
    const normTitle = (e.title || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 50);
    if (normTitle && normTitle.length >= 15) {
      if (seenKeys.has(normTitle)) {
        duplicates.push(`${e.first_author} (${e.year ?? 's/f'}): '${e.title.slice(0, 60)}'`);
      } else {
        seenKeys.set(normTitle, e.raw_text);
      }
    }
    if (e.first_author && e.first_author !== 'Desconocido' && e.year !== null) {
      const key = `${e.first_author.toLowerCase()}|||${e.year}`;
      authorYearCounts.set(key, (authorYearCounts.get(key) ?? 0) + 1);
    }
  }

  if (style === 'IEEE') {
    const nums = entries.map((e) => e.index_num).filter((n): n is number => n !== null);
    const isSeq = nums.length > 0 && nums.every((n, idx) => n === idx + 1);
    if (nums.length > 0 && !isSeq) {
      notes.push(
        'Numeración IEEE no estrictamente secuencial desde [1] (posibles saltos o desorden).'
      );
    }
  } else if (style === 'APA') {
    const authors = entries
      .map((e) => e.first_author)
      .filter((a) => Boolean(a) && a !== 'Desconocido')
      .map((a) => a.toLowerCase());

    if (authors.length >= 5) {
      let inversions = 0;
      for (let i = 1; i < authors.length; i++) {
        if (authors[i] < authors[i - 1]) inversions += 1;
      }
      if (inversions > Math.max(2, Math.floor(authors.length / 4))) {
        notes.push(`La lista APA presenta ${inversions} rupturas de orden alfabético.`);
      }
    }

    const ambiguous: Array<[string, number, string]> = [];
    for (const [key, count] of authorYearCounts.entries()) {
      if (count > 1) {
        const [a, yStr] = key.split('|||');
        ambiguous.push([a, Number.parseInt(yStr, 10), `${a} (${yStr})`]);
      }
    }

    if (ambiguous.length > 0) {
      const missingDisambig: string[] = [];
      for (const [, yr, lbl] of ambiguous.slice(0, 5)) {
        const disambigRe = new RegExp(`\\(${yr}[ab]\\)`);
        if (!entries.some((e) => disambigRe.test(e.raw_text))) {
          missingDisambig.push(lbl);
        }
      }
      if (missingDisambig.length > 0) {
        notes.push(
          `Múltiples obras del mismo autor/año sin clara desambiguación (a/b): ${missingDisambig.join(', ')}.`
        );
      }
    }
  }

  return [duplicates.slice(0, 10), notes];
}

export function crossCheckCitations(
  bodyText: string,
  entries: BibliographyEntry[],
  sectionSpans: Array<[number, string]> = []
): CitationCrossCheck {
  const ieeeTokens: number[] = [];
  for (const m of findAllMatches(/\[(\d{1,3}(?:\s*[,–\-]\s*\d{1,3})*)\]/g, bodyText)) {
    const chunk = m[1];
    for (const part of chunk.split(/\s*,\s*/)) {
      if (part.includes('-') || part.includes('–')) {
        const bounds = part.split(/\s*[-–]\s*/);
        if (bounds.length === 2 && /^\d+$/.test(bounds[0]) && /^\d+$/.test(bounds[1])) {
          const a = Number.parseInt(bounds[0], 10);
          const b = Number.parseInt(bounds[1], 10);
          if (a >= 1 && a <= b && b <= 300 && b - a <= 25) {
            for (let k = a; k <= b; k++) ieeeTokens.push(k);
          }
        }
      } else if (/^\d+$/.test(part)) {
        ieeeTokens.push(Number.parseInt(part, 10));
      }
    }
  }

  const apaCitations: Array<[string, number, number, number]> = [];
  const apaItemRe =
    /([A-ZÁÉÍÓÚÑ][A-Za-zÁÉÍÓÚÑáéíóúñ\-']{1,25}(?:\s+(?:et\s+al\.|y|&)\s+[A-ZÁÉÍÓÚÑ][A-Za-zÁÉÍÓÚÑáéíóúñ\-']{1,25})?),?\s*((?:19|20)\d{2}[a-z]?)/g;
  const apaNarrRe =
    /\b([A-ZÁÉÍÓÚÑ][A-Za-zÁÉÍÓÚÑáéíóúñ\-']{1,25})\s*(?:et\s+al\.)?\s*\(((?:19|20)\d{2}[a-z]?)\)/g;

  for (const parenM of findAllMatches(/\(([^()]{5,300})\)/g, bodyText)) {
    const inner = parenM[1];
    if (!/(?:19|20)\d{2}/.test(inner)) continue;
    const pStart = parenM.index ?? 0;
    const pEnd = pStart + parenM[0].length;
    for (const itemM of findAllMatches(apaItemRe, inner)) {
      const yr = Number.parseInt(itemM[2].slice(0, 4), 10);
      const authorToken = itemM[1].split(/\s+/)[0].replace(/,+$/, '');
      apaCitations.push([authorToken, yr, pStart, pEnd]);
    }
  }

  for (const m of findAllMatches(apaNarrRe, bodyText)) {
    const yr = Number.parseInt(m[2].slice(0, 4), 10);
    const start = m.index ?? 0;
    apaCitations.push([m[1], yr, start, start + m[0].length]);
  }

  const hasIeeeBib =
    entries.filter((e) => e.index_num !== null).length >=
    Math.max(2, Math.floor(entries.length / 3));

  let style: DetectedStyle;
  if (hasIeeeBib && ieeeTokens.length >= apaCitations.length) {
    style = apaCitations.length < 3 ? 'IEEE' : 'Mixta';
  } else if (apaCitations.length > 0) {
    style = ieeeTokens.length < 3 ? 'APA' : 'Mixta';
  } else {
    style = 'Desconocida';
  }

  const recordContext = (entry: BibliographyEntry, start: number, end: number): void => {
    const sec = sectionAtOffset(start, sectionSpans);
    if (!entry.cited_sections.includes(sec)) {
      entry.cited_sections.push(sec);
    }
    const s = Math.max(0, start - 160);
    const ePos = Math.min(bodyText.length, end + 140);
    const win = collapseWhitespace(bodyText.slice(s, ePos));
    if (SECONDARY_CITE_RE.test(win)) {
      entry.has_secondary_citation = true;
    }
    if (entry.context_snippets.length < 3) {
      entry.context_snippets.push(`[${sec}] ${win}`);
    }
  };

  const citedButNotListed: string[] = [];
  if ((style === 'IEEE' || style === 'Mixta') && hasIeeeBib) {
    const bibByIdx = new Map<number, BibliographyEntry>();
    for (const e of entries) {
      if (e.index_num !== null) bibByIdx.set(e.index_num, e);
    }
    const counts = new Map<number, number>();
    for (const num of ieeeTokens) {
      counts.set(num, (counts.get(num) ?? 0) + 1);
    }
    for (const [num, cnt] of counts.entries()) {
      const entry = bibByIdx.get(num);
      if (entry) {
        entry.cited_in_text = true;
        entry.citation_count_in_text += cnt;
        const idxRe = new RegExp(`\\[[^\\]]*\\b${num}\\b[^\\]]*\\]`, 'g');
        for (const m of findAllMatches(idxRe, bodyText)) {
          const st = m.index ?? 0;
          recordContext(entry, st, st + m[0].length);
        }
      } else {
        citedButNotListed.push(`[${num}]`);
      }
    }
  } else {
    const seenUnmatched = new Set<string>();
    for (const [author, yr, start, end] of apaCitations) {
      const authLow = author.toLowerCase();
      let matched = false;
      for (const entry of entries) {
        if (entry.year === yr && entry.raw_text.toLowerCase().includes(authLow)) {
          entry.cited_in_text = true;
          entry.citation_count_in_text += 1;
          recordContext(entry, start, end);
          matched = true;
        }
      }
      if (!matched) {
        const label = `${author} (${yr})`;
        if (!seenUnmatched.has(label)) {
          seenUnmatched.add(label);
          citedButNotListed.push(label);
        }
      }
    }

    for (const entry of entries) {
      if (!entry.cited_in_text && entry.first_author && entry.year !== null) {
        const authLow = entry.first_author.toLowerCase();
        if (authLow.length >= 3) {
          const fbRe = new RegExp(
            `\\b${escapeRegExp(authLow)}\\b[\\s\\S]{0,40}\\b${entry.year}\\b`,
            'i'
          );
          const mFb = fbRe.exec(bodyText);
          if (mFb) {
            entry.cited_in_text = true;
            entry.citation_count_in_text = 1;
            recordContext(entry, mFb.index, mFb.index + mFb[0].length);
          }
        }
      }
    }
  }

  const listedButNotCited = entries
    .filter((e) => !e.cited_in_text)
    .map((e) =>
      e.index_num !== null
        ? `[${e.index_num}] ${e.first_author} (${e.year ?? 's/f'})`
        : `${e.first_author} (${e.year ?? 's/f'}) - ${e.title.slice(0, 55)}`
    );

  const totalBib = entries.length;
  const totalInText = style === 'IEEE' ? ieeeTokens.length : apaCitations.length;
  let coherence = 0.0;
  if (totalBib > 0) {
    const citedRatio = entries.filter((e) => e.cited_in_text).length / totalBib;
    const penalty = Math.min(0.4, citedButNotListed.length * 0.04);
    coherence = Math.round(Math.max(0.0, (citedRatio - penalty) * 100) * 10) / 10;
  }

  return {
    detected_style: style,
    total_bibliography: totalBib,
    total_in_text_citations: totalInText,
    cited_but_not_listed: citedButNotListed.slice(0, 25),
    listed_but_not_cited: listedButNotCited.slice(0, 25),
    coherence_score: coherence,
  };
}

export function computeBibAnalytics(entries: BibliographyEntry[]): Omit<
  BibAnalytics,
  'secondary_citations_count' | 'duplicate_entries' | 'formal_consistency_notes'
> {
  const currentYear = new Date().getFullYear();
  let last5 = 0;
  let years6To10 = 0;
  let older10 = 0;
  let noYear = 0;

  const yearCounts = new Map<string, number>();
  const hierarchyCounts = new Map<SourceCategory, number>();
  const authorCounts = new Map<string, number>();

  for (const e of entries) {
    hierarchyCounts.set(e.source_category, (hierarchyCounts.get(e.source_category) ?? 0) + 1);
    if (e.first_author && e.first_author !== 'Desconocido') {
      authorCounts.set(e.first_author, (authorCounts.get(e.first_author) ?? 0) + 1);
    }
    if (e.year === null) {
      noYear += 1;
    } else {
      const yKey = String(e.year);
      yearCounts.set(yKey, (yearCounts.get(yKey) ?? 0) + 1);
      const age = currentYear - e.year;
      if (age <= 5) last5 += 1;
      else if (age <= 10) years6To10 += 1;
      else older10 += 1;
    }
  }

  const total = entries.length || 1;
  const sortedYears = Object.fromEntries(
    Array.from(yearCounts.entries()).sort((a, b) => a[0].localeCompare(b[0]))
  );
  const topAuthors = Array.from(authorCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([author, count]) => ({ author, count }));

  return {
    temporal: {
      last_5_years: last5,
      pct_last_5_years: Math.round((last5 / total) * 1000) / 10,
      years_6_to_10: years6To10,
      older_than_10: older10,
      no_year: noYear,
      by_year: sortedYears,
    },
    hierarchy: {
      primaria_paper: hierarchyCounts.get('primaria_paper') ?? 0,
      primaria_norma_dataset: hierarchyCounts.get('primaria_norma_dataset') ?? 0,
      secundaria_libro_manual: hierarchyCounts.get('secundaria_libro_manual') ?? 0,
      web_blog_wiki: hierarchyCounts.get('web_blog_wiki') ?? 0,
      otra: hierarchyCounts.get('otra') ?? 0,
    },
    top_authors: topAuthors,
    formal_issues_count: entries.filter((e) => e.formal_issues.length > 0).length,
  };
}

export function parseThesisPages(
  pagesText: string[],
  pdfMetadata: Record<string, unknown> = {},
  topicHint = ''
): ParsedThesis {
  const pageCount = pagesText.length;
  const totalChars = pagesText.reduce((acc, p) => acc + p.length, 0);
  const totalStripped = pagesText.reduce((acc, p) => acc + p.trim().length, 0);
  const lowTextWarning = pageCount > 1 && totalStripped / Math.max(1, pageCount) < 120;

  const [bodyText, bibText] = splitBodyAndBibliography(pagesText);
  const [sectionSpans, sectionsSummary] = extractThesisSections(bodyText);
  const rawEntries = splitBibliographyEntries(bibText);
  const entries = rawEntries.map((raw) => parseSingleEntry(raw));
  const crossCheck = crossCheckCitations(bodyText, entries, sectionSpans);
  const [duplicates, consistencyNotes] = detectBibliographyConsistency(
    entries,
    crossCheck.detected_style
  );
  const baseAnalytics = computeBibAnalytics(entries);

  const analytics: BibAnalytics = {
    ...baseAnalytics,
    secondary_citations_count: entries.filter((e) => e.has_secondary_citation).length,
    duplicate_entries: duplicates,
    formal_consistency_notes: consistencyNotes,
  };

  const introExcerpt = bodyText.slice(0, 7000);
  const midIdx = Math.max(0, Math.floor(bodyText.length / 2) - 2500);
  const midExcerpt = bodyText.length > 9000 ? bodyText.slice(midIdx, midIdx + 5000) : '';
  const endExcerpt = bodyText.length > 7000 ? bodyText.slice(-6000) : '';

  let titleGuess = typeof pdfMetadata.title === 'string' ? pdfMetadata.title.trim() : '';
  if (!titleGuess) {
    const firstLines =
      pagesText.length > 0
        ? pagesText[0]
            .split(/\r?\n/)
            .map((ln) => ln.trim())
            .filter((ln) => ln.length > 12)
        : [];
    titleGuess = firstLines.length > 0 ? firstLines.slice(0, 2).join(' ').slice(0, 180) : 'Tesis en PDF';
  }

  return {
    title_guess: titleGuess,
    topic_hint: topicHint.trim() || titleGuess,
    page_count: pageCount,
    total_chars: totalChars,
    low_text_warning: lowTextWarning,
    sections_summary: sectionsSummary,
    body_excerpt_intro: introExcerpt,
    body_excerpt_mid: midExcerpt,
    body_excerpt_end: endExcerpt,
    bibliography_entries: entries,
    cross_check: crossCheck,
    analytics,
  };
}
