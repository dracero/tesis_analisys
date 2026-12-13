/**
 * Helpers para leer variables de entorno de forma compatible entre
 * Astro SSR (Vite import.meta.env), Vercel Fluid Compute y Node/Vitest (process.env).
 */

function getImportMetaEnv(): Record<string, string | undefined> {
  try {
    const meta = import.meta as unknown as { env?: Record<string, string | undefined> };
    return meta?.env ?? {};
  } catch {
    return {};
  }
}

export function getEnv(key: string): string | undefined {
  if (typeof process !== 'undefined' && process.env && process.env[key] !== undefined) {
    return process.env[key];
  }
  const metaEnv = getImportMetaEnv();
  return metaEnv[key];
}

export function getAllEnvEntries(): Array<[string, string]> {
  const merged = new Map<string, string>();
  const metaEnv = getImportMetaEnv();
  for (const [k, v] of Object.entries(metaEnv)) {
    if (typeof v === 'string') {
      merged.set(k, v);
    }
  }
  if (typeof process !== 'undefined' && process.env) {
    for (const [k, v] of Object.entries(process.env)) {
      if (typeof v === 'string') {
        merged.set(k, v);
      }
    }
  }
  return Array.from(merged.entries());
}
