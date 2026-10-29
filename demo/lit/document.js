// Reads a document for the language-model demos (Causette lit, Causette):
// the text of a PDF with pdf.js, page by page, or a plain text file; then
// cuts it into passages and indexes them for search.js.

import * as pdfjs from "./pdfjs/pdf.min.mjs";
import { passages, index } from "./search.js";

pdfjs.GlobalWorkerOptions.workerSrc = new URL("./pdfjs/pdf.worker.min.mjs", import.meta.url).href;

async function readPdf(bytes, onPage) {
  const task = pdfjs.getDocument({ data: bytes, isEvalSupported: false, verbosity: 0 });
  const pdf = await task.promise;
  const pages = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n);
    const content = await page.getTextContent();
    let text = "";
    for (const item of content.items) {
      if (!("str" in item)) continue;
      text += item.str;
      text += item.hasEOL ? "\n" : item.str.endsWith(" ") ? "" : " ";
    }
    pages.push({ page: n, text });
    page.cleanup();
    onPage?.(n, pdf.numPages);
  }
  await task.destroy();
  return pages;
}

export const isTextFile = (file) => /\.(txt|md)$/i.test(file.name) || file.type.startsWith("text/");

// { name, bytes: Uint8Array, text?: boolean } → { name, pages, list, index, words }.
// Throws an Error with a French message when there is nothing to read (a scan).
export async function readDocument({ name, bytes, text = false }, onPage) {
  const pages = text ? [{ page: 1, text: new TextDecoder().decode(bytes) }] : await readPdf(bytes, onPage);
  const words = pages.reduce((n, p) => n + p.text.split(/\s+/).filter(Boolean).length, 0);
  if (words < 20) throw new Error("ce document ne contient presque pas de texte : c'est sans doute un scan (une image), et seul le texte peut être lu");
  const list = passages(pages);
  return { name, pages, list, index: index(list), words };
}
