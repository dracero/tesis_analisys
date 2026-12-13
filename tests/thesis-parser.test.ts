import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { heuristicFallbackEvaluation } from '../src/lib/evaluator';
import {
  computeBibAnalytics,
  detectBibliographyConsistency,
  parseSingleEntry,
  parseThesisPages,
} from '../src/lib/pdf/thesis-parser';
import { generateThesisMarkdownReport } from '../src/lib/reporter/markdown';
import type { ParsedThesis, VerificationResults } from '../src/lib/schemas';

describe('thesis-parser', () => {
  it('parses APA thesis pages, detects sections, cross-checks citations and secondary cites', () => {
    const pages = [
      'Universidad Nacional\nEstudio de redes neuronales en diagnóstico médico\nResumen\nEste trabajo analiza redes neuronales profundas para apoyo clínico.',
      '1. Introducción\nSegún García (2022), los modelos convolucionales mejoran el tamizaje clínico en imágenes médicas de alta resolución y permiten priorizar casos urgentes con menor latencia diagnóstica en hospitales públicos de América Latina. Además, otros autores (Pérez y Gómez, 2021) coinciden, citado por López (2023). También se menciona a Fantasma (2019).',
      '2. Metodología\nPara la etapa experimental se preparó un conjunto de validación multicéntrico con protocolos estandarizados de anonimización, normalización de intensidades, partición estratificada por hospital y auditoría clínica ciega. Luego se evaluó una arquitectura híbrida siguiendo a García (2022) en un conjunto clínico de validación.',
      'Referencias\n\nGarcía, M. (2022). Deep learning for clinical imaging. Journal of Medical AI, 12(3), 45-60. https://doi.org/10.1000/medai.2022.1\n\nPérez, J., & Gómez, L. (2021). Análisis de sensibilidad en radiografías. Revista Biomédica, 8(2), 10-20.\n\nNoCitado, R. (2018). Manual práctico de estadística. Editorial Universitaria.',
    ];

    const parsed = parseThesisPages(pages, {}, 'Diagnóstico médico con redes neuronales');

    expect(parsed.page_count).toBe(4);
    expect(parsed.low_text_warning).toBe(false);
    expect(parsed.bibliography_entries).toHaveLength(3);
    expect(parsed.cross_check.detected_style).toBe('APA');
    expect(parsed.cross_check.cited_but_not_listed).toContain('Fantasma (2019)');
    expect(parsed.cross_check.listed_but_not_cited.some((x) => x.includes('NoCitado'))).toBe(true);
    expect(parsed.analytics.secondary_citations_count).toBe(1);
    expect(parsed.bibliography_entries[0].doi).toBe('10.1000/medai.2022.1');
    expect(parsed.bibliography_entries[0].source_category).toBe('primaria_paper');
  });

  it('parses IEEE numbered references and detects missing in-text citations', () => {
    const pages = [
      'Título IEEE\n1. Introducción\nEl sistema usa transformers [1, 2] y una referencia inexistente [9].',
      'Referencias\n[1] A. Smith, "Transformers in production," IEEE Access, 2023. https://doi.org/10.1109/ACCESS.2023.1\n[2] B. Doe, "Scaling laws," Journal of ML, 2022.\n[3] C. Unused, "Old manual," Press, 2010.',
    ];

    const parsed = parseThesisPages(pages);
    expect(parsed.cross_check.detected_style).toBe('IEEE');
    expect(parsed.cross_check.cited_but_not_listed).toEqual(['[9]']);
    expect(parsed.cross_check.listed_but_not_cited).toHaveLength(1);
    expect(parsed.cross_check.listed_but_not_cited[0]).toContain('[3]');
  });

  it('flags low_text_warning on scanned PDFs with almost no extractable text', () => {
    const parsed = parseThesisPages(['', '   ', 'pág 3']);
    expect(parsed.low_text_warning).toBe(true);
  });

  it('matches Python parser parity on real fixture 260908-tesis.json (371 entries)', () => {
    const fixturePath = resolve(process.cwd(), 'harness_runs/fixtures/260908-tesis.json');
    const fixture = JSON.parse(readFileSync(fixturePath, 'utf8')) as {
      filename: string;
      parsed_thesis: ParsedThesis;
      verification_results: VerificationResults;
    };
    const pyParsed = fixture.parsed_thesis;

    // Re-parse every raw bibliography entry with TS parseSingleEntry
    const tsEntries = pyParsed.bibliography_entries.map((e) => {
      const parsedEntry = parseSingleEntry(e.raw_text);
      return {
        ...parsedEntry,
        cited_in_text: e.cited_in_text,
        citation_count_in_text: e.citation_count_in_text,
        cited_sections: e.cited_sections,
        has_secondary_citation: e.has_secondary_citation,
        context_snippets: e.context_snippets,
      };
    });

    expect(tsEntries).toHaveLength(pyParsed.bibliography_entries.length);
    for (let i = 0; i < tsEntries.length; i++) {
      expect(tsEntries[i].first_author).toBe(pyParsed.bibliography_entries[i].first_author);
      expect(tsEntries[i].year).toBe(pyParsed.bibliography_entries[i].year);
      expect(tsEntries[i].doi).toBe(pyParsed.bibliography_entries[i].doi);
      expect(tsEntries[i].source_category).toBe(pyParsed.bibliography_entries[i].source_category);
    }

    const tsBaseAnalytics = computeBibAnalytics(tsEntries);
    expect(tsBaseAnalytics.temporal).toEqual(pyParsed.analytics.temporal);
    expect(tsBaseAnalytics.hierarchy).toEqual(pyParsed.analytics.hierarchy);
    expect(tsBaseAnalytics.formal_issues_count).toBe(pyParsed.analytics.formal_issues_count);

    const [duplicates, notes] = detectBibliographyConsistency(
      tsEntries,
      pyParsed.cross_check.detected_style
    );
    expect(duplicates).toEqual(pyParsed.analytics.duplicate_entries);
    expect(notes).toEqual(pyParsed.analytics.formal_consistency_notes);

    // También verificar fallback heurístico y reporte Markdown sobre el fixture real
    const fallbackEval = heuristicFallbackEvaluation(pyParsed, fixture.verification_results);
    const md = generateThesisMarkdownReport(
      fixture.filename,
      pyParsed,
      fixture.verification_results,
      fallbackEval
    );
    expect(md).toContain('# 🎓 Informe de Tutoría Académica');
    expect(md).toContain('371');
    expect(md).toContain('Evaluación por los 6 Criterios del Tutor');
  });
});
