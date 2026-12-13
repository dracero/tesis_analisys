import { afterEach, describe, expect, it } from 'vitest';
import {
  GeminiKeyRotator,
  getGeminiKeys,
  isAuthError,
  isNonRetryablePayloadError,
  isQuotaError,
  maskKey,
  redactKeys,
} from '../src/lib/key-manager';

describe('key-manager', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('recovers and deduplicates keys from multiple env formats while ignoring placeholders', () => {
    process.env.GEMINI_API_KEY = 'tu_api_key_aqui';
    process.env.GEMINI_API_KEYS = 'AIzaKeyOne12345, AIzaKeyTwo67890';
    process.env.GEMINI_API_KEY_1 = 'AIzaKeyTwo67890';
    process.env.GEMINI_API_KEY_2 = 'AIzaKeyThreeABCDE';

    const keys = getGeminiKeys();
    expect(keys).toEqual(['AIzaKeyOne12345', 'AIzaKeyTwo67890', 'AIzaKeyThreeABCDE']);
  });

  it('rotates keys round-robin, handles 429 cooldowns, and excludes 401/403 invalid keys', () => {
    const keys = ['AIzaAlpha111111', 'AIzaBeta222222', 'AIzaGamma333333'];
    const rotator = new GeminiKeyRotator(60, () => keys);

    const first = rotator.nextOrderedKeys().map(([, k]) => k);
    expect(first).toEqual(['AIzaAlpha111111', 'AIzaBeta222222', 'AIzaGamma333333']);

    const second = rotator.nextOrderedKeys().map(([, k]) => k);
    expect(second).toEqual(['AIzaBeta222222', 'AIzaGamma333333', 'AIzaAlpha111111']);

    rotator.reportRateLimit('AIzaBeta222222', 120);
    rotator.reportInvalid('AIzaGamma333333');

    const status = rotator.getStatus();
    expect(status).toEqual({
      total_keys: 3,
      active_keys: 1,
      cooldown_keys: 1,
      invalid_keys: 1,
    });

    const third = rotator.nextOrderedKeys().map(([, k]) => k);
    expect(third).toEqual(['AIzaAlpha111111']);

    rotator.reportSuccess('AIzaBeta222222');
    expect(rotator.getStatus().active_keys).toBe(2);
  });

  it('masks and redacts secrets and classifies errors accurately', () => {
    process.env.GEMINI_API_KEY = 'AIzaSecretKeyValue1234';
    expect(maskKey('AIzaSecretKeyValue1234')).toBe('AIzaSe...1234');
    expect(redactKeys('Error using key AIzaSecretKeyValue1234 in request')).toBe(
      'Error using key AIzaSe...1234 in request'
    );

    expect(isQuotaError('429 RESOURCE_EXHAUSTED: quota exceeded')).toBe(true);
    expect(isAuthError('403 PERMISSION_DENIED: API_KEY_INVALID')).toBe(true);
    expect(isNonRetryablePayloadError('400 INVALID_ARGUMENT: context_length')).toBe(true);
  });
});
