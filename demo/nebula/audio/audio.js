// Nébula: music and sound effects. A synthesizer written in Rust and compiled to WebAssembly
// runs inside an AudioWorklet, on the audio thread. It composes the music itself (seeded,
// sample-accurate) and synthesizes every sound effect: no audio files. This module is the
// small main-thread front end.
//
//   import { audio } from "./audio/audio.js";
//   startButton.addEventListener("pointerup", () => audio.unlock()); // iOS: inside a tap
//   audio.music("secteur", { sector: 2, seed: run.seed });
//   audio.intensity(0.6);
//   audio.sfx("tir", { pan: -0.2 });
//
// Every call is a safe no-op before unlock() and when Web Audio, AudioWorklet or WebAssembly
// is missing; nothing here throws. Files: worklet.js (processor), synth.wasm (SIMD build),
// synth-nosimd.wasm (fallback for engines without WebAssembly SIMD).

export const SCENES = ["titre", "secteur", "boss", "choix", "victoire", "defaite", "hangar"];
export const SFX_NAMES = [
  "tir", "tir_laser", "missile", "rail", "impact", "explosion_petite", "explosion_moyenne",
  "explosion_grosse", "touche", "bouclier", "bombe", "trou_noir", "overdrive", "ramasse",
  "amelioration", "niveau", "alerte", "boss_mort", "clic", "survol", "valider", "retour",
  "graze", "combo", "vague", "secteur",
];

const SCENE_SET = new Set(SCENES);
const SFX_SET = new Set(SFX_NAMES);
// These are limited by voices inside the synth instead of the 25 ms repeat filter.
const VOICE_LIMITED = new Set(["tir", "impact", "graze"]);
const REPEAT_MS = 25;

const WORKLET_URL = new URL("./worklet.js", import.meta.url);
const WASM_URL = new URL("./synth.wasm", import.meta.url);
const WASM_FALLBACK_URL = new URL("./synth-nosimd.wasm", import.meta.url);

const W = typeof window !== "undefined" ? window : undefined;
const AC = W ? W.AudioContext || W.webkitAudioContext : undefined;
const SUPPORTED = (() => {
  try {
    return !!(
      AC &&
      typeof AudioWorkletNode === "function" &&
      typeof WebAssembly === "object" &&
      typeof fetch === "function" &&
      "audioWorklet" in AC.prototype
    );
  } catch {
    return false;
  }
})();

const S = {
  ctx: null,
  node: null,
  loading: null,
  failed: false,
  ready: false,
  unlocked: false,
  held: false, // suspended by the game
  hidden: typeof document !== "undefined" && document.visibilityState === "hidden",
  vol: { music: 1, sfx: 1 },
  want: null,
  wantKey: null,
  inten: 0,
  sentInten: -1,
  danger: false,
  slow: false,
  q: [],
  flushing: false,
  last: new Map(),
  stats: null,
  info: null,
  error: null,
  listening: false,
};

// ---------------------------------------------------------------- helpers

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const num = (v, d) => (typeof v === "number" && Number.isFinite(v) ? v : d);
const now = () => (typeof performance !== "undefined" && performance.now ? performance.now() : Date.now());
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const later = typeof queueMicrotask === "function" ? queueMicrotask : (f) => Promise.resolve().then(f);

