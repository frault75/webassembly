// Le Donjon: music and sound effects, all synthesized live with the Web Audio API (no audio files).
//
//   import { audio } from "./audio.js";
//   startButton.addEventListener("pointerup", () => audio.unlock()); // must run inside a tap
//   audio.music("carte", { biome: 1, seed: run.seed });
//   audio.sfx("sort_feu", { pan: -0.3 });
//
// How it is built, and why:
// - Percussion, plucked strings and bells are rendered once, lazily, into small AudioBuffers
//   (Karplus-Strong strings, additive bells, modelled drums). A note is then two nodes, which keeps
//   an iPhone cool. Pads, choir, brass, bowed strings and flute are oscillators through filters.
// - A lookahead scheduler (timer every 25 ms, notes placed 0.2 s ahead on ctx.currentTime) keeps the
//   timing sample-accurate while the main thread is busy with vision models. If the timer is
//   throttled and falls behind, it skips the missed steps instead of firing them in a burst.
// - Each scene is a seeded composition: one key and mode, a harmonic plan in sections A A B A with
//   one chord per bar, generated phrases that repeat and resolve, and per-biome instruments.
// - Graph: scene buses -> music (danger low-pass, volume) -+
//          sfx voices -> sfx volume -----------------------+-> high-pass -> limiter -> soft clip -> out
//          reverb sends -> one shared convolver -----------+
// - Test hook: renderForTest() renders any scene and effects through the same graph offline.

// ---------- small helpers ----------

const TAU = Math.PI * 2;
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const mod = (n, m) => ((n % m) + m) % m;
const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);

function mulberry32(a) {
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
  return h >>> 0;
}

function makeRng(seed) {
  const f = mulberry32(seed);
  return {
    f,
    range: (a, b) => a + (b - a) * f(),
    int: (a, b) => a + Math.floor(f() * (b - a + 1)),
    pick: (arr) => arr[Math.floor(f() * arr.length)],
    chance: (p) => f() < p,
  };
}

// ---------- music theory ----------

const MODES = {
  ionian: [0, 2, 4, 5, 7, 9, 11],
  lydian: [0, 2, 4, 6, 7, 9, 11],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  aeolian: [0, 2, 3, 5, 7, 8, 10],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
  harmonic: [0, 2, 3, 5, 7, 8, 11],
  phrygdom: [0, 1, 4, 5, 7, 8, 10],
  dblharm: [0, 1, 4, 5, 7, 8, 11],
};

// Deeper floors shift each mode one step toward the dark end.
const DARKER = { lydian: "ionian", ionian: "mixolydian", mixolydian: "dorian", dorian: "aeolian", aeolian: "phrygian" };

// One chord per bar, as scale degrees (0 = tonic). A phrases come home to the tonic; B phrases end
// on the mode's characteristic cadence chord (V, bII, bVII...) so that the return of A resolves.
// Degrees that give diminished or awkward triads in a mode are left out of its lists.
const PROGS = {
  ionian: { A: [[0, 3, 4, 0], [0, 5, 3, 0], [0, 4, 3, 0]], B: [[5, 3, 4, 4], [3, 4, 5, 4], [5, 1, 4, 4]] },
  lydian: { A: [[0, 1, 4, 0], [0, 1, 5, 0], [0, 6, 1, 0]], B: [[5, 1, 4, 1], [6, 1, 5, 1], [5, 6, 1, 1]] },
  mixolydian: { A: [[0, 6, 3, 0], [0, 3, 6, 0], [0, 4, 3, 0]], B: [[3, 6, 3, 6], [6, 3, 4, 6], [3, 4, 6, 6]] },
  dorian: { A: [[0, 3, 6, 0], [0, 6, 3, 0], [0, 2, 3, 0]], B: [[3, 6, 2, 6], [2, 3, 6, 3], [6, 2, 3, 3]] },
  aeolian: { A: [[0, 5, 6, 0], [0, 3, 6, 0], [0, 6, 5, 0], [0, 3, 4, 0]], B: [[5, 6, 3, 6], [3, 5, 6, 4], [5, 3, 4, 6]] },
  phrygian: { A: [[0, 1, 6, 0], [0, 3, 1, 0], [0, 5, 1, 0]], B: [[5, 6, 3, 1], [3, 5, 6, 1], [2, 3, 6, 1]] },
  harmonic: { A: [[0, 3, 4, 0], [0, 5, 4, 0], [0, 3, 5, 0]], B: [[5, 3, 0, 4], [3, 0, 5, 4], [5, 0, 3, 4]] },
  phrygdom: { A: [[0, 1, 6, 0], [0, 3, 1, 0], [0, 1, 3, 0]], B: [[3, 6, 3, 1], [6, 3, 6, 1], [3, 1, 3, 1]] },
  dblharm: { A: [[0, 1, 2, 0], [0, 3, 1, 0], [0, 1, 3, 0]], B: [[3, 2, 3, 1], [2, 3, 2, 1], [3, 1, 2, 1]] },
};

// A key is { root: midi of the tonic around octave 3, scale: semitone offsets }.
const note = (key, d) => key.root + key.scale[mod(d, 7)] + 12 * Math.floor(d / 7);
const semis = (key, d, k) => note(key, d + k) - note(key, d);

function chord(key, d, kind = "triad") {
  const deg = [d, d + 2, d + 4];
  if (kind === "add9" && semis(key, d, 8) === 14) deg.push(d + 8);
  if (kind === "sus") {
    // Prefer a true sus4 (perfect fourth and fifth), else sus2, else the plain triad.
    if (semis(key, d, 3) === 5 && semis(key, d, 4) === 7) deg[1] = d + 3;
    else if (semis(key, d, 1) === 2 && semis(key, d, 4) === 7) deg[1] = d + 1;
  }
  return deg.map((x) => note(key, x));
}

// Choose the inversion inside [lo, hi] that moves least from the previous voicing (smooth voice
// leading is most of what makes pads sound composed rather than random).
function voice(notes, prev, lo, hi) {
  const pcs = notes.map((n) => mod(n, 12));
  let best = null;
  let bestCost = Infinity;
  for (let r = 0; r < pcs.length; r++) {
    for (let base = lo; base <= hi; base++) {
      if (mod(base, 12) !== pcs[r]) continue;
      const v = [base];
      for (let k = 1; k < pcs.length; k++) {
        let n = v[k - 1] + 1;
        while (mod(n, 12) !== pcs[(r + k) % pcs.length]) n++;
        v.push(n);
      }
      if (v[v.length - 1] > hi) continue;
      const mean = v.reduce((a, b) => a + b, 0) / v.length;
      const cost = prev && prev.length === v.length ? v.reduce((a, n, i) => a + Math.abs(n - prev[i]), 0) : Math.abs(mean - (lo + hi) / 2);
      if (cost < bestCost) [best, bestCost] = [v, cost];
    }
  }
  return best || notes;
}

// ---------- melody generation ----------

// Rhythm cells for one bar: [step, length] in sixteenths.
const RHYTHM = {
  song16: [
    [[0, 4], [4, 2], [6, 2], [8, 6], [14, 2]],
    [[0, 6], [6, 2], [8, 4], [12, 4]],
    [[0, 2], [2, 2], [4, 4], [8, 8]],
    [[0, 8], [8, 4], [12, 4]],
    [[0, 3], [3, 3], [6, 2], [8, 8]],
    [[0, 4], [4, 4], [8, 4], [12, 4]],
  ],
  sparse16: [[[0, 12]], [[4, 4], [8, 8]], [[0, 6], [6, 10]], [[8, 8]], [[0, 4], [4, 12]]],
  riff16: [
    [[0, 2], [2, 2], [4, 1], [5, 1], [6, 2], [8, 2], [10, 2], [12, 4]],
    [[0, 3], [3, 3], [6, 2], [8, 3], [11, 3], [14, 2]],
    [[0, 2], [3, 1], [4, 2], [6, 2], [8, 2], [11, 1], [12, 2], [14, 2]],
    [[0, 1], [1, 1], [2, 2], [4, 2], [6, 2], [8, 4], [12, 2], [14, 2]],
    [[0, 2], [2, 1], [3, 1], [4, 2], [8, 2], [10, 1], [11, 1], [12, 4]],
  ],
  bounce16: [
    [[0, 2], [2, 1], [3, 1], [4, 2], [6, 2], [8, 2], [12, 2], [14, 2]],
    [[0, 3], [3, 1], [4, 2], [6, 2], [8, 4], [12, 2], [14, 1], [15, 1]],
    [[0, 2], [2, 2], [4, 2], [6, 1], [7, 1], [8, 4], [12, 4]],
  ],
  song12: [[[0, 4], [4, 4], [8, 4]], [[0, 6], [6, 2], [8, 4]], [[0, 8], [8, 4]], [[0, 2], [2, 2], [4, 4], [8, 4]]],
};

const chordTones = (c) => [c, c + 2, c + 4].map((x) => mod(x, 7));

// Nearest degree to d that is a tone of the chord on degree c.
function snap(d, c) {
  const tones = chordTones(c);
  for (let k = 0; k < 4; k++) {
    if (tones.includes(mod(d + k, 7))) return d + k;
    if (tones.includes(mod(d - k, 7))) return d - k;
  }
  return d;
}

function contour(rng, n, leap) {
  const out = [0];
  for (let k = 1; k < n; k++) {
    const r = rng.f();
    const step = r < 0.34 ? 1 : r < 0.68 ? -1 : r < 0.8 ? 2 : r < 0.9 ? -2 : r < 0.95 ? leap : -leap;
    out.push(out[k - 1] + step);
  }
  return out;
}

// A four-bar phrase: motif, sequence of the motif on the next chord, motif again, cadence.
// Repetition of the first bar is deliberate: it is what makes the line memorable.
// Returns events { s: step in phrase, d: scale degree, len: steps, v: velocity }.
function phrase(rng, prog, { spb = 16, cells, lo = 0, hi = 9, end = 0, center = 4, leap = 3, cadence, body }) {
  const cell = rng.pick(cells);
  const shape = contour(rng, cell.length, leap);
  // Downbeats (and half-bar beats in 4/4) and long notes sit on chord tones; passing notes between
  // them may leave the chord, which is what gives modal lines their colour.
  const strong = (s) => s % (spb === 12 ? 12 : 8) === 0;
  const fold = (d) => (d > hi ? 2 * hi - d : d < lo ? 2 * lo - d : d); // reflect, no octave jumps
  const anchor = snap(center + rng.int(-1, 1), prog[0]);
  const ev = body ? body.slice() : [];
  const bar = (b, rhythm, offset, c) => {
    rhythm.forEach(([s, len], k) => {
      let d = fold(offset + shape[k % shape.length]);
      if (strong(s) || len >= 8) d = snap(d, c);
      d = clamp(d, lo, hi);
      const [p1, p2] = [ev[ev.length - 1]?.d, ev[ev.length - 2]?.d];
      if (d === p1 && d === p2) d += d > center ? -1 : 1; // no note three times in a row
      ev.push({ s: b * spb + s, d, len, v: strong(s) ? 0.85 : 0.65 });
    });
  };
  if (!body) {
    bar(0, cell, anchor, prog[0]);
    // Sequence: same shape moved by the root motion, folded back into range.
    const alt = rng.chance(0.4) ? rng.pick(cells) : cell;
    bar(1, alt, anchor + (prog[1] - prog[0]) * (rng.chance(0.5) ? 1 : 0) + (rng.chance(0.3) ? 1 : 0), prog[1]);
    bar(2, cell, anchor + (prog[2] === prog[0] ? 0 : snap(anchor, prog[2]) - anchor), prog[2]);
  }
  // Cadence: the target in the octave nearest the line, approached by step from one side.
  const cad = cadence || (spb === 12 ? [[0, 4], [4, 8]] : rng.pick([[[0, 4], [4, 12]], [[0, 2], [2, 2], [4, 12]], [[0, 16]]]));
  const from = ev[ev.length - 1].d;
  let target = end;
  while (target + 7 <= hi + 1 && Math.abs(target + 7 - from) < Math.abs(target - from)) target += 7;
  while (target - 7 >= lo && Math.abs(target - 7 - from) < Math.abs(target - from)) target -= 7;
  const dir = from > target ? 1 : -1;
  cad.forEach(([s, len], k) => {
    const last = k === cad.length - 1;
    ev.push({ s: 3 * spb + s, d: last ? target : target + (cad.length - 1 - k) * dir, len, v: last ? 0.8 : 0.6 });
  });
  return ev;
}

// Three phrases share material: A1 ends open (on the third or fifth), A2 closes on the tonic,
// B leaves for a new register and lands on its cadence chord. The form is A1 A2 B A2.
function melodyPlan(rng, plan, opts) {
  const a1 = phrase(rng, plan.A, { ...opts, end: rng.pick([2, 4]) });
  const a2 = phrase(rng, plan.A, { ...opts, end: 0, body: a1.filter((e) => e.s < 3 * (opts.spb || 16)) });
  const lastB = plan.B[3];
  const b = phrase(rng, plan.B, { ...opts, center: (opts.center || 4) + 2, end: snap(lastB + 7 > (opts.hi || 9) ? lastB : lastB + 7, lastB) });
  return [a1, a2, b, a2];
}

// Bass ostinati for one bar of sixteenths: [step, interval in scale degrees above the root, length].
const OSTINATO = [
  [[0, 0, 2], [3, 0, 2], [6, 0, 2], [8, 0, 2], [11, 0, 2], [14, 4, 2]],
  [[0, 0, 1], [2, 0, 1], [3, 0, 1], [4, 0, 2], [6, 0, 1], [7, 0, 1], [8, 0, 2], [10, 0, 1], [11, 0, 1], [12, 7, 2], [14, 4, 2]],
  [[0, 0, 2], [2, 0, 2], [4, 7, 2], [6, 0, 2], [8, 0, 2], [10, 0, 2], [12, 7, 2], [14, 4, 2]],
  [[0, 0, 3], [3, 0, 1], [4, 0, 2], [6, 7, 2], [8, 0, 3], [11, 0, 1], [12, 0, 2], [14, 4, 2]],
];

// Drum lines: one character per sixteenth. X accent, x normal, o soft, g ghost, - rest.
const HIT = { X: 1, x: 0.75, o: 0.5, g: 0.25 };

// ---------- rendered samples ----------
// Plain JS DSP into Float32Arrays, run once per sample on first use (a few ms each).

function lowpass(x, sr, fc) {
  const a = Math.exp((-TAU * fc) / sr);
  let y = 0;
  for (let i = 0; i < x.length; i++) x[i] = y = (1 - a) * x[i] + a * y;
  return x;
}

function highpass(x, sr, fc) {
  const a = Math.exp((-TAU * fc) / sr);
  let y = 0;
  for (let i = 0; i < x.length; i++) {
    y = (1 - a) * x[i] + a * y;
    x[i] -= y;
  }
  return x;
}

