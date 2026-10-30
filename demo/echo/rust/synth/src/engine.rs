//! The engine: the music voice pool and its composers, the effect voices, the binaural
//! emitters and the looping voices the game moves around, the room, the player's body, the
//! ambience beds, and the master chain. Everything is scheduled sample-accurately.
//!
//! Buses: music (composer voices through chorus, vowel formants, the music reverb, a delay and
//! the scene's low-pass; the ambience beds; the ambient events of a level), world (the emitters'
//! two ears, the room's reflections and tail, the head bus: the player's heartbeat, breath and
//! the effects felt inside the head), interface (dry, with a touch of the music reverb). Music
//! and ambience follow the music volume, the rest the effects volume; a look-ahead limiter and
//! a soft clipper keep the scares loud but never clipping.

use crate::amb::*;
use crate::bin::*;
use crate::body::*;
use crate::comp::*;
use crate::dsp::*;
use crate::m::*;
use crate::room::*;
use crate::sfx::*;
use crate::voice::*;

pub const NV: usize = 64;
pub const NC: usize = 3;
pub const NP: usize = 32;
pub const NS: usize = 112;
pub const NSP: usize = 96;
pub const NE: usize = 40;
pub const NL: usize = 16;

/// Routing of an effect layer.
pub const R_EMIT: u8 = 0;
pub const R_HEAD: u8 = 1;
pub const R_UI: u8 = 2;

/// Debug mute bits.
pub const M_MUSIC: u32 = 1;
pub const M_BEDS: u32 = 2;
pub const M_ROOM: u32 = 4;
pub const M_HEAD: u32 = 8;
pub const M_DRY: u32 = 16;
pub const M_UI: u32 = 32;

#[derive(Clone, Copy)]
pub struct Pend {
    pub used: bool,
    pub at: u64,
    pub owner: u8,
    pub track: u8,
    pub grp: u8,
    pub max: u8,
    pub patch: u8,
    pub note: f32,
    pub vel: f32,
    pub gate: i32,
    pub pan: f32,
    pub bright: f32,
}

pub struct Pool {
    pub v: [Voice; NV],
    pub sr: f32,
    pub stamp: u32,
    pub now: u64,
    pub pend: [Pend; NP],
    /// Gain lane given to the voices started now (set by the composer).
    pub g: u8,
}

impl Pool {
    fn alloc(&mut self, owner: u8, track: u8, max: u8) -> usize {
        let mut count = 0;
        let mut oldest = usize::MAX;
        let mut oldest_age = u32::MAX;
        let mut free = usize::MAX;
        for i in 0..NV {
            let v = &self.v[i];
            if !v.on {
                if free == usize::MAX {
                    free = i;
                }
                continue;
            }
            if v.owner == owner && v.track == track && v.kdec == 0.0 {
                count += 1;
                if v.age < oldest_age {
                    oldest_age = v.age;
                    oldest = i;
                }
            }
        }
        if count >= max as usize && oldest != usize::MAX {
            let sr = self.sr;
            self.v[oldest].kill_slow(0.05, sr);
        }
        if free != usize::MAX {
            return free;
        }
        // steal the quietest, preferably one already fading out; drones last
        let mut best = 0;
        let mut best_score = f32::MAX;
        for i in 0..NV {
            let v = &self.v[i];
            let lvl = if v.kind == K_SYNTH { v.env.lvl } else { 0.4 };
            let mut score = lvl;
            if !(v.env.stage == ENV_REL || v.kdec > 0.0) {
                score += 1.0;
            }
            if v.track == T_DRONE || v.track == T_DRONE2 || v.track == T_SUB {
                score += 2.0;
            }
            score -= self.stamp.wrapping_sub(v.age) as f32 * 1e-7;
            if score < best_score {
                best_score = score;
                best = i;
            }
        }
        best
    }

    #[allow(clippy::too_many_arguments)]
    pub fn synth(&mut self, owner: u8, track: u8, max: u8, patch: u8, note: f32, vel: f32, gate: i32, pan: f32, bright: f32, from: f32) -> usize {
        let i = self.alloc(owner, track, max);
        self.stamp = self.stamp.wrapping_add(1);
        let (sr, age, g) = (self.sr, self.stamp, self.g);
        let v = &mut self.v[i];
        v.reset_common(K_SYNTH, owner, track, age, age.wrapping_mul(0x9e37_79b1) ^ (note as u32));
        v.grp = g;
        start_synth(v, &PATCHES[patch as usize % PATCHES.len()], note, vel, gate, pan, bright, from, sr);
        i
    }

    #[allow(clippy::too_many_arguments)]
    pub fn drum(&mut self, owner: u8, track: u8, max: u8, kind: u8, vel: f32, pan: f32, p: &[f32; 6]) -> usize {
        let i = self.alloc(owner, track, max);
        self.stamp = self.stamp.wrapping_add(1);
        let (sr, age, g) = (self.sr, self.stamp, self.g);
        let v = &mut self.v[i];
        v.reset_common(kind, owner, track, age, age.wrapping_mul(0x85eb_ca6b));
        v.grp = g;
        start_drum(v, kind, vel, pan, p, sr);
        v.rev = match kind {
            K_KICK => 0.1,
            K_TOM => 0.35,
            K_METAL => 0.5,
            K_RISER => 0.45,
            K_IMPACT => 0.45,
            K_WIND => 0.5,
            K_HEART => 0.25,
            K_BUBBLES => 0.35,
            _ => 0.2,
        };
        v.dly = 0.0;
        i
    }

    #[allow(clippy::too_many_arguments)]
    pub fn later(&mut self, delay: u32, owner: u8, track: u8, max: u8, patch: u8, note: f32, vel: f32, gate: i32, pan: f32, bright: f32) {
        let grp = self.g;
        for p in self.pend.iter_mut() {
            if !p.used {
                *p = Pend { used: true, at: self.now + delay as u64, owner, track, grp, max, patch, note, vel, gate, pan, bright };
                return;
            }
        }
    }

