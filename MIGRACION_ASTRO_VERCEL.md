# Plan de Migración 100% a Astro + Vercel (`tesis_analisys`)

Documento de tareas accionable para migrar el proyecto completo desde la arquitectura actual (FastAPI + LangGraph + Crawl4AI/Playwright + Astro estático) hacia una aplicación **100% Astro SSR en TypeScript** desplegada en **Vercel** sobre **Node.js (Fluid Compute)**.

---

## 1. Resumen Ejecutivo y Decisiones de Arquitectura

### Stack Objetivo
- **Framework:** Astro (`astro` v7.x) en modo **SSR** (`output: 'server'`) con adaptador oficial `@astrojs/vercel`.
- **Runtime:** Node.js 22+ / 26 LTS en **Vercel Fluid Compute** (`maxDuration: 300` por defecto en todos los planes; streaming SSE nativo mediante `ReadableStream` sin necesidad de Edge runtime).
- **Lenguaje y Validación:** TypeScript estricto + `zod` para esquemas estructurados y validación de payloads.
- **LLM:** `@google/genai` o Vercel AI SDK (`ai` + `@ai-sdk/google` / AI Gateway) con generación estructurada vía Zod y rotación de múltiples API keys.

### Decisiones de Arquitectura Confirmadas
1. **PDFs > 4.5 MB (Extracción en el navegador):**
   Vercel Functions limita el cuerpo de request/response a **4.5 MB** (mientras que el sistema actual acepta PDFs de hasta 50 MB). Para resolverlo sin costos extra ni subidas pesadas, el navegador extraerá el texto página por página y los metadatos del PDF usando `pdfjs-dist` (con Web Worker y ordenamiento visual por coordenadas equivalente a `fitz.Page.get_text("text", sort=True)`). Luego enviará un payload JSON liviano (`pages_text`, `pdf_metadata`, `filename`, `thesis_topic`, `sample_size`) a `/api/analyze/stream`.
   *(Nota opcional a futuro: si en algún momento se quisiera almacenar el PDF binario original en servidor, se usaría subida directa desde cliente a **Vercel Blob**).*

2. **Panel Harness² en modo solo-lectura en producción:**
   El ciclo de evolución `Propose -> Probe -> Compose`, la promoción a `./harness/`, los backups y el rollback en disco (`harness_runs/`) se mantienen **estrictamente como flujo local/CLI + Git** (usando los scripts existentes o su equivalente CLI en TypeScript). En Vercel (donde el filesystem es inmutable en tiempo de ejecución), los archivos `harness/*.md` y `harness/skills/*.md` se empaquetan en solo-lectura mediante imports `?raw` de Vite, `GET /api/harness/status` devuelve `{ read_only: true, harness_hash, files_loaded }`, y la UI oculta o deshabilita los botones de mutación (`optimize`, `promote`, `rollback`) cuando detecta `read_only: true`.

3. **Búsqueda Web y Extracción de Evidencia de Alta Precisión y Calidad:**
   En lugar de `ddgs` y `Crawl4AI + Playwright` (Chromium local), se implementa un pipeline en 3 capas especializado en precisión académica:
   - **APIs Académicas Primarias (gratuitas, estructuradas y autoritativas):**
     - **Crossref** (DOIs, metadatos, conteo de citas, detección de retracciones en `update-to`).
     - **OpenAlex** (reconstrucción de `abstract_inverted_index`, `is_retracted`, literatura fundacional y debates de los últimos 5 años, *polite pool* con header/parámetro `mailto`).
     - **Semantic Scholar Graph API** (con soporte opcional de `SEMANTIC_SCHOLAR_API_KEY` para evitar throttling y obtener abstracts/venues confiables).
   - **Búsqueda Web de Alta Precisión (reemplazo de `ddgs`):** Interfaz conectable `WebSearchProvider` en TypeScript con **Tavily Search API** (`TAVILY_API_KEY`, `search_depth: "advanced"`) como proveedor principal recomendado —para libros sin DOI, normas/leyes, repositorios institucionales y estado del arte reciente en español—, junto con adaptadores opcionales para **Brave Search API**, **Serper (Google Search)** o **Exa** como alternativas o respaldos.
   - **Extracción de Contenido Web de Alta Calidad (reemplazo de `Crawl4AI + Playwright`):** Pipeline en 2 niveles para referencias que no tienen abstract en las APIs académicas:
     - **Nivel 1 (rápido y gratuito):** `fetch()` directo + extracción limpia con `@mozilla/readability` + `linkedom`, manteniendo los filtros anti-ruido (`_BAD_PAGE_PATTERNS`: 404, Cloudflare, CAPTCHA, muros de login) y validación de relevancia por tokens de la referencia.
     - **Nivel 2 (fallback de alta precisión para SPAs/JS/PDFs web):** Servicio contenedor privado en Python con **Crawl4AI + Playwright (`services/crawler/Dockerfile.vercel`)** conectado por **Vercel Services** (`CRAWL4AI_INTERNAL_URL`), manteniendo **Firecrawl API** (`FIRECRAWL_API_KEY`) o **Jina Reader** (`https://r.jina.ai/<url>`) como respaldos opcionales si el servicio contenedor no está activo en desarrollo local.

