// Nébula: music and sound effects. A synthesizer written in Rust and compiled to WebAssembly
// runs inside an AudioWorklet, on the audio thread. It composes the music itself (seeded,
// sample-accurate) and synthesizes every sound effect: no audio files. This module is the
// small main-thread front end.
//
//   import { audio } from "./audio/audio.js";
//   startButton.addEventListener("pointerup", () => audio.unlock()); // iOS: inside a tap
//   audio.music("secteur", { sector: 2, seed: run.seed });   // sector 0..9
//   audio.music("fin", { seed: run.seed });                  // the ending, then the credits
//   audio.intensity(0.6);
//   audio.sfx("tir", { pan: -0.2 });
//   audio.beam({ on: true, hit: false, pan: 0.1 });            // every frame (continuous beam)
//
// Every call is a safe no-op before unlock() and when Web Audio, AudioWorklet or WebAssembly
// is missing; nothing here throws. Files: worklet.js (processor), synth.wasm (SIMD build),
// synth-nosimd.wasm (fallback for engines without WebAssembly SIMD).
//
// Coming back to the page: WebKit on iPhone/iPad can return the context "interrupted", stuck
// "suspended", or even "running" while it produces silence, and resume() only works inside a
// user gesture. So when the page was away (hidden more than a second on iOS, an interruption, a
// context closed or suspended behind our back, a page restored from the back/forward cache), the
// first gesture afterwards (any tap or key, and unlock() / resume()) rebuilds the context and the
// synth from the current state: same scene, sector, seed, volumes, intensity, danger, slow motion.

export const SCENES = ["titre", "secteur", "boss", "choix", "victoire", "defaite", "hangar", "fin"];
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
// iPhone, iPod, iPad (every browser there is WebKit; iPadOS reports a Mac with touch).
const IOS = (() => {
  try {
    const ua = (typeof navigator !== "undefined" && navigator.userAgent) || "";
    return /iP(hone|od|ad)/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  } catch {
    return false;
  }
})();
// Away longer than this (iOS): the context is not trusted any more.
const AWAY_MS = 1000;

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
  statsOn: false,
  gen: 0, // context generation: events from replaced contexts and nodes are ignored
  bytes: null, // the wasm, kept for rebuilds
  dirty: false, // the context may be broken: rebuild at the next gesture
  awayAt: 0, // when the page went away (hidden, pagehide, blur on iOS)
  asked: "run", // what we last asked the context: "run" or "suspend"
  rebuilds: 0,
  beam: { on: false, hit: false, pan: 0, t: 0 }, // what the audio thread was last told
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

// The beam goes silent at once (pause, hidden page, stop, scene change).
function beamOff() {
  const B = S.beam;
  if (!B.on) return;
  B.on = false;
  B.hit = false;
  post(["beam", false, false, B.pan]);
}

// ---------------------------------------------------------------- loading