    pub fn release(&mut self, owner: u8, track: u8) {
        for v in self.v.iter_mut() {
            if v.on && v.owner == owner && v.track == track {
                v.env.release();
                v.fenv.release();
                v.gate = i32::MAX;
            }
        }
    }

    pub fn release_except(&mut self, owner: u8, track: u8, keep: &[i32]) {
        for v in self.v.iter_mut() {
            if v.on && v.owner == owner && v.track == track && v.env.stage != ENV_REL && !keep.contains(&(v.note as i32)) {
                v.env.release();
                v.fenv.release();
            }
        }
    }

    pub fn has_note(&self, owner: u8, track: u8, note: f32) -> bool {
        self.v.iter().any(|v| v.on && v.owner == owner && v.track == track && v.env.stage != ENV_REL && v.kdec == 0.0 && v.note == note)
    }

    pub fn release_owner(&mut self, owner: u8, fast: bool) {
        let sr = self.sr;
        for v in self.v.iter_mut() {
            if v.on && v.owner == owner {
                if fast {
                    v.kill_fast(sr);
                } else {
                    v.env.release();
                    v.fenv.release();
                }
            }
        }
        for p in self.pend.iter_mut() {
            if p.owner == owner {
                p.used = false;
            }
        }
    }

    fn next_pending(&self) -> u64 {
        let mut t = u64::MAX;
        for p in self.pend.iter() {
            if p.used && p.at < t {
                t = p.at;
            }
        }
        t
    }
}

/// An effect layer waiting for its start time.
#[derive(Clone, Copy)]
pub struct SPend {
    pub used: bool,
    pub at: u64,
    pub id: u8,
    pub layer: u8,
    pub route: u8,
    pub em: u8,
    pub inst: u32,
    pub pitch: f32,
    pub gain: f32,
    pub pan: f32,
    pub cm: f32,
}

/// A looping voice the game places and moves (voice(id, name, ...)).
#[derive(Clone, Copy)]
pub struct Loop {
    pub on: bool,
    pub id: i32,
    pub def: u16,
    pub em: u8,
    pub pitch: f32,
    /// Samples from the start of the block to the next sub-event.
    pub timer: f32,
    pub phase: u8,
    pub rng: Rng,
    /// > 0: stopping, samples left.
    pub stop: f32,
    pub pink: [f32; 7],
    pub nrng: u32,
    pub age: u32,
}

pub struct Bufs {
    pub ml: [f32; BLK],
    pub mr: [f32; BLK],
    pub cl: [f32; BLK],
    pub cr: [f32; BLK],
    pub hl: [f32; BLK],
    pub hr: [f32; BLK],
    pub rvl: [f32; BLK],
    pub rvr: [f32; BLK],
    pub dl: [f32; BLK],
    /// Emitters (both ears).
    pub el: [f32; BLK],
    pub er: [f32; BLK],
    /// Room send.
    pub wl: [f32; BLK],
    pub wr: [f32; BLK],
    /// Head bus.
    pub kl: [f32; BLK],
    pub kr: [f32; BLK],
    /// Interface bus.
    pub ul: [f32; BLK],
    pub ur: [f32; BLK],
    pub tl: [f32; BLK],
    pub tr: [f32; BLK],
    pub xl: [f32; BLK],
    pub xr: [f32; BLK],
    pub cg: [[f32; BLK]; NC],
    pub outl: [f32; BLK],
    pub outr: [f32; BLK],
}

pub struct Engine {
    pub ready: bool,
    pub sr: f32,
    pub isr: f32,
    pub pool: Pool,
    pub comps: [Comp; NC],
    pub main: i32,
    pub age: u32,
    pub sv: [Voice; NS],
    pub sp: [SPend; NSP],
    pub em: [Emitter; NE],
    pub lp: [Loop; NL],
    pub b: Bufs,
    pub room: Room,
    pub rev_m: Reverb,
    pub dly: PingPong,
    pub cho: Chorus,
    pub form: Formant,
    pub mlp: [Svf; 2],
    pub mlp_log: f32,
    pub lim: Limiter,
    pub dc: [f32; 4],
    pub vm: f32,
    pub vs: f32,
    pub vm_t: f32,
    pub vs_t: f32,
    pub intensity: f32,
    pub heart: Heart,
    pub breath: Breath,
    pub amb: Amb,
    pub dk: f32,
    pub dk_t: f32,
    pub dk_rel: f32,
    pub now: u64,
    pub inst: u32,
    pub lage: u32,
    pub rng: Rng,
    pub rev_wet: f32,
    pub dly_wet: f32,
    pub rt: f32,
    pub peak: f32,
    pub mute: u32,
    pub choir: bool,
}

impl Engine {
    pub fn init(&mut self, sr: f32, seed: u32, arena: &mut Arena) {
        let sr = clamp(sr, 8000.0, 192_000.0);
        self.sr = sr;
        self.isr = 1.0 / sr;
        self.pool.sr = sr;
        self.pool.stamp = 0;
        self.pool.now = 0;
        self.pool.g = 0;
        for v in self.pool.v.iter_mut() {
            v.on = false;
        }
        for p in self.pool.pend.iter_mut() {
            p.used = false;
        }
        for v in self.sv.iter_mut() {
            v.on = false;
        }
        for p in self.sp.iter_mut() {
            p.used = false;
        }
        for e in self.em.iter_mut() {
            e.on = false;
        }
        for l in self.lp.iter_mut() {
            l.on = false;
        }
        for c in self.comps.iter_mut() {
            c.on = false;
        }
        self.main = -1;
        self.room.init(arena, sr);
        self.rev_m.init(arena, sr, 1.6, 30.0);
        self.dly.init(arena, sr, 2.0);
        self.dly.alp = 1.0 - exp(-2.0 * PI * 3000.0 / sr);
        self.cho.init(arena, sr);
        self.form.update(sr, 0);
        self.lim.init(sr);
        self.mlp_log = 14.3;
        self.vm = 1.0;
        self.vs = 1.0;
        self.vm_t = 1.0;
        self.vs_t = 1.0;
        self.dk_rel = decay_coef(1.6, sr);
        self.rng = Rng::new(seed);
        self.rev_wet = 1.0;
        self.dly_wet = 0.3;
        self.rt = 5.0;
        self.heart.init(sr, seed);
        self.breath.init(seed);
        self.amb.init(sr, seed);
        self.ready = true;
    }

