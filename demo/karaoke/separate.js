// Karaoke engine: separates the voice of a song from its music, on the device.
//
// The AI is SCNet (MIT licence), run by ONNX Runtime Web 1.18 in WebAssembly. DOM-free ES
// module: it uses Web Workers, fetch, the Cache API and (to decode or resample) the Web Audio
// API, but never the page. Files are found next to this module (import.meta.url), so another
// page can import it from its own folder:
//
//   import { decode, separate, toWav, release } from "../karaoke/separate.js";
//   const song = await decode(file);                 // { channels, sampleRate: 44100 }
//   const { vocals, music, sampleRate } = await separate(song, { onProgress, signal });
//   const blob = toWav(music, sampleRate);           // 16-bit PCM WAV
//   release();                                       // gives the memory back (~0.5 GB per worker)
//
// How: the song is cut into 11 s segments (the length SCNet was trained on) overlapping by
// 10 %; each worker turns a segment into a spectrogram, runs the model and turns the vocals
// back into sound; the segments are cross-faded together here. The music is the song minus
// the vocals, so voice + music gives back the original exactly.

const here = (path) => new URL(path, import.meta.url).href;

export const SAMPLE_RATE = 44100;
export const MODEL_URL = here("scnet.onnx");
export const MODEL_BYTES = 11084062;
const CACHE = "karaoke-scnet-v1"; // change with the model file
const HOP = 1024;
const FRAMES = 476; // 11 s: SCNet's training segment, its best quality
// Seconds of computation per second of audio for one worker, before anything is measured
// (desktop Chromium, one core: 2.7 to 3).
const GUESS_RTF = 3;

const fmt = (v, d = 0) => v.toLocaleString("fr-FR", { maximumFractionDigits: d, minimumFractionDigits: d });

// A duration in words: "environ 4 minutes", "moins d'une minute", "environ 1 h 05".
export function duration(seconds) {
  if (!(seconds >= 0) || !isFinite(seconds)) return "";
  if (seconds < 45) return "moins d'une minute";
  const min = Math.round(seconds / 60);
  if (min < 60) return `environ ${min} minute${min > 1 ? "s" : ""}`;
  return `environ ${Math.floor(min / 60)} h ${String(min % 60).padStart(2, "0")}`;
}

// "environ 4 minutes restantes", "environ 1 minute restante", "moins d'une minute restante".
function remaining(seconds) {
  const d = duration(seconds);
  return d && `${d} restante${seconds >= 90 ? "s" : ""}`;
}

// What this device can afford. A phone gets one worker: each holds about 0.5 GB of
// WebAssembly memory, and iOS ends a tab that takes too much.
export function device() {
  const nav = typeof navigator === "undefined" ? {} : navigator;
  const ua = nav.userAgent || "";
  const phone = /iP(hone|ad|od)|Android|Mobile/.test(ua) || (nav.platform === "MacIntel" && nav.maxTouchPoints > 1);
  const cores = nav.hardwareConcurrency || 2;
  const memory = nav.deviceMemory || (phone ? 4 : 8); // GB, Chromium only
  const workers = phone ? 1 : Math.max(1, Math.min(4, cores - 1, Math.floor(memory / 2)));
  return { phone, workers, frames: FRAMES };
}

// Segments of L samples every L - O, starting O before the song so that every sample of the
// song is covered by complementary linear cross-fades (weights summing to exactly 1).
export function plan(N, L, O) {
  if (!(O >= 1 && 2 * O <= L)) throw new RangeError("overlap must be between 1 and L / 2");
  const starts = [];
  for (let s = -O; ; s += L - O) {
    starts.push(s);
    if (s + L - O >= N) break;
  }
  return starts;
}

export function weight(i, L, O) {
  return Math.min(1, (i + 0.5) / O, (L - i - 0.5) / O);
}

// Rough separation time in seconds, before starting.
export function estimate(seconds, { workers = device().workers, frames = FRAMES } = {}) {
  const L = (frames - 1) * HOP, O = overlapOf(frames, L);
  const segments = plan(Math.round(seconds * SAMPLE_RATE), L, O).length;
  return (Math.ceil(segments / workers) * L * GUESS_RTF) / SAMPLE_RATE;
}

function overlapOf(frames, L) {
  // Long segments need little overlap (10 %: 0.1 dB from 50 % in our tests); short ones more.
  return Math.round(L * (frames >= 400 ? 0.1 : 0.25));
}

function abortError(signal) {
  const reason = signal && signal.reason;
  if (reason instanceof Error) return reason;
  return new DOMException("Séparation annulée.", "AbortError");
}

