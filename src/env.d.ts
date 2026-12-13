/// <reference types="astro/client" />

declare module '*.md?raw' {
  const content: string;
  export default content;
}

declare module 'pdfjs-dist/build/pdf.worker.min.mjs?url' {
  const workerUrl: string;
  export default workerUrl;
}
