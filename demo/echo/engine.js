// Loads Écho's engine (Rust compiled to WebAssembly) and reads its arrays
// straight out of its memory.

export const EV = {
  STEP: 1, THROW: 2, IMPACT: 3, CLAP: 4, PEBBLE: 5, SEAL: 6, PAGE: 7, EXIT_OPEN: 8, EXIT_LOCKED: 9, LEVEL_DONE: 10,
  CLICK: 11, GROWL: 12, SCREAM: 13, CSTEP: 14, GRAB: 15, SURVIVE: 16, DRIP: 17, DEBRIS: 18, CHIME: 19, HUNT: 20, HEARD: 21, GLINT: 22, SENSE: 23,
};

export const HUD = {
  x: 0, eye: 1, z: 2, yaw: 3, pitch: 4, stones: 5, maxStones: 6, seals: 7, sealsNeed: 8, clapCd: 9, state: 10, time: 11,
  danger: 12, noise: 13, exitOpen: 14, depth: 15, creatures: 16, points: 17, exitX: 18, exitZ: 19, running: 20, speed: 21,
  roomSize: 22, roomDamp: 23, heartbeat: 24, breath: 25, endT: 26, nearest: 27, chimeT: 28, theme: 29, floor: 30,
  hunting: 31, chances: 32, size: 33, page: 34,
};

export const PERK = {
  stepVolume: 0, echoLife: 1, stones: 2, creatureEcho: 3, detect: 4, runVolume: 5, clapRange: 6, secondChance: 7,
  chime: 8, stoneEcho: 9, redLife: 10, runSpeed: 11, startStones: 12,
};

export const BTN = { THROW: 1, CLAP: 2, RUN: 4, SNEAK: 8 };

export async function loadEngine(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`moteur introuvable (${res.status})`);
  const { instance } = await WebAssembly.instantiate(await res.arrayBuffer(), {});
  return new Engine(instance.exports);
}

export class Engine {
  constructor(w) {
    this.w = w;
    this.buffer = null;
    this.refresh();
    this.capacity = w.points_cap();
  }

  refresh() {
    const b = this.w.memory.buffer;
    if (b !== this.buffer) {
      this.buffer = b;
      this.f32 = new Float32Array(b);
      this.u32 = new Uint32Array(b);
    }
  }

  floats(ptr, n) {
    this.refresh();
    return this.f32.subarray(ptr >> 2, (ptr >> 2) + n);
  }

  init(seed, depth, perks, attract = false) {
    const p = this.floats(this.w.perks_ptr(), 16);
    p.fill(0);
    p.set(perks.slice(0, 16));
    this.w.init(seed >>> 0, Math.floor(seed / 4294967296) >>> 0, depth, attract ? 1 : 0);
    this.history = [];
  }

  input(mx, mz, dyaw, dpitch, pressed, held) {
    this.w.input(mx, mz, dyaw, dpitch, pressed, held);
  }

  step(dt) {
    const n = this.w.step(dt);
    return this.floats(this.w.events_ptr(), n * 6);
  }

  hud() {
    return this.floats(this.w.hud_ptr(), 48);
  }

  creatures() {
    return this.floats(this.w.creatures_ptr(), this.w.creatures_count() * 6);
  }

  // The part of the ring that can still be alive: what was written in the last `window` seconds
  // (a point is born up to 2 s after its sound and lives at most about 13 s).
  live(time, window = 16) {
    const total = this.w.points_total();
    const h = this.history || (this.history = []);
    if (h.length && time < h[h.length - 1][0]) h.length = 0;
    h.push([time, total]);
    while (h.length > 2 && h[1][0] < time - window) h.shift();
    const count = Math.min(this.capacity, (total - h[0][1]) >>> 0);
    const head = this.w.points_head();
    return { start: (head - count + this.capacity) % this.capacity, count };
  }

  // The points written this frame: the whole ring and the spans that changed.
  points() {
    const n = this.w.spans_count();
    this.refresh();
    const sp = this.w.spans_ptr() >> 2;
    return { data: this.floats(this.w.points_ptr(), this.capacity * 6), spans: this.u32.subarray(sp, sp + n * 2) };
  }

  budget(n) {
    this.w.set_budget(n);
  }

  // How far a sound seems: through the air, or around the walls when they are in the way.
  hearDist(x, y, z) {
    return this.w.hear_dist(x, y, z);
  }
}