function workerError(data) {
  if (data.memory) {
    const e = new Error("Pas assez de mémoire pour l'IA sur cet appareil. Fermez d'autres onglets ou applications, puis réessayez.");
    e.code = "memory";
    return e;
  }
  return new Error(`L'IA a rencontré une erreur : ${data.message}`);
}

// ---------- audio in ----------

const OfflineCtx = () => globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;

// Decodes a file (MP3, M4A/AAC, WAV…) at 44.1 kHz with the browser's own decoders.
export async function decode(file) {
  const bytes = file instanceof ArrayBuffer ? file : ArrayBuffer.isView(file) ? file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) : await file.arrayBuffer();
  const Ctx = OfflineCtx();
  if (!Ctx) throw new Error("Ce navigateur ne sait pas décoder l'audio (Web Audio absent).");
  const ctx = new Ctx(2, 1, SAMPLE_RATE);
  let buffer;
  try {
    buffer = await new Promise((resolve, reject) => {
      const p = ctx.decodeAudioData(bytes, resolve, reject);
      if (p && p.then) p.then(resolve, reject);
    });
  } catch {
    throw new Error("Impossible de lire ce fichier : format audio non reconnu par le navigateur.");
  }
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c));
  return { channels, sampleRate: buffer.sampleRate };
}

async function resample(channels, rate) {
  const Ctx = OfflineCtx();
  const N = channels[0].length, C = channels.length;
  const ctx = new Ctx(C, Math.max(1, Math.round((N * SAMPLE_RATE) / rate)), SAMPLE_RATE);
  const buf = ctx.createBuffer(C, N, rate);
  channels.forEach((ch, c) => buf.copyToChannel(ch, c));
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.connect(ctx.destination);
  src.start();
  const out = await ctx.startRendering();
  return Array.from({ length: C }, (_, c) => out.getChannelData(c));
}

// AudioBuffer, { channels, sampleRate }, or a file → two channels at 44.1 kHz.
async function prepare(input) {
  if (input && typeof input.getChannelData === "function") {
    input = { channels: Array.from({ length: input.numberOfChannels }, (_, c) => input.getChannelData(c)), sampleRate: input.sampleRate };
  } else if (input && (input instanceof ArrayBuffer || ArrayBuffer.isView(input) || typeof input.arrayBuffer === "function") && !input.channels) {
    input = await decode(input);
  }
  if (!input || !input.channels || !input.channels.length) throw new TypeError("separate(): attendu un AudioBuffer, { channels, sampleRate } ou un fichier audio");
  const mono = input.channels.length === 1;
  let channels = mono ? [input.channels[0], input.channels[0]] : input.channels.slice(0, 2);
  const rate = input.sampleRate || SAMPLE_RATE;
  if (rate !== SAMPLE_RATE) channels = await resample(channels, rate);
  return { channels, mono };
}

// ---------- the model and the workers ----------

let pool = null; // { workers: Worker[], size }
let stopCurrent = null; // aborts the separation in progress (release())

async function loadModel(onProgress, signal) {
  let cache = null;
  try {
    cache = await caches.open(CACHE);
    const hit = await cache.match(MODEL_URL);
    if (hit) {
      const bytes = await hit.arrayBuffer();
      if (bytes.byteLength === MODEL_BYTES) return bytes;
    }
  } catch {
    cache = null; // no Cache API (private browsing, file://): the HTTP cache still helps
  }
  const res = await fetch(MODEL_URL, { signal });
  if (!res.ok) throw new Error(`Modèle d'IA introuvable (${res.status}).`);
  const total = Number(res.headers.get("content-length")) || MODEL_BYTES;
  const bytes = new Uint8Array(Math.max(total, MODEL_BYTES));
  let got = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (got + value.length > bytes.length) throw new Error("Modèle d'IA plus gros que prévu.");
    bytes.set(value, got);
    got += value.length;
    onProgress?.({ phase: "download", fraction: got / total, loaded: got, total, message: `Téléchargement de l'IA : ${fmt((100 * got) / total)} % (${fmt(got / 1e6, 1)} / ${fmt(total / 1e6, 1)} Mo)` });
  }
  if (got !== MODEL_BYTES) throw new Error("Téléchargement du modèle incomplet, réessayez.");
  try {
    await cache?.put(MODEL_URL, new Response(bytes.slice(0)));
  } catch {
    // quota or private mode: fine, it will be downloaded again next time
  }
  return bytes.buffer;
}

function freePool() {
  if (pool) {
    for (const w of pool.workers) w.terminate();
    pool = null;
  }
}