async function fetchBytes(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status}`);
  return r.arrayBuffer();
}

async function load(ctx, gen) {
  const mod = ctx.audioWorklet.addModule(WORKLET_URL.href);
  mod.catch(() => {}); // awaited below; never an unhandled rejection if the wasm fails first
  if (!S.bytes) {
    let bytes = await fetchBytes(WASM_URL.href);
    if (!WebAssembly.validate(bytes)) bytes = await fetchBytes(WASM_FALLBACK_URL.href);
    S.bytes = bytes;
  }
  await mod;
  if (gen !== S.gen) return; // replaced by a newer context meanwhile
  const node = new AudioWorkletNode(ctx, "nebula-synth", {
    numberOfInputs: 0,
    numberOfOutputs: 1,
    outputChannelCount: [2],
    processorOptions: { wasm: S.bytes, state: snapshot(), stats: S.statsOn, seed: (Math.random() * 4294967296) >>> 0 },
  });
  node.onprocessorerror = () => {
    if (node !== S.node) return;
    S.failed = true;
    S.error = "processorerror";
    try {
      node.disconnect();
    } catch {}
    S.node = null;
  };
  node.port.onmessage = (e) => {
    if (node !== S.node) return;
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

// ---------------------------------------------------------------- the context's life

function playback() {
  try {
    // iOS 17+: play through the silent switch, like a game (asserted again on every rebuild).
    if (typeof navigator !== "undefined" && navigator.audioSession && navigator.audioSession.type !== "playback") {
      navigator.audioSession.type = "playback";
    }
  } catch {}
}

// Older WebKit only unlocks when a source starts inside the gesture.
function poke(ctx) {
  try {
    const src = ctx.createBufferSource();
    src.buffer = ctx.createBuffer(1, 1, ctx.sampleRate);
    src.connect(ctx.destination);
    src.start(0);
  } catch {}
}

function suspendCtx() {
  S.asked = "suspend";
  try {
    S.ctx.suspend().catch(() => {});
  } catch {}
}

function resumeCtx() {
  S.asked = "run";
  try {
    return S.ctx.resume().catch(() => {});
  } catch {
    return Promise.resolve();
  }
}

function newContext() {
  playback();
  let ctx;
  try {
    ctx = new AC({ latencyHint: "interactive" });
  } catch {
    try {
      ctx = new AC();
    } catch {
      return null;
    }
  }
  try {
    ctx.addEventListener("statechange", safe(() => {
      if (ctx !== S.ctx) return;
      const st = ctx.state;
      // a call, Siri, another app ("interrupted", WebKit), or closed under us: rebuild at the next tap
      if (st === "interrupted" || st === "closed") S.dirty = true;
      // iOS suspending on its own is not trusted either
      else if (st === "suspended" && IOS && S.asked === "run" && !S.held && !S.hidden) S.dirty = true;
    }));
  } catch {}
  return ctx;
}

// Loads the synth into `ctx`, restored from the current state.
function start(ctx) {
  S.ctx = ctx;
  S.node = null;
  S.ready = false;
  S.q = []; // the snapshot carries the state; pending effects are dropped
  S.beam.on = false; // a new synth has no beam until the game asks again
  const gen = ++S.gen;
  S.loading = load(ctx, gen).catch((e) => {
    if (gen !== S.gen) return; // an old context failing after its replacement: ignore it
    S.failed = true;
    S.error = String((e && e.message) || e);
    // nothing will play: release the audio hardware (battery)
    try {
      ctx.close().catch(() => {});
    } catch {}
  });
}

// A new context and synth in place of one that did not survive (inside a user gesture).
function rebuild() {
  const old = S.ctx;
  const oldNode = S.node;
  const ctx = newContext();
  if (!ctx) return;
  S.dirty = false;
  S.rebuilds++;
  try {
    if (oldNode) oldNode.disconnect();
  } catch {}
  try {
    if (old && old.state !== "closed") old.close().catch(() => {});
  } catch {}
  start(ctx);
  poke(ctx);
  resumeCtx();
  watch(true);
}

// After a resume the audio clock must move. If the context says "running" and the clock stands
// still, or (after a gesture) it is still not running, the next gesture rebuilds it.
function watch(gesture) {
  const ctx = S.ctx;
  if (!ctx || typeof setTimeout !== "function") return;
  const t0 = ctx.currentTime;
  setTimeout(safe(() => {
    if (ctx !== S.ctx || S.held || S.hidden || S.failed) return;
    if (ctx.state === "running" ? ctx.currentTime <= t0 : gesture) S.dirty = true;
  }), 1200);
}

// Inside a user gesture (our capture listeners, unlock(), resume()): repair what the page's
// absence broke. While the game holds the audio, the repair waits for its resume.
function heal() {
  if (!S.ctx || S.failed || S.hidden || !S.unlocked) return;
  const st = S.ctx.state;
  if (st === "closed" || st === "interrupted") S.dirty = true;
  if (S.held) return;
  if (S.dirty) rebuild();
  else if (st !== "running") {
    playback();
    poke(S.ctx);
    resumeCtx();
    watch(true);
  }
}

function resumeIfNeeded() {
  if (!S.ctx || !S.unlocked || S.held || S.hidden || S.failed) return;
  if (S.ctx.state !== "running") {
    resumeCtx();
    watch(false);
  }
}

function goneAway() {
  if (!S.awayAt) S.awayAt = now();
}

function cameBack() {
  if (S.awayAt && IOS && now() - S.awayAt > AWAY_MS) S.dirty = true;
  S.awayAt = 0;
}

function listen() {
  if (S.listening || typeof document === "undefined") return;
  S.listening = true;
  document.addEventListener("visibilitychange", safe(() => {
    const hidden = document.visibilityState === "hidden";
    if (hidden === S.hidden) return;
    S.hidden = hidden;
    if (hidden) {
      goneAway();
      beamOff();
      if (S.ctx) suspendCtx();
    } else {
      cameBack();
      resumeIfNeeded();
    }
  }));
  if (W) {
    W.addEventListener("pagehide", safe(goneAway));
    W.addEventListener("pageshow", safe((e) => {
      if (e && e.persisted) S.dirty = true; // back from the back/forward cache
      cameBack();
      resumeIfNeeded();
    }));
    W.addEventListener("blur", safe(() => IOS && goneAway()));
    W.addEventListener("focus", safe(() => {
      if (IOS && !S.hidden) cameBack();
      resumeIfNeeded();
    }));
  }
  // The first gesture after coming back repairs the context (capture: before the game's handlers).
  for (const ev of ["touchend", "pointerup", "click", "keydown"]) {
    document.addEventListener(ev, safe(heal), { passive: true, capture: true });
  }
}

function unlock() {
  if (!SUPPORTED || S.failed) return Promise.resolve();
  // The game calls this on every tap: once running, loaded and healthy, it costs nothing.
  if (S.ctx && S.node && S.ctx.state === "running" && S.unlocked && !S.held && !S.dirty) return Promise.resolve();
  playback();
  const first = !S.ctx;
  if (first) {
    const ctx = newContext();
    if (!ctx) {
      S.failed = true;
      return Promise.resolve();
    }
    listen();
    start(ctx);
  }
  S.unlocked = true;
  S.held = false;
  if (!first) heal(); // rebuilds if the context did not survive the page's absence
  poke(S.ctx);
  let resumed = Promise.resolve();
  if (S.ctx.state !== "running" && !S.hidden) resumed = resumeCtx();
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
    // ten sectors (0..9), each with its own music
    const want = scene == null ? null : { scene, sector: clamp(Math.floor(num(+sector, 0)), 0, 9), seed: seedOf(seed) };
    const key = want ? `${want.scene}|${want.sector}|${want.seed}` : null;
    if (key === S.wantKey) return;
    // the synth silences the beam outside a sector or its boss: the next call starts it again
    if (!want || (want.scene !== "secteur" && want.scene !== "boss")) S.beam.on = false;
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

  // The continuous beam ("Faisceau"): call it every frame with { on, hit, pan }: on while the
  // ship has the beam and it fires, hit while it burns a target, pan like sfx. Cheap: only
  // changes reach the audio thread (and a keep-alive every 150 ms while on). If the calls stop
  // for 0.5 s the beam turns itself off; pause, suspend, a hidden page, stop() and any scene but
  // "secteur" / "boss" silence it at once (and keep it off while they last).
  beam: safe((o) => {
    const B = S.beam;
    const fight = !!S.want && (S.want.scene === "secteur" || S.want.scene === "boss");
    const on = !!(o && o.on) && fight && running();
    if (!on && !B.on) return;
    const hit = on && !!o.hit;
    const pan = on ? clamp(num(+o.pan, 0), -1, 1) : B.pan;
    const t = now();
    if (on === B.on && hit === B.hit) {
      if (!on) return;
      const moved = Math.abs(pan - B.pan) >= 0.02 && t - B.t >= 30;
      if (!moved && t - B.t < 150) return;
    }
    B.on = on;
    B.hit = hit;
    B.pan = pan;
    B.t = t;
    post(["beam", on, hit, pan]);
  }),

  stop: safe(() => {
    S.beam.on = false;
    S.want = null;
    S.wantKey = null;
    S.danger = false;
    S.slow = false;
    post(["stop"]);
  }),

  suspend: safe(() => {
    beamOff();
    S.held = true;
    if (S.ctx) suspendCtx();
  }),

  // Called by the game inside the "Reprendre" tap: also the moment to repair the context.
  resume: safe(() => {
    S.held = false;
    heal();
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
    ios: IOS,
    dirty: S.dirty,
    rebuilds: S.rebuilds,
  }),
  stats: safe((on) => {
    S.statsOn = !!on;
    post(["stats", S.statsOn]);
  }),
  time: () => (S.ctx ? S.ctx.currentTime : 0),
  // tests only: the current AudioContext
  context: () => S.ctx,
};
