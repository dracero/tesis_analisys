import type { ParsedThesis, ThesisEvaluation, TutorPillarScore, VerificationResults } from '../schemas';

export function generateThesisMarkdownReport(
  filename: string,
  parsed: ParsedThesis,
  verification: VerificationResults,
  evaluation: ThesisEvaluation
): string {
  const cross = parsed.cross_check;
  const analytics = parsed.analytics;
  const temporal = analytics.temporal;
  const hierarchy = analytics.hierarchy;
  const bulk = verification.bulk_check_summary;

  const lines: string[] = [
    `# 🎓 Informe de Tutoría Académica: ${parsed.title_guess || filename}`,
    `**Archivo:** \`${filename}\` | **Páginas:** ${parsed.page_count ?? 0} | **Norma detectada:** ${cross.detected_style || 'Desconocida'}`,
    `**Calificación Global:** \`${evaluation.overall_score ?? 0}/10\` — **${evaluation.overall_verdict || ''}**\n`,
    '## Resumen Ejecutivo',
    evaluation.executive_summary || '',
    '',
    '---',
    '## 📊 Métricas Rápidas de la Bibliografía',
    `- **Total de referencias en lista final:** ${cross.total_bibliography ?? 0}`,
    `- **Citas detectadas en el texto:** ${cross.total_in_text_citations ?? 0}`,
    `- **Coherencia citas ↔ lista:** ${cross.coherence_score ?? 0}%`,
    `- **Actualidad (últimos 5 años):** ${temporal.last_5_years ?? 0} referencias (${temporal.pct_last_5_years ?? 0}%)`,
    `- **Jerarquía:** Papers/Artículos (${hierarchy.primaria_paper ?? 0}) | Normas/Datasets (${hierarchy.primaria_norma_dataset ?? 0}) | Libros/Manuales (${hierarchy.secundaria_libro_manual ?? 0}) | Web/Blogs/Wiki (${hierarchy.web_blog_wiki ?? 0})`,
  ];

  if (parsed.low_text_warning) {
    lines.push(
      '- ⚠️ **Advertencia:** El PDF tiene muy poco texto extraíble por página (posible documento escaneado sin OCR).'
    );
  }
  if (analytics.duplicate_entries?.length) {
    const dups = analytics.duplicate_entries;
    lines.push(
      `- ⚠️ **Posibles duplicados en bibliografía (${dups.length}):** ${dups.slice(0, 5).join('; ')}`
    );
  }
  if (bulk?.checked_entries) {
    lines.push(
      `- **Chequeo en lote (${bulk.checked_entries} refs con DOI/URL):** ` +
        `DOIs inválidos: ${bulk.invalid_dois?.length ?? 0} | ` +
        `URLs rotas: ${bulk.broken_urls?.length ?? 0} | ` +
        `Retractados: ${bulk.retracted_papers?.length ?? 0}`
    );
    if (bulk.retracted_papers?.length) {
      lines.push(`  - 🚨 **Retractados:** ${bulk.retracted_papers.slice(0, 5).join('; ')}`);
    }
    if (bulk.invalid_dois?.length) {
      lines.push(`  - ❌ **DOIs inválidos:** ${bulk.invalid_dois.slice(0, 5).join('; ')}`);
    }
    if (bulk.broken_urls?.length) {
      lines.push(`  - 🔗 **URLs rotas:** ${bulk.broken_urls.slice(0, 5).join('; ')}`);
    }
  }

  lines.push('', '---', '## 📋 Evaluación por los 6 Criterios del Tutor');

  const pillars: Array<[string, TutorPillarScore]> = [
    ['1. Dominio del Campo', evaluation.dominio_del_campo],
    ['2. Calidad y Jerarquía de las Fuentes', evaluation.calidad_y_jerarquia],
    ['3. Actualidad y Pertinencia', evaluation.actualidad_y_pertinencia],
    ['4. Uso Real de las Fuentes', evaluation.uso_real_de_fuentes],
    ['5. Integridad Académica', evaluation.integridad_academica],
    ['6. Aspectos Formales', evaluation.aspectos_formales],
  ];

  for (const [title, p] of pillars) {
    lines.push(`### ${title} — \`${p.score ?? 0}/10\` (${p.verdict ?? ''})`);
    lines.push(p.summary ?? '');
    if (p.strengths?.length) {
      lines.push('- **Fortalezas:**');
      for (const s of p.strengths) lines.push(`  - ${s}`);
    }
    if (p.findings?.length) {
      lines.push('- **Hallazgos / Alertas:**');
      for (const f of p.findings) lines.push(`  - ${f}`);
    }
    if (p.concrete_recommendations?.length) {
      lines.push('- **Recomendaciones:**');
      for (const r of p.concrete_recommendations) lines.push(`  - ${r}`);
    }
    lines.push('');
  }

  lines.push('---');
  lines.push(
    `## 🔎 Muestreo de Referencias Verificadas (${verification.sampled_count ?? 0} analizadas)`
  );
  for (const ref of verification.verified_references ?? []) {
    lines.push(
      `- **[${ref.status}]** ${ref.first_author} (${ref.year ?? 's/f'}) — *${ref.matched_title || (ref.reference_text || '').slice(0, 90)}*`
    );
    lines.push(`  - Fuente de verificación: ${ref.verification_source} | ${ref.alignment_notes}`);
    if (ref.matched_url) {
      lines.push(`  - Enlace: ${ref.matched_url}`);
    }
  }

  if (evaluation.missing_literature_suggestions?.length) {
    lines.push('\n---\n## 📚 Vacíos Detectados y Bibliografía Sugerida');
    for (const m of evaluation.missing_literature_suggestions) {
      lines.push(`- ${m}`);
    }
  }

  if (evaluation.tutoring_questions?.length) {
    lines.push('\n---\n## 💬 Preguntas para la Reunión de Tutoría');
    for (const q of evaluation.tutoring_questions) {
      lines.push(`- ${q}`);
    }
  }

  if (evaluation.actionable_feedback_for_student?.length) {
    lines.push('\n---\n## ✍️ Devolución Concreta para el Tesista');
    for (const fb of evaluation.actionable_feedback_for_student) {
      lines.push(`- ${fb}`);
    }
  }

  return lines.join('\n');
}
