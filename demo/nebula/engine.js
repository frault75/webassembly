// Loads Nébula's engine (Rust compiled to WebAssembly) and reads its arrays
// straight out of its memory: no copies, the views are rebuilt only when the
// memory grows.

import { t } from "./i18n.js";

export const EV = {
  TIR: 1, IMPACT: 2, EXPLOSION: 3, TOUCHE: 4, BOUCLIER: 5, RAMASSE: 6, NIVEAU: 7, ALERTE: 8, BOSS: 9, PHASE: 10,
  BOSS_MORT: 11, VAGUE: 12, SECTEUR_FINI: 13, FIN: 14, BOMBE: 15, TROU_NOIR: 16, GRAZE: 17, COMBO: 18,
  OVERDRIVE: 19, OVERDRIVE_PRET: 20, MISSILE: 21, RAIL: 22, SECTEUR: 23, LASER: 24,
};

// What the HUD array holds, index by index.
export const HUD = {
  score: 0, hull: 1, maxHull: 2, shield: 3, maxShield: 4, xp: 5, xpNext: 6, level: 7, bombs: 8, maxBombs: 9,
  od: 10, odTime: 11, mult: 12, combo: 13, boss: 14, bossId: 15, sector: 16, progress: 17, credits: 18, time: 19,
  kills: 20, shake: 21, chroma: 22, flash: 23, x: 24, y: 25, state: 26, timeScale: 27, grazes: 28, loop: 29,
  bossPhase: 30, enemies: 31, bullets: 32, particles: 33, holeX: 34, holeY: 35, holeR: 36, odReady: 37, danger: 38,
  scroll: 39, invul: 40, slow: 41, deadT: 42, beam: 43,
};

export async function loadEngine(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${t("load.noengine")} (${res.status})`);
  const bytes = await res.arrayBuffer();
  const { instance } = await WebAssembly.instantiate(bytes, {});
  return new Engine(instance.exports);
}

export class Engine {
  constructor(w) {
    this.w = w;
    this.buffer = null;
    this.u8 = null;
    this.f32 = null;
    this.refresh();
    this.names = new TextDecoder().decode(this.u8.subarray(w.names_ptr(), w.names_ptr() + w.names_len())).trim().split("\n");
    this.gasW = w.fluid_w();
    this.gasH = w.fluid_h();
  }

  refresh() {
    const b = this.w.memory.buffer;
    if (b !== this.buffer) {
      this.buffer = b;
      this.u8 = new Uint8Array(b);
      this.f32 = new Float32Array(b);
    }
  }

  floats(ptr, n) {
    this.refresh();
    return this.f32.subarray(ptr >> 2, (ptr >> 2) + n);
  }

  init(seed, ship, sector = 0, attract = false) {
    this.w.init(seed >>> 0, Math.floor(seed / 4294967296) >>> 0, ship, sector, attract ? 1 : 0);
  }

  input(mode, x, y, buttons) {
    this.w.input(mode, x, y, buttons);
  }

  // Advances the world; returns its events as [kind, x, y, a, b] × n.
  step(dt) {
    const n = this.w.step(dt);
    return this.floats(this.w.events_ptr(), n * 5);
  }

  hud() {
    return this.floats(this.w.hud_ptr(), 48);
  }

  // Everything the renderer needs for this frame.
  frame() {
    const w = this.w;
    w.prepare();
    const hud = this.hud();
    const underCount = w.under_count();
    const litCount = w.lit_count();
    const addCount = w.add_count();
    this.refresh();
    return {
      under: this.floats(w.under_ptr(), underCount * 12),
      underCount,
      lit: this.floats(w.lit_ptr(), litCount * 12),
      litCount,
      add: this.floats(w.add_ptr(), addCount * 12),
      addCount,
      lights: this.floats(w.light_ptr(), w.light_count() * 8),
      waves: this.floats(w.wave_ptr(), w.wave_count() * 4),
      gas: this.u8.subarray(w.fluid_ptr(), w.fluid_ptr() + this.gasW * this.gasH * 4),
      gasW: this.gasW,
      gasH: this.gasH,
      hud,
      sector: hud[HUD.sector],
      loop: hud[HUD.loop],
      scroll: hud[HUD.scroll],
      time: hud[HUD.time],
      shake: hud[HUD.shake],
      chroma: hud[HUD.chroma],
      flash: hud[HUD.flash],
      danger: hud[HUD.danger],
      playerX: hud[HUD.x],
      hole: [hud[HUD.holeX], hud[HUD.holeY], hud[HUD.holeR]],
    };
  }

  timeScale(x) { this.w.set_time_scale(x); }
  upgrade(id) { this.w.apply_upgrade(id); }
  level(id) { return this.w.upgrade_level(id); }
  max(id) { return this.w.upgrade_max(id); }
  nextSector() { this.w.next_sector(); }
  hidePlayer(on) { this.w.hide_player(on ? 1 : 0); }
  safe(on) { this.w.set_safe(on ? 1 : 0); }
  skipToBoss() { this.w.skip_to_boss(); }
  bossLife(frac) { this.w.boss_life(frac); }
}
