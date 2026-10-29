// Shared loader for the language-model demos (Causette, Causette voit, the PDF
// chat, the Clair coder). It runs wllama 3, i.e. llama.cpp compiled to
// WebAssembly, which can also compute on the graphics chip (WebGPU).
//
// Everything here was learned on an iPhone:
// - Safari has neither JSPI nor 64-bit memory, so wllama runs its "compat"
//   build there. wllama picks that build by creating a 64-bit memory from
//   JavaScript, which iOS Safari allows although its parser refuses 64-bit
//   modules ("Memory64 is not enabled"): the check is replaced by one that
//   asks the parser.
// - The compat build asks for a 4 GB shared memory, which iOS refuses
//   ("RangeError: Out of memory"): its ceiling is lowered to what the model needs.
// - Reading a model back from the origin private file system fails on iOS
//   ("UnknownError"), so models are kept in the Cache API.
// - wllama only logs a crashed worker and would wait for it forever, and
//   reports success when llama.cpp could not read the file: both are caught here.

const BASE = new URL("./", import.meta.url);
const abs = (path) => new URL(path, BASE).href;
const fmt = (v, d = 0) => v.toLocaleString("fr-FR", { maximumFractionDigits: d, minimumFractionDigits: d });

export const CACHE_NAME = "causette-models-v1";
export const isPhone = matchMedia("(pointer: coarse)").matches;

// Qwen 2.5 Instruct (Apache 2.0), quantised to 4 bits. The official repository
// comes first, then a well-known mirror of the same file. Every demo uses these
// exact addresses, so a model downloaded by one is ready for the others.
export const QWEN = {
  fast: {
    name: "Rapide",
    desc: "Qwen 2.5 · 0,5 milliard de paramètres · 400 Mo · téléphone ou ordinateur",
    sources: [
      ["https://huggingface.co/Qwen/Qwen2.5-0.5B-Instruct-GGUF/resolve/main/qwen2.5-0.5b-instruct-q4_k_m.gguf"],
      ["https://huggingface.co/bartowski/Qwen2.5-0.5B-Instruct-GGUF/resolve/main/Qwen2.5-0.5B-Instruct-Q4_K_M.gguf"],
    ],
  },
  smart: {
    name: "Plus malin",
    desc: "Qwen 2.5 · 1,5 milliard de paramètres · 1,1 Go · ordinateur conseillé",
    sources: [
      ["https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/resolve/main/qwen2.5-1.5b-instruct-q4_k_m.gguf"],
      ["https://huggingface.co/bartowski/Qwen2.5-1.5B-Instruct-GGUF/resolve/main/Qwen2.5-1.5B-Instruct-Q4_K_M.gguf"],
    ],
  },
};

// LFM2.5-VL (Liquid AI, LFM Open License): small models that read images, and
// speak French. Their files are found by quantisation through the Hugging Face
// API, with the previous generation (LFM2-VL) as a fallback.
export const VISION = {
  fast: {
    name: "Rapide",
    desc: "LFM2.5-VL · 450 millions de paramètres · environ 350 Mo · téléphone ou ordinateur",
    hf: [
      { repo: "LiquidAI/LFM2.5-VL-450M-GGUF", quant: ["Q4_0", "Q4_K_M", "Q8_0"], mmprojQuant: ["Q8_0", "F16"] },
      { repo: "LiquidAI/LFM2-VL-450M-GGUF", quant: ["Q4_0", "Q4_K_M", "Q8_0"], mmprojQuant: ["Q8_0", "F16"] },
    ],
  },
  smart: {
    name: "Plus précis",
    desc: "LFM2.5-VL · 1,6 milliard de paramètres · environ 1,3 Go · ordinateur conseillé",
    hf: [
      { repo: "LiquidAI/LFM2.5-VL-1.6B-GGUF", quant: ["Q4_0", "Q4_K_M", "Q8_0"], mmprojQuant: ["Q8_0", "F16"] },
      { repo: "LiquidAI/LFM2-VL-1.6B-GGUF", quant: ["Q4_0", "Q4_K_M", "Q8_0"], mmprojQuant: ["Q8_0", "F16"] },
    ],
  },
};
// Liquid AI recommends a low temperature for its vision models.
export const VISION_SAMPLING = { temperature: 0.1, min_p: 0.15, repeat_penalty: 1.05 };

