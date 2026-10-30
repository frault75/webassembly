// Écho: the sound of the game. A synthesizer written in Rust and compiled to WebAssembly runs
// inside an AudioWorklet, on the audio thread: every in-world sound is placed around the
// listener's head for headphones (binaural: interaural time and level differences, head shadow,
// front/back and elevation cues, distance, air absorption, proximity), the room follows the
// space (early reflections and a tail that reveal its size), the player's heartbeat and breath
// live inside the head, and the ambiences and the music are composed live (seeded). No audio
// files. This module is the small main-thread front end.
//
//   import { audio } from "./audio/audio.js";
//   startButton.addEventListener("pointerup", () => audio.unlock()); // iOS: inside a tap
//   audio.music("niveau", { theme: 1, seed: level.seed });
//   audio.room(6, 0.2);                                    // when the space changes
//   audio.sfx("clap", { az: 0, el: -0.3, dist: 0.5 });
//   audio.voice(7, "souffle", { az, el, dist });           // every frame is fine
//   audio.intensity(threat); audio.heartbeat(fear); audio.breath(panic);
//
// Angles in radians: az 0 ahead, +π/2 right, ±π behind; el + up. Distances in metres.
// Every call is a safe no-op before unlock() and when Web Audio, AudioWorklet or WebAssembly
// is missing; nothing here throws. Files: worklet.js (processor), synth.wasm (SIMD build),
// synth-nosimd.wasm (fallback for engines without WebAssembly SIMD).

export const SCENES = ["titre", "niveau", "poursuite", "mort", "sortie", "carnet"];
export const SFX_NAMES = [
  "pas_pierre", "pas_eau", "pas_metal", "pas_bois", "pas_os",
  "pierre_lancer", "pierre_impact", "pierre_eau", "clap", "ramasse", "sceau", "porte", "carillon",
  "clic", "souffle", "grognement", "cri", "pas_creature", "course_creature", "saisie", "survie",
  "goutte", "gravats", "atout", "souvenir", "clic_ui", "survol", "valider", "retour",
];
// Names a voice() can loop and move: the two true loops, and any in-world one-shot (repeated at
// its natural rhythm while it follows its position).
export const VOICE_NAMES = [
  "souffle", "course_creature",
  "pas_pierre", "pas_eau", "pas_metal", "pas_bois", "pas_os", "pierre_lancer", "pierre_impact",
  "pierre_eau", "clap", "ramasse", "sceau", "porte", "carillon", "clic", "grognement", "cri",
  "pas_creature", "survie", "goutte", "gravats",
];

const SCENE_SET = new Set(SCENES);
const SFX_SET = new Set(SFX_NAMES);
const VOICE_SET = new Set(VOICE_NAMES);
// Minimum time between two triggers of the same effect (ms): protects against accidental double
// triggers in the same frame, never against real repeats.
const REPEAT_MS = {
  clic_ui: 30, survol: 45, carillon: 250, porte: 1500, sceau: 300, cri: 300, grognement: 150,
  saisie: 400, survie: 400, atout: 300, souvenir: 500, goutte: 12, clap: 80,
};
const REPEAT_DEFAULT = 20;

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
const CTL = { int: [0, -1, 0.004], heart: [0, -1, 0.004], breath: [0, -1, 0.004] };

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
  room: [6, 0.3],
  roomSent: null,
  voices: new Map(), // id -> [name, az, el, dist, gain, pitch]
  vdirty: false,
  q: [],
  vidx: new Map(), // id -> index of its pending 'v' command in q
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
const r4 = (x) => Math.round(x * 1e4) / 1e4; // tiny messages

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
  schedule();
}

function schedule() {
  if (!S.flushing) {
    S.flushing = true;
    later(flush);
  }
}

function flush() {
  S.flushing = false;
  S.vidx.clear();
  if (!S.node || !S.q.length) return;
  const q = S.q;
  S.q = [];
  try {
    S.node.port.postMessage(q);
  } catch {}
}

function control(name, v) {
  const c = CTL[name];
  c[0] = clamp(num(+v, 0), 0, 1);
  // always send the exact ends so a ramp never stops just short of them
  if (Math.abs(c[0] - c[1]) < c[2] && c[0] !== 0 && c[0] !== 1) return;
  if (c[0] === c[1]) return;
  c[1] = c[0];
  post([name, c[0]]);
}

function voiceCmd(id, v) {
  return ["v", id, v[0], v[1], v[2], v[3], v[4], v[5]];
}

// One message per voice per microtask: the latest position wins.
function postVoice(id, v) {
  if (!S.node) return;
  const i = S.vidx.get(id);
  if (i !== undefined) S.q[i] = voiceCmd(id, v);
  else {
    S.vidx.set(id, S.q.length);
    S.q.push(voiceCmd(id, v));
  }
  schedule();
}

