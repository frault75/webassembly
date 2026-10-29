// Abysse: music, the sea and every sound effect. A synthesizer written in Rust and compiled to
// WebAssembly runs inside an AudioWorklet, on the audio thread. It composes the music itself
// (seeded, sample-accurate), plays the sea and the sub (depth, thruster, drill, hull) and
// synthesizes every effect: no audio files. This module is the small main-thread front end.
//
//   import { audio } from "./audio/audio.js";
//   startButton.addEventListener("pointerup", () => audio.unlock()); // iOS: inside a tap
//   audio.music("plongee", { zone: 1, seed: dive.seed });
//   audio.depth(sub.y); audio.motor(throttle); audio.danger(threat);   // every frame is fine
//   audio.sfx("sonar", { pan: 0 });
//
// Every call is a safe no-op before unlock() and when Web Audio, AudioWorklet or WebAssembly
// is missing; nothing here throws. Files: worklet.js (processor), synth.wasm (SIMD build),
// synth-nosimd.wasm (fallback for engines without WebAssembly SIMD).

export const SCENES = ["base", "plongee", "danger", "leviathan", "remontee", "naufrage", "codex"];
export const SFX_NAMES = [
  "sonar", "scan", "scan_fini", "decouverte", "rare", "ramasse", "cristal", "tresor",
  "impact", "degats", "breche", "fusee", "harpon", "choc", "morsure", "electrique",
  "rugissement", "chant", "bulles", "vent_chaud", "alarme", "remontee",
  "achat", "amelioration", "contrat", "clic", "survol", "valider", "retour", "zone", "plouf",
];

const SCENE_SET = new Set(SCENES);
const SFX_SET = new Set(SFX_NAMES);
// Minimum time between two triggers of the same effect (ms). A scan tick called every frame
// stays a tick; everything else is protected from accidental double triggers.
const REPEAT_MS = { scan: 70, survol: 45, clic: 30, sonar: 150, alarme: 400, bulles: 60, vent_chaud: 250, chant: 1500, rugissement: 800, zone: 1000, plouf: 500 };
const REPEAT_DEFAULT = 25;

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

// continuous controls: [current, last sent, minimum change worth a message]
const CTL = { depth: [0, -1, 0.25], motor: [0, -1, 0.004], danger: [0, -1, 0.004], stress: [0, -1, 0.004] };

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
  drill: false,
  lowpower: false,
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

function control(name, v, lo, hi) {
  const c = CTL[name];
  c[0] = clamp(num(+v, 0), lo, hi);
  // always send the exact ends (silence, full) so a ramp never stops just short of them
  if (Math.abs(c[0] - c[1]) < c[2] && c[0] !== lo && c[0] !== hi) return;
  if (c[0] === c[1]) return;
  c[1] = c[0];
  post([name, c[0]]);
}

function snapshot() {
  const s = [["vol", S.vol.music, S.vol.sfx]];
  for (const k of Object.keys(CTL)) {
    s.push([k, CTL[k][0]]);
    CTL[k][1] = CTL[k][0];
  }
  s.push(["drill", S.drill], ["lowpower", S.lowpower], ["slow", S.slow]);
  if (S.want) s.push(["music", S.want.scene, S.want.zone, S.want.seed]);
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
  const node = new AudioWorkletNode(ctx, "abysse-synth", {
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

  // Crossfades. Same scene, zone and seed: nothing happens. Within "plongee" (and "danger",
  // which is "plongee" with the tension layer held at full), a new zone with the same seed
  // morphs in place over several seconds. null: the music fades to silence.
  music: safe((scene, opts) => {
    const { zone = 0, seed = 1 } = opts || {};
    if (scene != null && !SCENE_SET.has(scene)) return;
    const want = scene == null ? null : { scene, zone: clamp(Math.floor(num(+zone, 0)), 0, 4), seed: seedOf(seed) };
    const key = want ? `${want.scene}|${want.zone}|${want.seed}` : null;
    if (key === S.wantKey) return;
    S.want = want;
    S.wantKey = key;
    post(["music", want && want.scene, want ? want.zone : 0, want ? want.seed : 0]);
  }),

  depth: safe((m) => control("depth", m, 0, 12000)),
  motor: safe((x) => control("motor", x, 0, 1)),
  danger: safe((x) => control("danger", x, 0, 1)),
  stress: safe((x) => control("stress", x, 0, 1)),

  drill: safe((on) => {
    if (!!on === S.drill) return;
    S.drill = !!on;
    post(["drill", S.drill]);
  }),

  lowpower: safe((on) => {
    if (!!on === S.lowpower) return;
    S.lowpower = !!on;
    post(["lowpower", S.lowpower]);
  }),

  slowmo: safe((on) => {
    if (!!on === S.slow) return;
    S.slow = !!on;
    post(["slow", S.slow]);
  }),

  sfx: safe((name, opts) => {
    if (!running() || !SFX_SET.has(name)) return;
    const t = now();
    const last = S.last.get(name);
    if (last !== undefined && t - last < (REPEAT_MS[name] || REPEAT_DEFAULT)) return;
    S.last.set(name, t);
    const o = opts || {};
    post(["sfx", name, clamp(num(o.pan, 0), -1, 1), clamp(num(o.pitch, 1), 0.25, 4), clamp(num(o.gain, 1), 0, 2)]);
  }),

  // Silence: the music fades out, effects stop, the sub's sounds and the tension reset.
  stop: safe(() => {
    S.want = null;
    S.wantKey = null;
    S.drill = false;
    S.lowpower = false;
    S.slow = false;
    for (const k of Object.keys(CTL)) CTL[k][0] = CTL[k][1] = 0;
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
    music: S.want,
    controls: { depth: CTL.depth[0], motor: CTL.motor[0], danger: CTL.danger[0], stress: CTL.stress[0], drill: S.drill, lowpower: S.lowpower, slowmo: S.slow },
  }),
  stats: safe((on) => post(["stats", !!on])),
  time: () => {
    try {
      return S.ctx ? S.ctx.currentTime : 0;
    } catch {
      return 0;
    }
  },
};