// Memory settings to try, most comfortable first. The context (tokens of
// conversation) and the batch size decide most of the memory besides the model.
export const SETTINGS = isPhone
  ? [{ n_ctx: 2048, n_batch: 128 }, { n_ctx: 1024, n_batch: 64 }]
  : [{ n_ctx: 4096, n_batch: 512 }, { n_ctx: 2048, n_batch: 128 }];

export async function openCache() {
  try {
    return await caches.open(CACHE_NAME);
  } catch {
    return null;
  }
}

const MIB = 2 ** 20;
const COMPAT_MEMORY = "maximum:65536,shared:true";
// llama.cpp gives up on the graphics chip after 30 s; past this much silence
// the engine is taken for stuck and the next settings are tried.
const STALL_MS = 60000;
const MEM64_CHECK = 'isSupportMem64=()=>{try{return new WebAssembly.Memory({address:"i64",initial:BigInt("1")}),!0}catch(e){return!1}}';
// A tiny module holding a 64-bit table and memory, as wllama's default build does.
const MEM64_PROBE = [0, 97, 115, 109, 1, 0, 0, 0, 4, 4, 1, 112, 4, 1, 5, 3, 1, 4, 1];
const hasMemory64 = () => WebAssembly.validate(new Uint8Array(MEM64_PROBE));

let wllama = null;
function engineCode() {
  wllama ??= Promise.all([
    fetch(abs("./wllama3/index.js")).then((r) => r.text()).then((code) => {
      const patched = code.replace(MEM64_CHECK, `isSupportMem64=()=>WebAssembly.validate(new Uint8Array([${MEM64_PROBE}]))`);
      return import(URL.createObjectURL(new Blob([patched], { type: "text/javascript" })));
    }),
    fetch(abs("./wllama3/compat/wllama.js")).then((r) => r.text()),
  ]);
  return wllama;
}

// The model as a Blob (wllama reads it piece by piece while loading): from the
// Cache API if it is there, otherwise downloaded and saved there for next time.
const blobs = {};
export function modelBlob(url, ui = {}) {
  blobs[url] ??= download(url, ui).catch((e) => {
    delete blobs[url];
    throw e;
  });
  return blobs[url];
}

async function download(url, { onProgress, onStatus }) {
  const cache = await openCache();
  const hit = await cache?.match(url).catch(() => null);
  const cachedSize = Number(hit?.headers.get("content-length"));
  if (hit && cachedSize > 0) {
    onStatus?.("Lecture depuis l'appareil…");
    const blob = await hit.blob();
    if (blob.size === cachedSize) return blob;
    await cache.delete(url).catch(() => {});
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`téléchargement impossible (erreur ${res.status})`);
  const size = Number(res.headers.get("content-length"));
  if (!size) throw new Error("téléchargement impossible (taille inconnue)");
  // Chunks are gathered into Blobs of 16 Mio as they arrive, so the bytes are never held twice.
  const reader = res.body.getReader();
  const parts = [];
  let chunks = [];
  let pending = 0;
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (value) {
      chunks.push(value);
      pending += value.length;
      onProgress?.((loaded += value.length), size);
    }
    if (pending >= 16 * MIB || (done && pending)) {
      parts.push(new Blob(chunks));
      chunks = [];
      pending = 0;
    }
    if (done) break;
  }
  if (loaded !== size) throw new Error("téléchargement impossible (fichier incomplet)");
  const blob = new Blob(parts);
  cache?.put(url, new Response(blob, { headers: { "content-length": String(size), "content-type": "application/octet-stream" } })).catch(() => {});
  return blob;
}