// RBJ band-pass (0 dB peak).
function bandpass(x, sr, f, q) {
  const w = (TAU * f) / sr;
  const al = Math.sin(w) / (2 * q);
  const a0 = 1 + al;
  const [b0, b2, a1, a2] = [al / a0, -al / a0, (-2 * Math.cos(w)) / a0, (1 - al) / a0];
  let [x1, x2, y1, y2] = [0, 0, 0, 0];
  for (let i = 0; i < x.length; i++) {
    const y = b0 * x[i] + b2 * x2 - a1 * y1 - a2 * y2;
    [x2, x1, y2, y1] = [x1, x[i], y1, y];
    x[i] = y;
  }
  return x;
}

// Fade the last part of a rendered sample to zero, so a buffer never ends with a click.
function taper(x, frac) {
  const n = Math.floor(x.length * frac);
  for (let i = 0; i < n; i++) x[x.length - 1 - i] *= 0.5 - 0.5 * Math.cos((Math.PI * i) / n);
  return x;
}

function normalize(x, peak = 0.9) {
  let m = 0;
  for (let i = 0; i < x.length; i++) m = Math.max(m, Math.abs(x[i]));
  if (m > 0) for (let i = 0; i < x.length; i++) x[i] *= peak / m;
  return x;
}

function noiseArray(n, seed) {
  const r = mulberry32(seed);
  const x = new Float32Array(n);
  for (let i = 0; i < n; i++) x[i] = r() * 2 - 1;
  return x;
}

// Membrane drum: a sine whose pitch falls from f0+drop to f0, an inharmonic overtone, and a
// filtered noise "skin" burst. Covers taiko, frame drum, toms and kick by parameters.
function membrane(sr, { f0, drop, fall, decay, over = 0.3, overDecay = 0.1, skin = 0.4, skinF = 600, skinQ = 0.8, skinDecay = 0.04, click = 0.2, len, seed = 1 }) {
  const n = Math.floor(len * sr);
  const out = new Float32Array(n);
  const sk = bandpass(noiseArray(n, seed), sr, skinF, skinQ);
  const cl = lowpass(noiseArray(n, seed + 1), sr, 4000);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    ph += (TAU * (f0 + drop * Math.exp(-t / fall))) / sr;
    out[i] =
      Math.sin(ph) * Math.exp(-t / decay) +
      over * Math.sin(ph * 1.59) * Math.exp(-t / overDecay) +
      skin * 3 * sk[i] * Math.exp(-t / skinDecay) +
      click * cl[i] * Math.exp(-t / 0.004);
  }
  return normalize(taper(out, 0.2));
}

// Sum of decaying sine partials: bells, anvil, glass, timpani.
function partials(sr, { f, ratios, amps, decays, len, attack = 0.002, click = 0, seed = 3, beat = 0.4 }) {
  const n = Math.floor(len * sr);
  const out = new Float32Array(n);
  const r = mulberry32(seed);
  ratios.forEach((ratio, k) => {
    const w = (TAU * f * ratio) / sr;
    const w2 = (TAU * (f * ratio + beat * (r() - 0.5))) / sr;
    const p0 = r() * TAU;
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      out[i] += (amps[k] * (Math.sin(w * i + p0) + 0.5 * Math.sin(w2 * i)) * Math.exp(-t / decays[k])) / 1.5;
    }
  });
  const a = Math.floor(attack * sr);
  for (let i = 0; i < a; i++) out[i] *= i / a;
  if (click) {
    const c = lowpass(noiseArray(Math.floor(0.02 * sr), seed + 9), sr, 3000);
    for (let i = 0; i < c.length; i++) out[i] += click * c[i] * Math.exp(-i / sr / 0.003);
  }
  return normalize(taper(out, 0.35));
}

function noiseHit(sr, { len, hp = 0, lp = 0, bp = 0, q = 1, attack = 0.001, decay, seed = 5 }) {
  const n = Math.floor(len * sr);
  let x = noiseArray(n, seed);
  if (bp) x = bandpass(x, sr, bp, q);
  if (hp) highpass(x, sr, hp), highpass(x, sr, hp);
  if (lp) lowpass(x, sr, lp);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    x[i] *= Math.min(1, t / attack) * Math.exp(-Math.max(0, t - attack) / decay);
  }
  return normalize(taper(x, 0.2));
}

// Karplus-Strong string. The delay length is an integer, so the true pitch is reported back and
// the player corrects it with playbackRate.
function ksString(sr, freq, { len, rho, bright, pos = 0.18, seed = 11 }) {
  const N = Math.max(2, Math.round(sr / freq - 0.5));
  const line = lowpass(noiseArray(N, seed), sr, bright);
  const P = Math.max(1, Math.floor(N * pos));
  for (let i = N - 1; i >= P; i--) line[i] -= line[i - P]; // pluck position comb
  const n = Math.floor(len * sr);
  const out = new Float32Array(n);
  let idx = 0;
  for (let i = 0; i < n; i++) {
    const y = line[idx];
    const nx = idx + 1 === N ? 0 : idx + 1;
    out[i] = y;
    line[idx] = rho * 0.5 * (y + line[nx]);
    idx = nx;
  }
  highpass(out, sr, 40);
  // A short fade-out avoids a click when the buffer ends before the string has died away.
  const f = Math.floor(0.05 * sr);
  for (let i = 0; i < f; i++) out[n - 1 - i] *= i / f;
  return { data: normalize(out, 0.8), base: sr / (N + 0.5) };
}

// Fire crackle: sparse pops of random size and brightness, slightly clustered.
function crackle(sr, len, seed) {
  const n = Math.floor(len * sr);
  const out = new Float32Array(n);
  const r = mulberry32(seed);
  let t = 0;
  while (t < len - 0.05) {
    t += r() < 0.2 ? r() * 0.03 : -Math.log(1 - r()) / 9;
    const i0 = Math.floor(t * sr);
    const amp = Math.pow(r(), 2.5);
    const dec = (0.0004 + r() * 0.003) * sr;
    for (let i = 0; i < dec * 5 && i0 + i < n; i++) out[i0 + i] += amp * (r() * 2 - 1) * Math.exp(-i / dec);
  }
  highpass(out, sr, 900);
  lowpass(out, sr, 9000);
  return normalize(out, 0.8);
}

function heartbeat(sr) {
  const n = Math.floor(0.7 * sr);
  const out = new Float32Array(n);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const t2 = t - 0.26;
    let f = 34 + 30 * Math.exp(-t / 0.04);
    let a = Math.exp(-t / 0.09) * Math.min(1, t / 0.006);
    if (t2 > 0) {
      f = 38 + 34 * Math.exp(-t2 / 0.03);
      a += 0.65 * Math.exp(-t2 / 0.08) * Math.min(1, t2 / 0.006);
    }
    ph += (TAU * f) / sr;
    out[i] = a * Math.sin(ph);
  }
  return normalize(out);
}

// The sample table: name -> function(sampleRate) returning a Float32Array, or { data, base }.
const SAMPLES = {
  taiko: (sr) => membrane(sr, { f0: 52, drop: 95, fall: 0.045, decay: 0.45, over: 0.35, overDecay: 0.12, skin: 0.35, skinF: 380, skinDecay: 0.05, click: 0.25, len: 1.3, seed: 21 }),
  kick: (sr) => membrane(sr, { f0: 44, drop: 110, fall: 0.03, decay: 0.28, over: 0.1, skin: 0.15, skinF: 1500, skinDecay: 0.01, click: 0.35, len: 0.7, seed: 22 }),
  frame: (sr) => membrane(sr, { f0: 98, drop: 60, fall: 0.025, decay: 0.2, over: 0.4, overDecay: 0.07, skin: 0.6, skinF: 750, skinQ: 1, skinDecay: 0.05, click: 0.3, len: 0.6, seed: 23 }),
  slap: (sr) => membrane(sr, { f0: 210, drop: 80, fall: 0.012, decay: 0.07, over: 0.5, overDecay: 0.03, skin: 0.9, skinF: 1400, skinQ: 1.2, skinDecay: 0.03, click: 0.5, len: 0.3, seed: 24 }),
  tomLo: (sr) => membrane(sr, { f0: 78, drop: 45, fall: 0.06, decay: 0.38, over: 0.3, skin: 0.3, skinF: 500, len: 0.9, seed: 25 }),
  tomHi: (sr) => membrane(sr, { f0: 128, drop: 50, fall: 0.05, decay: 0.3, over: 0.3, skin: 0.3, skinF: 700, len: 0.7, seed: 26 }),
  snare: (sr) => {
    const tone = membrane(sr, { f0: 182, drop: 40, fall: 0.02, decay: 0.08, over: 0.5, overDecay: 0.05, skin: 0, click: 0, len: 0.45, seed: 27 });
    const nz = noiseHit(sr, { len: 0.45, bp: 3200, q: 0.6, decay: 0.15, seed: 28 });
    return normalize(tone.map((v, i) => 0.55 * v + nz[i]));
  },
  hat: (sr) => noiseHit(sr, { len: 0.15, hp: 7000, decay: 0.035, seed: 29 }),
  shaker: (sr) => noiseHit(sr, { len: 0.18, bp: 5500, q: 1.1, attack: 0.018, decay: 0.05, seed: 30 }),
  tamb: (sr) => {
    const j = partials(sr, { f: 1000, ratios: [5.3, 6.1, 7.4, 8.2, 9.7], amps: [1, 0.8, 0.9, 0.7, 0.5], decays: [0.12, 0.1, 0.09, 0.08, 0.07], len: 0.3, beat: 60 });
    const nz = noiseHit(sr, { len: 0.3, hp: 6000, decay: 0.06, seed: 31 });
    return normalize(j.map((v, i) => 0.6 * v + nz[i]));
  },
  cymbal: (sr) => {
    const nz = noiseHit(sr, { len: 2.8, hp: 3500, attack: 0.002, decay: 0.9, seed: 32 });
    const m = partials(sr, { f: 1000, ratios: [3.21, 4.07, 4.93, 5.62, 6.97, 8.13], amps: [1, 0.8, 0.9, 0.7, 0.6, 0.5], decays: [0.9, 0.8, 0.7, 0.7, 0.6, 0.5], len: 2.8, beat: 30 });
    return normalize(nz.map((v, i) => v + 0.35 * m[i]));
  },
  cymbalRev: (sr) => getSampleData("cymbal", sr).slice().reverse(),
  anvil: (sr) => partials(sr, { f: 440, ratios: [1, 2.76, 5.4, 8.93, 13.34], amps: [1, 0.6, 0.45, 0.3, 0.2], decays: [1.3, 0.8, 0.5, 0.3, 0.2], len: 1.6, click: 0.8 }),
  timpani: (sr) => partials(sr, { f: mtof(36), ratios: [1, 1.5, 1.98, 2.44], amps: [1, 0.5, 0.3, 0.15], decays: [1.4, 0.9, 0.6, 0.4], len: 2, attack: 0.004, click: 0.6, beat: 0.6 }),
  bell: (sr) => partials(sr, { f: mtof(72), ratios: [0.5, 1, 1.19, 1.5, 2, 2.51, 2.99, 4.17], amps: [0.45, 1, 0.5, 0.3, 0.55, 0.22, 0.18, 0.1], decays: [3.5, 2.6, 1.9, 1.5, 1.4, 1, 0.8, 0.5], len: 4, attack: 0.003, click: 0.2, beat: 1.2 }),
  glass: (sr) => partials(sr, { f: mtof(84), ratios: [1, 2, 3.01, 4.16, 5.43], amps: [1, 0.3, 0.12, 0.1, 0.06], decays: [1.5, 0.7, 0.4, 0.25, 0.18], len: 2, attack: 0.002, beat: 0.8 }),
  heart: (sr) => heartbeat(sr),
  crackle: (sr) => crackle(sr, 7, 41),
  noise: (sr) => noiseArray(Math.floor(2 * sr), 42),
};

// String banks: pitch bases one octave apart so playbackRate stays within half an octave.
const STRINGS = {
  lute: { len: 2.2, rho: 0.996, bright: 2600, pos: 0.2 },
  harp: { len: 3.2, rho: 0.9985, bright: 5000, pos: 0.12 },
};
const STRING_BASES = [40, 52, 64, 76, 88];

const sampleCache = new Map(); // keyed by sample rate + name, shared by real-time and offline contexts

function getSampleData(name, sr) {
  const k = sr + ":" + name;
  if (!sampleCache.has(k)) sampleCache.set(k, SAMPLES[name](sr));
  return sampleCache.get(k);
}

// Impulse response: stereo noise with an exponential decay that also darkens over time (stone
// rooms absorb highs first), plus a few early reflections.
function impulse(sr, seconds) {
  const n = Math.floor(seconds * sr);
  const chans = [0, 1].map((c) => {
    const x = noiseArray(n, 51 + c);
    const r = mulberry32(61 + c);
    let y = 0;
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      const fc = 9000 * Math.exp(-t / 0.9) + 1200;
      const a = Math.exp((-TAU * fc) / sr);
      y = (1 - a) * x[i] + a * y;
      x[i] = y * Math.exp((-6.9 * t) / seconds) * Math.min(1, t / 0.012);
    }
    for (let k = 0; k < 6; k++) {
      const i = Math.floor((0.008 + r() * 0.05) * sr);
      x[i] += (r() < 0.5 ? -1 : 1) * (0.5 - k * 0.06);
    }
    return x;
  });
  return chans;
}

// ---------- engine: the shared graph ----------

const MAX_VOICES = 140; // live notes + sfx; beyond this, optional notes are dropped
const MAX_SFX = 18;