function syncVoices() {
  S.vdirty = false;
  for (const [id, v] of S.voices) postVoice(id, v);
}

function snapshot() {
  const s = [["vol", S.vol.music, S.vol.sfx], ["room", S.room[0], S.room[1]]];
  S.roomSent = S.room.slice();
  for (const k of Object.keys(CTL)) {
    s.push([k, CTL[k][0]]);
    CTL[k][1] = CTL[k][0];
  }
  if (S.want) s.push(["music", S.want.scene, S.want.theme, S.want.seed]);
  for (const [id, v] of S.voices) s.push(voiceCmd(id, v));
  S.vdirty = false;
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
  const node = new AudioWorkletNode(ctx, "echo-synth", {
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
  if (S.ctx.state !== "running") S.ctx.resume().then(() => S.vdirty && syncVoices(), () => {});
  else if (S.vdirty) syncVoices();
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
  // iOS can leave the context "interrupted" (a call, Siri, another app): any later tap resumes it.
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

function pos(o) {
  const p = o || {};
  return [
    r4(num(+p.az, 0)),
    r4(clamp(num(+p.el, 0), -1.5707, 1.5707)),
    r4(clamp(num(+p.dist, 1), 0.05, 500)),
    r4(clamp(num(+p.gain, 1), 0, 4)),
    r4(clamp(num(+p.pitch, 1), 0.25, 4)),
  ];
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

  // Crossfades. Same scene, theme and seed: nothing happens. Within a level ("niveau", and
  // "poursuite", which is "niveau" with the tension held at full), a new theme with the same
  // seed morphs in place. null: the music and the ambience fade to silence.
  music: safe((scene, opts) => {
    const { theme = 0, seed = 1 } = opts || {};
    if (scene != null && !SCENE_SET.has(scene)) return;
    const want = scene == null ? null : { scene, theme: clamp(Math.floor(num(+theme, 0)), 0, 4), seed: seedOf(seed) };
    const key = want ? `${want.scene}|${want.theme}|${want.seed}` : null;
    if (key === S.wantKey) return;
    S.want = want;
    S.wantKey = key;
    post(["music", want && want.scene, want ? want.theme : 0, want ? want.seed : 0]);
  }),

  intensity: safe((x) => control("int", x)),
  heartbeat: safe((x) => control("heart", x)),
  breath: safe((x) => control("breath", x)),

  // The space: size in metres (≈2 corridor, 6 room, 25 vast hall), damping 0..1 (bare stone
  // rings; soft, wet or dusty surfaces absorb). Small changes are smoothed; a new size crossfades.
  room: safe((size, damping) => {
    const s = clamp(num(+size, S.room[0]), 1, 60);
    const d = clamp(num(+damping, S.room[1]), 0, 1);
    S.room = [s, d];
    const p = S.roomSent;
    if (p && Math.abs(Math.log(s / p[0])) < 0.02 && Math.abs(d - p[1]) < 0.01) return;
    S.roomSent = [s, d];
    post(["room", r4(s), r4(d)]);
  }),

  sfx: safe((name, opts) => {
    if (!running() || !SFX_SET.has(name)) return;
    const t = now();
    const last = S.last.get(name);
    if (last !== undefined && t - last < (REPEAT_MS[name] || REPEAT_DEFAULT)) return;
    S.last.set(name, t);
    post(["sfx", name, ...pos(opts)]);
  }),

  // Starts (if new) or updates a looping voice placed in the world; the game picks the id.
  voice: safe((id, name, opts) => {
    if (!VOICE_SET.has(name) || typeof id !== "number" || !Number.isFinite(id)) return;
    id |= 0;
    const v = [name, ...pos(opts)];
    S.voices.set(id, v);
    if (running()) {
      if (S.vdirty) syncVoices();
      else postVoice(id, v);
    } else S.vdirty = true;
  }),

  stopVoice: safe((id) => {
    if (typeof id !== "number" || !Number.isFinite(id)) return;
    id |= 0;
    if (!S.voices.delete(id)) return;
    if (S.vidx.has(id)) {
      S.q.splice(S.vidx.get(id), 1);
      S.vidx.clear();
      S.q.forEach((c, i) => c[0] === "v" && S.vidx.set(c[1], i));
    }
    post(["vs", id]);
  }),

  // Silence: the music fades out, effects and voices stop, tension, heartbeat and breath reset.
  stop: safe(() => {
    S.want = null;
    S.wantKey = null;
    S.voices.clear();
    S.vdirty = false;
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
    room: S.room.slice(),
    voices: [...S.voices.keys()],
    controls: { intensity: CTL.int[0], heartbeat: CTL.heart[0], breath: CTL.breath[0] },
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