    // ------------------------------------------------------------ commands

    pub fn set_music(&mut self, scene: i32, theme: i32, seed: u32) {
        let sr = self.sr;
        if !(0..=5).contains(&scene) {
            for c in self.comps.iter_mut() {
                if c.on && !c.dying {
                    c.dying = true;
                    c.gtarget = 0.0;
                    c.gstep = 1.0 / (2.5 * sr);
                }
            }
            self.main = -1;
            return;
        }
        let scene = scene as u8;
        let theme = theme.clamp(0, 4) as u8;
        let lvl = |s: u8| s == SC_NIVEAU || s == SC_POURSUITE;
        if self.main >= 0 {
            let c = &mut self.comps[self.main as usize];
            if c.on && !c.dying && c.seed == seed {
                if lvl(c.scene) && lvl(scene) {
                    // the same level: a new theme morphs in place, the chase only holds the tension
                    c.set_theme(theme);
                    c.scene = scene;
                    c.tens_floor = if scene == SC_POURSUITE { 1.0 } else { 0.0 };
                    return;
                }
                if c.scene == scene {
                    return;
                }
            }
        }
        let fade = match scene {
            SC_MORT => 0.3,
            SC_CARNET => 1.5,
            SC_SORTIE => 2.5,
            _ => 3.0,
        };
        for c in self.comps.iter_mut() {
            if c.on && !c.dying {
                c.dying = true;
                c.gtarget = 0.0;
                c.gstep = 1.0 / (fade * sr);
            }
        }
        let mut slot = usize::MAX;
        for i in 0..NC {
            if !self.comps[i].on {
                slot = i;
                break;
            }
        }
        if slot == usize::MAX {
            let mut oldest = u32::MAX;
            for i in 0..NC {
                if self.comps[i].age < oldest {
                    oldest = self.comps[i].age;
                    slot = i;
                }
            }
            self.pool.release_owner(slot as u8, true);
        }
        self.age = self.age.wrapping_add(1);
        let c = &mut self.comps[slot];
        c.start(scene, theme, seed, sr, self.age);
        c.levels(self.intensity);
        c.gtarget = 1.0;
        c.gstep = 1.0 / (if scene == SC_SORTIE { 3.0 } else { fade } * sr);
        if scene == SC_MORT {
            c.gain = 1.0;
        }
        self.main = slot as i32;
    }

    pub fn stop(&mut self) {
        let sr = self.sr;
        for c in self.comps.iter_mut() {
            if c.on && !c.dying {
                c.dying = true;
                c.gtarget = 0.0;
                c.gstep = 1.0 / (0.5 * sr);
            }
        }
        self.main = -1;
        for v in self.sv.iter_mut() {
            if v.on {
                v.kill_slow(0.08, sr);
            }
        }
        for p in self.sp.iter_mut() {
            p.used = false;
        }
        for i in 0..NL {
            if self.lp[i].on {
                self.end_loop(i);
            }
        }
        self.intensity = 0.0;
        self.heart.x_t = 0.0;
        self.breath.x_t = 0.0;
    }

    // ------------------------------------------------------------ emitters

    fn alloc_em(&mut self, p: Pos, owner: u8, tau: f32, amb: bool) -> u8 {
        let mut slot = usize::MAX;
        for i in 0..NE {
            if !self.em[i].on {
                slot = i;
                break;
            }
        }
        if slot == usize::MAX {
            // steal the quietest one-shot emitter
            let mut best = f32::MAX;
            for i in 0..NE {
                let e = &self.em[i];
                if e.owner == 0 && e.peak < best {
                    best = e.peak;
                    slot = i;
                }
            }
            if slot == usize::MAX {
                return 255;
            }
            self.release_em(slot as u8, 0.003);
        }
        let e = &mut self.em[slot];
        e.start(p, owner, tau);
        e.amb = amb;
        slot as u8
    }

    /// Fades out every voice feeding an emitter and drops its pending layers.
    fn release_em(&mut self, em: u8, t: f32) {
        let sr = self.sr;
        for v in self.sv.iter_mut() {
            if v.on && v.bus == R_EMIT && v.em == em {
                v.kill_slow(t, sr);
            }
        }
        for p in self.sp.iter_mut() {
            if p.used && p.route == R_EMIT && p.em == em {
                p.used = false;
            }
        }
    }

    // ------------------------------------------------------------ effects

