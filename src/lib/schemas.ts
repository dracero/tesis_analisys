import { z } from 'zod';

export const SourceCategorySchema = z.enum([
  'primaria_paper',
  'primaria_norma_dataset',
  'secundaria_libro_manual',
  'web_blog_wiki',
  'otra',
]);
export type SourceCategory = z.infer<typeof SourceCategorySchema>;

export const DetectedStyleSchema = z.enum(['APA', 'IEEE', 'Mixta', 'Desconocida']);
export type DetectedStyle = z.infer<typeof DetectedStyleSchema>;

export const VerificationStatusSchema = z.enum([
  'VERIFICADA',
  'PARCIAL',
  'NO_ENCONTRADA',
  'SOSPECHOSA',
]);
export type VerificationStatus = z.infer<typeof VerificationStatusSchema>;

export const FieldLiteratureCategorySchema = z.enum(['fundacional', 'debate_actual']);
export type FieldLiteratureCategory = z.infer<typeof FieldLiteratureCategorySchema>;

export const PillarVerdictSchema = z.enum([
  'Sólido',
  'Aceptable',
  'Requiere mejoras',
  'Crítico',
]);
export type PillarVerdict = z.infer<typeof PillarVerdictSchema>;

export const ExistenceVerdictSchema = z.enum([
  'Confirmada',
  'Dudosa / Posible alucinación',
  'No verificable',
]);
export type ExistenceVerdict = z.infer<typeof ExistenceVerdictSchema>;

export const OverallVerdictSchema = z.enum([
  'Aprobada / Sólida',
  'Aprobada con observaciones',
  'Requiere revisión profunda',
  'Riesgo de integridad / Rechazo',
]);
export type OverallVerdict = z.infer<typeof OverallVerdictSchema>;

export const BibliographyEntrySchema = z.object({
  index_num: z.number().int().nullable().default(null),
  raw_text: z.string(),
  first_author: z.string().default(''),
  year: z.number().int().nullable().default(null),
  title: z.string().default(''),
  doi: z.string().nullable().default(null),
  url: z.string().nullable().default(null),
  source_category: SourceCategorySchema.default('otra'),
  formal_issues: z.array(z.string()).default([]),
  cited_in_text: z.boolean().default(false),
  citation_count_in_text: z.number().int().default(0),
  cited_sections: z.array(z.string()).default([]),
  has_secondary_citation: z.boolean().default(false),
  context_snippets: z.array(z.string()).default([]),
});
export type BibliographyEntry = z.infer<typeof BibliographyEntrySchema>;

export const CitationCrossCheckSchema = z.object({
  detected_style: DetectedStyleSchema.default('Desconocida'),
  total_bibliography: z.number().int().default(0),
  total_in_text_citations: z.number().int().default(0),
  cited_but_not_listed: z.array(z.string()).default([]),
  listed_but_not_cited: z.array(z.string()).default([]),
  coherence_score: z.number().default(0),
});
export type CitationCrossCheck = z.infer<typeof CitationCrossCheckSchema>;

export const VerifiedReferenceSchema = z.object({
  reference_text: z.string(),
  first_author: z.string().default(''),
  year: z.number().int().nullable().default(null),
  doi: z.string().nullable().default(null),
  url: z.string().nullable().default(null),
  status: VerificationStatusSchema.default('NO_ENCONTRADA'),
  matched_title: z.string().default(''),
  matched_authors: z.string().default(''),
  matched_year: z.number().int().nullable().default(null),
  matched_url: z.string().default(''),
  verification_source: z.string().default(''),
  venue: z.string().default(''),
  source_type: z.string().default(''),
  cited_by_count: z.number().int().nullable().default(null),
  is_retracted: z.boolean().default(false),
  abstract_or_excerpt: z.string().default(''),
  thesis_claim_context: z.string().default(''),
  alignment_notes: z.string().default(''),
});
export type VerifiedReference = z.infer<typeof VerifiedReferenceSchema>;

export const FieldLiteratureItemSchema = z.object({
  title: z.string(),
  authors: z.string().default(''),
  year: z.number().int().nullable().default(null),
  source: z.string().default(''),
  url: z.string().default(''),
  snippet: z.string().default(''),
  category: FieldLiteratureCategorySchema.default('debate_actual'),
  already_in_thesis: z.boolean().default(false),
});
export type FieldLiteratureItem = z.infer<typeof FieldLiteratureItemSchema>;

export const TutorPillarScoreSchema = z.object({
  score: z.number().min(0).max(10).describe('Puntaje de 0 a 10'),
  verdict: PillarVerdictSchema.default('Aceptable'),
  summary: z.string().describe('Síntesis evaluativa del criterio'),
  strengths: z.array(z.string()).default([]).describe('Aspectos positivos detectados'),
  findings: z.array(z.string()).default([]).describe('Debilidades, riesgos o hallazgos concretos'),
  concrete_recommendations: z.array(z.string()).default([]).describe('Acciones concretas de mejora'),
});
export type TutorPillarScore = z.infer<typeof TutorPillarScoreSchema>;