---

## 2. Arquitectura Objetivo y Mapa de Migración

| Origen Actual (Python / Astro estático) | Destino Nuevo (Astro SSR + TypeScript) | Notas clave |
| --- | --- | --- |
| `frontend/astro.config.mjs` | `astro.config.mjs` (en raíz o unificado) | `output: 'server'`, `adapter: vercel({ maxDuration: 300 })`, eliminar proxy Vite a `:8000` |
| *(nuevo)* | `vercel.ts` (o `vercel.json`) | Configuración tipada con `@vercel/config` (`maxDuration`, headers/runtime) |
| `src/state.py` | `src/lib/schemas.ts` | Modelos Pydantic migrados a esquemas `zod` + tipos inferidos TS |
| `src/key_manager.py` | `src/lib/key-manager.ts` | `GeminiKeyRotator` singleton (round-robin, cooldown 429, invalidación 401/403, `maskKey`, `redactKeys`) |
| `src/agents/pdf_parser.py` (extracción PyMuPDF) | `src/lib/browser/pdf-extractor.ts` | Extracción en cliente con `pdfjs-dist` respetando orden visual por coordenadas Y/X |
| `src/agents/pdf_parser.py` (análisis estructural) | `src/lib/pdf/thesis-parser.ts` | Port 1:1 de regex de bibliografía, APA/IEEE, cruce de citas, citas secundarias, duplicados y analíticas |
| `src/agents/verifier.py` | `src/lib/verifier/` (`academic-apis.ts`, `web-search.ts`, `content-extractor.ts`, `index.ts`) | Verificación paralela con `p-limit`, normalización Unicode, chequeo en lote (hasta 60 DOIs/URLs) |
| `src/harness_loader.py` | `src/lib/harness/loader.ts` | Carga en memoria vía imports `?raw` de `harness/*.md` + `harness/skills/*.md` y hash SHA-256 |
| `src/agents/evaluator.py` | `src/lib/evaluator/index.ts` | Prompt del tutor + salida estructurada Zod + rotación de keys + fallback heurístico determinístico |
| `src/agents/reporter.py` | `src/lib/reporter/markdown.ts` | Generación exacta del informe Markdown de tutoría |
| `server.py` (`GET /api/config`) | `src/pages/api/config.ts` | Estado del pool de claves Gemini, modelo activo, proveedores web configurados y metadata del harness |
| `server.py` (`POST /api/analyze/stream`) | `src/pages/api/analyze/stream.ts` | Endpoint SSE nativo con `ReadableStream` (`start`, `pdf_parser`, `verifier`, `evaluator`, `reporter`, `completed`) |
| `server.py` (`POST /api/analyze`) | `src/pages/api/analyze.ts` | Endpoint REST JSON síncrono reutilizando el mismo pipeline |
| `server.py` (`/api/harness/status`) | `src/pages/api/harness/status.ts` | Modo solo-lectura en Vercel (`read_only: true`, hash, archivos cargados) |
| `server.py` + `harness/scripts/verify_single_ref.py` | `src/pages/api/harness/verify-ref.ts` | Verificación puntual vía Crossref/OpenAlex/Semantic Scholar |
| `frontend/src/pages/index.astro` + `Header.astro` | `src/pages/index.astro` + `src/components/Header.astro` | Integración de `pdfjs-dist` antes del `fetch`, progreso local, modo read-only de Harness² |
| `scripts/harness2_offline.py` + `scripts/optimize_harness.py` | Mantener en `scripts/` (solo uso local/CLI) | No se despliega en Vercel; los cambios aprobados se versionan en Git bajo `harness/` |