    /// A one-shot effect. `em`: an emitter to use (loops), or 255. `delay` in samples.
    #[allow(clippy::too_many_arguments)]
    pub fn trigger(&mut self, id: usize, pos: Pos, pitch: f32, gain: f32, em: u8, delay: f32, amb: bool) {
        if id >= DEFS.len() {
            return;
        }
        let d = &DEFS[id];
        if d.lp != 0 {
            // a loop's name as a one-shot: one exhale, one stride
            match d.lp {
                LP_SOUFFLE => self.trigger(S_EXPIRE as usize, pos, pitch, gain, em, delay, amb),
                LP_COURSE => {
                    for (k, &(t, g)) in [(0.0, 1.0), (0.06, 0.7), (0.14, 0.9), (0.185, 0.6)].iter().enumerate() {
                        let _ = k;
                        self.trigger(S_GALOP as usize, pos, pitch, gain * g, em, delay + t * self.sr, amb);
                    }
                    self.trigger(S_GRIFFE as usize, pos, pitch, gain, em, delay + 0.05 * self.sr, amb);
                }
                _ => {}
            }
            return;
        }
        let pitch = if pitch.is_finite() && pitch > 0.0 { clamp(pitch, 0.25, 4.0) } else { 1.0 };
        let gain = if gain.is_finite() { clamp(gain, 0.0, 4.0) } else { 1.0 } * d.g;
        if gain <= 0.0 {
            return;
        }
        // instance limit: fade out the oldest instance of this effect
        let mut insts = [u32::MAX; 16];
        let mut n = 0;
        for v in self.sv.iter() {
            if v.on && v.sfx == id as u8 && v.kdec == 0.0 && !insts[..n].contains(&v.inst) && n < 16 {
                insts[n] = v.inst;
                n += 1;
            }
        }
        for p in self.sp.iter() {
            if p.used && p.id == id as u8 && !insts[..n].contains(&p.inst) && n < 16 {
                insts[n] = p.inst;
                n += 1;
            }
        }
        if n >= d.max as usize {
            let oldest = *insts[..n].iter().min().unwrap_or(&0);
            let sr = self.sr;
            for v in self.sv.iter_mut() {
                if v.on && v.inst == oldest {
                    v.kill_slow(0.02, sr);
                }
            }
            for p in self.sp.iter_mut() {
                if p.used && p.inst == oldest {
                    p.used = false;
                }
            }
        }
        self.inst = self.inst.wrapping_add(1);
        let inst = self.inst;
        let pitch = pitch * (1.0 + d.rp * self.rng.bi());
        let positional = d.kind == K_POS;
        let looped = em != 255;
        let mut main_em = em;
        if positional && main_em == 255 {
            main_em = self.alloc_em(pos, 0, 0.03, amb);
        }
        let mut head_em = 255u8;
        let sr = self.sr;
        for li in 0..d.ls.len() {
            let l = &d.ls[li];
            if l.pr < 1.0 && self.rng.f() >= l.pr {
                continue;
            }
            let route = if d.kind == K_UI {
                R_UI
            } else if l.hd == 1 || (d.kind == K_HEAD && l.hd != 2) {
                R_HEAD
            } else {
                R_EMIT
            };
            let mut lem = 255u8;
            if route == R_EMIT {
                if l.sp > 0.0 && !looped {
                    // its own emitter, a little away (debris, a stone rolling off)
                    let phi = l.sp * self.rng.bi();
                    let (s, c) = sincos(phi);
                    let q = Pos { x: pos.x * c + pos.z * s, y: pos.y, z: pos.z * c - pos.x * s, d: pos.d * (1.0 + 0.25 * self.rng.bi()) };
                    lem = self.alloc_em(q, 0, 0.03, amb);
                } else if positional || looped {
                    lem = main_em;
                } else {
                    if head_em == 255 {
                        head_em = self.alloc_em(pos, 0, 0.03, amb);
                    }
                    lem = head_em;
                }
                if lem == 255 {
                    continue;
                }
            }
            let g = gain * (1.0 + l.rg * self.rng.bi());
            let ne = l.echo as u32 + if l.en > 0 { self.rng.int(l.en as u32 + 1) } else { 0 };
            let start = l.t0 + self.rng.f() * l.tj;
            for e in 0..=ne {
                let ds = start + e as f32 * l.edt * (1.0 + l.ej * self.rng.bi());
                let ge = g * if e == 0 { 1.0 } else { powf(l.eg, e as f32) };
                let cm = if e == 0 { 1.0 } else { powf(l.ec, e as f32) };
                let pan = if e % 2 == 1 { -l.pan * 0.8 } else { 0.0 };
                let at = delay + ds * sr;
                if at < 1.0 {
                    self.start_voice(id as u8, li as u8, inst, pitch, ge, pan, cm, lem, route);
                } else {
                    for sp in self.sp.iter_mut() {
                        if !sp.used {
                            *sp = SPend { used: true, at: self.now + at as u64, id: id as u8, layer: li as u8, route, em: lem, inst, pitch, gain: ge, pan, cm };
                            break;
                        }
                    }
                }
            }
        }
        if d.duck > 0.0 && d.duck > self.dk_t {
            self.dk_t = d.duck;
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn start_voice(&mut self, id: u8, layer: u8, inst: u32, pitch: f32, gain: f32, pan: f32, cm: f32, em: u8, route: u8) {
        let mut slot = usize::MAX;
        let mut oldest = u32::MAX;
        let mut oi = 0;
        for i in 0..NS {
            if !self.sv[i].on {
                slot = i;
                break;
            }
            if self.sv[i].inst < oldest {
                oldest = self.sv[i].inst;
                oi = i;
            }
        }
        if slot == usize::MAX {
            slot = oi;
        }
        let sr = self.sr;
        let d = &DEFS[id as usize];
        let v = &mut self.sv[slot];
        v.reset_common(K_SFX, 255, 0, inst, inst.wrapping_mul(0x2545_f491) ^ ((layer as u32) << 16) ^ 0x9e37);
        v.sfx = id;
        v.inst = inst;
        start_layer(v, &d.ls[layer as usize], pitch, gain, pan, cm, inst, sr);
        v.em = em;
        v.bus = route;
        v.wet = d.rw;
    }

    // ------------------------------------------------------------ loops (voice ids)

    #[allow(clippy::too_many_arguments)]
    pub fn voice(&mut self, id: i32, def: usize, pos: Pos, gain: f32, pitch: f32) {
        if def >= DEFS.len() || DEFS[def].kind != K_POS {
            return;
        }
        let d = &DEFS[def];
        let gain = if gain.is_finite() { clamp(gain, 0.0, 4.0) } else { 1.0 } * d.g;
        let pitch = if pitch.is_finite() && pitch > 0.0 { clamp(pitch, 0.25, 4.0) } else { 1.0 };
        let sr = self.sr;
        for i in 0..NL {
            let l = self.lp[i];
            if l.on && l.id == id && l.stop <= 0.0 {
                if l.def as usize == def {
                    let e = &mut self.em[l.em as usize];
                    e.tgt = pos;
                    e.fade(gain, 0.05, sr);
                    self.lp[i].pitch = pitch;
                    return;
                }
                // a new sound for this id: let the old one go
                self.stop_loop(i);
            }
        }
        // a slot: a free one, else the oldest
        let mut slot = usize::MAX;
        let mut oldest = u32::MAX;
        let mut oi = 0;
        for i in 0..NL {
            if !self.lp[i].on {
                slot = i;
                break;
            }
            if self.lp[i].age < oldest {
                oldest = self.lp[i].age;
                oi = i;
            }
        }
        if slot == usize::MAX {
            slot = oi;
            self.end_loop(slot);
        }
        let em = self.alloc_em(pos, slot as u8 + 1, 0.035, false);
        if em == 255 {
            return;
        }
        {
            let e = &mut self.em[em as usize];
            e.gin = 0.0;
            e.fade(gain, 0.06, sr);
        }
        self.lage = self.lage.wrapping_add(1);
        let seed = (id as u32).wrapping_mul(0x9e37_79b1) ^ self.lage.wrapping_mul(0x85eb_ca6b);
        self.lp[slot] = Loop { on: true, id, def: def as u16, em, pitch, timer: 0.0, phase: 0, rng: Rng::new(seed), stop: 0.0, pink: [0.0; 7], nrng: hash(seed) | 1, age: self.lage };
    }

    fn stop_loop(&mut self, i: usize) {
        let sr = self.sr;
        let l = &mut self.lp[i];
        if !l.on || l.stop > 0.0 {
            return;
        }
        l.stop = 0.15 * sr;
        let em = l.em;
        self.em[em as usize].fade(0.0, 0.15, sr);
    }

    /// The loop is done: its voices fade, its emitter is left to ring out.
    fn end_loop(&mut self, i: usize) {
        let em = self.lp[i].em;
        self.lp[i].on = false;
        if (em as usize) < NE {
            self.release_em(em, 0.02);
            self.em[em as usize].owner = 0;
        }
    }

    pub fn voice_stop(&mut self, id: i32) {
        for i in 0..NL {
            if self.lp[i].on && self.lp[i].id == id {
                self.stop_loop(i);
            }
        }
    }

    /// Schedules the loops' sub-events that fall in this block.
    fn run_loops(&mut self, n: usize) {
        let sr = self.sr;
        let nf = n as f32;
        for i in 0..NL {
            if !self.lp[i].on {
                continue;
            }
            let em = self.lp[i].em;
            if (em as usize) >= NE || !self.em[em as usize].on {
                self.lp[i].on = false;
                continue;
            }
            self.em[em as usize].used = true;
            if self.lp[i].stop > 0.0 {
                self.lp[i].stop -= nf;
                if self.lp[i].stop <= 0.0 {
                    self.end_loop(i);
                }
                if DEFS[self.lp[i].def as usize].lp != LP_BRUIT {
                    continue;
                }
            }
            let def = self.lp[i].def as usize;
            let kind = DEFS[def].lp;
            if kind == LP_BRUIT {
                // pink noise (Paul Kellet), for the measurements
                let l = &mut self.lp[i];
                let e = &mut self.em[em as usize];
                for j in 0..n {
                    let w = noise(&mut l.nrng);
                    let b = &mut l.pink;
                    b[0] = 0.99886 * b[0] + w * 0.0555179;
                    b[1] = 0.99332 * b[1] + w * 0.0750759;
                    b[2] = 0.969 * b[2] + w * 0.153852;
                    b[3] = 0.8665 * b[3] + w * 0.3104856;
                    b[4] = 0.55 * b[4] + w * 0.5329522;
                    b[5] = -0.7616 * b[5] - w * 0.016898;
                    let p = b[0] + b[1] + b[2] + b[3] + b[4] + b[5] + b[6] + w * 0.5362;
                    b[6] = w * 0.115926;
                    e.inp[j] += p * 0.11;
                }
                continue;
            }
            let mut guard = 0;
            while self.lp[i].timer < nf && guard < 8 {
                guard += 1;
                let off = max(self.lp[i].timer, 0.0);
                let pitch = self.lp[i].pitch;
                let pos = self.em[em as usize].tgt;
                let next: f32;
                match kind {
                    LP_SOUFFLE => {
                        let r = &mut self.lp[i].rng;
                        let (a, b, c) = (r.f(), r.f(), r.f());
                        if self.lp[i].phase == 0 {
                            self.trigger(S_INSPIRE as usize, pos, pitch, 1.0, em, off, false);
                            next = (0.75 + 0.15 * a + 0.1 + 0.2 * b) * sr;
                            self.lp[i].phase = 1;
                        } else {
                            self.trigger(S_EXPIRE as usize, pos, pitch, 1.0, em, off, false);
                            next = (1.3 + 0.2 * a + 0.4 + 1.0 * c) * sr;
                            self.lp[i].phase = 0;
                        }
                    }
                    LP_COURSE => {
                        let p = 0.31 * (1.0 + 0.08 * self.lp[i].rng.bi()) * sr;
                        for &(t, g) in [(0.0, 1.0), (0.06, 0.7), (0.14, 0.9), (0.185, 0.6)].iter() {
                            let gv = g * (0.85 + 0.25 * self.lp[i].rng.f());
                            self.trigger(S_GALOP as usize, pos, pitch, gv, em, off + t / 0.31 * p, false);
                        }
                        if self.lp[i].rng.chance(0.6) {
                            let t = self.lp[i].rng.f() * p;
                            self.trigger(S_GRIFFE as usize, pos, pitch, 0.8, em, off + t, false);
                        }
                        if self.lp[i].rng.chance(0.8) {
                            self.trigger(S_HALETE as usize, pos, pitch, 0.9, em, off + 0.08 * p, false);
                        }
                        next = p;
                    }
                    _ => {
                        self.trigger(def, pos, pitch, 1.0, em, off, false);
                        let r = self.lp[i].rng.f();
                        next = DEFS[def].every * (0.6 + 0.8 * r) * sr;
                    }
                }
                self.lp[i].timer = off + max(next, 0.05 * sr);
            }
            self.lp[i].timer -= nf;
        }
    }

    // ------------------------------------------------------------ audio

    pub fn process(&mut self, n: usize) {
        let n = n.min(BLK);
        let sr = self.sr;
        {
            let b = &mut self.b;
            for i in 0..n {
                b.ml[i] = 0.0;
                b.mr[i] = 0.0;
                b.cl[i] = 0.0;
                b.cr[i] = 0.0;
                b.hl[i] = 0.0;
                b.hr[i] = 0.0;
                b.rvl[i] = 0.0;
                b.rvr[i] = 0.0;
                b.dl[i] = 0.0;
                b.el[i] = 0.0;
                b.er[i] = 0.0;
                b.wl[i] = 0.0;
                b.wr[i] = 0.0;
                b.kl[i] = 0.0;
                b.kr[i] = 0.0;
                b.ul[i] = 0.0;
                b.ur[i] = 0.0;
            }
        }
        // ---- control rate
        let kn = n as f32;
        let k = 1.0 - exp(-kn / (0.05 * sr));
        self.vm += (self.vm_t - self.vm) * k;
        self.vs += (self.vs_t - self.vs) * k;
        self.room.control(n);
        let mut fx = [5.0, 4000.0, 1.0, 6.0, 0.35, 0.3];
        let mut spb = 0.25 * sr;
        if self.main >= 0 {
            let c = &self.comps[self.main as usize];
            if c.on {
                fx = c.fx();
                spb = c.spb;
            }
        }
        self.rt += (fx[0] - self.rt) * k * 0.3;
        self.rev_m.set(self.rt, fx[1]);
        self.rev_wet += (fx[2] - self.rev_wet) * k;
        self.dly.dt = fx[3] * spb;
        self.dly.fb = fx[4];
        self.dly_wet += (fx[5] - self.dly_wet) * k;
        let mut cut = 1.0;
        for ci in 0..NC {
            let c = &mut self.comps[ci];
            if !c.on {
                continue;
            }
            c.levels(self.intensity);
            c.pitch += (c.ptarget - c.pitch) * (1.0 - exp(-kn / (0.8 * sr)));
            c.cut += (c.ctarget - c.cut) * (1.0 - exp(-kn / (c.cut_tau * sr)));
            c.lvl += (c.lvl_t - c.lvl) * (1.0 - exp(-kn / (0.4 * sr)));
            for g in 0..NG {
                let secs = if g >= G_T1 as usize {
                    if c.grp_t[g] > c.grp[g] {
                        0.7
                    } else {
                        3.0
                    }
                } else if g == G_BED as usize {
                    4.0
                } else {
                    2.0
                };
                let step = kn / (secs * sr);
                let d = c.grp_t[g] - c.grp[g];
                c.grp[g] = if abs(d) <= step { c.grp_t[g] } else { c.grp[g] + step * if d > 0.0 { 1.0 } else { -1.0 } };
                c.gg[g] = sqrt(c.grp[g]);
            }
            if ci as i32 == self.main {
                cut = c.cut;
            }
        }
        // the scene's low-pass on the music (death closes it)
        let lt = if cut < 0.999 { log2(20000.0 * cut * cut) } else { 14.3 };
        self.mlp_log += (lt - self.mlp_log) * (1.0 - exp(-kn / (0.1 * sr)));
        // beds follow the main composer
        if self.main >= 0 && self.comps[self.main as usize].on {
            let c = &self.comps[self.main as usize];
            self.amb.t = c.amb;
            self.amb.lvl_t = c.amb_lvl;
            self.amb.air_hz = c.air_hz;
        } else {
            self.amb.lvl_t = 0.0;
        }
        self.run_loops(n);
        // ---- sample-accurate event loop
        let mut pos = 0;
        loop {
            for ci in 0..NC {
                let mut guard = 0;
                while self.comps[ci].on && self.comps[ci].pos <= 0.0001 && guard < 4 {
                    self.comps[ci].step(&mut self.pool, ci as u8);
                    guard += 1;
                }
                // the composer's ambient events (and the blow of death)
                let nr = self.comps[ci].nreq;
                if nr > 0 {
                    let g = max(self.comps[ci].gtarget, self.comps[ci].gain);
                    for q in 0..nr {
                        let r = self.comps[ci].req[q];
                        let p = Pos::new(r.az, r.el, if r.dist > 0.0 { r.dist } else { 1.0 });
                        let amb = DEFS[r.id as usize].kind == K_POS;
                        self.trigger(r.id as usize, p, r.pitch, r.gain * g, 255, 0.0, amb);
                    }
                    self.comps[ci].nreq = 0;
                }
            }
            for pi in 0..NP {
                let p = self.pool.pend[pi];
                if p.used && p.at <= self.now {
                    self.pool.pend[pi].used = false;
                    if (p.owner as usize) < NC && self.comps[p.owner as usize].on {
                        self.pool.g = p.grp;
                        self.pool.synth(p.owner, p.track, p.max, p.patch, p.note, p.vel, p.gate, p.pan, p.bright, 0.0);
                        self.pool.g = 0;
                    }
                }
            }
            for si in 0..NSP {
                let p = self.sp[si];
                if p.used && p.at <= self.now {
                    self.sp[si].used = false;
                    if p.route != R_EMIT || ((p.em as usize) < NE && self.em[p.em as usize].on) {
                        self.start_voice(p.id, p.layer, p.inst, p.pitch, p.gain, p.pan, p.cm, p.em, p.route);
                    }
                }
            }
            if pos >= n {
                break;
            }
            let mut m = n - pos;
            for c in self.comps.iter() {
                if c.on {
                    m = m.min(c.until_step(1.0).max(1));
                }
            }
            let np = self.pool.next_pending();
            if np != u64::MAX {
                m = m.min((np.saturating_sub(self.now) as usize).max(1));
            }
            for p in self.sp.iter() {
                if p.used {
                    m = m.min((p.at.saturating_sub(self.now) as usize).max(1));
                }
            }
            self.render(pos, m);
            for c in self.comps.iter_mut() {
                if c.on {
                    c.advance(m, 1.0);
                }
            }
            self.now += m as u64;
            self.pool.now = self.now;
            pos += m;
        }
        // retire composers that faded out
        for ci in 0..NC {
            let c = &mut self.comps[ci];
            if c.on && c.dying && c.gain <= 0.0 {
                c.on = false;
                self.pool.release_owner(ci as u8, true);
            }
        }
        // ---- emitters: pending layers and loops keep theirs alive
        for p in self.sp.iter() {
            if p.used && p.route == R_EMIT && (p.em as usize) < NE {
                self.em[p.em as usize].used = true;
            }
        }
        let wsc = clamp(self.vm / max(self.vs, 0.05), 0.0, 4.0);
        for j in 0..n {
            self.b.xl[j] = 0.0;
            self.b.xr[j] = 0.0;
        }
        for i in 0..NE {
            if !self.em[i].on {
                continue;
            }
            let b = &mut self.b;
            let e = &mut self.em[i];
            if e.amb {
                // ambience: dry into the music bus, wet scaled to the music volume
                e.process(sr, n, &mut b.ml, &mut b.mr, &mut b.xl, &mut b.xr);
                for j in 0..n {
                    b.wl[j] += b.xl[j] * wsc;
                    b.wr[j] += b.xr[j] * wsc;
                    b.xl[j] = 0.0;
                    b.xr[j] = 0.0;
                }
            } else {
                e.process(sr, n, &mut b.el, &mut b.er, &mut b.wl, &mut b.wr);
            }
            if e.used {
                e.quiet = 0;
            } else {
                e.quiet = e.quiet.saturating_add(1);
                if e.quiet > 8 {
                    e.on = false;
                    e.owner = 0;
                }
            }
            e.used = false;
        }
        // ---- beds, body
        if self.mute & M_BEDS == 0 {
            let b = &mut self.b;
            self.amb.process(&mut b.ml, &mut b.mr, n);
        }
        {
            let b = &mut self.b;
            self.heart.process(sr, &mut b.kl, &mut b.kr, n);
            for j in 0..n {
                b.xl[j] = 0.0;
                b.xr[j] = 0.0;
            }
            self.breath.process(sr, &mut b.xl, &mut b.xr, n);
            for j in 0..n {
                b.kl[j] += b.xl[j];
                b.kr[j] += b.xr[j];
                b.wl[j] += b.xl[j] * 0.12;
                b.wr[j] += b.xr[j] * 0.12;
                b.xl[j] = 0.0;
                b.xr[j] = 0.0;
            }
        }
        self.master(n);
    }

    fn render(&mut self, p0: usize, m: usize) {
        let sr = self.sr;
        let isr = self.isr;
        for ci in 0..NC {
            let c = &mut self.comps[ci];
            if !c.on {
                continue;
            }
            for j in 0..m {
                if c.gain < c.gtarget {
                    c.gain = min(c.gain + c.gstep, c.gtarget);
                } else if c.gain > c.gtarget {
                    c.gain = max(c.gain - c.gstep, c.gtarget);
                }
                self.b.cg[ci][p0 + j] = c.gain * c.lvl;
            }
        }
        // music voices
        let mute_music = self.mute & M_MUSIC != 0;
        for vi in 0..NV {
            if !self.pool.v[vi].on {
                continue;
            }
            let o = self.pool.v[vi].owner as usize;
            if o >= NC || !self.comps[o].on {
                self.pool.v[vi].on = false;
                continue;
            }
            let c = &self.comps[o];
            let gi = (self.pool.v[vi].grp as usize).min(NG - 1);
            // a lane that has faded away takes its voices with it
            if c.grp_t[gi] == 0.0 && c.grp[gi] <= 0.0 {
                self.pool.v[vi].kill_fast(sr);
            }
            let lane = c.gg[gi];
            let rc = Rc { sr, isr, pitch: c.pitch, cut: c.cut };
            let v = &mut self.pool.v[vi];
            let b = &mut self.b;
            if v.kind == K_SYNTH {
                render_synth(v, &rc, &mut b.tl, &mut b.tr, m);
            } else {
                render_drum(v, &rc, &mut b.tl, &mut b.tr, m);
            }
            let (bl, br): (&mut [f32; BLK], &mut [f32; BLK]) = match v.bus {
                B_CHORUS => (&mut b.cl, &mut b.cr),
                B_CHOIR => (&mut b.hl, &mut b.hr),
                _ => (&mut b.ml, &mut b.mr),
            };
            let (g0, rev, dly) = (if mute_music { 0.0 } else { v.gain * lane }, v.rev, v.dly);
            let (pl, pr) = (v.pl, v.pr);
            let mono = v.mono;
            let cg = &b.cg[o];
            for j in 0..m {
                let mut g = g0 * cg[p0 + j];
                if v.kdec > 0.0 {
                    v.kill -= v.kdec;
                    if v.kill <= 0.0 {
                        v.kill = 0.0;
                        v.on = false;
                    }
                    g *= v.kill;
                }
                let (l, r) = if mono { (b.tl[j] * pl, b.tl[j] * pr) } else { (b.tl[j] * pl, b.tr[j] * pr) };
                let (l, r) = (l * g, r * g);
                bl[p0 + j] += l;
                br[p0 + j] += r;
                b.rvl[p0 + j] += l * rev;
                b.rvr[p0 + j] += r * rev;
                b.dl[p0 + j] += (l + r) * 0.5 * dly;
            }
        }
        // effect voices
        for vi in 0..NS {
            if !self.sv[vi].on {
                continue;
            }
            let v = &mut self.sv[vi];
            let b = &mut self.b;
            render_sfx(v, sr, isr, &mut b.tl, &mut b.tr, m);
            let (g0, rev, pl, pr, mono) = (v.gain, v.rev * v.wet, v.pl, v.pr, v.mono);
            match v.bus {
                R_EMIT => {
                    let ei = v.em as usize;
                    if ei >= NE || !self.em[ei].on {
                        v.on = false;
                        continue;
                    }
                    let e = &mut self.em[ei];
                    e.used = true;
                    for j in 0..m {
                        let mut g = g0;
                        if v.kdec > 0.0 {
                            v.kill -= v.kdec;
                            if v.kill <= 0.0 {
                                v.kill = 0.0;
                                v.on = false;
                            }
                            g *= v.kill;
                        }
                        let x = (b.tl[j] + b.tr[j]) * 0.5 * g;
                        e.inp[p0 + j] += x;
                        e.inr[p0 + j] += x * rev;
                    }
                }
                route => {
                    let head = route == R_HEAD;
                    for j in 0..m {
                        let mut g = g0;
                        if v.kdec > 0.0 {
                            v.kill -= v.kdec;
                            if v.kill <= 0.0 {
                                v.kill = 0.0;
                                v.on = false;
                            }
                            g *= v.kill;
                        }
                        let (l, r) = if mono { (b.tl[j] * pl, b.tl[j] * pr) } else { (b.tl[j] * pl, b.tr[j] * pr) };
                        let (l, r) = (l * g, r * g);
                        if head {
                            b.kl[p0 + j] += l;
                            b.kr[p0 + j] += r;
                            b.wl[p0 + j] += l * rev * 0.5;
                            b.wr[p0 + j] += r * rev * 0.5;
                        } else {
                            b.ul[p0 + j] += l;
                            b.ur[p0 + j] += r;
                            b.rvl[p0 + j] += l * rev;
                            b.rvr[p0 + j] += r * rev;
                        }
                    }
                }
            }
        }
    }

    fn master(&mut self, n: usize) {
        let sr = self.sr;
        let b = &mut self.b;
        // pads through the chorus, the choir through vowel formants then the chorus
        self.form.update(sr, n);
        self.choir = b.hl[..n].iter().zip(b.hr[..n].iter()).any(|(&l, &r)| l != 0.0 || r != 0.0);
        if self.choir {
            self.form.process(&mut b.hl, &mut b.hr, n);
            for i in 0..n {
                b.cl[i] += b.hl[i];
                b.cr[i] += b.hr[i];
            }
        }
        self.cho.process(&mut b.cl, &mut b.cr, n);
        for i in 0..n {
            b.ml[i] += b.cl[i];
            b.mr[i] += b.cr[i];
        }
        // music reverb and delay
        self.rev_m.process(&b.rvl, &b.rvr, &mut b.xl, &mut b.xr, n);
        let rw = self.rev_wet;
        for i in 0..n {
            b.ml[i] += b.xl[i] * rw;
            b.mr[i] += b.xr[i] * rw;
            b.dl[i] *= self.dly_wet;
        }
        self.dly.process(&b.dl, &mut b.ml, &mut b.mr, n);
        if self.mlp_log < 14.0 {
            let c = SvfC::new(exp2(self.mlp_log) / sr, 0.6);
            for i in 0..n {
                b.ml[i] = self.mlp[0].lp(b.ml[i] + DENORM, &c);
                b.mr[i] = self.mlp[1].lp(b.mr[i] + DENORM, &c);
            }
        } else {
            self.mlp[0] = Svf { s1: 0.0, s2: 0.0 };
            self.mlp[1] = Svf { s1: 0.0, s2: 0.0 };
        }
        // the room (into xl/xr)
        for i in 0..n {
            b.xl[i] = 0.0;
            b.xr[i] = 0.0;
        }
        if self.mute & M_ROOM == 0 {
            self.room.process(&b.wl, &b.wr, &mut b.xl, &mut b.xr, n);
        }
        let vm = self.vm;
        let vs = self.vs;
        let duck_k = 1.0 - exp(-1.0 / (0.015 * sr));
        if self.dk_t < 1e-6 {
            self.dk_t = 0.0;
        }
        if self.dk < 1e-6 {
            self.dk = 0.0;
        }
        let hx = self.heart.x;
        let mute = self.mute;
        let (gh, gu) = (if mute & M_HEAD != 0 { 0.0 } else { 1.0 }, if mute & M_UI != 0 { 0.0 } else { 1.0 });
        let ge = if mute & M_DRY != 0 { 0.0 } else { 1.0 };
        for i in 0..n {
            self.dk_t *= self.dk_rel;
            self.dk += (self.dk_t - self.dk) * duck_k;
            // the heartbeat presses the music down a little (the pulse in the ears)
            let pump = 1.0 - 0.22 * hx * self.heart.env;
            let gm = vm * (1.0 - self.dk) * pump;
            let l = b.ml[i] * gm + (b.el[i] * ge + b.xl[i] + b.kl[i] * gh + b.ul[i] * gu) * vs;
            let r = b.mr[i] * gm + (b.er[i] * ge + b.xr[i] + b.kr[i] * gh + b.ur[i] * gu) * vs;
            // DC / subsonic blocker
            let mut yl = l - self.dc[0] + 0.9985 * self.dc[1];
            let mut yr = r - self.dc[2] + 0.9985 * self.dc[3];
            if abs(yl) < 1e-20 {
                yl = 0.0;
            }
            if abs(yr) < 1e-20 {
                yr = 0.0;
            }
            self.dc[0] = l;
            self.dc[1] = yl;
            self.dc[2] = r;
            self.dc[3] = yr;
            let (ol, or) = self.lim.run(yl, yr);
            b.outl[i] = ol;
            b.outr[i] = or;
            let p = max(abs(ol), abs(or));
            if p > self.peak {
                self.peak = p;
            }
        }
    }
}
