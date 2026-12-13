import type { APIRoute } from 'astro';
import { getEnv } from '../../../lib/env';
import { DEFAULT_MODEL, evaluateThesis } from '../../../lib/evaluator';
import { jsonError, parseJsonBody } from '../../../lib/http/body';
import { getKeyRotator } from '../../../lib/key-manager';
import { parseThesisPages } from '../../../lib/pdf/thesis-parser';
import { generateThesisMarkdownReport } from '../../../lib/reporter/markdown';
import { AnalyzeRequestSchema } from '../../../lib/schemas';
import { verifyReferencesAndField } from '../../../lib/verifier';

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  let rawBody: unknown;
  try {
    rawBody = await parseJsonBody(request);
  } catch {
    return jsonError('Cuerpo JSON inválido o mal comprimido.', 400);
  }

  const parsedReq = AnalyzeRequestSchema.safeParse(rawBody);
  if (!parsedReq.success) {
    return jsonError(
      parsedReq.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') ||
        'Payload de análisis inválido.',
      400
    );
  }

  const { filename, thesis_topic, sample_size, pages_text, pdf_metadata } = parsedReq.data;
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      const sendEvent = (
        step: string,
        message: string,
        payload: Record<string, unknown> = {}
      ) => {
        if (closed || request.signal.aborted) return;
        const line = `data: ${JSON.stringify({ step, message, payload })}\n\n`;
        controller.enqueue(encoder.encode(line));
      };

      try {
        sendEvent('start', `Iniciando auditoría de '${filename}'...`);

        // Paso 1: Análisis estructural sobre páginas ya extraídas en el navegador
        sendEvent(
          'pdf_parser',
          'Analizando estructura, bibliografía y cruzando citas en el texto...'
        );
        const parsed = parseThesisPages(pages_text, pdf_metadata, thesis_topic);
        const bibCount = parsed.bibliography_entries.length;
        sendEvent(
          'pdf_parser_done',
          `PDF procesado: ${parsed.page_count} págs · ${bibCount} referencias · Norma ${parsed.cross_check.detected_style}.`,
          {
            pages: parsed.page_count,
            bibliography_count: bibCount,
            style: parsed.cross_check.detected_style,
          }
        );

        if (request.signal.aborted) return;

        // Paso 2: Verificación académica y búsqueda web de alta precisión
        sendEvent(
          'verifier',
          `Verificando ${Math.min(sample_size, bibCount)} referencias clave en Crossref, OpenAlex, Semantic Scholar y Web...`
        );
        const verification = await verifyReferencesAndField(parsed, sample_size);
        sendEvent(
          'verifier_done',
          `Muestreo verificado: ${verification.verified_count} confirmadas, ${verification.partial_count} parciales, ${verification.suspect_or_missing_count} sospechosas/no halladas.`,
          {
            sampled: verification.sampled_count,
            verified: verification.verified_count,
            suspect: verification.suspect_or_missing_count,
          }
        );

        if (request.signal.aborted) return;

        // Paso 3: Evaluación de Tutor con Gemini + rotación de API keys
        const keyStatus = getKeyRotator().getStatus();
        const activeModel = getEnv('GEMINI_MODEL')?.trim() || DEFAULT_MODEL;
        sendEvent(
          'evaluator',
          `Evaluando los 6 criterios de tutoría con ${activeModel} (${keyStatus.active_keys} keys activas en rotación)...`
        );
        const evaluation = await evaluateThesis(filename, parsed, verification);
        sendEvent(
          'evaluator_done',
          `Evaluación completada: ${evaluation.overall_score}/10 (${evaluation.overall_verdict}).`
        );

        if (request.signal.aborted) return;

        // Paso 4: Generación de reporte Markdown
        sendEvent('reporter', 'Generando informe final y preguntas de tutoría...');
        const reportMd = generateThesisMarkdownReport(filename, parsed, verification, evaluation);

        const {
          body_excerpt_intro: _i,
          body_excerpt_mid: _m,
          body_excerpt_end: _e,
          ...parsedLight
        } = parsed;

        sendEvent('completed', '¡Auditoría de tesis completada!', {
          filename,
          parsed_thesis: parsedLight,
          verification_results: verification,
          evaluation,
          summary_report: reportMd,
          key_status: getKeyRotator().getStatus(),
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        sendEvent('error', `Error durante el análisis: ${msg}`);
      } finally {
        if (!closed) {
          closed = true;
          controller.close();
        }
      }
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    },
  });
};
