// Loads Abysse's engine (Rust compiled to WebAssembly) and reads its arrays
// straight out of its memory: no copies, the views are rebuilt only when the
// memory grows.

export const EV = {
  SONAR: 1, SCAN_TICK: 2, SCAN: 3, PICKUP: 4, TREASURE: 5, IMPACT: 6, DAMAGE: 7, BREACH: 8, FLARE: 9, SPECIAL: 10,
  BITE: 11, STING: 12, ROAR: 13, SONG: 14, ZONE: 15, LOWPOWER: 16, EMPTY: 17, ASCENT: 18, SURFACED: 19, CARGO_FULL: 20,
  BUBBLES: 21, VENT: 22, MINED: 23, CREAK: 24, HUNT: 25,
};

// What the HUD array holds, index by index.
export const HUD = {
  depth: 0, maxDepth: 1, hull: 2, hullMax: 3, rating: 4, energy: 5, energyMax: 6, cargo: 7, cargoCap: 8, cargoValue: 9,
  flares: 10, specialCd: 11, sonarCd: 12, lampOn: 13, lampX: 14, lampY: 15, lampAngle: 16, lampHalf: 17, lampRange: 18,
  lampPower: 19, camX: 20, camY: 21, zone: 22, state: 23, time: 24, danger: 25, leviathan: 26, scanP: 27, scanX: 28,
  scanY: 29, scanSpecies: 30, stress: 31, speed: 32, motor: 33, siltX: 34, siltY: 35, x: 36, y: 37, facing: 38,
  shake: 39, flash: 40, sun: 41, drilling: 42, creatures: 43, fish: 44, particles: 45, scans: 46, boost: 47, silt: 48,
  endT: 49, special: 50, camDepth: 51, lowPower: 52, items: 53, radius: 54, pitch: 55,
};

// The stats the page writes before a dive, index by index.
export const STAT = {
  speed: 0, accel: 1, hull: 2, rating: 3, battery: 4, lampRange: 5, lampHalf: 6, lampPower: 7, cargo: 8, sonar: 9,
  flares: 10, special: 11, radius: 12, noise: 13, scan: 14, sprite: 15, lampX: 16, lampY: 17, propX: 18, propY: 19,
  w: 20, h: 21,
};

export const BTN = { SONAR: 1, FLARE: 2, SPECIAL: 4, SPECIAL_HELD: 8, LAMP: 16, ASCEND: 32 };

export async function loadEngine(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`moteur introuvable (${res.status})`);
  const bytes = await res.arrayBuffer();
  const { instance } = await WebAssembly.instantiate(bytes, {});
  return new Engine(instance.exports);
}

export class Engine {
  constructor(w) {
    this.w = w;
    this.buffer = null;
    this.refresh();
    this.names = new TextDecoder().decode(this.u8.subarray(w.names_ptr(), w.names_ptr() + w.names_len())).trim().split("\n");
    this.cave = { w: w.cave_w(), ring: w.cave_ring(), cell: w.cave_cell() };
    this.silt = { w: w.silt_w(), h: w.silt_h(), cell: w.silt_cell() };
  }

  refresh() {
    const b = this.w.memory.buffer;
    if (b !== this.buffer) {
      this.buffer = b;
      this.u8 = new Uint8Array(b);
      this.u32 = new Uint32Array(b);
      this.f32 = new Float32Array(b);
    }
  }

  floats(ptr, n) {
    this.refresh();
    return this.f32.subarray(ptr >> 2, (ptr >> 2) + n);
  }

  // A dive (or the surface scene behind the menus) with these sub stats.
  init(seed, stats, attract = false) {
    this.floats(this.w.stats_ptr(), 24).set(stats);
    this.w.init(seed >>> 0, Math.floor(seed / 4294967296) >>> 0, attract ? 1 : 0);
    // A new cave: the next frame sends all of it to the GPU.
    this.fullCave = true;
  }

  input(ax, ay, aimX, aimY, pressed, held) {
    this.w.input(ax, ay, aimX, aimY, pressed, held);
  }

  // Advances the world; returns its events as [kind, x, y, a, b] × n.
  step(dt) {
    const n = this.w.step(dt);
    return this.floats(this.w.events_ptr(), n * 5);
  }

  hud() {
    return this.floats(this.w.hud_ptr(), 64);
  }

  // What the sub brought back: [item, value, relic] × n.
  cargo() {
    return [...this.floats(this.w.cargo_ptr(), this.w.cargo_count() * 3)];
  }

  frame() {
    const w = this.w;
    w.prepare();
    const hud = this.hud();
    const litCount = w.lit_count();
    const addCount = w.add_count();
    const spans = w.spans_count();
    this.refresh();
    return {
      lit: this.floats(w.lit_ptr(), litCount * 16),
      litCount,
      add: this.floats(w.add_ptr(), addCount * 16),
      addCount,
      lights: this.floats(w.light_ptr(), w.light_count() * 8),
      waves: this.floats(w.wave_ptr(), w.wave_count() * 4),
      silt: this.u8.subarray(w.silt_ptr(), w.silt_ptr() + this.silt.w * this.silt.h),
      ring: this.u8.subarray(w.ring_ptr(), w.ring_ptr() + this.cave.w * this.cave.ring * 4),
      spans: this.takeFull() ? new Uint32Array([0, this.cave.ring]) : this.u32.subarray(w.spans_ptr() >> 2, (w.spans_ptr() >> 2) + spans * 2),
      hud,
      shake: hud[HUD.shake],
    };
  }

  takeFull() {
    const f = this.fullCave;
    this.fullCave = false;
    return f;
  }

  teleport(m) {
    this.w.teleport(m);
    this.fullCave = true;
  }
  emergency() { this.w.emergency(); }
  sdf(x, y) { return this.w.cave_sdf(x, y); }
}