---

## 3. Comparativa Rápida para Búsqueda Web y Extracción de Alta Calidad

### Búsqueda Web (reemplazo de `ddgs`)

| Proveedor | Calidad Académica / Web | Latencia y Estabilidad | Cuota / Costo Referencial | Cuándo elegirlo |
| --- | --- | --- | --- | --- |
| **Tavily** *(Recomendado principal)* | Muy alta (`search_depth: "advanced"`, `include_raw_content`, snippets limpios orientados a RAG/IA) | Baja-media, API estable | Plan gratuito mensual (~1,000 créditos) + pago por uso | Mejor balance calidad/simplicidad para referencias no indexadas y debates recientes en español |
| **Exa** | Excelente en papers, blogs técnicos y búsqueda semántica/neural | Media | Crédito inicial gratuito + pago por uso | Ideal si se priorizan repositorios técnicos, preprints y artículos de investigación |
| **Serper (Google Search)** | Cobertura máxima (índice completo de Google, ideal para PDFs universitarios y Google Scholar/repositorios locales) | Muy baja (~300–600 ms) | Créditos iniciales gratuitos + muy económico por 1k queries | Mejor opción cuando abundan tesis de repositorios regionales, leyes o normas locales |
| **Brave Search API** | Buena calidad web general, independiente de Google/Bing | Baja | Tier gratuito acotado + planes por 1k queries | Alternativa sólida sin dependencia de Google |

### Extracción de Contenido de URLs (reemplazo de `Crawl4AI + Playwright`)

| Estrategia | Cobertura | Velocidad / Peso en Vercel | Trade-offs |
| --- | --- | --- | --- |
| **Nivel 1: `fetch` + `@mozilla/readability` + `linkedom`** | HTML estático, OJS/SciELO/Redalyc simples, blogs técnicos | Muy rápida (< 1 s), ~0 overhead en bundle | No ejecuta JavaScript en SPAs ni supera protecciones anti-bot |
| **Nivel 2A: Firecrawl API** *(Recomendado fallback)* | SPAs con JS, portales académicos dinámicos, extracción a Markdown limpio | 1–4 s vía API externa, 0 MB en bundle | Requiere `FIRECRAWL_API_KEY` (plan gratuito limitado) |
| **Nivel 2B: Jina Reader (`r.jina.ai`)** *(Fallback simple/alternativo)* | Páginas JS y PDFs en línea convertidos a Markdown | 1–3 s, funciona sin API key con límite bajo o con `JINA_API_KEY` | Menor control de reintentos/timeouts finos que Firecrawl |
| **Alternativa self-hosted: `playwright-core` + `@sparticuz/chromium`** | Máxima compatibilidad JS local sin API externa | Lenta en arranque frío (2–5 s) + requiere `VERCEL_SUPPORT_LARGE_FUNCTIONS=1` y más RAM | Mayor complejidad de mantenimiento y costo de memoria/CPU en Fluid Compute |

**Combo recomendado por defecto:** `Crossref + OpenAlex + Semantic Scholar` -> `Tavily (advanced)` para búsqueda web -> `Readability + linkedom` (Nivel 1) con fallback automático a `Firecrawl` o `Jina Reader` (Nivel 2).

---

## 4. Plan de Tareas por Fases

### Fase 0: Unificación del Proyecto Astro y Configuración Vercel
- [x] Decidir estructura de carpetas: promover el proyecto Astro a la raíz del repositorio (migrando `frontend/src` -> `src/` y eliminando `frontend/`) manteniendo scripts locales de Harness² en `scripts/` / `harness/` excluidos vía `.vercelignore`.
- [x] Instalar `@astrojs/vercel` (`^12.0.1`) y configurar `astro.config.mjs` con `output: 'server'` y `adapter: vercel({ maxDuration: 300 })` (usando `@tailwindcss/vite` + `tailwindcss@^4.1.0` para compatibilidad limpia con Astro 7).
- [x] Crear `vercel.json` y `.vercelignore` especificando `framework: 'astro'`, `buildCommand: 'npm run build'` y `"engines": { "node": ">=22.0.0" }` en `package.json`.
- [x] Instalar dependencias base de producción: `zod`, `@google/genai`, `pdfjs-dist`, `p-limit`, `@mozilla/readability`, `linkedom`.
- [x] Instalar dependencias de desarrollo/test: `typescript`, `vitest`, `@types/node`, `@astrojs/check`.
- [x] Eliminar la configuración de proxy `/api -> http://127.0.0.1:8000` en `astro.config.mjs` y actualizar `package.json` (`dev`, `build`, `preview`, `check`, `test`).

