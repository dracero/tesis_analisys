import { describe, expect, it } from 'vitest';
import { getHarnessMetadata, loadHarness } from '../src/lib/harness/loader';

describe('harness-loader', () => {
  it('loads all 7 harness markdown files in exact order and matches Python SHA-256 hash', () => {
    const loaded = loadHarness();
    const meta = getHarnessMetadata();

    expect(loaded.files_loaded).toEqual([
      'system_prompt.md',
      'guardrails.md',
      'tool_guidance.md',
      'memory.md',
      'skills/integridad_y_alucinaciones.md',
      'skills/normas_apa_ieee.md',
      'skills/rubrica_6_pilares.md',
    ]);
    // Hash verificado contra src/harness_loader.py -> get_harness_metadata()['harness_hash']
    expect(loaded.content_hash).toBe('9480bea84850');
    expect(meta.harness_hash).toBe('9480bea84850');
    expect(meta.read_only).toBe(true);
    expect(loaded.composed_system_prompt.length).toBeGreaterThan(2000);
  });
});