async function getPool(size, onProgress, signal) {
  if (pool && pool.size === size) return pool;
  freePool();
  const model = await loadModel(onProgress, signal);
  if (signal?.aborted) throw abortError(signal);
  onProgress?.({ phase: "init", fraction: 0, message: "Démarrage de l'IA…" });
  const workers = [];
  const kill = () => workers.forEach((w) => w.terminate());
  try {
    await new Promise((resolve, reject) => {
      const onAbort = () => reject(abortError(signal));
      signal?.addEventListener("abort", onAbort, { once: true });
      let ready = 0;
      for (let i = 0; i < size; i++) {
        const w = new Worker(here("worker.js"));
        workers.push(w);
        w.onmessage = ({ data }) => {
          if (data.type === "ready") {
            if (++ready === size) {
              signal?.removeEventListener("abort", onAbort);
              resolve();
            }
          } else reject(workerError(data));
        };
        w.onerror = (e) => reject(new Error(`Le calcul n'a pas pu démarrer (${e.message || "worker"}).`));
        const copy = i === size - 1 ? model : model.slice(0);
        w.postMessage({ type: "init", model: copy }, [copy]);
      }
    });
  } catch (err) {
    kill();
    throw err;
  }
  pool = { workers, size };
  return pool;
}

// Stops any separation in progress and frees the workers, their ONNX sessions and their
// WebAssembly memory. The model stays in the Cache API for the next time.
export function release() {
  if (stopCurrent) stopCurrent();
  freePool();
}

// ---------- separation ----------

// input: AudioBuffer, { channels: Float32Array[], sampleRate }, or a File/Blob/ArrayBuffer.
// options: onProgress({ phase, fraction, message, done, total, eta, elapsed, workers }),
//   signal (AbortSignal), workers (parallel workers), frames (segment length in STFT frames,
//   even, at most 476; smaller needs less memory and separates less well).
// Resolves { vocals, music, sampleRate, seconds, workers, frames }: Float32Array per channel
// (one channel if the input had one).
export async function separate(input, { onProgress, signal, workers, frames } = {}) {
  if (stopCurrent) throw new Error("Une séparation est déjà en cours.");
  if (signal?.aborted) throw abortError(signal);
  let stopped = null, cancelled = false;
  stopCurrent = () => {
    cancelled = true;
    stopped?.();
  };
  try {
    const { channels, mono } = await prepare(input);
    const N = channels[0].length;
    const dev = device();
    const T = Math.min(FRAMES, Math.max(16, 2 * Math.round((frames || dev.frames) / 2)));
    const L = (T - 1) * HOP, O = overlapOf(T, L);
    const starts = plan(N, L, O);
    const W = Math.max(1, Math.min(workers || dev.workers, starts.length));

    // SCNet hears the song normalized by the mean and deviation of its mid channel; the vocals
    // are scaled back, and the mean (DC) is left in the music.
    let sum = 0, sq = 0;
    for (let i = 0; i < N; i++) sum += (channels[0][i] + channels[1][i]) / 2;
    const mean = sum / Math.max(1, N);
    for (let i = 0; i < N; i++) { const d = (channels[0][i] + channels[1][i]) / 2 - mean; sq += d * d; }
    const std = Math.sqrt(sq / Math.max(1, N - 1)) + 1e-8;

    const { workers: ws } = await getPool(W, onProgress, signal);
    if (cancelled) {
      freePool();
      throw new DOMException("Séparation interrompue.", "AbortError");
    }
    if (signal?.aborted) throw abortError(signal);
    const vocals = [new Float32Array(N), new Float32Array(N)];
    const t0 = performance.now();
    const K = starts.length;
    const segSeconds = L / SAMPLE_RATE;
    const durations = [];
    let next = 0, done = 0;
    const busy = new Map(); // worker -> { k, t }

    const report = () => {
      const avg = durations.length ? durations.reduce((a, b) => a + b, 0) / durations.length : segSeconds * GUESS_RTF * 1000;
      const now = performance.now();
      let partial = 0;
      for (const { t } of busy.values()) partial += Math.min(0.95, (now - t) / avg);
      const fraction = Math.min(1, (done + partial) / K);
      const eta = ((K - done - partial) * avg) / W / 1000;
      const left = remaining(eta);
      onProgress?.({
        phase: "separate", fraction, done, total: K, eta, elapsed: (now - t0) / 1000, workers: W, measured: durations.length > 0,
        message: `Séparation : ${fmt(100 * fraction)} % · ${durations.length ? left : `${left} (première estimation)`}`,
      });
    };

    await new Promise((resolve, reject) => {
      let timer = 0;
      const end = (err) => {
        clearInterval(timer);
        signal?.removeEventListener("abort", onAbort);
        stopped = null;
        if (err) {
          // a worker stopped mid-segment is in an unknown state: start afresh next time
          freePool();
          reject(err);
        } else resolve();
      };
      const onAbort = () => end(abortError(signal));
      stopped = () => end(new DOMException("Séparation interrompue.", "AbortError"));
      signal?.addEventListener("abort", onAbort, { once: true });
      timer = setInterval(report, 1000);
      report();

      const feed = (w) => {
        if (next >= K) return;
        const k = next++, start = starts[k];
        const data = new Float32Array(2 * L);
        for (let c = 0; c < 2; c++) {
          const x = channels[c], o = c * L;
          for (let i = 0; i < L; i++) {
            let j = start + i;
            if (j < 0 || j >= N) j = reflect(j, N);
            data[o + i] = (x[j] - mean) / std;
          }
        }
        busy.set(w, { k, t: performance.now() });
        w.postMessage({ type: "run", id: k, frames: T, data }, [data.buffer]);
      };
      for (const w of ws) {
        w.onmessage = ({ data: m }) => {
          if (!stopped) return;
          if (m.type === "error") return end(workerError(m));
          if (m.type !== "done") return;
          const job = busy.get(w);
          busy.delete(w);
          durations.push(performance.now() - job.t);
          const start = starts[m.id], v = m.data;
          const from = Math.max(0, -start), to = Math.min(L, N - start);
          for (let c = 0; c < 2; c++) {
            const y = vocals[c], o = c * L;
            for (let i = from; i < to; i++) y[start + i] += v[o + i] * weight(i, L, O) * std;
          }
          done++;
          if (done === K) return end();
          report();
          feed(w);
        };
        w.onerror = (e) => end(new Error(`Le calcul s'est arrêté (${e.message || "worker"}).`));
        feed(w);
      }
    });

    const music = channels.map((x, c) => {
      const m = new Float32Array(N), v = vocals[c];
      for (let i = 0; i < N; i++) m[i] = x[i] - v[i];
      return m;
    });
    const seconds = (performance.now() - t0) / 1000;
    onProgress?.({ phase: "done", fraction: 1, done: K, total: K, eta: 0, elapsed: seconds, workers: W, message: "Séparation terminée." });
    const join = (pair) => {
      if (!mono) return pair;
      const m = new Float32Array(N);
      for (let i = 0; i < N; i++) m[i] = (pair[0][i] + pair[1][i]) / 2;
      return [m];
    };
    return { vocals: join(vocals), music: join(music), sampleRate: SAMPLE_RATE, seconds, workers: W, frames: T };
  } finally {
    stopCurrent = null;
  }
}

