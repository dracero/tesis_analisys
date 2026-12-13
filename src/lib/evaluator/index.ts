import { GoogleGenAI } from '@google/genai';
import { z } from 'zod';
import { getEnv } from '../env';
import { loadHarness } from '../harness/loader';
import {
  getKeyRotator,
  isAuthError,
  isNonRetryablePayloadError,
  isQuotaError,
  maskKey,
  redactKeys,
} from '../key-manager';
import {
  ThesisEvaluationSchema,
  type ParsedThesis,
  type PillarVerdict,
  type ReferenceAlignmentReview,
  type ThesisEvaluation,
  type VerificationResults,
} from '../schemas';

export const DEFAULT_MODEL = 'gemini-3.6-flash';

export const FALLBACK_SYSTEM_PROMPT = `Eres un tutor académico senior y jurado de tesis universitarias (grado y posgrado).
Debes auditar una tesis en PDF aplicando los 6 criterios exactos de evaluación de un tutor exigente:

1. **Dominio del campo (\`dominio_del_campo\`)**:
   - ¿Aparecen los autores y trabajos fundacionales del tema?
   - ¿Hay referencias a los debates actuales o el tesista se quedó en lo básico?
   - ¿Hay ausencias llamativas? Compara la bibliografía de la tesis con la literatura fundacional y reciente recuperada de OpenAlex/Web y señala vacíos concretos ("Falta incorporar trabajos sobre X...").

2. **Calidad y jerarquía de las fuentes (\`calidad_y_jerarquia\`)**:
   - Proporción de fuentes primarias (papers originales, normas, datasets) frente a secundarias (libros/manuales/divulgación) y fuentes débiles (blogs, Wikipedia, sitios sin autoría).
   - Peso de revistas indexadas y con arbitraje.
   - Alerta si existe dependencia excesiva de una sola fuente o un solo autor.

3. **Actualidad y pertinencia (\`actualidad_y_pertinencia\`)**:
   - Distribución temporal: si el campo cambia rápido (IA, software, electrónica, etc.), evalúa el % de referencias de los últimos 5 años combinado con clásicos justificados.
   - Relación directa de cada fuente con los objetivos o detección de bibliografía de relleno.

4. **Uso real de las fuentes (\`uso_real_de_fuentes\`)**:
   - ¿Se discuten y contrastan o solo se citan al pasar?
   - ¿Sustentan el marco teórico, la metodología y la discusión de resultados?
   - ¿Hay lectura crítica (comparar posturas, señalar limitaciones) o solo resumen descriptivo?

5. **Integridad académica (\`integridad_academica\`)**:
   - Coherencia entre citas en el texto y lista final (citas sin listar / listadas sin citar).
   - Verificación del muestreo de 5 a 10 referencias: comprobar si existen realmente y si su abstract/contenido real respalda lo que el tesista afirma en el contexto citado (detectar posibles alucinaciones de IA generativa o malas atribuciones).
   - Señales de paráfrasis honestas vs. posible copia encubierta.

6. **Aspectos formales (\`aspectos_formales\`)**:
   - Norma consistente (APA, IEEE, etc.) aplicada de forma uniforme.
   - Datos completos: autores, año, título, fuente, DOI o URL con fecha de acceso cuando corresponda.

Además, genera:
- \`sampled_reference_reviews\`: evaluación breve de cada referencia muestreada (existencia + si respalda el texto).
- \`missing_literature_suggestions\`: vacíos concretos ("Falta incorporar trabajos sobre...").
- \`tutoring_questions\`: incluye las 4 preguntas clave de tutoría adaptadas a esta tesis ("¿Por qué elegiste estos autores y no otros?", "¿Con qué autor discrepás y por qué?", "¿Qué trabajo de la lista es el más cercano a tu propuesta y en qué se diferencia la tuya?", "¿Qué quedó afuera y por qué?") más 2 preguntas específicas sobre hallazgos concretos del documento.
- \`actionable_feedback_for_student\`: devolución clara y accionable para el tesista.

Responde estrictamente en el formato estructurado solicitado y en español.`;

