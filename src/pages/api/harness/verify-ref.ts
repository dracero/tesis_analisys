import type { APIRoute } from 'astro';
import { jsonError, jsonOk, parseJsonBody } from '../../../lib/http/body';
import { VerifyRefRequestSchema } from '../../../lib/schemas';
import { verifySingleReferenceLight } from '../../../lib/verifier/academic-apis';

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  let rawBody: unknown;
  try {
    rawBody = await parseJsonBody(request);
  } catch {
    return jsonError('Cuerpo JSON inválido.', 400);
  }

  const parsed = VerifyRefRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonError('Indicá query o doi válidos.', 400);
  }

  const query = parsed.data.query.trim();
  const doi = parsed.data.doi.trim();
  if (!query && !doi) {
    return jsonError('Indicá query o doi para verificar.', 400);
  }

  const result = await verifySingleReferenceLight(query, doi);
  return jsonOk(result);
};