// Finds the files of a Hugging Face repository by quantisation, e.g. Q4_0 for
// the model and Q8_0 for the vision part (or a list, by preference). Offline,
// the Cache API says what is there.
export async function resolveHF({ repo, quant, mmprojQuant }) {
  const base = `https://huggingface.co/${repo}/resolve/main/`;
  let paths;
  try {
    const res = await fetch(`https://huggingface.co/api/models/${repo}/tree/main?recursive=true`);
    if (!res.ok) throw new Error(`erreur ${res.status}`);
    paths = (await res.json()).filter((f) => f.type === "file").map((f) => f.path);
  } catch (e) {
    const cache = await openCache();
    paths = ((await cache?.keys().catch(() => [])) ?? []).map((r) => r.url).filter((u) => u.startsWith(base)).map((u) => u.slice(base.length));
    if (!paths.length) throw new Error(`téléchargement impossible (${repo} : ${e.message})`);
  }
  const pick = (quants, mmproj) => [quants].flat().map((q) => paths.find((p) => /\.gguf$/i.test(p) && /mmproj/i.test(p) === mmproj && p.toUpperCase().includes(q.toUpperCase()))).find(Boolean);
  const model = pick(quant, false);
  const projector = mmprojQuant && pick(mmprojQuant, true);
  if (!model || (mmprojQuant && !projector)) throw new Error(`téléchargement impossible (fichiers introuvables dans ${repo})`);
  return [base + model, ...(projector ? [base + projector] : [])];
}

// Loads one source (the model, plus its vision part if any) with one setting.
// Returns { label, gpu, chat(messages, { maxTokens, signal, onText, ...sampling }), release() },
// chat resolving to the whole reply, release freeing the engine's memory.
async function attempt(files, settings, ui) {
  const [{ Wllama }, compatCode] = await engineCode();
  const parts = [];
  for (const url of files) parts.push(await modelBlob(url, ui));
  const size = parts.reduce((n, b) => n + b.size, 0);
  // Room for the model, then for the conversation, the computations and any image.
  const headroom = (files.length > 1 ? 768 : 512) * MIB;
  const pages = Math.min(65536, Math.ceil((size + headroom) / 65536));
  const code = compatCode.replace(COMPAT_MEMORY, `maximum:${pages},shared:true`);
  // The engine's log says where the layers went (processor or graphics chip),
  // and its last line is shown while loading, with how much of the model was read.
  const lines = [];
  let lastActivity = performance.now();
  let read = 0;
  let fail;
  const failed = new Promise((_, reject) => (fail = reject));
  const keep = (...args) => {
    const line = args.map((a) => a?.message ?? String(a)).join(" ").trim();
    lines.push(line);
    lastActivity = performance.now();
    ui.onDetail?.(line.slice(0, 200));
  };
  const w = new Wllama({ default: abs("./wllama3/wllama.wasm") }, {
    logger: {
      debug: keep,
      log: keep,
      warn: keep,
      error: (...args) => {
        keep(...args);
        console.error(...args);
        // An error event comes from the worker itself, which wllama would wait for forever.
        if (args[0] instanceof Event) fail(new Error(`le moteur s'est arrêté (${args[0].message || "erreur inconnue"})`));
      },
    },
  });
  w.setCompat({ wasm: abs("./wllama3/compat/wllama.wasm"), worker: { code } });
  // The engine only needs these from each file; slice() also tells how far it has read.
  const sources = parts.map((blob, i) => ({
    size: blob.size,
    name: `model-${i}.gguf`,
    stream: () => blob.stream(),
    slice: (start, end, type) => {
      read = Math.max(read, parts.slice(0, i).reduce((n, b) => n + b.size, 0) + (end ?? blob.size));
      lastActivity = performance.now();
      return blob.slice(start, end, type);
    },
  }));
  const t0 = performance.now();
  const tick = setInterval(() => {
    ui.onEngine?.((performance.now() - t0) / 1000, read / size);
    if (performance.now() - lastActivity > STALL_MS) {
      fail(new Error(`le moteur ne répond plus depuis ${STALL_MS / 1000} s (dernière étape : ${lines.at(-1) || "démarrage"})`));
    }
  }, 500);
  try {
    await Promise.race([w.loadModel(sources, { ...settings, n_parallel: 1 }), failed]);
    // wllama 3.8 reports success even when llama.cpp could not read the file.
    if (!(w.getModelMetadata().hparams.nLayer > 0)) {
      throw new Error(lines.find((l) => /error loading model|failed to load/.test(l)) ?? "le modèle n'a pas pu être lu");
    }
  } catch (e) {
    await Promise.race([w.exit().catch(() => {}), new Promise((r) => setTimeout(r, 2000))]);
    throw e;
  } finally {
    clearInterval(tick);
  }
  const offload = lines.map((l) => /offloaded (\d+)\/(\d+) layers to GPU/.exec(l)).find(Boolean);
  const gpu = !!offload && +offload[1] > 0;
  const threads = w.getNumThreads();
  const compat = !WebAssembly.Suspending || !hasMemory64();
  return {
    w,
    gpu,
    release: () => Promise.race([w.exit().catch(() => {}), new Promise((r) => setTimeout(r, 2000))]),
    label: `moteur v3${compat ? " compat" : ""} · ${gpu ? `puce graphique (${offload[1]}/${offload[2]} couches)` : `processeur, ${threads} cœur${threads > 1 ? "s" : ""}`}`,
    chat: async (messages, { maxTokens = 512, signal, onText, ...sampling } = {}) => {
      let text = "";
      await w.createChatCompletion({
        messages,
        stream: true,
        max_tokens: maxTokens,
        temperature: 0.7,
        top_k: 40,
        top_p: 0.9,
        repeat_penalty: 1.1,
        ...sampling,
        abortSignal: signal,
        onData: (chunk) => {
          const piece = chunk.choices?.[0]?.delta?.content;
          if (piece) onText?.((text += piece));
        },
      });
      return text;
    },
  };
}