function serializeListBounded(items: unknown[], maxChars: number): string {
  const kept: unknown[] = [];
  for (const item of items) {
    const candidate = JSON.stringify([...kept, item], null, 2);
    if (candidate.length > maxChars && kept.length > 0) break;
    kept.push(item);
  }
  return JSON.stringify(kept, null, 2);
}

function serializeDictBounded(data: Record<string, string>, maxChars: number): string {
  const kept: Record<string, string> = {};
  for (const [k, v] of Object.entries(data)) {
    const candidate = JSON.stringify({ ...kept, [k]: v }, null, 2);
    if (candidate.length > maxChars) {
      const remaining = maxChars - JSON.stringify(kept, null, 2).length - k.length - 20;
      if (remaining > 200) {
        kept[k] = `${v.slice(0, remaining)}...`;
      }
      break;
    }
    kept[k] = v;
  }
  return JSON.stringify(kept, null, 2);
}

function buildHumanPrompt(
  filename: string,
  parsed: ParsedThesis,
  verification: VerificationResults
): string {
  const entries = parsed.bibliography_entries ?? [];
  const compactLines = entries.map((e, i) => {
    const num = e.index_num ?? i + 1;
    const secs = e.cited_sections?.length ? e.cited_sections.join(',') : 'ninguna';
    return `- [${num}] ${e.first_author || '?'} (${e.year ?? 's/f'}) | ${e.source_category} | cit:${e.citation_count_in_text} sec:${secs} | ${(e.title || '').slice(0, 80)}`;
  });

  const sections = parsed.sections_summary ?? {};
  const useRawExcerpts = Object.keys(sections).length < 2;

  const fullBibCompact = compactLines.join('\n').slice(0, 12000) || '(Sin referencias)';
  const introExcerpt = useRawExcerpts
    ? (parsed.body_excerpt_intro ?? '').slice(0, 6500)
    : '(Omitido: cubierto por secciones detectadas)';
  const midExcerpt = useRawExcerpts
    ? (parsed.body_excerpt_mid ?? '').slice(0, 4500)
    : '(Omitido: cubierto por secciones detectadas)';
  const endExcerpt = useRawExcerpts
    ? (parsed.body_excerpt_end ?? '').slice(0, 5500)
    : '(Omitido: cubierto por secciones detectadas)';

  return `Analiza la siguiente tesis y su evidencia verificada:

=== METADATOS DE LA TESIS ===
Archivo: ${filename}
Título / Tema detectado: ${parsed.title_guess || 'Tesis'} (Tema indicado: ${parsed.topic_hint || ''})
Páginas: ${parsed.page_count ?? 0}

=== MÉTRICAS CUANTITATIVAS DE BIBLIOGRAFÍA ===
${JSON.stringify(parsed.analytics ?? {}, null, 2)}

=== CRUCE CITAS EN TEXTO VS. LISTA FINAL ===
${JSON.stringify(parsed.cross_check ?? {}, null, 2)}

=== VERIFICACIÓN EN LOTE DE TODA LA BIBLIOGRAFÍA (DOIs, URLs rotas, Retracciones, Venues) ===
${JSON.stringify(verification.bulk_check_summary ?? {}, null, 2)}

=== LISTA COMPLETA DE BIBLIOGRAFÍA (Resumen compacto con categoría y secciones donde se cita) ===
${fullBibCompact}

=== MUESTREO DE REFERENCIAS VERIFICADAS (Crossref / OpenAlex / Semantic Scholar / Web / Extractor) ===
${serializeListBounded(verification.verified_references ?? [], 20000)}

=== LITERATURA DE REFERENCIA EN EL CAMPO (Fundacionales y Últimos 5 Años; already_in_thesis indica si ya aparece) ===
${serializeListBounded(verification.field_literature ?? [], 6000)}

=== SECCIONES DETECTADAS EN LA TESIS ===
${serializeDictBounded(sections, 16000)}

=== EXTRACTOS DEL CUERPO DE LA TESIS ===
[Inicio / Resumen / Objetivos]:
${introExcerpt}

[Desarrollo / Marco Teórico / Metodología]:
${midExcerpt}

[Resultados / Discusión / Conclusiones]:
${endExcerpt}
`;
}

