import { gunzipSync } from 'node:zlib';

export async function parseJsonBody(request: Request): Promise<unknown> {
  const encoding = (request.headers.get('content-encoding') ?? '').toLowerCase();
  if (encoding.includes('gzip')) {
    const buf = Buffer.from(await request.arrayBuffer());
    const decompressed = gunzipSync(buf).toString('utf8');
    return JSON.parse(decompressed);
  }
  return await request.json();
}

export function jsonError(detail: string, status = 400): Response {
  return new Response(JSON.stringify({ detail }), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

export function jsonOk(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}
