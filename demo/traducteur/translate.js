// Offline translation and photo reading (OCR), computed on the device in
// WebAssembly, as an ES module with no page of its own. The translator page
// (index.html) uses it, and any other page can import it from wherever it
// lives (for example ../causette/): every file is found next to this module.
//
//   import { LANGUAGES, translate, recognize, release } from "../traducteur/translate.js";
//   const english = await translate("Bonjour !", "fr", "en", { onStatus: (s) => show(s.message) });
//   const text = await recognize(photoBlob, "fr", { onStatus });
//   await release(); // gives the memory back (the engines reload on next use)
//
// - LANGUAGES: [{ code: "fr", name: "français" }, ...]
// - translate(text, from, to, { onStatus }) → Promise<string>. Loads the engine
//   and the models on first use (about 20 MB per direction, then cached by the
//   browser), goes through English when there is no direct model, and keeps
//   the text's lines: each non-empty line is translated on its own.
// - translateDetailed(...) → Promise<{ text, ms, pivot }>; prepare(from, to,
//   { onStatus }) loads the models of a direction ahead of time.
// - recognize(image, lang, { onStatus }) → Promise<string>: the text read in a
//   Blob/File, <img>, <canvas>, OffscreenCanvas, ImageBitmap or ImageData.
//   recognizeDetailed(...) → Promise<{ text, confidence, ms }>.
// - detectLanguage(text) → "fr" | "en" | "es" | null: a quick guess from
//   common words and accents, for a sentence or more.
// - release({ translation = true, ocr = true }) frees the engines' memory;
//   memory() → Promise<bytes | null> held by the translation engine.
// - unsupported() → null, or what this browser is missing (in French).
// onStatus receives { task: "traduction" | "lecture", step, label, done, total,
// progress (0 to 1, or null while it cannot be measured), message (French) }.
//
// Both engines run in Web Workers, on one thread each, with ordinary (not
// shared) 32-bit WebAssembly memory: no special headers needed, iPhone included.

const here = (path) => new URL(path, import.meta.url).href;

export const LANGUAGES = [
  { code: "fr", name: "français" },
  { code: "en", name: "anglais" },
  { code: "es", name: "espagnol" },
];
const NAMES = Object.fromEntries(LANGUAGES.map((l) => [l.code, l.name]));
const OCR_CODES = { fr: "fra", en: "eng", es: "spa", de: "deu", it: "ita" };

// A model takes about 120 MB of memory once it has translated: a phone keeps
// two (a direction and its reverse, or the two halves of a pivot).
const PHONE = typeof navigator === "object" && (/iPhone|iPad|iPod|Android/i.test(navigator.userAgent) || navigator.maxTouchPoints > 1);
const KEEP_MODELS = PHONE ? 2 : 4;
// Photos are brought to this many pixels on their longer side before reading:
// enough for text, and light for a phone's memory.
const PHOTO_SIDE = 2200;

const fmt = (v, d = 0) => v.toLocaleString("fr-FR", { maximumFractionDigits: d, minimumFractionDigits: d });
const mo = (bytes) => `${fmt(bytes / 1e6, bytes < 10e6 ? 1 : 0)}\u00a0Mo`;

// Both engines need WebAssembly SIMD (Safari and iOS 16.4, Chrome 91, Firefox 89),
// and the models need DecompressionStream (Safari 16.4, Firefox 113).
const SIMD_PROBE = [0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11];
export function unsupported() {
  if (typeof WebAssembly !== "object" || !WebAssembly.validate(new Uint8Array(SIMD_PROBE))) return "WebAssembly SIMD";
  if (typeof DecompressionStream !== "function") return "DecompressionStream";
  if (typeof Worker !== "function") return "Web Workers";
  return null;
}

function checkLanguage(code) {
  if (!NAMES[code]) throw new Error(`langue non prise en charge : ${code} (possibles : ${LANGUAGES.map((l) => l.code).join(", ")})`);
}

// ---------- translation (translate-worker.js) ----------

let worker = null;
let nextId = 0;
const calls = new Map();

function startWorker() {
  worker = new Worker(here("translate-worker.js"));
  worker.onmessage = ({ data }) => {
    const c = calls.get(data.id);
    if (!c) return;
    if (data.type === "progress") {
      const { step, label, done, total } = data;
      const pct = total ? Math.min(100, (100 * done) / total) : 0;
      c.onStatus?.({
        task: "traduction",
        step,
        label,
        done,
        total,
        progress: total ? pct / 100 : null,
        message: total ? `${label} : chargement ${fmt(pct)} % (${mo(done)} sur ${mo(total)})` : `${label} : mise en route…`,
      });
      return;
    }
    calls.delete(data.id);
    if ("error" in data) c.reject(new Error(data.error));
    else c.resolve(data.result);
  };
  // This means the worker itself died, most often for lack of memory.
  worker.onerror = (e) => {
    e.preventDefault();
    stopWorker(new Error(`le moteur de traduction s'est arrêté (${e.message || "mémoire insuffisante ?"})`));
  };
}

