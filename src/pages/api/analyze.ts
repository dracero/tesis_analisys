import type { APIRoute } from 'astro';
import { evaluateThesis } from '../../lib/evaluator';
import { jsonError, jsonOk, parseJsonBody } from '../../lib/http/body';
import { getKeyRotator } from '../../lib/key-manager';
import { parseThesisPages } from '../../lib/pdf/thesis-parser';
import { generateThesisMarkdownReport } from '../../lib/reporter/markdown';
import { AnalyzeRequestSchema } from '../../lib/schemas';
import { verifyReferencesAndField } from '../../lib/verifier';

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
  const parsed = parseThesisPages(pages_text, pdf_metadata, thesis_topic);
  const verification = await verifyReferencesAndField(parsed, sample_size);
  const evaluation = await evaluateThesis(filename, parsed, verification);
  const reportMd = generateThesisMarkdownReport(filename, parsed, verification, evaluation);

  const {
    body_excerpt_intro: _i,
    body_excerpt_mid: _m,
    body_excerpt_end: _e,
    ...parsedLight
  } = parsed;

  return jsonOk({
    filename,
    parsed_thesis: parsedLight,
    verification_results: verification,
    evaluation,
    summary_report: reportMd,
    key_status: getKeyRotator().getStatus(),
  });
};
