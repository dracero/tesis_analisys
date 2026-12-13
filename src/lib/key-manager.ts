import { getAllEnvEntries, getEnv } from './env';

const PLACEHOLDER_PREFIXES = ['tu_api_key', 'your_api_key', 'changeme', 'xxx'];

export interface KeyPoolStatus {
  total_keys: number;
  active_keys: number;
  cooldown_keys: number;
  invalid_keys: number;
}

export function parseKeyList(rawValue: string | undefined): string[] {
  if (!rawValue) return [];
  return rawValue
    .split(/[,;\n\r]+/)
    .map((p) => p.trim())
    .filter(Boolean);
}

export function isValidKeyCandidate(value: string): boolean {
  if (!value) return false;
  const lowered = value.toLowerCase();
  return !PLACEHOLDER_PREFIXES.some((prefix) => lowered.startsWith(prefix));
}

export function getGeminiKeys(): string[] {
  const candidates: string[] = [];

  candidates.push(...parseKeyList(getEnv('GEMINI_API_KEYS')));
  candidates.push(...parseKeyList(getEnv('GEMINI_API_KEY')));
  candidates.push(...parseKeyList(getEnv('GOOGLE_API_KEY')));

  const numberedVars: Array<[number, string]> = [];
  for (const [envName, envVal] of getAllEnvEntries()) {
    const match = /^(?:GEMINI|GOOGLE)_API_KEY_(\d+)$/.exec(envName);
    if (match && envVal) {
      numberedVars.push([Number.parseInt(match[1], 10), envVal]);
    }
  }

  numberedVars.sort((a, b) => a[0] - b[0]);
  for (const [, val] of numberedVars) {
    candidates.push(...parseKeyList(val));
  }

  const seen = new Set<string>();
  const uniqueKeys: string[] = [];
  for (const key of candidates) {
    if (isValidKeyCandidate(key) && !seen.has(key)) {
      seen.add(key);
      uniqueKeys.push(key);
    }
  }

  return uniqueKeys;
}

export function maskKey(apiKey: string): string {
  if (apiKey.length <= 10) return '***';
  return `${apiKey.slice(0, 6)}...${apiKey.slice(-4)}`;
}

export function redactKeys(text: string): string {
  if (!text) return text;
  let sanitized = text;
  for (const key of getGeminiKeys()) {
    if (sanitized.includes(key)) {
      sanitized = sanitized.split(key).join(maskKey(key));
    }
  }
  return sanitized;
}

export class GeminiKeyRotator {
  private keys: string[] = [];
  private cursor = 0;
  private cooldowns = new Map<string, number>();
  private invalidKeys = new Set<string>();
  private readonly defaultCooldownSeconds: number;
  private readonly keyProvider: () => string[];

  constructor(defaultCooldownSeconds = 60, keyProvider: () => string[] = getGeminiKeys) {
    this.defaultCooldownSeconds = defaultCooldownSeconds;
    this.keyProvider = keyProvider;
  }

  private syncKeys(): void {
    const current = this.keyProvider();
    const same =
      current.length === this.keys.length && current.every((k, idx) => k === this.keys[idx]);

    if (!same) {
      this.keys = [...current];
      this.cursor = 0;
      const validSet = new Set(current);
      for (const k of Array.from(this.cooldowns.keys())) {
        if (!validSet.has(k)) this.cooldowns.delete(k);
      }
      for (const k of Array.from(this.invalidKeys)) {
        if (!validSet.has(k)) this.invalidKeys.delete(k);
      }
    }
  }

  nextOrderedKeys(includeCooling = false): Array<[number, string]> {
    this.syncKeys();
    const n = this.keys.length;
    if (n === 0) return [];

    const now = Date.now() / 1000;
    for (const [k, until] of Array.from(this.cooldowns.entries())) {
      if (now >= until) {
        this.cooldowns.delete(k);
      }
    }

    const start = this.cursor % n;
    this.cursor = (this.cursor + 1) % n;

    const healthy: Array<[number, string]> = [];
    const cooling: Array<[number, number, string]> = [];

    for (let offset = 0; offset < n; offset++) {
      const idx = (start + offset) % n;
      const key = this.keys[idx];
      if (this.invalidKeys.has(key)) continue;

      const cooldownUntil = this.cooldowns.get(key);
      if (cooldownUntil !== undefined) {
        cooling.push([cooldownUntil, idx, key]);
      } else {
        healthy.push([idx + 1, key]);
      }
    }

    if (healthy.length > 0) return healthy;
    if (includeCooling) {
      cooling.sort((a, b) => a[0] - b[0]);
      return cooling.map(([, idx, key]) => [idx + 1, key]);
    }
    return [];
  }

  reportRateLimit(apiKey: string, cooldownSeconds?: number): void {
    const envVal = Number.parseFloat(getEnv('GEMINI_KEY_COOLDOWN_SECONDS') ?? '');
    const waitS =
      cooldownSeconds ?? (Number.isFinite(envVal) ? envVal : this.defaultCooldownSeconds);
    this.cooldowns.set(apiKey, Date.now() / 1000 + Math.max(1, waitS));
    console.warn(
      `API key ${maskKey(apiKey)} en cooldown por ${Math.round(waitS)}s tras límite de cuota.`
    );
  }

  reportInvalid(apiKey: string): void {
    this.invalidKeys.add(apiKey);
    console.error(
      `API key ${maskKey(apiKey)} rechazada por autenticación (401/403); excluida de la rotación.`
    );
  }

  reportSuccess(apiKey: string): void {
    this.cooldowns.delete(apiKey);
  }

  getStatus(): KeyPoolStatus {
    this.syncKeys();
    const now = Date.now() / 1000;
    let active = 0;
    let cooling = 0;
    let invalid = 0;

    for (const key of this.keys) {
      if (this.invalidKeys.has(key)) {
        invalid += 1;
      } else {
        const until = this.cooldowns.get(key);
        if (until !== undefined && now < until) {
          cooling += 1;
        } else {
          active += 1;
        }
      }
    }

    return {
      total_keys: this.keys.length,
      active_keys: active,
      cooldown_keys: cooling,
      invalid_keys: invalid,
    };
  }
}

const _rotator = new GeminiKeyRotator();

export function getKeyRotator(): GeminiKeyRotator {
  return _rotator;
}

export function isQuotaError(errMsg: string): boolean {
  const lowered = errMsg.toLowerCase();
  return ['429', 'resource_exhausted', 'quota', 'rate limit', 'too many requests'].some((tok) =>
    lowered.includes(tok)
  );
}

export function isAuthError(errMsg: string): boolean {
  const lowered = errMsg.toLowerCase();
  return [
    '401',
    '403',
    'api_key_invalid',
    'api key not valid',
    'invalid api key',
    'permission_denied',
    'expired',
    'unauthenticated',
  ].some((tok) => lowered.includes(tok));
}

export function isNonRetryablePayloadError(errMsg: string): boolean {
  const lowered = errMsg.toLowerCase();
  return ['400', 'invalid_argument', 'validationerror', 'context_length'].some((tok) =>
    lowered.includes(tok)
  );
}