function stopWorker(error) {
  worker?.terminate();
  worker = null;
  for (const c of calls.values()) c.reject(error);
  calls.clear();
}

function ask(msg, onStatus) {
  if (!worker) startWorker();
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    calls.set(id, { resolve, reject, onStatus });
    worker.postMessage({ id, keep: KEEP_MODELS, ...msg });
  });
}

export async function prepare(from, to, { onStatus } = {}) {
  checkLanguage(from);
  checkLanguage(to);
  if (from !== to) await ask({ type: "prepare", from, to }, onStatus);
}

export async function translateDetailed(text, from, to, { onStatus } = {}) {
  checkLanguage(from);
  checkLanguage(to);
  text = String(text ?? "");
  if (from === to) return { text, ms: 0, pivot: false };
  const lines = text.split("\n");
  const at = [];
  const texts = [];
  lines.forEach((line, i) => {
    if (line.trim()) {
      at.push(i);
      texts.push(line.trim());
    }
  });
  if (!texts.length) return { text: "", ms: 0, pivot: false };
  const r = await ask({ type: "translate", from, to, texts }, onStatus);
  const out = lines.map(() => "");
  at.forEach((i, k) => (out[i] = r.texts[k]));
  return { text: out.join("\n"), ms: r.ms, pivot: r.pivot };
}

export async function translate(text, from, to, options) {
  return (await translateDetailed(text, from, to, options)).text;
}

// ---------- reading photos (Tesseract) ----------

const OCR_STEPS = {
  "loading tesseract core": "Moteur de lecture : chargement",
  "initializing tesseract": "Moteur de lecture : démarrage",
  "loading language traineddata": "Langue de lecture : chargement",
  "initializing api": "Lecture : préparation",
  "recognizing text": "Lecture du texte",
};
let ocr = null; // Promise<{ worker, code }>
let ocrStatus = null; // onStatus of the recognition under way
let ocrQueue = Promise.resolve();
let ocrStop = null; // rejects the recognition under way when the engine is released

function ocrEngine(code) {
  ocr ??= (async () => {
    const { default: Tesseract } = await import(here("ocr/tesseract.esm.min.js"));
    const engine = await Tesseract.createWorker(code, 1, {
      workerPath: here("ocr/worker.min.js"),
      workerBlobURL: false,
      // Single-threaded SIMD build, LSTM engine only.
      corePath: here("ocr/tesseract-core-simd-lstm.js"),
      langPath: here("ocr/langues"),
      gzip: true,
      // The browser's caches keep the files: no second copy in IndexedDB.
      cacheMethod: "none",
      logger: (m) => {
        const label = OCR_STEPS[m.status];
        if (!label || !ocrStatus) return;
        const measured = m.status === "recognizing text" || m.status === "loading tesseract core";
        const progress = measured && typeof m.progress === "number" ? m.progress : null;
        ocrStatus({
          task: "lecture",
          step: m.status,
          label,
          progress,
          message: progress === null ? `${label}…` : `${label} : ${fmt(progress * 100)} %`,
        });
      },
    });
    return { worker: engine, code };
  })().catch((e) => {
    ocr = null;
    throw e;
  });
  return ocr.then(async (o) => {
    if (o.code !== code) {
      await o.worker.reinitialize(code, 1);
      o.code = code;
    }
    return o.worker;
  });
}

// A page's own canvas where there is one (toBlob works everywhere), else an
// OffscreenCanvas (in a worker).
function canvasOf(width, height) {
  if (typeof document === "object") return Object.assign(document.createElement("canvas"), { width, height });
  if (typeof OffscreenCanvas === "function") return new OffscreenCanvas(width, height);
  throw new Error("ce navigateur ne sait pas préparer une image ici");
}

// Brings any image to PNG at a size Tesseract reads well. A photo file is
// decoded by an <img> where there is one: that applies its orientation everywhere.
async function ocrImage(image) {
  let source = image;
  let url = null;
  let bitmap = null;
  try {
    if (typeof Blob === "function" && image instanceof Blob) {
      try {
        if (typeof Image === "function") {
          url = URL.createObjectURL(image);
          source = new Image();
          source.src = url;
          await source.decode();
        } else {
          source = bitmap = await createImageBitmap(image, { imageOrientation: "from-image" });
        }
      } catch {
        throw new Error("ce format d'image n'est pas lu par ce navigateur");
      }
    }
    if (typeof ImageData === "function" && image instanceof ImageData) {
      const c = canvasOf(image.width, image.height);
      c.getContext("2d").putImageData(image, 0, 0);
      source = c;
    }
    const width = source.naturalWidth || source.videoWidth || source.width;
    const height = source.naturalHeight || source.videoHeight || source.height;
    if (!width || !height) throw new Error("image vide ou illisible");
    const side = Math.max(width, height);
    // Small pictures (screenshots) are enlarged: Tesseract wants letters of a decent size.
    const scale = side > PHOTO_SIDE ? PHOTO_SIDE / side : side < 900 ? 2 : 1;
    const canvas = canvasOf(Math.round(width * scale), Math.round(height * scale));
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
    const png = canvas.convertToBlob
      ? await canvas.convertToBlob({ type: "image/png" })
      : await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    // iOS keeps a canvas's memory until it is shrunk.
    canvas.width = canvas.height = 1;
    if (!png) throw new Error("la photo n'a pas pu être préparée");
    return png;
  } finally {
    if (url) URL.revokeObjectURL(url);
    bitmap?.close();
  }
}