function createEngine(ctx) {
  const e = { ctx, live: [], sfxLive: [], buffers: new Map(), delayTime: 0.4 };
  const gain = (v = 1) => {
    const g = ctx.createGain();
    g.gain.value = v;
    return g;
  };
  e.gain = gain;

  // Limiter: high ratio, hard-ish knee, fast attack. The compressor adds automatic make-up gain,
  // so the master gain below is set so normal play peaks near -3 dBFS.
  const lim = ctx.createDynamicsCompressor();
  lim.threshold.value = -9;
  lim.knee.value = 4;
  lim.ratio.value = 20;
  lim.attack.value = 0.002;
  lim.release.value = 0.2;
  // A soft clipper after the limiter catches the few transients faster than its attack, so the
  // output can never clip (linear below 0.6, smooth knee towards -1 dBFS).
  const clip = ctx.createWaveShaper();
  const curve = new Float32Array(1025);
  for (let i = 0; i < curve.length; i++) {
    const x = i / 512 - 1;
    const a = Math.abs(x);
    curve[i] = Math.sign(x) * (a < 0.6 ? a : 0.6 + 0.29 * Math.tanh((a - 0.6) / 0.29));
  }
  clip.curve = curve;
  e.out = gain(1);
  lim.connect(clip).connect(e.out).connect(ctx.destination);
  // Nothing useful lives below 35 Hz (and phone speakers start far above): keep it out of the limiter.
  const hp = ctx.createBiquadFilter();
  hp.type = "highpass";
  hp.frequency.value = 35;
  e.master = gain(0.46);
  e.master.connect(hp).connect(lim);

  e.musicIn = gain(1);
  e.dangerLP = ctx.createBiquadFilter();
  e.dangerLP.type = "lowpass";
  e.dangerLP.frequency.value = 20000;
  e.dangerLP.Q.value = 0.5;
  e.musicVol = gain(1);
  e.musicIn.connect(e.dangerLP).connect(e.musicVol).connect(e.master);

  e.sfxIn = gain(1);
  e.sfxVol = gain(1);
  e.sfxIn.connect(e.sfxVol).connect(e.master);

  // One convolver for everything (it is the most expensive node); music and sfx sends pass through
  // their own volume gates first so the sliders also scale the reverb.
  const rev = ctx.createConvolver();
  const ir = impulse(ctx.sampleRate, 3.2);
  const irBuf = ctx.createBuffer(2, ir[0].length, ctx.sampleRate);
  irBuf.getChannelData(0).set(ir[0]);
  irBuf.getChannelData(1).set(ir[1]);
  rev.buffer = irBuf;
  e.revOut = gain(1);
  rev.connect(e.revOut).connect(e.master);
  e.musicRev = gain(1);
  e.musicRevVol = gain(1);
  e.musicRev.connect(e.musicRevVol).connect(rev);
  e.sfxRev = gain(1);
  e.sfxRevVol = gain(1);
  e.sfxRev.connect(e.sfxRevVol).connect(rev);

  // Ping-pong delay for plucks and bells, damped in the loop so repeats get darker.
  e.dlyIn = gain(1);
  const dL = ctx.createDelay(2);
  const dR = ctx.createDelay(2);
  const fb = gain(0.36);
  const damp = ctx.createBiquadFilter();
  damp.type = "lowpass";
  damp.frequency.value = 2800;
  const merge = ctx.createChannelMerger(2);
  e.dlyIn.connect(dL);
  dL.connect(dR);
  dR.connect(damp).connect(fb).connect(dL);
  dL.connect(merge, 0, 0);
  dR.connect(merge, 0, 1);
  const dOut = gain(0.5);
  merge.connect(dOut);
  dOut.connect(e.musicIn);
  dOut.connect(e.musicRev);
  e.delays = [dL, dR];
  e.setDelay = (sec, t) => {
    for (const d of e.delays) d.delayTime.setTargetAtTime(clamp(sec, 0.05, 1.9), t, 0.05);
  };
  e.setDelay(0.4, 0);

  // Shared buffers built from the sample table, per context.
  e.buffer = (name) => {
    if (!e.buffers.has(name)) {
      const data = getSampleData(name, ctx.sampleRate);
      const b = ctx.createBuffer(1, data.length, ctx.sampleRate);
      b.getChannelData(0).set(data);
      e.buffers.set(name, b);
    }
    return e.buffers.get(name);
  };
  e.string = (bank, midi) => {
    const base = STRING_BASES.reduce((a, b) => (Math.abs(b - midi) < Math.abs(a - midi) ? b : a));
    const k = bank + base;
    if (!e.buffers.has(k)) {
      const ck = ctx.sampleRate + ":" + k;
      if (!sampleCache.has(ck)) sampleCache.set(ck, ksString(ctx.sampleRate, mtof(base), { ...STRINGS[bank], seed: base }));
      const { data, base: f } = sampleCache.get(ck);
      const b = ctx.createBuffer(1, data.length, ctx.sampleRate);
      b.getChannelData(0).set(data);
      e.buffers.set(k, { buf: b, f });
    }
    const s = e.buffers.get(k);
    return { buf: s.buf, rate: mtof(midi) / s.f };
  };

  // Every voice ends in one gain node that is registered here with its end time; gc() disconnects
  // it afterwards so the whole voice subgraph can be collected (no reliance on onended).
  e.track = (node, end, list = e.live) => {
    list.push({ node, end });
    return node;
  };
  e.gc = (now) => {
    for (const list of [e.live, e.sfxLive]) {
      let w = 0;
      for (const v of list) {
        if (v.end < now - 0.1) {
          try {
            v.node.disconnect();
          } catch {}
        } else list[w++] = v;
      }
      list.length = w;
    }
  };
  e.busy = () => e.live.length + e.sfxLive.length > MAX_VOICES;

  e.osc = (type, f, t0, t1) => {
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.value = f;
    o.start(t0);
    o.stop(t1);
    return o;
  };
  e.noise = (t0, t1, rate = 1) => {
    const s = ctx.createBufferSource();
    s.buffer = e.buffer("noise");
    s.loop = true;
    s.playbackRate.value = rate;
    s.start(t0, Math.random() * 1.9);
    s.stop(t1);
    return s;
  };
  e.filter = (type, f, q = 0.707) => {
    const b = ctx.createBiquadFilter();
    b.type = type;
    b.frequency.value = f;
    b.Q.value = q;
    return b;
  };
  e.pan = (p, dest) => {
    if (!ctx.createStereoPanner || !p) return dest;
    const n = ctx.createStereoPanner();
    n.pan.value = clamp(p, -1, 1);
    n.connect(dest);
    return n;
  };
  return e;
}

// ---------- instruments ----------
// Each takes (engine, destination, time, ...) and returns the time its last sound ends.

// A rendered sample; len cuts it short with a fade, offset starts inside it.
function play(e, dest, t, name, vel = 1, { rate = 1, pan = 0, list, len = 0, offset = 0 } = {}) {
  const buf = e.buffer(name);
  const s = e.ctx.createBufferSource();
  s.buffer = buf;
  s.playbackRate.value = rate;
  const g = e.gain(vel);
  s.connect(g).connect(e.pan(pan, dest));
  let end = t + (buf.duration - offset) / rate;
  if (len && t + len < end) {
    g.gain.setValueAtTime(vel, t + len * 0.7);
    g.gain.linearRampToValueAtTime(0, t + len);
    end = t + len;
  }
  s.start(t, offset);
  s.stop(end);
  e.track(g, end, list);
  return end;
}

function pluck(e, dest, t, midi, vel, { bank = "lute", len = 0, pan = 0 } = {}) {
  const { buf, rate } = e.string(bank, midi);
  const s = e.ctx.createBufferSource();
  s.buffer = buf;
  s.playbackRate.value = rate;
  const g = e.gain(vel);
  let end = t + buf.duration / rate;
  if (len) {
    // Damp the string by hand: lute staccato and pizzicato.
    g.gain.setValueAtTime(vel, t + len);
    g.gain.setTargetAtTime(0, t + len, 0.025);
    end = Math.min(end, t + len + 0.15);
  }
  s.connect(g).connect(e.pan(pan, dest));
  s.start(t);
  s.stop(end);
  e.track(g, end);
  return end;
}

function bell(e, dest, t, midi, vel, { kind = "bell", pan = 0, list, len = 0 } = {}) {
  const base = kind === "bell" ? 72 : 84;
  return play(e, dest, t, kind, vel, { rate: Math.pow(2, (midi - base) / 12), pan, list, len });
}

// Detuned oscillators through one low-pass that opens with the attack.
function pad(e, dest, t, notes, dur, vel, { wave = "sawtooth", cut = 1400, a = 0.8, r = 1.2, det = 9, q = 0.6, list } = {}) {
  const end = t + dur + r * 1.5;
  const g = e.gain(0);
  const peak = (0.4 * vel) / Math.pow(notes.length * 2, 0.75);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(peak, t + a);
  g.gain.setValueAtTime(peak, t + dur);
  g.gain.setTargetAtTime(0, t + dur, r / 4);
  // The two detuned layers go left and right: a wide pad for the cost of one extra filter.
  for (const [side, d] of [[-0.55, -det], [0.55, det]]) {
    const f = e.filter("lowpass", cut * 0.5, q);
    f.frequency.setValueAtTime(cut * 0.5, t);
    f.frequency.linearRampToValueAtTime(cut, t + a);
    for (const m of notes) {
      const o = e.osc(wave, mtof(m), t, end);
      o.detune.value = d;
      o.connect(f);
    }
    f.connect(e.pan(side, g));
  }
  g.connect(dest);
  e.track(g, end, list);
  return end;
}

const VOWELS = {
  ah: [[730, 1, 7], [1090, 0.55, 9], [2440, 0.25, 12]],
  oh: [[500, 1, 7], [860, 0.5, 9], [2450, 0.2, 12]],
  oo: [[320, 1, 6], [800, 0.35, 8], [2300, 0.12, 12]],
};

// Choir: all voices share one vibrato LFO; each side of the stereo field has one set of formant
// filters fed by one of the two detuned voices per note (cheap, coherent and wide).
function choir(e, dest, t, notes, dur, vel, { vowel = "ah", a = 0.6, r = 1.2, list } = {}) {
  const end = t + dur + r * 1.5;
  const sums = [e.gain(1), e.gain(1)];
  const lfo = e.osc("sine", 4.8 + Math.random() * 0.8, t, end);
  const depth = e.gain(0);
  depth.gain.setValueAtTime(0, t);
  depth.gain.linearRampToValueAtTime(14, t + a + 0.3);
  lfo.connect(depth);
  notes.forEach((m, k) => {
    [-8, 7].forEach((d, j) => {
      const o = e.osc("sawtooth", mtof(m), t, end);
      o.detune.value = d;
      depth.connect(o.detune);
      o.connect(sums[(k + j) % 2]);
    });
  });
  const g = e.gain(0);
  const peak = (1.2 * vel) / Math.pow(notes.length * 2, 0.75);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(peak, t + a);
  g.gain.setValueAtTime(peak, t + dur);
  g.gain.setTargetAtTime(0, t + dur, r / 4);
  sums.forEach((sum, k) => {
    const side = e.pan(k ? 0.45 : -0.45, g);
    for (const [f, amp, q] of VOWELS[vowel]) sum.connect(e.filter("bandpass", f * (k ? 1.02 : 0.98), q)).connect(e.gain(amp)).connect(side);
  });
  g.connect(dest);
  e.track(g, end, list);
  return end;
}

// Brass: saws with a pitch scoop and a filter that blooms then settles.
function brass(e, dest, t, notes, dur, vel, { bright = 1, r = 0.18, list } = {}) {
  const end = t + dur + r * 2;
  const f = e.filter("lowpass", 250, 1.2);
  f.frequency.setValueAtTime(250, t);
  f.frequency.linearRampToValueAtTime(400 + 2600 * bright * vel, t + 0.05);
  f.frequency.setTargetAtTime(700 + 600 * bright, t + 0.06, 0.18);
  const g = e.gain(0);
  const peak = vel / Math.pow(notes.length * 2, 0.7);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(peak, t + 0.025);
  g.gain.setTargetAtTime(peak * 0.75, t + 0.03, 0.15);
  g.gain.setValueAtTime(peak * 0.75, t + dur);
  g.gain.setTargetAtTime(0, t + dur, r / 4);
  for (const m of notes) {
    for (const d of [-6, 6]) {
      const o = e.osc("sawtooth", mtof(m), t, end);
      o.detune.setValueAtTime(d - 35, t);
      o.detune.linearRampToValueAtTime(d, t + 0.05);
      o.connect(f);
    }
  }
  f.connect(g).connect(dest);
  e.track(g, end, list);
  return end;
}

// Bowed string, mostly short (ostinato) notes.
function bow(e, dest, t, midi, dur, vel, { cut = 1500, a = 0.012 } = {}) {
  const end = t + dur + 0.2;
  const f = e.filter("lowpass", cut, 1.1);
  const g = e.gain(0);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(vel * 0.33, t + a);
  g.gain.setTargetAtTime(vel * 0.24, t + a, 0.08);
  g.gain.setValueAtTime(vel * 0.24, t + dur);
  g.gain.setTargetAtTime(0, t + dur, 0.03);
  for (const d of [-7, 7]) {
    const o = e.osc("sawtooth", mtof(midi), t, end);
    o.detune.value = d;
    o.connect(f);
  }
  f.connect(g).connect(dest);
  e.track(g, end);
  return end;
}

function bass(e, dest, t, midi, dur, vel, { grit = 0.3 } = {}) {
  const end = t + dur + 0.25;
  const f = e.filter("lowpass", 900 * (0.5 + grit), 2);
  f.frequency.setValueAtTime(1400 * (0.5 + grit), t);
  f.frequency.setTargetAtTime(260 + 300 * grit, t, 0.06);
  const g = e.gain(0);
  g.gain.setValueAtTime(0, t);
  vel *= 0.4;
  g.gain.linearRampToValueAtTime(vel, t + 0.008);
  g.gain.setTargetAtTime(vel * 0.7, t + 0.01, 0.12);
  g.gain.setValueAtTime(vel * 0.7, t + dur);
  g.gain.setTargetAtTime(0, t + dur, 0.04);
  const o = e.osc("sawtooth", mtof(midi), t, end);
  const sub = e.osc("sine", mtof(midi), t, end);
  const sg = e.gain(0.9);
  o.connect(f).connect(g);
  sub.connect(sg).connect(g);
  g.connect(dest);
  e.track(g, end);
  return end;
}

// Flute / recorder: triangle with a breath "chiff", delayed vibrato.
function flute(e, dest, t, midi, dur, vel, { pan = 0 } = {}) {
  const end = t + dur + 0.3;
  const fr = mtof(midi);
  const o = e.osc("triangle", fr, t, end);
  const o2 = e.osc("sine", fr * 2, t, end);
  const o2g = e.gain(0.12);
  const lfo = e.osc("sine", 5.2, t, end);
  const lg = e.gain(0);
  lg.gain.setValueAtTime(0, t + 0.2);
  lg.gain.linearRampToValueAtTime(11, t + 0.6);
  lfo.connect(lg);
  lg.connect(o.detune);
  lg.connect(o2.detune);
  const nz = e.noise(t, end);
  const bp = e.filter("bandpass", fr * 2, 3);
  const ng = e.gain(0);
  ng.gain.setValueAtTime(0, t);
  ng.gain.linearRampToValueAtTime(0.5 * vel, t + 0.02);
  ng.gain.setTargetAtTime(0.06 * vel, t + 0.03, 0.05);
  ng.gain.setTargetAtTime(0, t + dur, 0.05);
  const g = e.gain(0);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(vel * 0.6, t + 0.07);
  g.gain.setValueAtTime(vel * 0.6, t + dur);
  g.gain.setTargetAtTime(0, t + dur, 0.07);
  o.connect(g);
  o2.connect(o2g).connect(g);
  nz.connect(bp).connect(ng).connect(g);
  g.connect(e.pan(pan, dest));
  e.track(g, end);
  return end;
}

// Water drop: a sine that rises quickly (the bubble resonance), very short.
function drip(e, dest, t, midi, vel, { pan = 0, list } = {}) {
  const f = mtof(midi);
  const end = t + 0.25;
  const o = e.osc("sine", f * 0.6, t, end);
  o.frequency.setValueAtTime(f * 0.6, t);
  o.frequency.exponentialRampToValueAtTime(f * 1.3, t + 0.04);
  const g = e.gain(0);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(vel, t + 0.003);
  g.gain.setTargetAtTime(0, t + 0.01, 0.03);
  o.connect(g).connect(e.pan(pan, dest));
  e.track(g, end, list);
  return end;
}