### Fase 1: Esquemas de Datos (`zod`) y Rotador de API Keys
- [x] Crear `src/lib/schemas.ts` portando todos los modelos de `src/state.py`:
  - `BibliographyEntrySchema`
  - `CitationCrossCheckSchema`
  - `VerifiedReferenceSchema`
  - `FieldLiteratureItemSchema`
  - `TutorPillarScoreSchema`
  - `ReferenceAlignmentReviewSchema`
  - `ThesisEvaluationSchema`
  - `AnalyzeRequestSchema` (para el payload extraído en navegador: `filename`, `thesis_topic`, `sample_size`, `pages_text: string[]`, `pdf_metadata`).
- [x] Crear `src/lib/key-manager.ts` portando `src/key_manager.py`:
  - Lectura de `GEMINI_API_KEYS`, `GEMINI_API_KEY`, `GOOGLE_API_KEY` y variables numeradas `GEMINI_API_KEY_1..N` / `GOOGLE_API_KEY_1..N`.
  - Descarte de placeholders (`tu_api_key`, `your_api_key`, `changeme`, `xxx`) y deduplicación.
  - Clase `GeminiKeyRotator` con `nextOrderedKeys`, `reportRateLimit` (respeta `GEMINI_KEY_COOLDOWN_SECONDS`), `reportInvalid`, `reportSuccess`, `getStatus`.
  - Helpers `maskKey`, `redactKeys`, `isQuotaError`, `isAuthError`, `isNonRetryablePayloadError`.

### Fase 2: Extracción PDF en Navegador y Parser Estructural en TS
- [x] Crear `src/lib/browser/pdf-extractor.ts` usando `pdfjs-dist`:
  - Configurar correctamente el Worker de `pdfjs-dist` compatible con Vite/Astro build.
  - Extraer texto por página ordenando los `TextItem` por coordenada Y descendente (agrupando líneas con tolerancia vertical) y X ascendente para replicar `fitz.Page.get_text("text", sort=True)` en PDFs de 1 o 2 columnas.
  - Extraer metadatos básicos (`title`, `author`, `pageCount`) y reportar progreso por página al DOM.
  - Validar que el archivo sea PDF (`%PDF` / tamaño máx. 50 MB en cliente) antes de procesar.
- [x] Crear `src/lib/pdf/thesis-parser.ts` portando íntegramente `src/agents/pdf_parser.py`:
  - Cálculo de `low_text_warning` (`page_count > 1` y promedio `< 120` chars/página).
  - `_splitBodyAndBibliography` (búsqueda del encabezado después del 45% para evitar el índice, corte de anexos/apéndices).
  - `_splitBibliographyEntries` (heurísticas IEEE `[1]`, numerado `1. `, y APA Autor-Año).
  - `_classifySourceHierarchy`, `_extractFirstAuthor`, `_extractTitleGuess`, `_parseSingleEntry` (incluyendo `formal_issues`).
  - `_extractThesisSections` y `_sectionAtOffset`.
  - `_crossCheckCitations` (citas IEEE `[1]`, `[1, 2]`, `[1-3]`, citas APA parentéticas y narrativas, fallback autor+año, detección de citas secundarias `citado por`/`apud`, `coherence_score`).
  - `_detectBibliographyConsistency` (duplicados, orden numérico IEEE / alfabético APA, desambiguación `a/b`).
  - `_computeBibAnalytics` (distribución temporal 0-5 / 6-10 / >10 años, jerarquía de fuentes, top autores).
  - Construcción de `body_excerpt_intro`, `body_excerpt_mid`, `body_excerpt_end` y `title_guess`.