// Loads a model: { sources: [[file, ...], ...] } (alternatives, each the model
// plus its vision part if any) or { hf: [{ repo, quant, mmprojQuant }, ...] }.
// Tries the graphics chip first, then the processor, then less memory.
// ui: { onProgress(loaded, total), onStatus(text), onDetail(line), onEngine(seconds, fractionRead), onRetry(text) }.
// Returns the engine (see attempt) with ctx (context size) and errors (earlier failed attempts).
export async function loadModel(model, ui = {}, settingsList = SETTINGS) {
  const ladder = navigator.gpu
    ? [settingsList[0], ...settingsList.map((s) => ({ ...s, n_gpu_layers: 0 }))]
    : settingsList.map((s) => ({ ...s, n_gpu_layers: 0 }));
  const errors = [];
  const cache = await openCache();
  const candidates = model.sources ?? model.hf.map((hf) => () => resolveHF(hf));
  // A source already in the Cache API goes first: no download at all.
  const cached = await Promise.all(candidates.map((c) => (Array.isArray(c) ? Promise.all(c.map((u) => cache?.match(u).then(Boolean).catch(() => false) ?? false)).then((all) => all.every(Boolean)) : false)));
  const order = [...candidates.filter((_, i) => cached[i]), ...candidates.filter((_, i) => !cached[i])];
  outer: for (const candidate of order) {
    let files;
    try {
      files = Array.isArray(candidate) ? candidate : await candidate();
    } catch (e) {
      errors.push(String(e?.message ?? e));
      continue;
    }
    for (const settings of ladder) {
      try {
        if (errors.length) {
          ui.onRetry?.(settings.n_gpu_layers === 0 && ladder[0].n_gpu_layers !== 0 ? "Nouvel essai sur le processeur…" : "Nouvel essai avec moins de mémoire…");
        }
        const engine = await attempt(files, settings, ui);
        return Object.assign(engine, { ctx: settings.n_ctx, errors });
      } catch (e) {
        const message = String(e?.message ?? e);
        errors.push(message);
        // A download error will not be cured by using less memory: next source.
        if (/téléchargement|download|fetch|network|load failed/i.test(message)) continue outer;
      }
    }
    // A saved copy that loads with no settings is dropped, so the next visit downloads it again.
    for (const url of files) {
      await cache?.delete(url).catch(() => {});
      delete blobs[url];
    }
  }
  throw new Error(`${errors[0] ?? "erreur inconnue"}${errors.length > 1 ? ` (puis : ${errors.slice(1).join(" ; ")})` : ""}`);
}

// The usual French wording for the loading screen, for pages that show one.
export function describeEngine(seconds, fraction) {
  return `Mise en route du moteur · ${fmt(seconds)} s · modèle lu à ${fmt(100 * fraction)} %`;
}
