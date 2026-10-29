// Translation worker: Bergamot (the engine of Firefox's offline translations)
// compiled to WebAssembly, run on one thread with ordinary 32-bit memory.
// It is driven by translate.js; nothing else should need to talk to it.
//
// Messages in:  { id, type: "prepare", from, to }  load the models of a direction
//               { id, type: "translate", from, to, texts: string[] }
//               { id, type: "memory" }             bytes of WebAssembly memory
//               Any message may carry keep: how many models may stay in memory.
// Messages out: { id, result } or { id, error }, and while loading
//               { id, type: "progress", step, label, done, total }
//               (bytes to download; total 0 while a model is being set up).
"use strict";

// Everything lives in this function: the Emscripten glue, loaded later with
// importScripts, fills the global scope with its own names (run, abort, ...).
(() => {
const BASE = new URL("./", self.location.href);
// The engine calls these matrix routines through imports so that a browser can
// supply native ones (Firefox does); everywhere else they are wired to the
// portable WebAssembly versions the binary exports itself.
const GEMM = {
  int8_prepare_a: "int8PrepareAFallback",
  int8_prepare_b: "int8PrepareBFallback",
  int8_prepare_b_from_transposed: "int8PrepareBFromTransposedFallback",
  int8_prepare_b_from_quantized_transposed: "int8PrepareBFromQuantizedTransposedFallback",
  int8_prepare_bias: "int8PrepareBiasFallback",
  int8_multiply_and_add_bias: "int8MultiplyAndAddBiasFallback",
  int8_select_columns_of_b: "int8SelectColumnsOfBFallback",
};
// What Firefox uses for these models, except "workspace": the engine's starting
// scratch memory (MB), which grows by 16 MB steps when needed (see build.mjs).
const CONFIG = `beam-size: 1
normalize: 1.0
word-penalty: 0
cpu-threads: 0
gemm-precision: int8shiftAlphaAll
skip-cost: true
alignment: soft
quiet: true
quiet-translation: true
max-length-break: 128
mini-batch-words: 1024
workspace: 32
max-length-factor: 2.0
`;
const LANGS = { fr: "français", en: "anglais", es: "espagnol", de: "allemand", it: "italien" };
const name = (code) => LANGS[code] ?? code;

// Each model takes about 120 MB of WebAssembly memory once it has translated:
// translate.js says how many may stay loaded (on a phone, only two).
let keep = 4;
// The glue reads its settings from the global `Module`: `engine` is that object.
let engine = null;
let service = null;
let manifest = null;
const models = new Map(); // "fren" -> Promise<TranslationModel>, least recently used first
let current = 0; // id of the message being handled, for the progress messages

const post = (msg) => self.postMessage(msg);
const progress = (step, label, done, total) => post({ id: current, type: "progress", step, label, done, total });

async function get(path) {
  const res = await fetch(new URL(path, BASE));
  if (!res.ok) throw new Error(`téléchargement impossible de ${path} (erreur ${res.status})`);
  return res;
}

// ---------- the engine ----------

async function startEngine() {
  manifest = await (await get("fichiers.json")).json();
  const path = "bergamot/bergamot-translator-worker.wasm";
  const res = await get(path);
  const total = manifest.moteurs[path];
  const label = "Moteur de traduction";
  let done = 0;
  const reader = res.body.getReader();
  const body = new ReadableStream({
    async pull(c) {
      const { done: end, value } = await reader.read();
      if (end) return c.close();
      progress("moteur", label, Math.min((done += value.length), total), total);
      c.enqueue(value);
    },
  });
  // Compiled while it downloads when the server says "application/wasm";
  // otherwise (some FTP hosts) from the downloaded bytes.
  const wasm = await (res.headers.get("content-type")?.startsWith("application/wasm") && WebAssembly.compileStreaming
    ? WebAssembly.compileStreaming(new Response(body, { headers: { "content-type": "application/wasm" } }))
    : new Response(body).arrayBuffer().then((b) => WebAssembly.compile(b)));
  progress("moteur", label, total, total);

  await new Promise((resolve, reject) => {
    engine = self.Module = {
      instantiateWasm(info, accept) {
        const gemm = Object.fromEntries(Object.entries(GEMM).map(([name, fallback]) => [name, (...a) => engine.asm[fallback](...a)]));
        WebAssembly.instantiate(wasm, { ...info, wasm_gemm: gemm }).then((instance) => accept(instance), reject);
        return {};
      },
      onRuntimeInitialized: resolve,
      onAbort: (what) => reject(new Error(`le moteur de traduction s'est arrêté (${what})`)),
      print: () => {},
      printErr: (...a) => console.warn("[bergamot]", ...a),
    };
    importScripts(new URL("bergamot/bergamot-translator-worker.js", BASE).href);
  });
  service = new engine.BlockingService({ cacheSize: 0 });
}

// ---------- models ----------

// Downloads one file straight into the engine's memory: a gzip file is inflated
// on the way, so the model never sits twice in memory.
async function fileIntoEngine(file, align, onBytes) {
  const res = await get(file.path);
  const reader = res.body.getReader();
  const first = await reader.read();
  if (first.done) throw new Error(`${file.path} est vide`);
  const head = first.value;
  // Some servers already inflate .gz files (Content-Encoding): take the bytes as they come.
  const gzip = head[0] === 0x1f && head[1] === 0x8b;
  let stream = new ReadableStream({
    start(c) { c.enqueue(head); },
    async pull(c) {
      const { done, value } = await reader.read();
      if (done) return c.close();
      c.enqueue(value);
    },
    cancel: (why) => reader.cancel(why),
  });
  if (gzip) stream = stream.pipeThrough(new DecompressionStream("gzip"));
  const memory = new engine.AlignedMemory(file.size, align);
  try {
    let offset = 0;
    const r = stream.getReader();
    for (;;) {
      const { done, value } = await r.read();
      if (done) break;
      if (offset + value.length > file.size) throw new Error(`${file.path} est plus gros que prévu`);
      // A fresh view each time: the memory may have grown since the last one.
      memory.getByteArrayView().set(value, offset);
      offset += value.length;
      onBytes(value.length);
    }
    if (offset !== file.size) throw new Error(`${file.path} est incomplet (${offset} octets sur ${file.size})`);
    return memory;
  } catch (e) {
    memory.delete();
    throw e;
  }
}

function loadModel(pair) {
  if (models.has(pair)) {
    // The most recently used goes last.
    const m = models.get(pair);
    models.delete(pair);
    models.set(pair, m);
    return m;
  }
  const files = manifest.modeles.paires[pair];
  if (!files) return Promise.reject(new Error(`pas de modèle ${pair}`));
  const promise = (async () => {
    const label = `Modèle ${name(pair.slice(0, 2))} → ${name(pair.slice(2))}`;
    const size = files.model.size + files.lex.size + files.vocab.size;
    const gz = files.model.gz + files.lex.gz + files.vocab.gz;
    let done = 0;
    const tick = (n) => progress(pair, label, Math.round(((done += n) / size) * gz), gz);
    progress(pair, label, 0, gz);
    const parts = [];
    try {
      // One after the other: memory for one download at a time.
      parts.push(await fileIntoEngine(files.model, 256, tick));
      parts.push(await fileIntoEngine(files.lex, 64, tick));
      parts.push(await fileIntoEngine(files.vocab, 64, tick));
      const vocabs = new engine.AlignedMemoryList();
      vocabs.push_back(parts[2]);
      const model = new engine.TranslationModel(CONFIG, parts[0], parts[1], vocabs, null);
      vocabs.delete();
      // The engine sets a model up on its first sentence (about half a second):
      // done now, so that the first real translation comes at once.
      progress(pair, label, 0, 0);
      translateWith([model], ["Ok"]);
      return model;
    } finally {
      // The engine has moved the bytes into the model: only empty shells are left.
      for (const p of parts) p.delete();
    }
  })();
  models.set(pair, promise);
  promise.catch(() => models.delete(pair));
  return promise;
}

function route(from, to) {
  const { paires, pivot } = manifest.modeles;
  if (paires[from + to]) return [from + to];
  if (paires[from + pivot] && paires[pivot + to]) return [from + pivot, pivot + to];
  throw new Error(`pas de modèle pour traduire du ${name(from)} vers le ${name(to)}`);
}

async function prepare(from, to) {
  const pairs = route(from, to);
  // Free the least recently used models first, so that their memory serves the next ones.
  const others = [...models.keys()].filter((p) => !pairs.includes(p));
  const room = Math.max(0, keep - pairs.length);
  for (const pair of others.slice(0, Math.max(0, others.length - room))) {
    const promise = models.get(pair);
    models.delete(pair);
    await promise.then((m) => m.delete(), () => {});
  }
  const loaded = [];
  for (const p of pairs) loaded.push(await loadModel(p));
  return loaded;
}

function translateWith(loaded, texts) {
  const input = new engine.VectorString();
  const options = new engine.VectorResponseOptions();
  for (const t of texts) {
    input.push_back(t);
    options.push_back({ qualityScores: false, alignment: false, html: false });
  }
  let responses;
  try {
    responses = loaded.length > 1
      ? service.translateViaPivoting(loaded[0], loaded[1], input, options)
      : service.translate(loaded[0], input, options);
  } finally {
    input.delete();
    options.delete();
  }
  const out = [];
  for (let i = 0; i < texts.length; i++) out.push(responses.get(i).getTranslatedText());
  responses.delete();
  return out;
}

async function translate(from, to, texts) {
  const loaded = await prepare(from, to);
  const t0 = performance.now();
  const out = translateWith(loaded, texts);
  return { texts: out, ms: performance.now() - t0, pivot: loaded.length > 1 };
}

// ---------- messages, one at a time ----------

let ready = null;
let queue = Promise.resolve();
self.addEventListener("message", ({ data }) => {
  const { id, type } = data;
  queue = queue.then(async () => {
    current = id;
    try {
      if (data.keep >= 0) keep = data.keep;
      ready ??= startEngine().catch((e) => {
        ready = null;
        throw e;
      });
      await ready;
      let result = true;
      if (type === "translate") result = await translate(data.from, data.to, data.texts);
      else if (type === "prepare") await prepare(data.from, data.to);
      else if (type === "memory") result = engine.HEAP8.buffer.byteLength;
      post({ id, result });
    } catch (e) {
      post({ id, error: String(e?.message ?? e) });
    }
  });
});
})();