### Fase 3: Motor de Verificación Académica y Búsqueda Web de Alta Calidad
- [x] Crear `src/lib/verifier/academic-apis.ts`:
  - Cliente HTTP con `fetch` + `AbortSignal.timeout` + reintento en `429`/`503`.
  - `_queryCrossref` (por DOI y por `query.bibliographic`, extrayendo título, autores, año, venue, citas y retracciones en `update-to`).
  - `_queryOpenAlex` (por DOI y búsqueda, reconstrucción de `abstract_inverted_index`, `is_retracted`, parámetro `mailto` configurable vía `ACADEMIC_CONTACT_EMAIL`).
  - `_querySemanticScholar` (por `DOI:` y `/paper/search`, usando header `x-api-key` si existe `SEMANTIC_SCHOLAR_API_KEY`).
  - `_checkUrlAlive` (`HEAD` con fallback a `GET` cuando responde 403/405/501).
  - Normalización Unicode (quitar tildes/diacríticos antes de comparar similitud) y cálculo de similitud de títulos equivalente a `_title_similarity` (Sørensen-Dice / Levenshtein / SequenceMatcher sobre tokens normalizados).
- [x] Crear `src/lib/verifier/web-search.ts` con interfaz `WebSearchProvider`:
  - Implementar adaptador principal **Tavily** (`search_depth: "advanced"`, `max_results: 3-5`, soporte de dominios académicos opcionales).
  - Implementar adaptadores opcionales para **Serper** (`SERPER_API_KEY`), **Brave** (`BRAVE_SEARCH_API_KEY`) o **Exa** (`EXA_API_KEY`) seleccionables por configuración (`WEB_SEARCH_PROVIDER`) o en cascada si falla el principal.
  - Implementar `searchReferenceOnWeb(title, author, year)` y `searchFieldDebatesInSpanish(topic, yearRange)` con scoring de coincidencia autor/título para evitar falsos positivos.
- [x] Crear `src/lib/verifier/content-extractor.ts`:
  - **Nivel 1:** `fetch` con User-Agent identificable + parseo DOM con `linkedom` + `@mozilla/readability` para extraer texto limpio sin menús/footers.
  - **Nivel 2:** Fallback automático a **Firecrawl** (`/v1/scrape`, `formats: ['markdown']`) o **Jina Reader** (`https://r.jina.ai/...`) cuando Nivel 1 falla por JS vacío, HTTP 403/Cloudflare o contenido corto.
  - Portar `_BAD_PAGE_PATTERNS` y `_isValidCrawledContent` (validación mínima de longitud + coincidencia de tokens clave de la referencia).
- [x] Crear `src/lib/verifier/index.ts`:
  - `selectSampleReferences` (prioridad a citas en texto, frecuencia, DOI/URL, issues formales).
  - `verifyReferencesAndField` ejecutando en paralelo con `p-limit`: verificación de muestra (5–10 refs), búsqueda de literatura del campo en OpenAlex (fundacionales + últimos 5 años) + búsqueda web en español, chequeo en lote de hasta 60 entradas (`bulk_check_summary`), y enriquecimiento de extractos web (`crawlUrlsForEvidence`).
  - Mantener detección exacta de `SOSPECHOSA` (retracción, `doi_title_mismatch`, autor distinto) vs `PARCIAL` vs `VERIFICADA` vs `NO_ENCONTRADA`.

### Fase 4: Harness Read-Only, Evaluador Gemini y Reportero Markdown
- [x] Crear `src/lib/harness/loader.ts`:
  - Importar estáticamente con `?raw` los archivos `harness/system_prompt.md`, `harness/guardrails.md`, `harness/tool_guidance.md`, `harness/memory.md` y `harness/skills/*.md` (`normas_apa_ieee.md`, `integridad_y_alucinaciones.md`, `rubrica_6_pilares.md`).
  - Componer `composed_system_prompt` con separador `\n\n---\n\n` y calcular `content_hash` (primeros 12 hex del SHA-256) idéntico a `src/harness_loader.py`.