// Long-lived layers (drones, ambience beds) return a handle stopped by the scene.
function drone(e, dest, t, notes, { wave = "sawtooth", cut = 500, vol = 0.3, lfo = 0.07, a = 2.5 } = {}) {
  const f = e.filter("lowpass", cut, 1.5);
  const l = e.ctx.createOscillator();
  l.frequency.value = lfo;
  const lg = e.gain(cut * 0.35);
  l.connect(lg).connect(f.frequency);
  l.start(t);
  const g = e.gain(0);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime((0.45 * vol) / Math.pow(notes.length * 2, 0.7), t + a);
  const oscs = [l];
  for (const m of notes) {
    for (const d of [-7, 6]) {
      const o = e.ctx.createOscillator();
      o.type = wave;
      o.frequency.value = mtof(m);
      o.detune.value = d;
      o.connect(f);
      o.start(t);
      oscs.push(o);
    }
  }
  f.connect(g).connect(dest);
  return { stop: (at) => oscs.forEach((o) => o.stop(at)), out: g };
}

function bed(e, dest, t, { type = "bandpass", f = 500, q = 1, vol = 0.1, lfo = 0.08, depth = 0.4, rate = 1, buffer = "noise", a = 3 } = {}) {
  const s = e.ctx.createBufferSource();
  s.buffer = e.buffer(buffer);
  s.loop = true;
  s.playbackRate.value = rate;
  const flt = e.filter(type, f, q);
  const l = e.ctx.createOscillator();
  l.frequency.value = lfo;
  const lg = e.gain(f * depth);
  l.connect(lg).connect(flt.frequency);
  const g = e.gain(0);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(vol, t + a);
  s.connect(flt).connect(g).connect(dest);
  s.start(t, Math.random() * 1.5);
  l.start(t);
  return { stop: (at) => [s, l].forEach((n) => n.stop(at)), out: g };
}

// ---------- scene player ----------

const BIOMES = [
  // 0 La Cave: damp cellar, earthy plucked strings, drips and torches.
  { amb: "cave", modes: ["dorian", "aeolian"], roots: [2, 4, 9], pad: "warm", lead: "lute", calm: "lute", vowel: "oo", bpm: 116 },
  // 1 La Crypte: cold stone, choir, bells.
  { amb: "crypt", modes: ["phrygian", "harmonic"], roots: [4, 1, 7], pad: "choir", lead: "bow", calm: "glass", vowel: "ah", bpm: 120 },
  // 2 Les Abysses: lava forge, rumbles, heavy drums, brass.
  { amb: "abyss", modes: ["phrygdom", "dblharm"], roots: [4, 2, 5], pad: "dark", lead: "brass", calm: "flute", vowel: "oh", bpm: 126 },
];

const on = (o, c) =>
  (o.minI == null || c.I >= o.minI) && (o.maxI == null || c.I < o.maxI) && (!o.secs || o.secs.includes(c.sec)) && (!o.when || o.when(c));

class Player {
  constructor(e, scene, biome, seed, ctl) {
    this.e = e;
    this.ctl = ctl;
    this.depth = Math.floor(biome / 3);
    this.b = BIOMES[biome % 3];
    this.rng = makeRng(hash(`${scene}|${biome}|${seed}`));
    this.bus = e.gain(0);
    this.rev = e.gain(0);
    this.dly = e.gain(0);
    this.bus.connect(e.musicIn);
    this.rev.connect(e.musicRev);
    this.dly.connect(e.dlyIn);
    this.nodes = [this.bus, this.rev, this.dly];
    this.held = [];
    this.i = 0;
    this.next = 0;
    this.endAt = Infinity;
    Object.assign(this, { spb: 16, swing: 0, delayBeats: 0.75, intro: null, trim: 1 });
    Object.assign(this, RECIPES[scene](this));
    this.stepDur = 60 / this.bpm / 4;
    this.barDur = this.stepDur * this.spb;
  }

  // dark = 0 keeps safe scenes (camp, shop, victory) in their bright modes on deep floors.
  setKey(modes, roots, dark = 1) {
    let mode = this.rng.pick(modes);
    for (let k = 0; k < this.depth * dark && DARKER[mode]; k++) mode = DARKER[mode];
    const pc = this.rng.pick(roots);
    this.mode = mode;
    this.key = { root: Math.max(40, 45 + mod(pc - 9, 12) - this.depth), scale: MODES[mode] };
    this.plan = { A: this.rng.pick(PROGS[mode].A), B: this.rng.pick(PROGS[mode].B) };
  }

  tempo(base) {
    return base * (1 + 0.05 * Math.min(this.depth, 3)) + this.rng.int(-2, 2);
  }

  // A mixer channel for this scene: volume, pan, reverb and delay sends.
  chan({ vol = 1, pan = 0, rev = 0.25, dly = 0 } = {}) {
    const e = this.e;
    const g = e.gain(vol);
    g.connect(e.pan(pan, this.bus));
    this.nodes.push(g);
    for (const [amt, to] of [[rev, this.rev], [dly, this.dly]]) {
      if (!amt) continue;
      const s = e.gain(amt);
      g.connect(s).connect(to);
      this.nodes.push(s);
    }
    return g;
  }

  hold(h) {
    this.held.push(h);
    if (this.endAt < Infinity) h.stop(this.endAt + 0.1);
  }

  hum(t, amt = 0.01) {
    return Math.max(this.e.ctx.currentTime, t + (this.rng.f() - 0.5) * amt);
  }

  vel(v, amt = 0.15) {
    return v * (1 - amt / 2 + amt * this.rng.f());
  }

  start(t, fade) {
    // trim evens out loudness between scenes (quiet exploration vs. busy combat).
    for (const g of [this.bus, this.rev, this.dly]) {
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(this.trim, t + fade);
    }
    this.e.setDelay((this.delayBeats * 60) / this.bpm, t);
    this.next = t + (this.intro ? this.intro(t) : 0);
    for (const l of this.layers) l.start?.(this.next);
  }

  fadeOut(t, dur) {
    for (const g of [this.bus, this.rev, this.dly]) {
      const v = g.gain.value;
      g.gain.cancelScheduledValues(t);
      g.gain.setValueAtTime(v, t);
      g.gain.linearRampToValueAtTime(0, t + dur);
    }
    this.endAt = t + dur;
    for (const h of this.held) h.stop(this.endAt + 0.1);
  }

  dispose() {
    for (const n of this.nodes) {
      try {
        n.disconnect();
      } catch {}
    }
    this.disposed = true;
  }

  schedule(now, until) {
    if (this.disposed) return;
    if (this.next < now - 0.05) {
      // The timer was throttled (busy frame, background tab): skip the missed steps, keeping the
      // musical position, instead of firing them all at once.
      const miss = Math.ceil((now - this.next) / this.stepDur);
      this.i += miss;
      this.next += miss * this.stepDur;
    }
    while (this.next < until && this.next < this.endAt) {
      this.step(this.i, this.next);
      this.i++;
      this.next += this.stepDur;
    }
  }

  step(i, t) {
    const bar = Math.floor(i / this.spb);
    const s = i % this.spb;
    const sec = Math.floor(bar / 4) % 4;
    const bis = bar % 4;
    const prog = sec === 2 ? this.plan.B : this.plan.A;
    if (this.swing && s % 4 === 2) t += this.swing * this.stepDur * 2;
    // Intensity is read on bar lines, so layers enter and leave with the phrase, not mid-bar.
    if (s === 0 || this.I == null) this.I = this.ctl.intensity;
    const c = { i, s, bar, sec, bis, loop: Math.floor(bar / 16), t, chord: prog[bis], I: this.I, p: this };
    for (const l of this.layers) {
      // One failing layer must not stall the scheduler (the step would be retried forever).
      try {
        l.step?.(c);
      } catch {}
    }
  }
}

// ---------- layers ----------
// A layer is { start?(t), step?(c) }. c = { s: step in bar, bar, sec: section 0..3 (A A B A),
// bis: bar in section, chord: degree, t: time, I: intensity }.

function playNote(p, inst, ch, t, midi, dur, vel, o = {}) {
  const e = p.e;
  switch (inst) {
    case "lute":
    case "harp":
      return pluck(e, ch, t, midi, vel, { bank: inst, len: o.len, pan: o.pan });
    case "pizz":
      return pluck(e, ch, t, midi, vel, { bank: "lute", len: Math.min(dur, 0.16), pan: o.pan });
    case "flute":
      return flute(e, ch, t, midi, dur, vel * 0.8, o);
    case "bell":
    case "glass":
      return bell(e, ch, t, midi, vel * 0.7, { kind: inst, pan: o.pan });
    case "brass":
      return brass(e, ch, t, [midi], dur, vel, o);
    case "choir":
      return choir(e, ch, t, [midi], dur, vel, { vowel: o.vowel || "ah", a: 0.12, r: 0.5 });
    case "bow":
      return bow(e, ch, t, midi, dur, vel, o);
    case "bass":
      return bass(e, ch, t, midi, dur, vel, o);
  }
  return t;
}

function playChord(p, inst, ch, t, notes, dur, vel, o = {}) {
  const e = p.e;
  const a = o.a ?? 1;
  const r = o.r ?? 1.5;
  switch (inst) {
    case "choir":
      return choir(e, ch, t, notes, dur, vel, { vowel: o.vowel || p.b.vowel, a, r });
    case "brass":
      return brass(e, ch, t, notes, dur, vel, o);
    case "warm":
      return pad(e, ch, t, notes, dur, vel * 1.3, { wave: "triangle", cut: o.cut ?? 2600, a, r, det: 5 });
    case "dark":
      return pad(e, ch, t, notes, dur, vel, { cut: o.cut ?? 650, a, r, det: 12, q: 2.5 });
    default:
      return pad(e, ch, t, notes, dur, vel * 0.8, { cut: o.cut ?? 1300, a, r });
  }
}

function padLayer(p, o) {
  const ch = p.chan({ vol: o.vol ?? 1, rev: o.rev ?? 0.5 });
  const every = o.every || 1;
  let prev = null;
  return {
    step(c) {
      if (c.s !== 0 || c.bar % every || !on(o, c)) return;
      const notes = voice(chord(p.key, c.chord, o.kind), prev, o.lo ?? 52, o.hi ?? 72);
      prev = notes;
      playChord(p, o.inst, ch, c.t, notes, p.barDur * every + 0.05, p.vel(o.vel ?? 0.5, 0.1), o);
    },
  };
}

function droneLayer(p, o) {
  const ch = p.chan({ vol: o.vol ?? 1, rev: o.rev ?? 0.3 });
  return {
    start(t) {
      p.hold(drone(p.e, ch, t, (o.degs || [0, 4]).map((d) => note(p.key, d) + 12 * (o.oct ?? -1)), o));
    },
  };
}

// Bass: an ostinato (OSTINATO index), "long" whole notes, or a custom pattern.
function bassLayer(p, o) {
  const ch = p.chan({ vol: o.vol ?? 1, rev: o.rev ?? 0.08 });
  const pat = o.pattern === "long" ? [[0, 0, p.spb]] : Array.isArray(o.pattern) ? o.pattern : OSTINATO[o.pattern ?? p.rng.int(0, OSTINATO.length - 1)];
  const map = new Map(pat.map((x) => [x[0], x]));
  return {
    step(c) {
      const x = map.get(c.s);
      if (!x || !on(o, c)) return;
      const midi = note(p.key, c.chord + x[1]) + 12 * (o.oct ?? -1);
      const accent = c.s % 8 === 0 ? 1 : 0.8;
      const drive = 0.85 + 0.3 * c.I;
      playNote(p, o.inst || "bass", ch, p.hum(c.t, 0.004), midi, x[2] * p.stepDur * (o.gate ?? 0.9), p.vel((o.vel ?? 0.6) * accent * drive), o);
    },
  };
}

// Arpeggio over the current chord; index 0 is the bass when o.bass is set.
function arpLayer(p, o) {
  const ch = p.chan({ vol: o.vol ?? 1, rev: o.rev ?? 0.35, dly: o.dly ?? 0.2 });
  const every = o.every || 2;
  const pattern = o.pattern;
  let prev = null;
  let ext = null;
  return {
    step(c) {
      if (c.s % every || !on(o, c) || p.e.busy()) return;
      if (c.s === 0 || !ext) {
        prev = voice(chord(p.key, c.chord, o.kind), prev, o.lo ?? 55, (o.lo ?? 55) + 14);
        ext = [...prev, ...prev.map((n) => n + 12), ...prev.map((n) => n + 24)];
        if (o.bass) {
          let low = note(p.key, c.chord);
          while (low > prev[0] - 5) low -= 12;
          ext.unshift(low);
        }
      }
      const k = c.s / every;
      const idx = pattern[k % pattern.length];
      const v = (o.vel ?? 0.5) * (c.s === 0 ? 1 : 0.75);
      playNote(p, o.inst || "harp", ch, p.hum(c.t, 0.012), ext[idx], every * p.stepDur * 2, p.vel(v, 0.2), { pan: ((idx % 5) - 2) * 0.15 * (o.spread ?? 1), len: o.len });
    },
  };
}

// Strummed chord hits (pizzicato, lute strums) on given steps.
function strumLayer(p, o) {
  const ch = p.chan({ vol: o.vol ?? 1, rev: o.rev ?? 0.3 });
  let prev = null;
  return {
    step(c) {
      if (!o.steps.includes(c.s) || !on(o, c)) return;
      prev = voice(chord(p.key, c.chord, o.kind), prev, o.lo ?? 55, o.hi ?? 72);
      prev.forEach((m, k) => playNote(p, o.inst || "pizz", ch, c.t + k * 0.012, m, o.len ?? 0.15, p.vel((o.vel ?? 0.4) * (k ? 0.8 : 1)), { pan: (k - 1) * 0.25, len: o.len }));
    },
  };
}

// Composed melody: phrases A1 A2 B A2 built by melodyPlan.
function melodyLayer(p, o) {
  const ch = p.chan({ vol: o.vol ?? 1, pan: o.pan ?? 0.12, rev: o.rev ?? 0.45, dly: o.dly ?? 0.15 });
  const spb = p.spb;
  const phrases = melodyPlan(p.rng, p.plan, { spb, cells: RHYTHM[o.cells || (spb === 12 ? "song12" : "song16")], lo: o.lo ?? 0, hi: o.hi ?? 9, center: o.center ?? 4 });
  const maps = phrases.map((ph) => new Map(ph.map((ev) => [ev.s, ev])));
  return {
    step(c) {
      const ev = maps[c.sec].get(c.bis * spb + c.s);
      if (!ev || !on(o, c)) return;
      const inst = o.alt && c.loop % 2 ? o.alt : o.inst;
      const midi = note(p.key, ev.d) + 12 * (o.oct ?? 1);
      const dur = ev.len * p.stepDur * (o.gate ?? 0.95);
      playNote(p, inst, ch, p.hum(c.t, 0.016), midi, dur, p.vel((o.vel ?? 0.5) * ev.v), { ...o, pan: 0, len: o.len });
    },
  };
}