function reflect(i, n) {
  if (n === 1) return 0;
  const p = 2 * (n - 1);
  i = ((i % p) + p) % p;
  return i < n ? i : p - i;
}

// ---------- audio out ----------

// 16-bit PCM WAV (little-endian, interleaved), built in slices to keep memory low.
export function toWav(channels, sampleRate = SAMPLE_RATE) {
  const C = channels.length, N = channels[0].length;
  const h = new DataView(new ArrayBuffer(44));
  const text = (o, s) => { for (let i = 0; i < s.length; i++) h.setUint8(o + i, s.charCodeAt(i)); };
  text(0, "RIFF"); h.setUint32(4, 36 + N * C * 2, true); text(8, "WAVE");
  text(12, "fmt "); h.setUint32(16, 16, true); h.setUint16(20, 1, true); h.setUint16(22, C, true);
  h.setUint32(24, sampleRate, true); h.setUint32(28, sampleRate * C * 2, true); h.setUint16(32, C * 2, true); h.setUint16(34, 16, true);
  text(36, "data"); h.setUint32(40, N * C * 2, true);
  const parts = [h.buffer];
  const SLICE = 1 << 18;
  for (let s = 0; s < N; s += SLICE) {
    const n = Math.min(SLICE, N - s), pcm = new DataView(new ArrayBuffer(n * C * 2));
    for (let i = 0, o = 0; i < n; i++) {
      for (let c = 0; c < C; c++, o += 2) {
        const v = channels[c][s + i];
        pcm.setInt16(o, Math.round((v > 1 ? 1 : v < -1 ? -1 : v) * 32767), true);
      }
    }
    parts.push(pcm.buffer);
  }
  return new Blob(parts, { type: "audio/wav" });
}