- [x] Crear `src/lib/evaluator/index.ts`:
  - Portar `HUMAN_EVALUATION_TEMPLATE`, serialización acotada (`_serializeListBounded`, `_serializeDictBounded`) y regla `use_raw_excerpts = Object.keys(sections).length < 2`.
  - Invocar Gemini (`GEMINI_MODEL`, default `gemini-3.6-flash`, `temperature: 0.15`, timeout controlado) con salida estructurada forzada mediante `ThesisEvaluationSchema` (JSON Schema / Zod).
  - Integrar bucle de rotación con `GeminiKeyRotator` (manejo de 401/403, 429, errores determinísticos de payload y redacción de claves en logs).
  - Portar `_heuristicFallbackEvaluation` como respaldo determinístico si no hay keys o fallan todas.
- [x] Crear `src/lib/reporter/markdown.ts` portando `generate_thesis_markdown_report` de `src/agents/reporter.py` con el mismo formato y secciones.

### Fase 5: API Routes de Astro (`src/pages/api/*`)
- [x] Implementar `src/pages/api/config.ts` (`GET`): devuelve `gemini_configured`, `gemini_keys_count`, `gemini_key_status`, `model`, `harness` y estado de capacidades de búsqueda (`web_search_provider`, `extractor_tier2`).
- [x] Implementar `src/pages/api/analyze/stream.ts` (`POST`):
  - Valida body JSON con `AnalyzeRequestSchema` (`pages_text`, `filename`, `thesis_topic`, `sample_size`, `pdf_metadata`).
  - Devuelve `Response` con `ReadableStream`, headers `Content-Type: text/event-stream; charset=utf-8`, `Cache-Control: no-cache, no-transform`, `Connection: keep-alive`.
  - Emite los mismos eventos SSE que `server.py`: `start`, `pdf_parser`, `pdf_parser_done`, `verifier`, `verifier_done`, `evaluator`, `evaluator_done`, `reporter`, `completed` (aligerando `body_excerpt_*`), `error`.
  - Maneja cancelación del cliente (`request.signal.aborted`) para cortar llamadas pendientes.
- [x] Implementar `src/pages/api/analyze.ts` (`POST`): endpoint JSON directo reutilizando los mismos servicios.
- [x] Implementar `src/pages/api/harness/status.ts` (`GET`): devuelve metadata del harness empaquetado con `read_only: true` y mensaje indicando que la optimización se ejecuta vía CLI local + Git.
- [x] Implementar `src/pages/api/harness/verify-ref.ts` (`POST`): port de `harness/scripts/verify_single_ref.py` para verificación puntual de referencia por `query` o `doi`.

### Fase 6: Actualización del Frontend (`index.astro` y `Header.astro`)
- [x] Integrar `src/lib/browser/pdf-extractor.ts` en el evento `submit` de `uploadForm` en `src/pages/index.astro`:
  - Mostrar estado de lectura local en el tracker (ej. *"Extrayendo texto de X/N páginas en tu navegador..."*) antes de enviar el JSON a `/api/analyze/stream`.
  - Mantener el límite de 50 MB para el archivo PDF local, verificando que el JSON de texto resultante quepa cómodamente debajo del límite de 4.5 MB de Vercel.
- [x] Actualizar la sección de **Harness²** en `src/pages/index.astro`:
  - Cuando `data.read_only === true`, mostrar badge `"Modo Producción (Solo Lectura — versionado en Git)"`, mostrar los archivos cargados y su `harness_hash`, y ocultar/deshabilitar los controles de `optimize`, `promote` y `rollback` (que quedan para entorno local/CLI).
- [x] Actualizar `Header.astro` / badges informativos para mostrar el estado de Gemini y de búsqueda web configurada.

### Fase 7: Pruebas de Paridad, Calidad y Despliegue en Vercel
- [x] **Tests unitarios y de paridad (Vitest):**
  - Comparar la salida de `parseThesisPages()` en TypeScript contra el fixture real `harness_runs/fixtures/260908-tesis.json` (número de referencias, estilo detectado, `coherence_score`, distribución temporal y jerarquía de fuentes).
  - Probar el rotador de API keys ante 429, 401/403 y recuperación tras cooldown.
  - Probar `markdown.ts` y `fallback` heurístico con fixtures congelados.