// Short repeated motif following the chords (combat). B gets its own motif; the last bar of each
// section lifts the second half of the motif to push into the next section.
function riffLayer(p, o) {
  const ch = p.chan({ vol: o.vol ?? 1, pan: o.pan ?? 0, rev: o.rev ?? 0.2, dly: o.dly ?? 0 });
  const make = () => {
    const cell = p.rng.pick(RHYTHM.riff16);
    const shape = contour(p.rng, cell.length, 2).map((x) => clamp(x, -2, 5));
    return new Map(cell.map(([s, len], k) => [s, { len, d: shape[k], late: k >= cell.length / 2 }]));
  };
  const motifs = [make(), make()];
  return {
    step(c) {
      const m = motifs[c.sec === 2 ? 1 : 0].get(c.s);
      if (!m || !on(o, c)) return;
      let d = c.chord + m.d + (c.bis === 3 && m.late ? 2 : 0);
      if (c.s % 8 === 0) d = snap(d, c.chord);
      const midi = note(p.key, d) + 12 * (o.oct ?? 0);
      const v = (o.vel ?? 0.5) * (c.s % 4 === 0 ? 1 : 0.75) * (0.85 + 0.3 * c.I);
      playNote(p, o.inst, ch, p.hum(c.t, 0.006), midi, m.len * p.stepDur * (o.gate ?? 0.8), p.vel(v), { ...o, pan: 0 });
    },
  };
}

const DRUM_PAN = { hat: 0.3, shaker: -0.3, tamb: 0.35, slap: -0.2, tomHi: 0.25, tomLo: -0.15, anvil: 0.3, cymbal: 0.2 };

// Drum lines. pat: one string or a list (one picked per seed); fill replaces the last bar of each
// section; cymbal swells are reversed cymbals timed to land on the next downbeat.
function drumLayer(p, o) {
  const ch = p.chan({ vol: o.vol ?? 0.5, rev: o.rev ?? 0.18 });
  const lines = o.lines.map((l) => ({ ...l, pat: Array.isArray(l.pat) ? p.rng.pick(l.pat) : l.pat }));
  return {
    step(c) {
      const drive = 0.85 + 0.3 * c.I;
      for (const l of lines) {
        if (!on(l, c)) continue;
        const pat = l.fill && c.bis === 3 && (l.fillSecs || [0, 1, 2, 3]).includes(c.sec) ? l.fill : l.pat;
        if (!pat) continue;
        const h = HIT[pat[c.s % pat.length]];
        if (!h || (l.prob && !p.rng.chance(l.prob))) continue;
        play(p.e, ch, p.hum(c.t, 0.004), l.name, p.vel((l.vel ?? 0.7) * h * drive, 0.12), { rate: (l.rate ?? 1) * (1 + (p.rng.f() - 0.5) * 0.02), pan: l.pan ?? DRUM_PAN[l.name] ?? 0 });
      }
      if (o.swell && c.bis === 3 && c.s === 0 && on(o.swell, c)) {
        // Squeeze the reversed cymbal so its peak lands exactly on the next downbeat.
        const len = p.barDur * 0.9;
        play(p.e, ch, c.t + p.barDur - len, "cymbalRev", o.swell.vel ?? 0.3, { rate: p.e.buffer("cymbalRev").duration / len });
      }
    },
  };
}

function bellLayer(p, o) {
  const ch = p.chan({ vol: o.vol ?? 0.5, rev: o.rev ?? 0.9, dly: o.dly ?? 0.1 });
  return {
    step(c) {
      if (c.s !== (o.at ?? 0) || c.bar % (o.every || 4) || !on(o, c) || (o.prob && !p.rng.chance(o.prob))) return;
      const d = (o.degs || [0])[Math.floor(c.bar / (o.every || 4)) % (o.degs || [0]).length];
      bell(p.e, ch, c.t, note(p.key, d) + 12 * (o.oct ?? 2), p.vel(o.vel ?? 0.3), { kind: o.kind || "bell", pan: o.pan ?? 0 });
    },
  };
}

// Ambience: a noise bed plus scattered events, one per biome (plus fire and wind).
function ambLayer(p, type, { vol = 1 } = {}) {
  const e = p.e;
  const ch = p.chan({ vol, rev: 0.7, dly: type === "cave" ? 0.25 : 0 });
  const penta = [0, 2, 4, 7, 9].map((d) => d % 7);
  const beds = {
    cave: [{ f: 380, q: 0.8, vol: 0.1, lfo: 0.05 }, { buffer: "crackle", type: "highpass", f: 1200, q: 0.5, vol: 0.1, depth: 0, rate: 0.8 }],
    crypt: [{ f: 650, q: 2.5, vol: 0.22, lfo: 0.06, depth: 0.5 }, { f: 1500, q: 5, vol: 0.1, lfo: 0.09, depth: 0.4 }],
    abyss: [{ type: "lowpass", f: 120, q: 1, vol: 0.25, lfo: 0.1, depth: 0.4 }, { f: 300, q: 1.5, vol: 0.08, lfo: 0.04, depth: 0.5 }],
    fire: [{ buffer: "crackle", type: "highpass", f: 700, q: 0.5, vol: 0.22, depth: 0 }, { type: "lowpass", f: 280, q: 0.7, vol: 0.08, lfo: 0.2, depth: 0.3 }],
    wind: [{ f: 520, q: 3, vol: 0.12, lfo: 0.05, depth: 0.6 }],
  };
  return {
    start(t) {
      for (const b of beds[type]) p.hold(bed(e, ch, t, b));
      if (type === "abyss") p.hold(drone(e, ch, t, [p.key.root - 12], { wave: "sine", cut: 200, vol: 0.25, lfo: 0.13, a: 4 }));
    },
    step(c) {
      if (e.busy()) return;
      const r = p.rng;
      if (type === "cave" && r.chance(0.03)) drip(e, ch, c.t, note(p.key, r.pick(penta)) + r.pick([24, 36]), r.range(0.1, 0.3), { pan: r.range(-0.8, 0.8) });
      if (type === "crypt" && c.s === 6 && c.bar % 2 && r.chance(0.2)) bell(e, ch, c.t, note(p.key, r.pick([0, 4])) + 12, 0.05, { pan: r.range(-0.7, 0.7) });
      if (type === "abyss") {
        if (r.chance(0.025)) drip(e, ch, c.t, r.int(38, 50), r.range(0.15, 0.3), { pan: r.range(-0.6, 0.6) });
        if (c.s === 4 && c.bar % 2 === 1 && r.chance(0.5)) play(e, ch, c.t, "anvil", 0.07, { rate: r.range(0.42, 0.55), pan: r.range(-0.7, 0.7) });
      }
    },
  };
}

function stabLayer(p, o) {
  const ch = p.chan({ vol: o.vol ?? 1, rev: o.rev ?? 0.3 });
  const pat = Array.isArray(o.pat) ? p.rng.pick(o.pat) : o.pat;
  let prev = null;
  return {
    step(c) {
      const h = HIT[pat[c.s]];
      if (!h || !on(o, c)) return;
      prev = voice(chord(p.key, c.chord), prev, o.lo ?? 52, o.hi ?? 70);
      brass(p.e, ch, c.t, prev, o.dur ?? 0.14, p.vel((o.vel ?? 0.45) * h * (0.85 + 0.3 * c.I)), { bright: 0.9 + 0.4 * c.I });
    },
  };
}

// Small one-off layer for unease on the map: a faint tritone above the tonic, now and then.
function tensionLayer(p) {
  const ch = p.chan({ vol: 1, rev: 1, dly: 0.3 });
  return {
    step(c) {
      if (c.sec === 2 && c.s === 8 && c.bar % 2 && p.rng.chance(0.6)) bell(p.e, ch, c.t, p.key.root + 30, 0.07, { kind: "glass", pan: p.rng.range(-0.6, 0.6) });
    },
  };
}

// Victory fanfare: pickup triplet, tonic; the long form adds IV - V - I with choir and harp.
function fanfare(e, dest, t, key, long) {
  const I = voice(chord(key, 0), null, 55, 70);
  let fifth = note(key, 4);
  while (fifth < 62) fifth += 12;
  let low = note(key, 0);
  while (low > 44) low -= 12;
  const timp = (at, m, v) => play(e, dest, at, "timpani", v, { rate: Math.pow(2, (m - 36) / 12) });
  [0, 0.14, 0.28].forEach((dt, k) => brass(e, dest, t + dt, [fifth], 0.09, 0.5 + 0.06 * k, { bright: 1.1 }));
  for (let k = 0; k < 6; k++) timp(t + k * 0.065, low, 0.12 + 0.06 * k);
  const t1 = t + 0.42;
  if (!long) {
    brass(e, dest, t1, [...I, I[0] + 12], 0.9, 0.8, { bright: 1.2, r: 0.4 });
    play(e, dest, t1, "cymbal", 0.25);
    timp(t1, low, 0.8);
    bell(e, dest, t1, I[0] + 24, 0.25, { kind: "glass" });
    return 1.8;
  }
  brass(e, dest, t1, I, 0.45, 0.75, { bright: 1.1 });
  timp(t1, low, 0.7);
  const IV = voice(chord(key, 3), I, 55, 72);
  const V = voice(chord(key, 4), IV, 55, 72);
  brass(e, dest, t + 1.0, IV, 0.2, 0.65);
  brass(e, dest, t + 1.28, V, 0.2, 0.72);
  timp(t + 1.28, note(key, 4) - 24 < 33 ? note(key, 4) - 12 : note(key, 4) - 24, 0.6);
  const t2 = t + 1.56;
  brass(e, dest, t2, [...I, I[0] + 12], 1.3, 0.85, { bright: 1.2, r: 0.6 });
  choir(e, dest, t2, I.map((n) => n + 12), 1.1, 0.45, { vowel: "ah", a: 0.08, r: 1 });
  play(e, dest, t2, "cymbal", 0.3);
  timp(t2, low, 0.9);
  bell(e, dest, t2, I[0] + 24, 0.3);
  const penta = [0, 2, 4, 7, 9];
  for (let k = 0; k < 8; k++) pluck(e, dest, t2 + 0.1 + k * 0.03, I[0] + 12 + penta[k % 5] + 12 * Math.floor(k / 5), 0.25, { bank: "harp", pan: -0.6 + k * 0.15 });
  return 3.0;
}

// Defeat: four chords falling in register (i VI iv i), brass and choir over taiko.
function dirge(e, dest, t, key) {
  [0, 5, 3, 0].forEach((d, j) => {
    const hi = 67 - j * 3;
    const notes = voice(chord(key, d), null, hi - 13, hi);
    const at = t + j * 0.8;
    const last = j === 3;
    brass(e, dest, at, notes, last ? 1.6 : 0.62, 0.65 - j * 0.05, { bright: 0.6, r: last ? 0.8 : 0.2 });
    choir(e, dest, at, notes, last ? 1.8 : 0.7, 0.4, { vowel: "oh", a: 0.1, r: last ? 1.5 : 0.3 });
    let low = note(key, d);
    while (low > 45) low -= 12;
    bass(e, dest, at, low, last ? 1.8 : 0.7, 0.55, { grit: 0.3 });
    play(e, dest, at, "taiko", last ? 0.9 : 0.6, { rate: last ? 0.6 : 0.8 });
  });
  return 3.6;
}

// ---------- scene recipes ----------

const KITS = {
  // La Cave: frame drums and hand percussion, folk-like.
  cave: (heavy) => [
    { name: "frame", pat: ["X--x--X-x-X-o--x", "X-ox-oX-x-o-X-ox", "X--o-xX---x-o-x-"], vel: 0.8, fill: "X-x-X-x-XxXxXXXX" },
    { name: "slap", pat: ["----x-------x-o-", "--o-x--o--o-x---"], vel: 0.45 },
    { name: "taiko", pat: heavy ? "X-----x-X-------" : "X---------x-----", vel: 0.6 },
    { name: "shaker", pat: "x-o-x-o-x-o-x-o-", vel: 0.3, minI: heavy ? 0 : 0.3, maxI: 0.7 },
    { name: "shaker", pat: "xoooxoooxoooxooo", vel: 0.3, minI: 0.7 },
    { name: "tamb", pat: "----x-------x---", vel: 0.3, minI: heavy ? 0.3 : 0.55 },
    { name: "tomLo", pat: null, fill: "--------x-x-X-X-", vel: 0.6, fillSecs: [1, 2, 3] },
  ],
  // La Crypte: martial taiko and snare, hats with intensity.
  crypt: (heavy) => [
    { name: "taiko", pat: ["X--x--X---X-x---", "X---x-X---X--x--"], vel: 0.8, fill: "X-x-X-x-XxXxXxXx" },
    { name: "snare", pat: ["----X-------X---", "----X--g----X-gg"], vel: 0.5, fill: "--------xxxxXXXX" },
    { name: "hat", pat: "x-x-x-x-x-x-x-x-", vel: 0.28, minI: heavy ? 0 : 0.3 },
    { name: "kick", pat: "X-------X-------", vel: 0.6, minI: heavy ? 0 : 0.6 },
    { name: "tomLo", pat: heavy ? "--------x-----x-" : null, fill: "X---X---X-X-XXXX", vel: 0.5 },
  ],
  // Les Abysses: heavy taiko, forge anvil on the backbeat.
  abyss: (heavy) => [
    { name: "taiko", pat: ["X--x--x-X--x-x--", "X-xX--x-X-xX--x-"], vel: 0.85, fill: "XxXxX-X-XxXxXXXX" },
    { name: "kick", pat: "X-------X--x----", vel: 0.7 },
    { name: "anvil", pat: "----x-------x---", vel: 0.18, rate: 0.5 },
    { name: "shaker", pat: "x-x-x-x-x-x-x-x-", vel: 0.3, minI: heavy ? 0.2 : 0.4 },
    { name: "tomLo", pat: heavy ? "------x-------x-" : null, fill: "X-X-X-X-XXXXXXXX", vel: 0.55 },
  ],
};

