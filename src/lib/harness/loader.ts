import { createHash } from 'node:crypto';
import systemPromptMd from '../../../harness/system_prompt.md?raw';
import guardrailsMd from '../../../harness/guardrails.md?raw';
import toolGuidanceMd from '../../../harness/tool_guidance.md?raw';
import memoryMd from '../../../harness/memory.md?raw';
import integridadMd from '../../../harness/skills/integridad_y_alucinaciones.md?raw';
import normasMd from '../../../harness/skills/normas_apa_ieee.md?raw';
import rubricaMd from '../../../harness/skills/rubrica_6_pilares.md?raw';

export interface LoadedHarness {
  content_hash: string;
  files_loaded: string[];
  composed_system_prompt: string;
}

const HARNESS_FILES: Array<[string, string]> = [
  ['system_prompt.md', systemPromptMd],
  ['guardrails.md', guardrailsMd],
  ['tool_guidance.md', toolGuidanceMd],
  ['memory.md', memoryMd],
  ['skills/integridad_y_alucinaciones.md', integridadMd],
  ['skills/normas_apa_ieee.md', normasMd],
  ['skills/rubrica_6_pilares.md', rubricaMd],
];

let cachedHarness: LoadedHarness | null = null;

export function loadHarness(): LoadedHarness {
  if (cachedHarness) return cachedHarness;

  const sections: string[] = [];
  const loadedNames: string[] = [];
  const hasher = createHash('sha256');

  for (const [rel, raw] of HARNESS_FILES) {
    const text = raw.trim();
    if (!text) continue;
    loadedNames.push(rel);
    hasher.update(rel, 'utf8');
    hasher.update('\0', 'utf8');
    hasher.update(text, 'utf8');
    sections.push(text);
  }

  cachedHarness = {
    content_hash: loadedNames.length > 0 ? hasher.digest('hex').slice(0, 12) : 'empty',
    files_loaded: loadedNames,
    composed_system_prompt: sections.join('\n\n---\n\n'),
  };

  return cachedHarness;
}

export function getHarnessMetadata(): {
  harness_dir: string;
  harness_hash: string;
  files_loaded: string[];
  read_only: boolean;
} {
  const loaded = loadHarness();
  return {
    harness_dir: 'bundled://harness (solo-lectura)',
    harness_hash: loaded.content_hash,
    files_loaded: [...loaded.files_loaded],
    read_only: true,
  };
}