// Tesseract gives one line per printed line: drop the specks it read as
// letters, and join the lines of one sentence (hyphenated words included).
export function tidyOcrText(raw) {
  const kept = [];
  for (const line of String(raw).replace(/\r/g, "").split("\n").map((l) => l.replace(/\s+/g, " ").trim())) {
    if (!line) {
      if (kept.length && kept.at(-1) !== "") kept.push("");
      continue;
    }
    if (!/[\p{L}\p{N}]{2}/u.test(line)) continue;
    kept.push(line);
  }
  const out = [];
  for (const line of kept) {
    const prev = out.at(-1);
    if (prev && line && /^\p{Ll}/u.test(line)) {
      if (/\p{L}-$/u.test(prev)) {
        out[out.length - 1] = prev.slice(0, -1) + line;
        continue;
      }
      if (!/[.!?:;]$/.test(prev)) {
        out[out.length - 1] = `${prev} ${line}`;
        continue;
      }
    }
    out.push(line);
  }
  return out.join("\n").trim();
}

export function recognizeDetailed(image, lang, { onStatus } = {}) {
  checkLanguage(lang);
  const code = OCR_CODES[lang];
  // One photo at a time: the engine reports progress for one only.
  const job = ocrQueue.then(async () => {
    const t0 = performance.now();
    ocrStatus = onStatus ?? null;
    const stopped = new Promise((_, reject) => (ocrStop = reject));
    stopped.catch(() => {});
    try {
      onStatus?.({ task: "lecture", step: "image", label: "Préparation de la photo", progress: null, message: "Préparation de la photo…" });
      const png = await ocrImage(image);
      const engine = await Promise.race([ocrEngine(code), stopped]);
      const { data } = await Promise.race([engine.recognize(png), stopped]);
      return { text: tidyOcrText(data.text ?? ""), confidence: data.confidence ?? 0, ms: performance.now() - t0 };
    } finally {
      ocrStatus = null;
      ocrStop = null;
    }
  });
  ocrQueue = job.catch(() => {});
  return job;
}

export async function recognize(image, lang, options) {
  return (await recognizeDetailed(image, lang, options)).text;
}

// ---------- language guess ----------

const HINTS = {
  fr: { words: "le la les des du de un une et est sont pas que qui pour dans sur avec vous nous je tu il elle ce cette ces mais ou où au aux ne très bonjour merci beaucoup bien comment pourquoi quand aussi oui non votre notre leur être avoir fait peut l d j qu c s n", accents: /[çœèêàùûîïëâô]/g },
  en: { words: "the and is are of to in it you that this with for on was be have not what where how please thank thanks much good why when also hello yes my your we they can will would there here from i an at do does", accents: null },
  es: { words: "el la los las es y de que en un una por para con no se del al está están son como muy pero hola gracias muchas mucho bien cómo porque cuando también sí dónde qué cuánto usted yo tú mi su lo le", accents: /[ñ¿¡áíóú]/g },
};
const HINT_WORDS = Object.fromEntries(Object.entries(HINTS).map(([code, h]) => [code, new Set(h.words.split(" "))]));

export function detectLanguage(text) {
  const lower = String(text ?? "").toLowerCase();
  const words = lower.match(/\p{L}+/gu) ?? [];
  if (!words.length) return null;
  const scores = LANGUAGES.filter((l) => HINTS[l.code]).map(({ code }) => {
    let score = 0;
    for (const w of words) if (HINT_WORDS[code].has(w)) score++;
    if (HINTS[code].accents) score += 2 * (lower.match(HINTS[code].accents)?.length ?? 0);
    return { code, score };
  }).sort((a, b) => b.score - a.score);
  const [best, second] = scores;
  // Too little to go on, or too close to call.
  if (!best || best.score < 2 || best.score < 1.5 * (second?.score ?? 0)) return null;
  return best.code;
}

// ---------- memory ----------

// Bytes of WebAssembly memory held by the translation engine (null when it is not loaded).
export async function memory() {
  return worker ? ask({ type: "memory" }) : null;
}

// ---------- giving the memory back ----------

export async function release({ translation = true, ocr: reading = true } = {}) {
  if (translation) stopWorker(Object.assign(new Error("traduction interrompue : le moteur a été libéré"), { released: true }));
  if (reading) {
    ocrStop?.(Object.assign(new Error("lecture interrompue : le moteur a été libéré"), { released: true }));
    const o = await ocr?.catch(() => null);
    ocr = null;
    await o?.worker.terminate().catch(() => {});
  }
}