export function heuristicFallbackEvaluation(
  parsed: ParsedThesis,
  verification: VerificationResults
): ThesisEvaluation {
  const analytics = parsed.analytics;
  const temporal = analytics.temporal;
  const hierarchy = analytics.hierarchy;
  const cross = parsed.cross_check;
  const total = parsed.bibliography_entries.length;
  const pct5y = temporal.pct_last_5_years ?? 0.0;
  const coherence = cross.coherence_score ?? 0.0;
  const suspect = verification.suspect_or_missing_count ?? 0;

  const verdict = (s: number): PillarVerdict => {
    if (s >= 8.0) return 'Sólido';
    if (s >= 6.0) return 'Aceptable';
    if (s >= 4.0) return 'Requiere mejoras';
    return 'Crítico';
  };

  const sDom = total >= 15 ? 6.5 : 4.5;
  const sCal = Math.max(2.0, Math.min(9.0, 7.0 - hierarchy.web_blog_wiki * 0.6));
  const sAct = Math.min(9.5, Math.max(3.0, pct5y / 10.0));
  const sUso = cross.total_in_text_citations >= 10 ? 6.0 : 4.0;
  const sInt = Math.max(2.0, Math.min(9.5, coherence / 10.0 - suspect * 0.8));
  const sFor = Math.max(3.0, 8.0 - analytics.formal_issues_count * 0.25);
  const overall = Math.round(((sDom + sCal + sAct + sUso + sInt + sFor) / 6.0) * 10) / 10;

  const reviews: ReferenceAlignmentReview[] = (verification.verified_references ?? []).map((r) => ({
    reference_short: `${r.first_author || 'Autor'} (${r.year ?? 's/f'})`,
    existence_verdict:
      r.status === 'VERIFICADA'
        ? 'Confirmada'
        : r.status === 'SOSPECHOSA'
          ? 'Dudosa / Posible alucinación'
          : 'No verificable',
    claim_alignment: r.alignment_notes || 'Verificación automática sin revisión semántica LLM.',
  }));

  const round1 = (n: number) => Math.round(n * 10) / 10;

  return {
    overall_score: overall,
    overall_verdict: overall >= 6.0 ? 'Aprobada con observaciones' : 'Requiere revisión profunda',
    executive_summary:
      'Evaluación generada por el motor heurístico de respaldo (sin respuesta activa de Gemini).',
    dominio_del_campo: {
      score: round1(sDom),
      verdict: verdict(sDom),
      summary: `Se detectaron ${total} referencias bibliográficas.`,
      strengths: [],
      findings: [
        'Revisar manualmente la inclusión de autores fundacionales y debates recientes.',
      ],
      concrete_recommendations: [],
    },
    calidad_y_jerarquia: {
      score: round1(sCal),
      verdict: verdict(sCal),
      summary: `Papers: ${hierarchy.primaria_paper}, Libros/Manuales: ${hierarchy.secundaria_libro_manual}, Web/Blogs/Wiki: ${hierarchy.web_blog_wiki}.`,
      strengths: [],
      findings: ['Reducir fuentes de divulgación o blogs si superan el 15% de la bibliografía.'],
      concrete_recommendations: [],
    },
    actualidad_y_pertinencia: {
      score: round1(sAct),
      verdict: verdict(sAct),
      summary: `El ${pct5y}% de las referencias corresponden a los últimos 5 años.`,
      strengths: [],
      findings: [],
      concrete_recommendations: [],
    },
    uso_real_de_fuentes: {
      score: round1(sUso),
      verdict: verdict(sUso),
      summary: `Se detectaron ${cross.total_in_text_citations} citas en el cuerpo del texto.`,
      strengths: [],
      findings: [],
      concrete_recommendations: [],
    },
    integridad_academica: {
      score: round1(sInt),
      verdict: verdict(sInt),
      summary: `Coherencia citas-lista: ${coherence}%. Referencias sospechosas o no halladas: ${suspect}.`,
      strengths: [],
      findings: [
        `Citas sin listar: ${cross.cited_but_not_listed.length}`,
        `Listadas sin citar: ${cross.listed_but_not_cited.length}`,
      ],
      concrete_recommendations: [],
    },
    aspectos_formales: {
      score: round1(sFor),
      verdict: verdict(sFor),
      summary: `Estilo detectado: ${cross.detected_style}. Entradas con faltantes formales: ${analytics.formal_issues_count}.`,
      strengths: [],
      findings: [],
      concrete_recommendations: [],
    },
    sampled_reference_reviews: reviews,
    missing_literature_suggestions: (verification.field_literature ?? [])
      .slice(0, 4)
      .map((f) => `Considerar: ${f.title} (${f.year ?? 's/f'}) - ${f.authors}`),
    tutoring_questions: [
      '¿Por qué elegiste estos autores y no otros referentes del área?',
      '¿Con qué autor de tu bibliografía discrepás y por qué?',
      '¿Qué trabajo de la lista es el más cercano a tu propuesta y en qué se diferencia la tuya?',
      '¿Qué literatura o enfoque quedó afuera de esta revisión y por qué?',
    ],
    actionable_feedback_for_student: [
      'Corregir las referencias listadas que no fueron citadas y las citas sin correspondencia en la bibliografía.',
      'Revisar manualmente las referencias marcadas como sospechosas o no encontradas.',
    ],
  };
}

