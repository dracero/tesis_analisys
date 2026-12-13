import type { APIRoute } from 'astro';
import { getHarnessMetadata } from '../../../lib/harness/loader';
import { jsonOk } from '../../../lib/http/body';

export const prerender = false;

export const GET: APIRoute = async () => {
  return jsonOk({
    read_only: true,
    mode: 'vercel-readonly',
    message:
      'En producción el harness es solo-lectura (versionado en Git). Ejecutá las optimizaciones localmente con `npm run harness:offline`.',
    harness: getHarnessMetadata(),
    fixtures_count: 0,
    fixtures: [],
    backups_count: 0,
    latest_backup: null,
    job: {
      state: 'idle',
      started_at: null,
      finished_at: null,
      rounds_total: 0,
      rounds_completed: 0,
      last_results: [],
      error: null,
    },
    recent_runs: [],
  });
};
