import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

export const MAX_PDF_BYTES = 50 * 1024 * 1024; // 50 MB

let workerConfigured = false;
function ensurePdfWorker(): void {
  if (!workerConfigured && typeof window !== 'undefined') {
    pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
    workerConfigured = true;
  }
}

export interface BrowserPdfExtractionResult {
  pages_text: string[];
  pdf_metadata: Record<string, unknown>;
  page_count: number;
}

interface PositionedTextItem {
  str: string;
  x: number;
  y: number;
  hasEOL: boolean;
}

/**
 * Reconstruye el texto de una página ordenando los fragmentos por coordenada Y descendente
 * (arriba hacia abajo) y X ascendente (izquierda a derecha), replicando `fitz.get_text("text", sort=True)`.
 */
function reconstructPageText(items: Array<Record<string, unknown>>): string {
  const positioned: PositionedTextItem[] = [];

  for (const raw of items) {
    const str = typeof raw.str === 'string' ? raw.str : '';
    if (!str) continue;
    const transform = Array.isArray(raw.transform) ? raw.transform : [1, 0, 0, 1, 0, 0];
    const x = Number(transform[4] ?? 0);
    const y = Number(transform[5] ?? 0);
    const hasEOL = Boolean(raw.hasEOL);
    positioned.push({ str, x, y, hasEOL });
  }

  if (positioned.length === 0) return '';

  // Ordenar por Y descendente (mayor Y = más arriba en coordenadas PDF) y luego X ascendente
  positioned.sort((a, b) => {
    if (Math.abs(a.y - b.y) > 3.0) {
      return b.y - a.y;
    }
    return a.x - b.x;
  });

  const lines: string[] = [];
  let currentLine: PositionedTextItem[] = [];
  let currentY: number | null = null;

  const flushLine = () => {
    if (currentLine.length === 0) return;
    currentLine.sort((a, b) => a.x - b.x);
    let lineText = '';
    for (const item of currentLine) {
      if (!lineText) {
        lineText = item.str;
      } else if (!lineText.endsWith(' ') && !item.str.startsWith(' ')) {
        lineText += ' ' + item.str;
      } else {
        lineText += item.str;
      }
    }
    const trimmed = lineText.trim();
    if (trimmed) {
      lines.push(trimmed);
    }
    currentLine = [];
  };

  for (const item of positioned) {
    if (currentY === null || Math.abs(item.y - currentY) <= 3.0) {
      currentLine.push(item);
      if (currentY === null) currentY = item.y;
    } else {
      flushLine();
      currentLine = [item];
      currentY = item.y;
    }
    if (item.hasEOL) {
      flushLine();
      currentY = null;
    }
  }
  flushLine();

  return lines.join('\n');
}

export async function extractPdfInBrowser(
  file: File,
  onProgress?: (currentPage: number, totalPages: number) => void
): Promise<BrowserPdfExtractionResult> {
  if (!file.name.toLowerCase().endsWith('.pdf')) {
    throw new Error('El archivo debe tener extensión .pdf');
  }
  if (file.size === 0) {
    throw new Error('El archivo PDF está vacío');
  }
  if (file.size > MAX_PDF_BYTES) {
    throw new Error('El archivo supera el límite máximo de 50 MB');
  }

  const headerBytes = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  const headerStr = String.fromCharCode(...headerBytes);
  if (headerStr !== '%PDF') {
    throw new Error('El archivo seleccionado no es un PDF válido');
  }

  ensurePdfWorker();

  const data = new Uint8Array(await file.arrayBuffer());
  const loadingTask = pdfjsLib.getDocument({ data });
  const doc = await loadingTask.promise;

  try {
    const pageCount = doc.numPages;
    const pagesText: string[] = [];

    for (let pageNum = 1; pageNum <= pageCount; pageNum++) {
      const page = await doc.getPage(pageNum);
      const textContent = await page.getTextContent();
      const pageStr = reconstructPageText(textContent.items as Array<Record<string, unknown>>);
      pagesText.push(pageStr);
      onProgress?.(pageNum, pageCount);
    }

    let pdfMetadata: Record<string, unknown> = {};
    try {
      const metaResult = await doc.getMetadata();
      const info = (metaResult?.info ?? {}) as Record<string, unknown>;
      pdfMetadata = {
        title: typeof info.Title === 'string' ? info.Title : '',
        author: typeof info.Author === 'string' ? info.Author : '',
        subject: typeof info.Subject === 'string' ? info.Subject : '',
        keywords: typeof info.Keywords === 'string' ? info.Keywords : '',
      };
    } catch {
      pdfMetadata = {};
    }

    return {
      pages_text: pagesText,
      pdf_metadata: pdfMetadata,
      page_count: pageCount,
    };
  } finally {
    await doc.destroy();
  }
}