function getEvaluationJsonSchema(): Record<string, unknown> {
  const rawSchema = z.toJSONSchema(ThesisEvaluationSchema) as Record<string, unknown>;
  const cleaned = { ...rawSchema };
  delete cleaned.$schema;
  return cleaned;
}

export async function evaluateThesis(
  filename: string,
  parsed: ParsedThesis,
  verification: VerificationResults
): Promise<ThesisEvaluation> {
  const rotator = getKeyRotator();
  const orderedKeys = rotator.nextOrderedKeys();
  if (orderedKeys.length === 0) {
    console.warn('Sin API keys activas para Gemini; usando evaluación heurística de respaldo.');
    return heuristicFallbackEvaluation(parsed, verification);
  }

  const modelName = getEnv('GEMINI_MODEL')?.trim() || DEFAULT_MODEL;
  const loaded = loadHarness();
  const systemPrompt = loaded.composed_system_prompt || FALLBACK_SYSTEM_PROMPT;
  const humanPrompt = buildHumanPrompt(filename, parsed, verification);
  const responseJsonSchema = getEvaluationJsonSchema();

  for (const [keyIdx, apiKey] of orderedKeys) {
    try {
      const ai = new GoogleGenAI({ apiKey });
      const response = await ai.models.generateContent({
        model: modelName,
        contents: humanPrompt,
        config: {
          systemInstruction: systemPrompt,
          temperature: 0.15,
          responseMimeType: 'application/json',
          responseJsonSchema,
          httpOptions: {
            timeout: 90000,
          },
        },
      });

      const rawText = response.text?.trim();
      if (!rawText) {
        throw new Error('Respuesta vacía de Gemini');
      }
      const parsedJson = JSON.parse(rawText);
      const validated = ThesisEvaluationSchema.parse(parsedJson);
      rotator.reportSuccess(apiKey);
      return validated;
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      if (isAuthError(errMsg)) {
        rotator.reportInvalid(apiKey);
        continue;
      }
      if (isQuotaError(errMsg)) {
        rotator.reportRateLimit(apiKey);
        continue;
      }
      if (isNonRetryablePayloadError(errMsg)) {
        console.warn(
          `Error determinístico de payload/esquema con Gemini (${redactKeys(errMsg)}); usando respaldo heurístico sin agotar claves.`
        );
        break;
      }
      console.warn(
        `Error con ${modelName} y key #${keyIdx} (${maskKey(apiKey)}): ${redactKeys(errMsg)}. Rotando clave...`
      );
    }
  }

  console.warn('Todas las API keys fallaron durante la evaluación; usando respaldo heurístico.');
  return heuristicFallbackEvaluation(parsed, verification);
}