function battle(p, heavy) {
  const b = p.b;
  const bi = BIOMES.indexOf(b);
  p.setKey(heavy ? b.modes.map((m) => DARKER[m] || m) : b.modes, b.roots);
  const lines = KITS[b.amb](heavy);
  return {
    bpm: p.tempo(b.bpm + (heavy ? 6 : 0)),
    delayBeats: 0.5,
    layers: [
      drumLayer(p, { lines, vol: [0.4, 0.32, 0.27][bi], swell: { vel: 0.22, minI: heavy ? 0 : 0.3 } }),
      bassLayer(p, { inst: bi === 1 ? "bow" : "bass", oct: bi === 1 ? 0 : -1, grit: [0.25, 0, 0.7][bi], cut: 900, vel: [0.42, 0.6, 0.38][bi] }),
      heavy && bassLayer(p, { inst: "bow", oct: bi === 1 ? -1 : 0, pattern: "long", vel: 0.35, cut: 700, a: 0.05 }),
      padLayer(p, { inst: b.pad === "warm" ? "pad" : b.pad, vel: [0.3, 0.35, 0.4][bi], lo: 50, hi: 69, a: 0.4, r: 0.8, cut: 900 }),
      riffLayer(p, { inst: b.lead, pan: -0.2, oct: [1, 1, 0][bi], vel: [0.55, 0.55, 0.38][bi], len: 0.16, cut: 2400, bright: 0.8, secs: [0, 1, 3] }),
      melodyLayer(p, { inst: ["flute", "choir", "brass"][bi], pan: 0.2, oct: 1, cells: "song16", secs: [2], vel: [0.5, 0.5, 0.38][bi], vowel: "ah", dly: 0.1 }),
      arpLayer(p, { inst: "bow", every: 1, pattern: [0, 1, 2, 1], lo: 62, vel: 0.16, minI: 0.6, rev: 0.2, dly: 0 }),
      stabLayer(p, { pat: ["X-----x---X-----", "X--x------X--x--"], vel: 0.4, minI: heavy ? 0.3 : 0.8, lo: 52, hi: 70 }),
    ].filter(Boolean),
  };
}

const RECIPES = {
  titre(p) {
    const b = p.b;
    p.setKey(b.modes, b.roots);
    return {
      bpm: p.tempo(64),
      layers: [
        droneLayer(p, { degs: [0, 4], cut: 380, vol: 0.45 }),
        padLayer(p, { inst: b.pad === "choir" ? "choir" : "pad", vowel: "oo", lo: 50, hi: 70, vel: 0.42, a: 1.8, r: 2.5, cut: 1000 }),
        arpLayer(p, { inst: "harp", every: 2, pattern: p.rng.pick([[0, 1, 2, 3, 4, 3, 2, 1], [0, 2, 1, 3, 2, 4, 3, 1], [0, 1, 2, 4, 3, 4, 2, 1]]), lo: 55, vel: 0.5, dly: 0.3 }),
        melodyLayer(p, { inst: "flute", alt: "harp", cells: "sparse16", secs: [1, 2, 3], vel: 0.42 }),
        bellLayer(p, { every: 4, degs: [0, 0, 4, 0], oct: 1, vel: 0.22 }),
        ambLayer(p, b.amb, { vol: 0.45 }),
      ],
    };
  },

  carte(p) {
    const b = p.b;
    const bi = BIOMES.indexOf(b);
    p.setKey(b.modes, b.roots);
    return {
      bpm: p.tempo([80, 70, 74][bi]),
      trim: 1.5,
      layers: [
        droneLayer(p, { degs: [0, 4], cut: [450, 600, 300][bi], vol: 0.4, wave: bi === 1 ? "triangle" : "sawtooth" }),
        padLayer(p, { inst: b.pad, vowel: "oo", every: 2, a: 2.5, r: 3, vel: [0.22, 0.3, 0.3][bi], lo: 48, hi: 67, kind: bi === 1 ? "sus" : "triad" }),
        melodyLayer(p, { inst: b.calm, cells: "sparse16", secs: [1, 2], vel: [0.55, 0.38, 0.33][bi], oct: bi === 2 ? 0 : 1, dly: 0.25 }),
        ambLayer(p, b.amb, { vol: [1.8, 1.3, 0.6][bi] }),
        bi === 1
          ? bellLayer(p, { every: 4, oct: 1, vel: 0.2, degs: [0, 1, 0, 4] })
          : drumLayer(p, { rev: 0.5, lines: [{ name: bi === 2 ? "taiko" : "frame", pat: "X-------o-------", vel: bi === 2 ? 0.35 : 0.18, rate: bi === 2 ? 0.75 : 0.9, when: (c) => c.bar % 2 === 0 && c.sec !== 0 }] }),
        tensionLayer(p),
      ],
    };
  },

  combat: (p) => battle(p, false),
  elite: (p) => battle(p, true),

  boss(p) {
    const b = p.b;
    const bi = BIOMES.indexOf(b);
    p.setKey([["aeolian", "harmonic"], ["harmonic", "phrygian"], ["phrygdom", "dblharm"]][bi], b.roots);
    const lines = [
      { name: "taiko", pat: ["X--x--x-X-x--x--", "X--x--X-X--x-xx-"], vel: 0.9, fill: "X-X-X-X-XXXXXXXX" },
      { name: "kick", pat: "X-------X-------", vel: 0.75 },
      { name: "snare", pat: "----X-------X---", vel: 0.55, fill: "----X---x-x-xxXX" },
      { name: "hat", pat: "x-x-x-x-x-x-x-x-", vel: 0.28, minI: 0.35 },
      { name: "taiko", pat: "x-x-x-x-x-x-x-x-", vel: 0.45, rate: 1.3, minI: 0.8 },
      { name: "cymbal", pat: "X---------------", vel: 0.3, minI: 0.5, when: (c) => c.bis === 0 },
      bi === 2 ? { name: "anvil", pat: "--------x-------", vel: 0.2, rate: 0.5, minI: 0.4 } : { name: "tomLo", pat: "------x-------x-", vel: 0.45, minI: 0.4 },
    ];
    return {
      bpm: p.tempo(140),
      delayBeats: 0.5,
      layers: [
        drumLayer(p, { lines, vol: 0.3, swell: { vel: 0.28, minI: 0.5 } }),
        bassLayer(p, { inst: "bass", pattern: 1, oct: -1, grit: 0.5, vel: 0.36 }),
        bassLayer(p, { inst: "bow", pattern: 1, oct: 0, vel: 0.25, cut: 1100 }),
        padLayer(p, { inst: "choir", vowel: b.vowel === "oo" ? "oh" : b.vowel, lo: 52, hi: 72, vel: 0.5, a: 0.3, r: 0.8 }),
        padLayer(p, { inst: "choir", vowel: "ah", lo: 64, hi: 84, vel: 0.3, a: 0.3, r: 0.8, minI: 0.8 }),
        stabLayer(p, { pat: ["X-----x---X---x-", "X--x--x---X-----"], vel: 0.33, lo: 50, hi: 67 }),
        melodyLayer(p, { inst: "brass", oct: 1, cells: "song16", secs: [2, 3], vel: 0.36, minI: 0.25 }),
        arpLayer(p, { inst: "bow", every: 1, pattern: [0, 1, 2, 1, 3, 1, 2, 1], lo: 62, vel: 0.17, minI: 0.5, rev: 0.2, dly: 0 }),
      ],
    };
  },

  camp(p) {
    p.setKey(["ionian", "mixolydian"], [7, 2, 9, 0], 0);
    p.spb = 12; // 3/4: layers below read it while being built
    return {
      bpm: p.tempo(80),
      trim: 1.1,
      layers: [
        arpLayer(p, { inst: "lute", bass: true, every: 2, pattern: [0, 2, 3, 4, 3, 2], lo: 52, vel: 0.36, dly: 0.1, rev: 0.35, spread: 0.6 }),
        padLayer(p, { inst: "warm", every: 2, vel: 0.28, a: 1.5, r: 2, lo: 52, hi: 71, kind: "add9" }),
        melodyLayer(p, { inst: "flute", alt: "harp", cells: "song12", secs: [1, 2, 3], vel: 0.3 }),
        ambLayer(p, "fire", { vol: 1.8 }),
      ],
    };
  },

  marchand(p) {
    p.setKey(["mixolydian", "mixolydian", "ionian"], [0, 2, 7], 0);
    return {
      bpm: p.tempo(104),
      swing: 0.14,
      trim: 1.3,
      delayBeats: 0.5,
      layers: [
        bassLayer(p, { inst: "pizz", pattern: [[0, 0, 2], [8, 4, 2]], oct: -1, vel: 0.4 }),
        strumLayer(p, { steps: [4, 12], inst: "pizz", len: 0.12, lo: 55, hi: 70, vel: 0.35 }),
        melodyLayer(p, { inst: "harp", alt: "lute", cells: "bounce16", oct: 1, len: 0.22, vel: 0.7, dly: 0.12 }),
        drumLayer(p, {
          lines: [
            { name: "frame", pat: "X-------x-------", vel: 0.55 },
            { name: "shaker", pat: "x-o-x-o-x-o-x-o-", vel: 0.22 },
            { name: "tamb", pat: "----x-------x---", vel: 0.28 },
            { name: "slap", pat: "------o-----o-o-", vel: 0.3 },
          ],
        }),
        bellLayer(p, { kind: "glass", every: 4, at: 12, degs: [4, 2, 0, 7], oct: 2, vel: 0.15, secs: [1, 3] }),
      ],
    };
  },

  evenement(p) {
    const b = p.b;
    const bi = BIOMES.indexOf(b);
    p.setKey(["dorian", "lydian", "phrygian"], b.roots);
    return {
      bpm: p.tempo(66),
      layers: [
        droneLayer(p, { degs: [0, 4], cut: 420, vol: 0.4 }),
        padLayer(p, { inst: bi === 1 ? "choir" : "warm", vowel: "oo", kind: "sus", every: 2, a: 2.5, r: 3, vel: 0.35, lo: 52, hi: 72 }),
        melodyLayer(p, { inst: "bell", cells: "sparse16", oct: 1, vel: 0.42, dly: 0.25 }),
        arpLayer(p, { inst: "harp", every: 1, pattern: [0, 1, 2, 3, 4, 5, 6, 7, 8], kind: "sus", lo: 60, vel: 0.22, secs: [0, 2], when: (c) => c.bis === 2 && c.s < 9 }),
        ambLayer(p, b.amb, { vol: 0.55 }),
      ],
    };
  },

  victoire(p) {
    p.setKey(["ionian", "lydian"], [0, 5, 7, 2], 0);
    let ch;
    return {
      bpm: p.tempo(72),
      intro: (t) => fanfare(p.e, (ch = ch || p.chan({ vol: 0.5, rev: 0.45 })), t, p.key, true),
      layers: [
        padLayer(p, { inst: "warm", kind: "add9", every: 2, a: 2, r: 2.5, vel: 0.32 }),
        arpLayer(p, { inst: "harp", every: 2, pattern: [0, 1, 2, 3, 4, 5, 4, 3], lo: 60, vel: 0.32, dly: 0.3 }),
        melodyLayer(p, { inst: "flute", cells: "sparse16", secs: [1, 2, 3], vel: 0.38 }),
        bellLayer(p, { every: 4, oct: 2, degs: [0, 4], vel: 0.18, kind: "glass" }),
      ],
    };
  },

  defaite(p) {
    p.setKey(["aeolian", "phrygian"], [9, 4, 2]);
    let ch;
    return {
      bpm: p.tempo(56),
      intro: (t) => dirge(p.e, (ch = ch || p.chan({ vol: 0.55, rev: 0.5 })), t, p.key),
      layers: [
        droneLayer(p, { degs: [0, 4], oct: -1, cut: 260, vol: 0.55 }),
        padLayer(p, { inst: "dark", every: 2, a: 3, r: 3.5, vel: 0.3, lo: 45, hi: 62 }),
        padLayer(p, { inst: "choir", vowel: "oo", every: 4, a: 3, r: 4, vel: 0.2, lo: 52, hi: 67, secs: [1, 3] }),
        bellLayer(p, { every: 4, oct: 0, vel: 0.18, degs: [0] }),
        ambLayer(p, "wind", { vol: 0.7 }),
      ],
    };
  },
};

// ---------- sound effects ----------

// Oscillator with an optional exponential glide and an attack / hold / decay envelope.
function tone(e, dest, t, { type = "sine", f, f1, glide, a = 0.005, hold = 0, d = 0.1, vel = 0.5, det = 0 }) {
  const end = t + a + hold + d * 5;
  const o = e.osc(type, f, t, end);
  if (det) o.detune.value = det;
  if (f1) {
    o.frequency.setValueAtTime(f, t);
    o.frequency.exponentialRampToValueAtTime(f1, t + (glide ?? a + hold + d));
  }
  const g = env(e, t, a, hold, d, vel);
  o.connect(g).connect(dest);
  e.track(g, end);
  return o;
}

// Filtered noise burst; the filter can sweep from f to f1.
function hiss(e, dest, t, { type = "bandpass", f, f1, q = 1, glide, a = 0.005, hold = 0, d = 0.1, vel = 0.5, rate = 1 }) {
  const end = t + a + hold + d * 5;
  const flt = e.filter(type, f, q);
  if (f1) {
    flt.frequency.setValueAtTime(f, t);
    flt.frequency.exponentialRampToValueAtTime(f1, t + (glide ?? a + hold + d));
  }
  const g = env(e, t, a, hold, d, vel);
  e.noise(t, end, rate).connect(flt).connect(g).connect(dest);
  e.track(g, end);
  return flt;
}

function env(e, t, a, hold, d, vel) {
  const g = e.gain(0);
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(vel, t + a);
  g.gain.setValueAtTime(vel, t + a + hold);
  g.gain.setTargetAtTime(0, t + a + hold, d);
  return g;
}

// Creaking wood: a slow buzzy pulse whose rate wobbles, through two wooden resonances.
function creak(e, dest, t, dur, base, vel) {
  const o = e.osc("sawtooth", base, t, t + dur + 0.2);
  const curve = new Float32Array(16);
  const r = mulberry32(Math.floor(t * 1000));
  for (let i = 0; i < curve.length; i++) curve[i] = base * (0.7 + 0.6 * r());
  o.frequency.setValueCurveAtTime(curve, t, dur);
  const g = env(e, t, 0.08, dur - 0.15, 0.05, vel);
  for (const [f, q] of [[850, 6], [1900, 9]]) o.connect(e.filter("bandpass", f, q)).connect(g);
  g.connect(dest);
  e.track(g, t + dur + 0.2);
}

const st = (P) => 12 * Math.log2(P); // pitch factor -> semitones