export const ReferenceAlignmentReviewSchema = z.object({
  reference_short: z.string().describe('Autor/Año o título breve de la referencia muestreada'),
  existence_verdict: ExistenceVerdictSchema.default('Confirmada'),
  claim_alignment: z.string().describe('Si el contenido real respalda lo que el tesista afirma'),
});
export type ReferenceAlignmentReview = z.infer<typeof ReferenceAlignmentReviewSchema>;

export const ThesisEvaluationSchema = z.object({
  overall_score: z.number().min(0).max(10),
  overall_verdict: OverallVerdictSchema,
  executive_summary: z.string(),
  dominio_del_campo: TutorPillarScoreSchema,
  calidad_y_jerarquia: TutorPillarScoreSchema,
  actualidad_y_pertinencia: TutorPillarScoreSchema,
  uso_real_de_fuentes: TutorPillarScoreSchema,
  integridad_academica: TutorPillarScoreSchema,
  aspectos_formales: TutorPillarScoreSchema,
  sampled_reference_reviews: z.array(ReferenceAlignmentReviewSchema).default([]),
  missing_literature_suggestions: z
    .array(z.string())
    .default([])
    .describe("Vacíos concretos detectados (ej: 'Falta incorporar trabajos sobre X')"),
  tutoring_questions: z
    .array(z.string())
    .default([])
    .describe('Preguntas concretas para la reunión de tutoría'),
  actionable_feedback_for_student: z
    .array(z.string())
    .default([])
    .describe('Devolución estructurada para el tesista'),
});
export type ThesisEvaluation = z.infer<typeof ThesisEvaluationSchema>;

export const BibAnalyticsSchema = z.object({
  temporal: z.object({
    last_5_years: z.number().int(),
    pct_last_5_years: z.number(),
    years_6_to_10: z.number().int(),
    older_than_10: z.number().int(),
    no_year: z.number().int(),
    by_year: z.record(z.string(), z.number().int()),
  }),
  hierarchy: z.object({
    primaria_paper: z.number().int(),
    primaria_norma_dataset: z.number().int(),
    secundaria_libro_manual: z.number().int(),
    web_blog_wiki: z.number().int(),
    otra: z.number().int(),
  }),
  top_authors: z.array(
    z.object({
      author: z.string(),
      count: z.number().int(),
    })
  ),
  formal_issues_count: z.number().int(),
  secondary_citations_count: z.number().int().default(0),
  duplicate_entries: z.array(z.string()).default([]),
  formal_consistency_notes: z.array(z.string()).default([]),
});
export type BibAnalytics = z.infer<typeof BibAnalyticsSchema>;

export const ParsedThesisSchema = z.object({
  title_guess: z.string(),
  topic_hint: z.string(),
  page_count: z.number().int(),
  total_chars: z.number().int(),
  low_text_warning: z.boolean(),
  sections_summary: z.record(z.string(), z.string()),
  body_excerpt_intro: z.string().optional(),
  body_excerpt_mid: z.string().optional(),
  body_excerpt_end: z.string().optional(),
  bibliography_entries: z.array(BibliographyEntrySchema),
  cross_check: CitationCrossCheckSchema,
  analytics: BibAnalyticsSchema,
});
export type ParsedThesis = z.infer<typeof ParsedThesisSchema>;

export const BulkCheckSummarySchema = z.object({
  total_entries: z.number().int(),
  checked_entries: z.number().int(),
  dois_checked: z.number().int(),
  invalid_dois: z.array(z.string()),
  retracted_papers: z.array(z.string()),
  urls_checked: z.number().int(),
  broken_urls: z.array(z.string()),
  venues_detected: z.array(z.string()),
});
export type BulkCheckSummary = z.infer<typeof BulkCheckSummarySchema>;

export const VerificationResultsSchema = z.object({
  sampled_count: z.number().int(),
  verified_count: z.number().int(),
  partial_count: z.number().int(),
  suspect_or_missing_count: z.number().int(),
  verified_references: z.array(VerifiedReferenceSchema),
  field_literature: z.array(FieldLiteratureItemSchema),
  bulk_check_summary: BulkCheckSummarySchema,
});
export type VerificationResults = z.infer<typeof VerificationResultsSchema>;

export const AnalyzeRequestSchema = z.object({
  filename: z.string().min(1).max(260),
  thesis_topic: z.string().max(500).optional().default(''),
  sample_size: z.coerce.number().int().min(5).max(10).optional().default(8),
  pages_text: z.array(z.string()).min(1).max(1500),
  pdf_metadata: z.record(z.string(), z.unknown()).optional().default({}),
});
export type AnalyzeRequest = z.infer<typeof AnalyzeRequestSchema>;

export const VerifyRefRequestSchema = z.object({
  query: z.string().optional().default(''),
  doi: z.string().optional().default(''),
});
export type VerifyRefRequest = z.infer<typeof VerifyRefRequestSchema>;