- [x] **Pruebas de calidad de búsqueda y verificación (unitarias mockeadas + smoke test SSE local):**
  - Batería de prueba con: (a) paper real con DOI, (b) paper retractado, (c) DOI falso con título real (`doi_title_mismatch`), (d) libro o norma sin DOI (dependiente de `Tavily`/`Serper`), (e) referencia alucinada inexistente, (f) URL detrás de SPA/bloqueo (validando Tier 1 -> Tier 2).
- [ ] **Pruebas end-to-end con PDFs reales:**
  - PDF pesado (> 5 MB, con imágenes/gráficos) verificando extracción local en navegador y envío < 4.5 MB al endpoint SSE.
  - PDF escaneado sin OCR verificando activación de `low_text_warning`.
- [ ] **Despliegue en Vercel:**
  - Crear proyecto en Vercel (`vercel link` o integración Git), configurar variables de entorno en Preview y Production.
  - Desplegar Preview (`vercel deploy`), verificar logs en tiempo real (`vercel logs`) y flujo completo SSE en navegador.
  - Promover a Production (`vercel --prod`) y archivar/retirar `server.py` cuando la paridad esté verificada (conservando `scripts/harness2_offline.py` y `harness/` para evolución local de prompts).

---

## 5. Variables de Entorno en Vercel

| Variable | Requerida | Descripción |
| --- | --- | --- |
| `GEMINI_API_KEY` / `GEMINI_API_KEYS` | Sí (al menos 1) | Clave(s) de Google Gemini para rotación automática |
| `GEMINI_MODEL` | No | Modelo Gemini a usar (default: `gemini-3.6-flash`) |
| `GEMINI_KEY_COOLDOWN_SECONDS` | No | Segundos de cooldown tras error `429` (default: `60`) |
| `TAVILY_API_KEY` | Recomendada | API key de Tavily para búsqueda web académica de alta precisión (reemplaza `ddgs`) |
| `WEB_SEARCH_PROVIDER` | No | Selector explícito: `tavily` (default), `serper`, `brave`, `exa` |
| `SERPER_API_KEY` / `BRAVE_SEARCH_API_KEY` / `EXA_API_KEY` | No | Proveedor alternativo/fallback de búsqueda web |
| `FIRECRAWL_API_KEY` | Recomendada | Fallback Nivel 2 para extracción limpia de URLs con JS/SPAs |
| `JINA_API_KEY` | No | Alternativa Nivel 2 con `r.jina.ai` |
| `SEMANTIC_SCHOLAR_API_KEY` | No | Evita rate limits en Semantic Scholar Graph API |
| `ACADEMIC_CONTACT_EMAIL` | No | Correo para User-Agent y *polite pool* de Crossref / OpenAlex |

---

## 6. Riesgos y Notas Técnicas a Tener en Cuenta

1. **Tamaño de texto en tesis extensas (> 300 páginas):** Aunque la extracción en cliente elimina el peso de imágenes/fuentes del PDF, un texto puro muy largo podría acercarse a los 2–4 MB en JSON. Conviene comprimir el request con `CompressionStream('gzip')` (o truncar páginas intermedias/anexos si superan ~3.5 MB) antes de hacer `POST /api/analyze/stream`.
2. **Worker de `pdfjs-dist` en Astro/Vite:** Evitar cargar el worker desde CDN externo si hay políticas CSP estrictas; importarlo localmente como asset empaquetado (`pdfjs-dist/build/pdf.worker.min.mjs?url`).
3. **Estado en memoria en Fluid Compute:** `GeminiKeyRotator` mantiene cooldowns en memoria de instancia. En Fluid Compute las instancias se reutilizan entre requests concurrentes, por lo que funciona bien para uso normal; solo si escalara a múltiples instancias simultáneas bajo alta concurrencia tendría sentido mover los cooldowns a Upstash Redis.
4. **Rate limits de APIs académicas:** Semantic Scholar sin API key tiene límites estrictos por IP compartida en la nube; mantener `p-limit` conservador (concurrencia 3–4) y tolerancia a fallos para que Crossref/OpenAlex/Tavily cubran cualquier 429 de Semantic Scholar.
5. **Presupuesto de latencia del pipeline SSE:** El timeout por defecto de Vercel Functions es 300s. Mantener timeouts individuales cortos (6–8s por llamada HTTP académica/búsqueda, 15s por extracción URL, 60–90s por llamada a Gemini) garantiza completar la auditoría en ~20–45s sin riesgo de timeout.