// name: [reverb send, function(engine, out, time, pitch) -> duration in seconds, level trim]
const SFX = {
  clic: [0.05, (e, o, t, P) => {
    tone(e, o, t, { type: "triangle", f: 1800 * P, f1: 900 * P, glide: 0.03, a: 0.001, d: 0.012, vel: 0.35 });
    hiss(e, o, t, { type: "highpass", f: 3000, a: 0.001, d: 0.006, vel: 0.25 });
    return 0.1;
  }],
  survol: [0.05, (e, o, t, P) => {
    tone(e, o, t, { f: 2600 * P, a: 0.002, d: 0.012, vel: 0.25 });
    return 0.06;
  }],
  carte: [0.15, (e, o, t, P) => {
    hiss(e, o, t, { f: 700 * P, f1: 3800 * P, q: 1.2, a: 0.07, hold: 0.05, d: 0.04, vel: 0.35 });
    hiss(e, o, t + 0.17, { type: "highpass", f: 2500, a: 0.001, d: 0.01, vel: 0.3 });
    return 0.35;
  }],
  maintien: [0.1, (e, o, t, P) => {
    tone(e, o, t, { f: 520 * P, f1: 560 * P, glide: 0.05, a: 0.004, d: 0.03, vel: 0.18 });
    tone(e, o, t, { type: "triangle", f: 1040 * P, a: 0.002, d: 0.02, vel: 0.05 });
    return 0.15;
  }, 1.4],
  sort_epee: [0.25, (e, o, t, P) => {
    hiss(e, o, t, { f: 3000 * P, f1: 800 * P, q: 2, a: 0.02, hold: 0.04, d: 0.05, vel: 0.55 });
    play(e, o, t + 0.05, "anvil", 0.16, { rate: 2.1 * P });
    hiss(e, o, t + 0.05, { type: "highpass", f: 5000, a: 0.005, d: 0.08, vel: 0.15 });
    return 0.9;
  }, 1.6],
  sort_feu: [0.3, (e, o, t, P) => {
    const f = hiss(e, o, t, { type: "lowpass", f: 300, q: 1.5, a: 0.12, hold: 0.2, d: 0.2, vel: 0.7 });
    f.frequency.setValueAtTime(300 * P, t);
    f.frequency.exponentialRampToValueAtTime(3200 * P, t + 0.25);
    f.frequency.exponentialRampToValueAtTime(500 * P, t + 1);
    play(e, o, t + 0.05, "crackle", 0.6, { len: 0.9, offset: Math.random() * 5 });
    tone(e, o, t, { f: 90 * P, f1: 45 * P, glide: 0.3, a: 0.005, d: 0.12, vel: 0.5 });
    return 1.2;
  }],
  sort_glace: [0.5, (e, o, t, P) => {
    hiss(e, o, t, { type: "highpass", f: 4000, a: 0.001, d: 0.012, vel: 0.3 });
    const set = [88, 91, 95, 98, 100, 103];
    for (let k = 0; k < 7; k++) bell(e, o, t + k * 0.045 + Math.random() * 0.02, set[(k * 5) % set.length] + st(P) - 7, 0.25, { kind: "glass", pan: Math.random() * 1.4 - 0.7, len: 1.4 });
    hiss(e, o, t, { type: "highpass", f: 6500, a: 0.05, d: 0.25, vel: 0.1 });
    return 1.6;
  }],
  sort_eclair: [0.35, (e, o, t, P) => {
    // An arc: band-passed noise chopped at 47 Hz (mains-like buzz), then the thunder.
    const bp = e.filter("bandpass", 2500 * P, 3);
    const chop = e.gain(0.55);
    const lfo = e.osc("square", 47, t, t + 0.4);
    lfo.connect(e.gain(0.45)).connect(chop.gain);
    const g = env(e, t, 0.002, 0.12, 0.05, 0.5);
    e.noise(t, t + 0.4).connect(bp).connect(chop).connect(g).connect(o);
    e.track(g, t + 0.4);
    tone(e, o, t, { type: "sawtooth", f: 90 * P, f1: 60 * P, a: 0.002, hold: 0.1, d: 0.05, vel: 0.22 });
    hiss(e, o, t + 0.12, { type: "lowpass", f: 600, f1: 120, glide: 1, a: 0.02, d: 0.35, vel: 0.7 });
    tone(e, o, t + 0.1, { f: 55, f1: 35, glide: 0.6, a: 0.01, d: 0.3, vel: 0.45 });
    return 1.8;
  }],
  sort_soin: [0.45, (e, o, t, P) => {
    [84, 88, 91, 96, 100].forEach((m, k) => bell(e, o, t + k * 0.07, m + st(P), 0.3, { kind: "glass", pan: (k - 2) * 0.2, len: 1.5 }));
    pad(e, o, t, [60, 64, 67, 72].map((m) => m + st(P)), 0.5, 0.4, { wave: "triangle", cut: 2400, a: 0.3, r: 0.6, det: 5 });
    return 1.6;
  }],
  sort_bouclier: [0.35, (e, o, t, P) => {
    play(e, o, t, "anvil", 0.5, { rate: 0.62 * P, len: 1.6 });
    hiss(e, o, t, { f: 1500, q: 0.8, a: 0.001, d: 0.03, vel: 0.5 });
    tone(e, o, t, { f: 1320 * P, a: 0.01, d: 0.5, vel: 0.08 });
    return 1.8;
  }],
  sort_poison: [0.3, (e, o, t, P) => {
    for (let k = 0; k < 9; k++) drip(e, o, t + k * 0.06 + Math.random() * 0.03, 50 + Math.random() * 16 + st(P), 0.3, { pan: Math.random() * 0.8 - 0.4 });
    tone(e, o, t, { f: 140 * P, f1: 60 * P, glide: 0.4, a: 0.02, d: 0.15, vel: 0.3 });
    hiss(e, o, t, { type: "lowpass", f: 400, q: 4, a: 0.1, d: 0.2, vel: 0.15 });
    return 1.0;
  }, 1.3],
  sort_lumiere: [0.6, (e, o, t, P) => {
    choir(e, o, t, [72, 76, 79, 84].map((m) => m + st(P)), 0.5, 0.6, { vowel: "ah", a: 0.25, r: 0.6 });
    [91, 96, 100, 103].forEach((m, k) => bell(e, o, t + 0.2 + k * 0.08, m + st(P), 0.12, { kind: "glass", pan: k * 0.3 - 0.45 }));
    hiss(e, o, t, { type: "highpass", f: 7000, a: 0.3, d: 0.2, vel: 0.05 });
    return 1.6;
  }, 1.6],
  sort_ombre: [0.4, (e, o, t, P) => {
    const rev = e.buffer("cymbalRev");
    play(e, o, t, "cymbalRev", 0.35, { rate: 0.55 * P, offset: rev.duration - 0.8 * 0.55 * P });
    pad(e, o, t, [40, 41, 47].map((m) => m + st(P)), 0.7, 0.7, { cut: 600, a: 0.7, r: 0.15, det: 14, q: 3 });
    tone(e, o, t + 0.75, { f: 60 * P, f1: 30 * P, glide: 0.3, a: 0.005, d: 0.25, vel: 0.5 });
    return 1.4;
  }],
  sort_vent: [0.3, (e, o, t, P) => {
    const pn = e.ctx.createStereoPanner ? e.ctx.createStereoPanner() : e.gain(1);
    if (pn.pan) {
      pn.pan.setValueAtTime(-0.7, t);
      pn.pan.linearRampToValueAtTime(0.7, t + 0.9);
    }
    pn.connect(o);
    const f = hiss(e, pn, t, { f: 350, q: 1.8, a: 0.35, hold: 0.1, d: 0.15, vel: 0.9 });
    f.frequency.setValueAtTime(350 * P, t);
    f.frequency.exponentialRampToValueAtTime(1800 * P, t + 0.4);
    f.frequency.exponentialRampToValueAtTime(500 * P, t + 0.9);
    e.track(pn, t + 1.3);
    return 1.2;
  }, 1.5],
  sort_charme: [0.4, (e, o, t, P) => {
    const penta = [0, 2, 4, 7, 9];
    for (let k = 0; k < 12; k++) pluck(e, o, t + k * 0.035, 67 + penta[k % 5] + 12 * Math.floor(k / 5) + st(P), 0.3, { bank: "harp", pan: -0.5 + k / 12 });
    [96, 100, 103].forEach((m, k) => bell(e, o, t + 0.45 + k * 0.06, m + st(P), 0.12, { kind: "glass" }));
    return 1.8;
  }, 1.6],
  critique: [0.2, (e, o, t, P) => {
    play(e, o, t, "kick", 0.9, { rate: P });
    play(e, o, t, "taiko", 0.6, { rate: 1.4 * P });
    hiss(e, o, t, { f: 1800, q: 0.7, a: 0.001, d: 0.03, vel: 0.6 });
    hiss(e, o, t, { type: "highpass", f: 3500, a: 0.001, d: 0.015, vel: 0.4 });
    tone(e, o, t, { type: "square", f: 220 * P, f1: 110 * P, glide: 0.08, a: 0.001, d: 0.04, vel: 0.15 });
    return 0.7;
  }, 0.85],
  coup: [0.12, (e, o, t, P) => {
    play(e, o, t, "frame", 0.8, { rate: 0.8 * P });
    hiss(e, o, t, { type: "lowpass", f: 900, a: 0.001, d: 0.03, vel: 0.5 });
    tone(e, o, t, { f: 110 * P, f1: 55 * P, glide: 0.12, a: 0.002, d: 0.06, vel: 0.5 });
    return 0.5;
  }],
  touche: [0.15, (e, o, t, P) => {
    play(e, o, t, "taiko", 1, { rate: 0.75 * P });
    hiss(e, o, t, { f: 900, q: 1, a: 0.001, d: 0.06, vel: 0.7 });
    tone(e, o, t, { f: 70 * P, f1: 35 * P, glide: 0.4, a: 0.003, d: 0.15, vel: 0.7 });
    play(e, o, t, "slap", 0.4, { rate: 0.7 * P });
    return 1.2;
  }],
  esquive: [0.1, (e, o, t, P) => {
    hiss(e, o, t, { f: 900 * P, f1: 3600 * P, glide: 0.14, q: 1.4, a: 0.03, hold: 0.03, d: 0.05, vel: 0.9 });
    return 0.35;
  }],
  telegraphe: [0.3, (e, o, t, P) => {
    const end = t + 0.75;
    const f = e.filter("lowpass", 300, 4);
    f.frequency.setValueAtTime(300, t);
    f.frequency.exponentialRampToValueAtTime(2200, t + 0.55);
    const g = env(e, t, 0.08, 0.45, 0.04, 0.4);
    const trem = e.osc("sine", 14, t, end);
    const tg = e.gain(0.12);
    trem.connect(tg).connect(g.gain);
    for (const fr of [98, 103.8]) {
      const osc = e.osc("sawtooth", fr * P, t, end);
      osc.frequency.setValueAtTime(fr * P, t);
      osc.frequency.exponentialRampToValueAtTime(fr * P * 1.5, t + 0.55);
      osc.connect(f);
    }
    f.connect(g).connect(o);
    e.track(g, end);
    tone(e, o, t + 0.55, { f: 1760 * P, a: 0.001, d: 0.08, vel: 0.12 });
    return 0.95;
  }, 0.6],
  bloque: [0.3, (e, o, t, P) => {
    play(e, o, t, "anvil", 0.7, { rate: 1.1 * P });
    hiss(e, o, t, { type: "highpass", f: 2000, a: 0.001, d: 0.02, vel: 0.5 });
    play(e, o, t, "frame", 0.4, { rate: 1.2 * P });
    return 1.5;
  }],
  mort_monstre: [0.35, (e, o, t, P) => {
    hiss(e, o, t, { f: 2500, f1: 300, glide: 0.5, q: 1, a: 0.01, d: 0.18, vel: 0.45 });
    const end = t + 1.2;
    const osc = e.osc("sawtooth", 95 * P, t, end);
    osc.frequency.setValueAtTime(95 * P, t);
    osc.frequency.exponentialRampToValueAtTime(55 * P, t + 0.9);
    const vib = e.osc("sine", 6, t, end);
    const vg = e.gain(30);
    vib.connect(vg).connect(osc.detune);
    const g = env(e, t, 0.1, 0.4, 0.2, 0.9);
    for (const [fr, q] of [[500, 6], [860, 8]]) osc.connect(e.filter("bandpass", fr, q)).connect(g);
    g.connect(o);
    e.track(g, end);
    [96, 99, 103].forEach((m, k) => bell(e, o, t + 0.15 + k * 0.07, m, 0.08, { kind: "glass", pan: k * 0.4 - 0.4 }));
    return 1.5;
  }],
  rugissement: [0.35, (e, o, t, P) => {
    const end = t + 2.1;
    const osc = e.osc("sawtooth", 72 * P, t, end);
    osc.frequency.setValueAtTime(72 * P, t);
    osc.frequency.exponentialRampToValueAtTime(58 * P, t + 1.2);
    const g = env(e, t, 0.15, 0.6, 0.25, 1.1);
    const am = e.osc("square", 28, t, end);
    const amg = e.gain(0.35);
    am.connect(amg).connect(g.gain);
    for (const [fr, q, v] of [[520, 4, 1], [1150, 5, 0.6], [2400, 6, 0.3]]) osc.connect(e.filter("bandpass", fr * P, q)).connect(e.gain(v)).connect(g);
    g.connect(o);
    e.track(g, end);
    hiss(e, o, t, { f: 900 * P, q: 1, a: 0.15, hold: 0.6, d: 0.25, vel: 0.3 });
    tone(e, o, t, { f: 55 * P, a: 0.1, d: 0.4, vel: 0.3 });
    return 1.8;
  }],
  or: [0.25, (e, o, t, P) => {
    for (let k = 0; k < 5; k++) {
      const at = t + k * 0.055 + Math.random() * 0.02;
      play(e, o, at, "glass", 0.2, { rate: (1.6 + Math.random() * 0.8) * P, pan: Math.random() * 0.6 - 0.3 });
      hiss(e, o, at, { type: "highpass", f: 5000, a: 0.001, d: 0.01, vel: 0.15 });
    }
    return 1.2;
  }],
  relique: [0.5, (e, o, t, P) => {
    [0, 4, 7, 11, 14, 19].forEach((m, k) => pluck(e, o, t + k * 0.06, 67 + m + st(P), 0.32, { bank: "harp", pan: (k - 2.5) * 0.18 }));
    choir(e, o, t + 0.2, [72, 76, 79, 83].map((m) => m + st(P)), 0.6, 0.35, { vowel: "ah", a: 0.3, r: 0.8 });
    bell(e, o, t + 0.36, 84 + st(P), 0.25, { len: 1.4 });
    hiss(e, o, t, { type: "highpass", f: 6000, a: 0.4, d: 0.3, vel: 0.06 });
    return 2.0;
  }, 1.4],
  niveau: [0.35, (e, o, t, P) => {
    [60, 64, 67, 72, 76, 79].forEach((m, k) => brass(e, o, t + k * 0.07, [m + st(P)], 0.06, 0.45, { bright: 1.1 }));
    brass(e, o, t + 0.42, [72, 76, 79, 84].map((m) => m + st(P)), 0.35, 0.6, { bright: 1.2, r: 0.3 });
    bell(e, o, t + 0.42, 96 + st(P), 0.2, { kind: "glass" });
    return 1.3;
  }],
  porte: [0.35, (e, o, t, P) => {
    creak(e, o, t, 0.9, 38 * P, 0.6);
    play(e, o, t + 0.95, "taiko", 0.9, { rate: 0.55 * P, len: 1.1 });
    hiss(e, o, t + 0.95, { type: "lowpass", f: 300, a: 0.002, d: 0.12, vel: 0.5 });
    return 2.0;
  }],
  coffre: [0.35, (e, o, t, P) => {
    tone(e, o, t, { type: "square", f: 2400 * P, a: 0.001, d: 0.006, vel: 0.15 });
    creak(e, o, t + 0.03, 0.35, 55 * P, 0.5);
    play(e, o, t + 0.4, "frame", 0.5, { rate: 0.7 * P });
    [91, 95, 98].forEach((m, k) => bell(e, o, t + 0.45 + k * 0.07, m + st(P), 0.12, { kind: "glass", pan: k * 0.3 - 0.3 }));
    return 1.5;
  }],
  pas: [0.2, (e, o, t, P) => {
    for (let k = 0; k < 3; k++) {
      const at = t + k * 0.42 + Math.random() * 0.02;
      play(e, o, at, "slap", 0.45, { rate: 0.45 * P, pan: k % 2 ? 0.12 : -0.12 });
      hiss(e, o, at, { f: 1200, q: 1.2, a: 0.002, d: 0.025, vel: 0.25 });
      hiss(e, o, at + 0.02, { type: "highpass", f: 3000, a: 0.01, d: 0.03, vel: 0.06 });
    }
    return 1.3;
  }],
  escalier: [0.35, (e, o, t, P) => {
    for (let k = 0; k < 6; k++) {
      const at = t + k * 0.3;
      play(e, o, at, "slap", 0.45 - k * 0.05, { rate: (0.5 - k * 0.03) * P });
      hiss(e, o, at, { type: "lowpass", f: 1400 - k * 180, q: 1, a: 0.002, d: 0.03, vel: 0.25 - k * 0.03 });
    }
    hiss(e, o, t, { type: "lowpass", f: 90, q: 1, a: 1, hold: 0.2, d: 0.3, vel: 0.8 });
    tone(e, o, t, { f: 40, a: 0.9, hold: 0.2, d: 0.3, vel: 0.3 });
    return 2.9;
  }],
  succes: [0.3, (e, o, t, P) => {
    [76, 83].forEach((m, k) => {
      pluck(e, o, t + k * 0.12, m + st(P), 0.45, { bank: "harp" });
      bell(e, o, t + k * 0.12, m + 12 + st(P), 0.15, { kind: "glass", len: 1.2 });
    });
    return 1.0;
  }],
  echec: [0.15, (e, o, t, P) => {
    for (const [at, f0, hold] of [[0, 110, 0.14], [0.22, 98, 0.25]]) {
      const f = e.filter("lowpass", 700, 1);
      const g = env(e, t + at, 0.005, hold, 0.04, 0.22);
      for (const fr of [f0, f0 * 1.06]) e.osc("square", fr * P, t + at, t + at + hold + 0.3).connect(f);
      f.connect(g).connect(o);
      e.track(g, t + at + hold + 0.3);
    }
    return 0.7;
  }],
  victoire: [0.35, (e, o, t, P) => fanfare(e, o, t, { root: 48 + Math.round(st(P)), scale: MODES.ionian }, false), 0.8],
  defaite: [0.4, (e, o, t, P) => {
    play(e, o, t, "taiko", 1, { rate: 0.5 * P });
    play(e, o, t, "anvil", 0.35, { rate: 0.28 * P, len: 2.4 });
    tone(e, o, t, { f: 41 * P, a: 0.01, d: 0.6, vel: 0.6 });
    brass(e, o, t, [45, 48, 52].map((m) => m + st(P)), 0.6, 0.5, { bright: 0.5, r: 0.6 });
    return 2.6;
  }, 0.8],
  page: [0.15, (e, o, t, P) => {
    hiss(e, o, t, { f: 2500 * P, f1: 4500 * P, q: 0.9, a: 0.02, hold: 0.04, d: 0.03, vel: 0.3 });
    hiss(e, o, t + 0.09, { f: 1800 * P, f1: 3200 * P, q: 0.9, a: 0.01, hold: 0.06, d: 0.05, vel: 0.35 });
    return 0.45;
  }],
  soupir: [0.8, (e, o, t, P) => {
    const g = env(e, t, 0.5, 0.2, 0.35, 0.9);
    const src = e.noise(t, t + 2.2);
    for (const [fr, q] of [[700, 5], [1150, 6]]) {
      const f = e.filter("bandpass", fr * P, q);
      f.frequency.setValueAtTime(fr * P, t);
      f.frequency.linearRampToValueAtTime(fr * P * 0.85, t + 1.4);
      src.connect(f).connect(g);
    }
    g.connect(o);
    e.track(g, t + 2.2);
    return 2.0;
  }],
  goutte: [0.7, (e, o, t, P) => {
    const m = 84 + st(P) + Math.random() * 3;
    drip(e, o, t, m, 0.45);
    drip(e, o, t + 0.09, m + 7, 0.12);
    return 0.4;
  }],
};