function seedOf(seed) {
  if (typeof seed === "number" && Number.isFinite(seed) && Number.isInteger(seed)) return seed >>> 0;
  const s = String(seed);
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

function safe(fn, fallback) {
  return (...args) => {
    try {
      return fn(...args);
    } catch {
      return fallback;
    }
  };
}

function post(cmd) {
  if (!S.node) return;
  S.q.push(cmd);
  if (!S.flushing) {
    S.flushing = true;
    later(flush);
  }
}

function flush() {
  S.flushing = false;
  if (!S.node || !S.q.length) return;
  const q = S.q;
  S.q = [];
  try {
    S.node.port.postMessage(q);
  } catch {}
}

function snapshot() {
  const s = [
    ["vol", S.vol.music, S.vol.sfx],
    ["int", S.inten],
    ["danger", S.danger],
    ["slow", S.slow],
  ];
  if (S.want) s.push(["music", S.want.scene, S.want.sector, S.want.seed]);
  S.sentInten = S.inten;
  return s;
}

function running() {
  return !!(S.node && S.ctx && S.ctx.state === "running" && !S.held && !S.hidden);
}

// ---------------------------------------------------------------- loading

async function fetchBytes(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return r.arrayBuffer();
}

async function load(ctx) {
  const mod = ctx.audioWorklet.addModule(WORKLET_URL.href);
  mod.catch(() => {}); // awaited below; never an unhandled rejection if the wasm fails first
  let bytes = await fetchBytes(WASM_URL.href);
  if (!WebAssembly.validate(bytes)) bytes = await fetchBytes(WASM_FALLBACK_URL.href);
  await mod;
  const node = new AudioWorkletNode(ctx, "nebula-synth", {
    numberOfInputs: 0,
    numberOfOutputs: 1,
    outputChannelCount: [2],
    processorOptions: { wasm: bytes, state: snapshot(), seed: (Math.random() * 4294967296) >>> 0 },
  });
  node.onprocessorerror = () => {
    S.failed = true;
    S.error = "processorerror";
    try {
      node.disconnect();
    } catch {}
    S.node = null;
  };
  node.port.onmessage = (e) => {
    const d = e.data || {};
    if (d.type === "ready") {
      S.ready = true;
      S.info = d;
    } else if (d.type === "stats") S.stats = d;
    else if (d.type === "error") {
      S.failed = true;
      S.error = d.message;
    }
  };
  node.connect(ctx.destination);
  S.node = node;
}

function resumeIfNeeded() {
  if (!S.ctx || !S.unlocked || S.held || S.hidden || S.failed) return;
  if (S.ctx.state !== "running") S.ctx.resume().catch(() => {});
}

function listen() {
  if (S.listening || typeof document === "undefined") return;
  S.listening = true;
  document.addEventListener("visibilitychange", safe(() => {
    S.hidden = document.visibilityState === "hidden";
    if (!S.ctx) return;
    if (S.hidden) S.ctx.suspend().catch(() => {});
    else resumeIfNeeded();
  }));
  if (W) W.addEventListener("pageshow", safe(resumeIfNeeded));
  // iOS can leave the context "interrupted" (call, Siri, another app): any later tap resumes it.
  for (const ev of ["touchend", "pointerup", "keydown"]) {
    document.addEventListener(ev, safe(resumeIfNeeded), { passive: true, capture: true });
  }
}

function unlock() {
  if (!SUPPORTED || S.failed) return Promise.resolve();
  // The game may call this on every tap: once running and loaded, it costs nothing.
  if (S.ctx && S.node && S.ctx.state === "running" && S.unlocked && !S.held) return Promise.resolve();
  try {
    // iOS 17+: play through the silent switch, like a game.
    if (typeof navigator !== "undefined" && navigator.audioSession && navigator.audioSession.type !== "playback") {
      navigator.audioSession.type = "playback";
    }
  } catch {}
  if (!S.ctx) {
    try {
      S.ctx = new AC({ latencyHint: "interactive" });
    } catch {
      try {
        S.ctx = new AC();
      } catch {
        S.failed = true;
        return Promise.resolve();
      }
    }
    listen();
    S.loading = load(S.ctx).catch((e) => {
      S.failed = true;
      S.error = String((e && e.message) || e);
      // nothing will play: release the audio hardware (battery)
      try {
        S.ctx.close().catch(() => {});
      } catch {}
    });
  }
  S.unlocked = true;
  S.held = false;
  // Older WebKit only unlocks when a source starts inside the gesture.
  try {
    const src = S.ctx.createBufferSource();
    src.buffer = S.ctx.createBuffer(1, 1, S.ctx.sampleRate);
    src.connect(S.ctx.destination);
    src.start(0);
  } catch {}
  let resumed = Promise.resolve();
  if (S.ctx.state !== "running" && !S.hidden) {
    try {
      resumed = S.ctx.resume().catch(() => {});
    } catch {}
  }
  return Promise.race([Promise.all([resumed, S.loading]), wait(1500)]).then(
    () => undefined,
    () => undefined,
  );
}

// ---------------------------------------------------------------- public API

export const audio = {
  unlock: () => {
    try {
      return unlock();
    } catch {
      return Promise.resolve();
    }
  },

  setVolumes: safe((v) => {
    const { music, sfx } = v || {};
    if (music != null && Number.isFinite(+music)) S.vol.music = clamp(+music, 0, 1);
    if (sfx != null && Number.isFinite(+sfx)) S.vol.sfx = clamp(+sfx, 0, 1);
    post(["vol", S.vol.music, S.vol.sfx]);
  }),

  music: safe((scene, opts) => {
    const { sector = 0, seed = 1 } = opts || {};
    if (scene != null && !SCENE_SET.has(scene)) return;
    const want = scene == null ? null : { scene, sector: clamp(Math.floor(num(+sector, 0)), 0, 4), seed: seedOf(seed) };
    const key = want ? `${want.scene}|${want.sector}|${want.seed}` : null;
    if (key === S.wantKey) return;
    S.want = want;
    S.wantKey = key;
    post(["music", want && want.scene, want ? want.sector : 0, want ? want.seed : 0]);
  }),

  intensity: safe((x) => {
    S.inten = clamp(num(+x, 0), 0, 1);
    if (Math.abs(S.inten - S.sentInten) < 0.004) return;
    S.sentInten = S.inten;
    post(["int", S.inten]);
  }),

  danger: safe((on) => {
    if (!!on === S.danger) return;
    S.danger = !!on;
    post(["danger", S.danger]);
  }),

  slowmo: safe((on) => {
    if (!!on === S.slow) return;
    S.slow = !!on;
    post(["slow", S.slow]);
  }),

  sfx: safe((name, opts) => {
    if (!running() || !SFX_SET.has(name)) return;
    if (!VOICE_LIMITED.has(name)) {
      const t = now();
      const last = S.last.get(name);
      if (last !== undefined && t - last < REPEAT_MS) return;
      S.last.set(name, t);
    }
    const o = opts || {};
    post(["sfx", name, clamp(num(o.pan, 0), -1, 1), clamp(num(o.pitch, 1), 0.25, 4), clamp(num(o.gain, 1), 0, 2)]);
  }),

  stop: safe(() => {
    S.want = null;
    S.wantKey = null;
    S.danger = false;
    S.slow = false;
    post(["stop"]);
  }),

  suspend: safe(() => {
    S.held = true;
    if (S.ctx) S.ctx.suspend().catch(() => {});
  }),

  resume: safe(() => {
    S.held = false;
    resumeIfNeeded();
  }),
};

// For tests and the debug overlay: state of the engine (never needed by the game).
export const audioDebug = {
  supported: SUPPORTED,
  state: () => ({
    supported: SUPPORTED,
    context: S.ctx ? S.ctx.state : null,
    sampleRate: S.ctx ? S.ctx.sampleRate : 0,
    ready: S.ready,
    failed: S.failed,
    error: S.error,
    unlocked: S.unlocked,
    stats: S.stats,
    info: S.info,
  }),
  stats: safe((on) => post(["stats", !!on])),
  time: () => (S.ctx ? S.ctx.currentTime : 0),
};