function playSfx(e, name, t, { pan = 0, pitch = 1, gain = 1 } = {}) {
  const def = SFX[name];
  if (!def) return 0;
  const now = e.ctx.currentTime;
  if (e.sfxLive.length >= MAX_SFX) {
    // Steal the oldest effect with a quick fade rather than dropping the new one.
    const old = e.sfxLive.shift();
    old.node.gain.setTargetAtTime(0, now, 0.02);
    e.track(old.node, now + 0.15);
  }
  const v = e.gain(clamp(gain, 0, 2) * (def[2] ?? 1));
  v.connect(e.pan(pan, e.sfxIn));
  const send = e.gain(def[0]);
  v.connect(send).connect(e.sfxRev);
  const dur = def[1](e, v, t, clamp(pitch, 0.25, 4)) || 1;
  e.track(v, t + dur + 0.5, e.sfxLive);
  return dur;
}

// ---------- runtime: scheduler, unlock, visibility ----------

const AC = typeof window !== "undefined" ? window.AudioContext || window.webkitAudioContext : undefined;
const TICK_MS = 25;
const FADE = 1.5;
const HEART_BPM = 76;

const S = {
  ctx: null,
  e: null,
  unlocked: false,
  held: false, // suspended by the game (audio.suspend)
  hidden: false,
  vol: { music: 1, sfx: 1 },
  want: null, // last requested music, kept so a call made before unlock() still plays
  cur: null,
  old: [],
  ctl: { intensity: 0, danger: false },
  heartNext: 0,
  ahead: 0.2,
  lastTick: 0,
  lastSfx: new Map(),
  timer: 0,
};

const sceneId = (w) => (w ? `${w.scene}|${w.biome}|${w.seed}` : null);

function tick() {
  const e = S.e;
  if (!e || e.ctx.state !== "running") return;
  const now = e.ctx.currentTime;
  // If the main thread stalls, look further ahead next time (up to 0.5 s), then relax again.
  const gap = now - S.lastTick;
  S.lastTick = now;
  S.ahead = gap > 0.12 && gap < 2 ? Math.min(0.5, gap + 0.1) : Math.max(0.2, S.ahead * 0.98);
  const until = now + S.ahead;
  S.cur?.schedule(now, until);
  S.old = S.old.filter((p) => {
    p.schedule(now, until);
    if (now < p.endAt + 0.5) return true;
    p.dispose();
    return false;
  });
  if (S.ctl.danger) {
    if (S.heartNext < now) S.heartNext = now + 0.05;
    while (S.heartNext < until) {
      play(e, e.sfxIn, S.heartNext, "heart", 0.75);
      S.heartNext += 60 / HEART_BPM;
    }
  }
  e.gc(now);
}

function applyMusic(fade = FADE) {
  const e = S.e;
  const now = e.ctx.currentTime;
  const id = sceneId(S.want);
  if ((S.cur?.id ?? null) === id) return;
  // Stingers (victory, defeat) cut in fast; everything else crossfades.
  const sting = S.want && (S.want.scene === "victoire" || S.want.scene === "defaite");
  if (S.cur) {
    S.cur.fadeOut(now, sting ? 0.5 : fade);
    S.old.push(S.cur);
    S.cur = null;
  }
  if (S.want) {
    const p = new Player(e, S.want.scene, S.want.biome, S.want.seed, S.ctl);
    p.id = id;
    p.start(now + 0.05, sting ? 0.02 : fade);
    S.cur = p;
  }
}

function applyVolumes(tau) {
  const e = S.e;
  const t = e.ctx.currentTime;
  // Squared: sliders feel even across their range.
  const m = S.vol.music ** 2;
  const s = S.vol.sfx ** 2;
  for (const [n, v] of [[e.musicVol, m], [e.musicRevVol, m], [e.sfxVol, s], [e.sfxRevVol, s]]) n.gain.setTargetAtTime(v, t, tau);
}

function applyDanger() {
  const e = S.e;
  e.dangerLP.frequency.setTargetAtTime(S.ctl.danger ? 1100 : 20000, e.ctx.currentTime, 0.25);
}

// Render the samples ahead of first use, in small idle slices, so no note stalls the scheduler.
function warmUp(e) {
  const jobs = Object.keys(SAMPLES).map((n) => () => e.buffer(n));
  for (const bank of Object.keys(STRINGS)) for (const b of STRING_BASES) jobs.push(() => e.string(bank, b));
  const next = () => {
    const job = jobs.shift();
    if (!job) return;
    try {
      job();
    } catch {}
    setTimeout(next, 40);
  };
  setTimeout(next, 300);
}

function resumeIfNeeded() {
  if (S.ctx && S.unlocked && !S.held && !S.hidden && S.ctx.state !== "running") S.ctx.resume().catch(() => {});
}

if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    S.hidden = document.visibilityState === "hidden";
    if (!S.ctx) return;
    if (S.hidden) S.ctx.suspend().catch(() => {});
    else resumeIfNeeded();
  });
}

const safe = (fn) => (...args) => {
  try {
    return fn(...args);
  } catch {
    return undefined;
  }
};

function unlock() {
  if (!AC) return Promise.resolve();
  try {
    // iOS 17+: play through the silent switch, like a game should.
    if (navigator.audioSession) navigator.audioSession.type = "playback";
  } catch {}
  if (!S.ctx) {
    S.ctx = new AC();
    S.e = createEngine(S.ctx);
    applyVolumes(0.01);
    applyDanger();
    S.timer = setInterval(safe(tick), TICK_MS);
    warmUp(S.e);
    // iOS can leave the context "interrupted" (call, Siri, another app); any later tap resumes it.
    for (const ev of ["touchend", "pointerup", "keydown"]) document.addEventListener(ev, safe(resumeIfNeeded), { passive: true, capture: true });
  }
  // Older WebKit only unlocks once a source has been started inside the gesture.
  const s = S.ctx.createBufferSource();
  s.buffer = S.ctx.createBuffer(1, 1, S.ctx.sampleRate);
  s.connect(S.ctx.destination);
  s.start(0);
  S.unlocked = true;
  S.held = false;
  applyMusic();
  if (S.ctx.state === "running") return Promise.resolve();
  const resumed = S.ctx.resume().catch(() => {});
  return Promise.race([resumed, new Promise((r) => setTimeout(r, 1000))]).then(() => undefined);
}

// ---------- public API ----------

export const audio = {
  unlock: () => {
    try {
      return unlock();
    } catch {
      return Promise.resolve();
    }
  },

  setVolumes: safe(({ music, sfx } = {}) => {
    if (music != null && Number.isFinite(+music)) S.vol.music = clamp(+music, 0, 1);
    if (sfx != null && Number.isFinite(+sfx)) S.vol.sfx = clamp(+sfx, 0, 1);
    if (S.e) applyVolumes(0.08);
  }),

  music: safe((scene, { biome = 0, seed = 1 } = {}) => {
    if (scene != null && !Object.hasOwn(RECIPES, scene)) return;
    S.want = scene == null ? null : { scene, biome: Math.max(0, Math.floor(+biome) || 0), seed: String(seed) };
    if (S.e && S.unlocked) applyMusic();
  }),

  intensity: safe((x) => {
    S.ctl.intensity = clamp(+x || 0, 0, 1);
  }),

  danger: safe((on) => {
    S.ctl.danger = !!on;
    if (S.e) applyDanger();
  }),

  sfx: safe((name, opts = {}) => {
    const e = S.e;
    if (!e || !S.unlocked || !Object.hasOwn(SFX, name) || e.ctx.state !== "running") return;
    const now = e.ctx.currentTime;
    // The same effect twice within 30 ms is one effect (spell code firing every frame).
    if (now - (S.lastSfx.get(name) ?? -1) < 0.03) return;
    S.lastSfx.set(name, now);
    const { pan = 0, pitch = 1, gain = 1 } = opts || {};
    playSfx(e, name, now + 0.005, { pan: +pan || 0, pitch: +pitch || 1, gain: Number.isFinite(+gain) ? +gain : 1 });
  }),

  stop: safe(() => {
    S.want = null;
    S.ctl.danger = false;
    if (!S.e) return;
    const now = S.e.ctx.currentTime;
    applyMusic(1);
    applyDanger();
    for (const v of S.e.sfxLive) {
      v.node.gain.setTargetAtTime(0, now, 0.1);
      v.end = Math.min(v.end, now + 0.8);
    }
  }),

  suspend: safe(() => {
    S.held = true;
    S.ctx?.suspend().catch(() => {});
  }),

  resume: safe(() => {
    S.held = false;
    resumeIfNeeded();
  }),
};

export const SCENES = Object.keys(RECIPES);
export const SFX_NAMES = Object.keys(SFX);

// Test hook: the same graph rendered offline. sfx entries are names or { name, at, pan, pitch, gain };
// without `at` they play one after another. solo keeps only the listed layer indices. progressive
// schedules 0.2 s ahead every 0.1 s like the live scheduler (so render time ~ real-time CPU cost).
// The returned AudioBuffer carries .info = { mode, root, bpm, plan, layers } for analysis.
export async function renderForTest(scene, { biome = 0, seed = 1, seconds = 12, sfx = [], intensity = 0, danger = false, sampleRate = 44100, solo, progressive } = {}) {
  const OAC = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
  const ctx = new OAC(2, Math.ceil(seconds * sampleRate), sampleRate);
  const e = createEngine(ctx);
  if (danger) e.dangerLP.frequency.value = 1100;
  let info = null;
  if (scene) {
    const p = new Player(e, scene, biome, String(seed), { intensity, danger });
    const count = p.layers.length;
    if (solo) p.layers = p.layers.filter((l, k) => solo.includes(k));
    p.start(0.02, 0.05);
    if (!progressive) p.schedule(0, seconds);
    else {
      for (let t = 0.1; t < seconds; t += 0.1) {
        ctx.suspend(t).then(() => {
          p.schedule(ctx.currentTime, ctx.currentTime + 0.2);
          e.gc(ctx.currentTime);
          ctx.resume();
        });
      }
      p.schedule(0, 0.2);
    }
    info = { mode: p.mode, root: p.key.root, bpm: p.bpm, plan: p.plan, layers: count };
  }
  let t = 0.05;
  for (const item of sfx) {
    const { name, at, ...opts } = typeof item === "string" ? { name: item } : item;
    const start = at ?? t;
    t = start + playSfx(e, name, start, opts) + 0.3;
  }
  if (danger) for (let h = 0.1; h < seconds; h += 60 / HEART_BPM) play(e, e.sfxIn, h, "heart", 0.75);
  const buf = await new Promise((resolve, reject) => {
    ctx.oncomplete = (ev) => resolve(ev.renderedBuffer);
    const r = ctx.startRendering();
    if (r && r.then) r.then(resolve, reject);
  });
  buf.info = info;
  return buf;
}
