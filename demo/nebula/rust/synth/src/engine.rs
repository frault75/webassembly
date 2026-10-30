//! The engine: voice pools, sample-accurate scheduling of composers and delayed events,
//! the music and effects buses, and the master chain.

use crate::beam::Beam;
use crate::comp::*;
use crate::dsp::*;
use crate::m::*;
use crate::sfx::*;
use crate::voice::*;

pub const NV: usize = 96;

/// The major scale whose notes the mode uses (so in-key effects never clash with the music):
/// Aeolian and harmonic minor -> relative major, Dorian -> a tone below, Phrygian -> a major
/// third below, Lydian -> a fifth above, Ionian -> itself.
fn parent_major(mode: &[i8; 7]) -> i32 {
    for off in 0..12 {
        // the major scale on (tonic + off) must contain every degree of the mode but the 7th
        // (harmonic minor's raised 7th is the one tolerated exception)
        const MAJ: [i32; 7] = [0, 2, 4, 5, 7, 9, 11];
        let ok = mode.iter().take(6).all(|&d| MAJ.iter().any(|&m| (off + m) % 12 == d as i32));
        if ok {
            return off;
        }
    }
    0
}
pub const NS: usize = 32;
pub const NC: usize = 3;
pub const NP: usize = 32;
pub const NSP: usize = 48;

#[derive(Clone, Copy)]
pub struct Pend {
    pub used: bool,
    pub at: u64,
    pub owner: u8,
    pub track: u8,
    pub max: u8,
    pub patch: u8,
    pub note: f32,
    pub vel: f32,
    pub gate: i32,
    pub pan: f32,
    pub bright: f32,
    /// 0: a synth note (patch); otherwise a drum of this kind with parameters `dp`.
    pub kind: u8,
    pub dp: [f32; 6],
}

pub const NLOG: usize = 4096;

pub struct Pool {
    pub v: [Voice; NV],
    pub sr: f32,
    pub stamp: u32,
    pub now: u64,
    pub pend: [Pend; NP],
    /// Debug note log (time in samples, owner, track, note, velocity), enabled by `log_on`.
    pub log_on: bool,
    pub log_n: u32,
    pub log: [[f32; 4]; NLOG],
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
            self.v[oldest].kill_fast(sr);
        }
        if free != usize::MAX {
            return free;
        }
        // steal the quietest, preferably one already fading out; never the kick or bass first
        let mut best = 0;
        let mut best_score = f32::MAX;
        for i in 0..NV {
            let v = &self.v[i];
            let lvl = if v.kind == K_SYNTH { v.env.lvl } else { 0.4 };
            let mut score = lvl;
            if !(v.env.stage == ENV_REL || v.kdec > 0.0) {
                score += 1.0;
            }
            if v.track == T_KICK || v.track == T_BASS || v.track == T_LEAD {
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
        if self.log_on && (self.log_n as usize) < NLOG {
            self.log[self.log_n as usize] = [self.now as f32, (owner as u32 * 256 + track as u32) as f32, note, vel];
            self.log_n += 1;
        }
        let (sr, age) = (self.sr, self.stamp);
        let v = &mut self.v[i];
        v.reset_common(K_SYNTH, owner, track, age, age.wrapping_mul(0x9e37_79b1) ^ (note as u32));
        start_synth(v, &PATCHES[patch as usize % PATCHES.len()], note, vel, gate, pan, bright, from, sr);
        i
    }

    #[allow(clippy::too_many_arguments)]
    pub fn drum(&mut self, owner: u8, track: u8, max: u8, kind: u8, vel: f32, pan: f32, p: &[f32; 6]) -> usize {
        let i = self.alloc(owner, track, max);
        self.stamp = self.stamp.wrapping_add(1);
        if self.log_on && (self.log_n as usize) < NLOG {
            self.log[self.log_n as usize] = [self.now as f32, (owner as u32 * 256 + track as u32) as f32, -(kind as f32), vel];
            self.log_n += 1;
        }
        let (sr, age) = (self.sr, self.stamp);
        let v = &mut self.v[i];
        v.reset_common(kind, owner, track, age, age.wrapping_mul(0x85eb_ca6b));
        start_drum(v, kind, vel, pan, p, sr);
        let (rev, dly) = match kind {
            K_KICK => (0.02, 0.0),
            K_SNARE | K_CLAP => (0.2, 0.0),
            K_HAT => (0.04, 0.0),
            K_CRASH => (0.22, 0.0),
            K_TOM => (0.3, 0.0),
            K_METAL => (0.28, 0.12),
            K_GLITCH => (0.1, 0.15),
            K_SHAKER => (0.15, 0.0),
            K_RISER => (0.35, 0.0),
            K_IMPACT => (0.4, 0.0),
            K_WIND => (0.45, 0.0),
            K_RIM => (0.12, 0.0),
            _ => (0.0, 0.0),
        };
        v.rev = rev;
        v.dly = dly;
        i
    }

    #[allow(clippy::too_many_arguments)]
    pub fn later(&mut self, delay: u32, owner: u8, track: u8, max: u8, patch: u8, note: f32, vel: f32, gate: i32, pan: f32, bright: f32) {
        for p in self.pend.iter_mut() {
            if !p.used {
                *p = Pend { used: true, at: self.now + delay as u64, owner, track, max, patch, note, vel, gate, pan, bright, kind: 0, dp: [0.0; 6] };
                return;
            }
        }
    }

    /// A drum hit `delay` samples from now (rolls and stutters faster than the 16th grid).
    #[allow(clippy::too_many_arguments)]
    pub fn later_drum(&mut self, delay: u32, owner: u8, track: u8, max: u8, kind: u8, vel: f32, pan: f32, p: &[f32; 6]) {
        for e in self.pend.iter_mut() {
            if !e.used {
                *e = Pend { used: true, at: self.now + delay as u64, owner, track, max, patch: 0, note: 0.0, vel, gate: 0, pan, bright: 0.0, kind, dp: *p };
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

    pub fn choke(&mut self, owner: u8, track: u8) {
        let sr = self.sr;
        for v in self.v.iter_mut() {
            if v.on && v.owner == owner && v.track == track {
                v.kill_fast(sr);
            }
        }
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

#[derive(Clone, Copy)]
pub struct SPend {
    pub used: bool,
    pub at: u64,
    pub id: u8,
    pub layer: u8,
    pub inst: u32,
    pub pitch: f32,
    pub gain: f32,
    pub pan: f32,
    pub var: (f32, f32),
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
    pub sl: [f32; BLK],
    pub sr: [f32; BLK],
    pub srvl: [f32; BLK],
    pub srvr: [f32; BLK],
    pub tl: [f32; BLK],
    pub tr: [f32; BLK],
    pub xl: [f32; BLK],
    pub xr: [f32; BLK],
    pub cg: [[f32; BLK]; NC],
    pub cd: [[f32; BLK]; NC],
    pub outl: [f32; BLK],
    pub outr: [f32; BLK],
}

pub struct Engine {
    pub ready: bool,
    pub sr: f32,
    pub isr: f32,
    pub pool: Pool,
    pub sv: [Voice; NS],
    pub sp: [SPend; NSP],
    pub comps: [Comp; NC],
    pub main: i32,
    pub age: u32,
    pub b: Bufs,
    pub rev_m: Reverb,
    pub rev_s: Reverb,
    pub dly: PingPong,
    pub cho: Chorus,
    pub form: Formant,
    pub mlp: [Svf; 2],
    pub mlp_log: f32,
    pub mlp_q: f32,
    pub lim: Limiter,
    pub dc: [f32; 4],
    pub vm: f32,
    pub vs: f32,
    pub vm_t: f32,
    pub vs_t: f32,
    pub inten: f32,
    pub danger: bool,
    pub slow: bool,
    pub rate: f32,
    pub sfxp: f32,
    pub dk: f32,
    pub dk_t: f32,
    pub dk_rel: f32,
    pub heart: f32,
    pub now: u64,
    pub inst: u32,
    pub rng: Rng,
    pub rev_wet: f32,
    pub dly_wet: f32,
    pub rt: f32,
    pub cdk: [f32; NC],
    pub catk: [f32; NC],
    pub peak: f32,
    pub tonic: i32,
    /// Semitones from the tonic to the major scale that contains the current mode.
    pub parent: i32,
    /// Debug: tracks (bit = track index) that are rendered but not heard.
    pub mute: u32,
    /// Motifs the ending recalls: the title's and the last Néant sector's (secteur 9).
    pub mot: [Motif; 2],
    /// The continuous beam voice (effects bus).
    pub beam: Beam,
}

impl Engine {
    pub fn init(&mut self, sr: f32, seed: u32, arena: &mut Arena) {
        let sr = clamp(sr, 8000.0, 192_000.0);
        self.sr = sr;
        self.isr = 1.0 / sr;
        self.pool.sr = sr;
        self.pool.stamp = 0;
        self.pool.now = 0;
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
        for c in self.comps.iter_mut() {
            c.on = false;
        }
        self.main = -1;
        self.rev_m.init(arena, sr, 1.25, 22.0);
        self.rev_s.init(arena, sr, 0.85, 8.0);
        self.rev_s.set(1.6, 6500.0);
        self.dly.init(arena, sr, 1.6);
        self.cho.init(arena, sr);
        self.form.update(sr, 0);
        self.lim.init(sr);
        self.mlp_log = 14.3;
        self.mlp_q = 0.75;
        self.vm = 1.0;
        self.vs = 1.0;
        self.vm_t = 1.0;
        self.vs_t = 1.0;
        self.rate = 1.0;
        self.sfxp = 1.0;
        self.dk_rel = decay_coef(1.6, sr);
        self.rng = Rng::new(seed);
        self.rev_wet = 0.8;
        self.dly_wet = 0.8;
        self.rt = 2.5;
        self.tonic = 9;
        self.parent = 3;
        self.beam.init(seed);
        self.ready = true;
    }

    // ------------------------------------------------------------ commands

    pub fn set_music(&mut self, scene: i32, sector: i32, seed: u32) {
        let sr = self.sr;
        // the beam belongs to the fight: anything but a sector or its boss silences it
        if !(scene == SC_SECTEUR as i32 || scene == SC_BOSS as i32) {
            self.beam.off();
        }
        if scene < 0 || scene > SC_FIN as i32 {
            for (i, c) in self.comps.iter_mut().enumerate() {
                if c.on && !c.dying {
                    c.dying = true;
                    c.gtarget = 0.0;
                    c.gstep = 1.0 / (1.5 * sr);
                    let _ = i;
                }
            }
            self.main = -1;
            return;
        }
        let scene = scene as u8;
        let sector = sector.clamp(0, 9) as u8;
        if self.main >= 0 {
            let c = &mut self.comps[self.main as usize];
            if c.on && !c.dying {
                if c.scene == scene && c.sector == sector && c.seed == seed {
                    c.dream = false;
                    return;
                }
                if scene == SC_CHOIX && matches!(c.scene, SC_SECTEUR | SC_BOSS | SC_TITRE | SC_HANGAR) {
                    c.dream = true;
                    return;
                }
                if scene == SC_CHOIX && c.scene == SC_SECTEUR && c.dream {
                    return;
                }
            }
        }
        let sting = scene == SC_VICTOIRE || scene == SC_DEFAITE;
        let inherit = if self.main >= 0 && self.comps[self.main as usize].on { self.comps[self.main as usize].tonic } else { -1 };
        let fade = if sting { 0.35 } else if scene == SC_FIN { 3.0 } else { 1.5 };
        for c in self.comps.iter_mut() {
            if c.on && !c.dying {
                c.dying = true;
                c.gtarget = 0.0;
                c.gstep = 1.0 / (fade * sr);
            }
        }
        // a slot: a free one, or the oldest dying one (cut quickly)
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
        let real = if scene == SC_CHOIX { SC_SECTEUR } else { scene };
        let c = &mut self.comps[slot];
        c.fin_mot = self.mot;
        c.start(real, sector, seed, inherit, sr, self.age);
        if real == SC_TITRE {
            self.mot[0] = c.motif();
        } else if real == SC_SECTEUR && sector == 9 {
            self.mot[1] = c.motif();
        }
        c.dream = scene == SC_CHOIX;
        c.inten = self.inten;
        c.gain = if sting { 1.0 } else { 0.0 };
        c.gtarget = 1.0;
        c.gstep = 1.0 / (fade * sr);
        self.cdk[slot] = 0.0;
        self.catk[slot] = 0.0;
        self.main = slot as i32;
        self.tonic = c.tonic;
        self.parent = parent_major(&c.mode);
    }

    pub fn set_intensity(&mut self, x: f32) {
        let x = if x.is_finite() { clamp(x, 0.0, 1.0) } else { 0.0 };
        self.inten = x;
        for c in self.comps.iter_mut() {
            c.inten = x;
        }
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
                v.kdec = 1.0 / (0.08 * sr);
            }
        }
        for p in self.sp.iter_mut() {
            p.used = false;
        }
        self.beam.off();
        self.danger = false;
        self.slow = false;
    }

    pub fn sfx(&mut self, id: i32, pan: f32, pitch: f32, gain: f32) {
        if id < 0 || id as usize >= DEFS.len() {
            return;
        }
        let d = &DEFS[id as usize];
        let pan = if pan.is_finite() { clamp(pan, -1.0, 1.0) } else { 0.0 };
        let mut pitch = if pitch.is_finite() && pitch > 0.0 { clamp(pitch, 0.25, 4.0) } else { 1.0 };
        let gain = if gain.is_finite() { clamp(gain, 0.0, 2.0) } else { 1.0 } * d.g;
        if gain <= 0.0 {
            return;
        }
        // instance limit: fade out the oldest instance of this effect
        let mut insts = [u32::MAX; 8];
        let mut n = 0;
        for v in self.sv.iter() {
            if v.on && v.sfx == id as u8 && v.kdec == 0.0 && !insts[..n].contains(&v.inst) && n < 8 {
                insts[n] = v.inst;
                n += 1;
            }
        }
        for p in self.sp.iter() {
            if p.used && p.id == id as u8 && !insts[..n].contains(&p.inst) && n < 8 {
                insts[n] = p.inst;
                n += 1;
            }
        }
        if n >= d.max as usize {
            let oldest = *insts[..n].iter().min().unwrap_or(&0);
            let sr = self.sr;
            for v in self.sv.iter_mut() {
                if v.on && v.inst == oldest {
                    v.kill_fast(sr);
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
        if d.rp > 0.0 {
            pitch *= 1.0 + d.rp * self.rng.bi();
        }
        // timbre and level variation, drawn once for all the layers of this trigger
        let var = if d.ls.iter().any(|l| l.tv > 0.0 || l.gv > 0.0) { (self.rng.bi(), self.rng.bi()) } else { (0.0, 0.0) };
        if d.ls.iter().any(|l| l.mus > 0) {
            // Musical effects stay in key: each semitone asked for becomes one step of the major
            // scale of the bright root, so a chain of pickups (pitch 1, 1.06, 1.12...) climbs the scale.
            const MAJ: [i32; 7] = [0, 2, 4, 5, 7, 9, 11];
            let deg = nearest(12.0 * log2(pitch)) as i32;
            let semis = 12 * deg.div_euclid(7) + MAJ[deg.rem_euclid(7) as usize];
            pitch = exp2(semis as f32 / 12.0);
        }
        for (li, l) in d.ls.iter().enumerate() {
            for e in 0..=l.echo {
                let delay = l.t0 + e as f32 * l.edt;
                let g = gain * if e == 0 { 1.0 } else { powf(l.eg, e as f32) };
                let p = if e % 2 == 1 { -pan * 0.8 - 0.3 * l.pan.signum() } else { pan };
                if delay <= 0.0 {
                    self.start_layer(id as u8, li as u8, inst, pitch, g, p, var);
                } else {
                    for sp in self.sp.iter_mut() {
                        if !sp.used {
                            *sp = SPend { used: true, at: self.now + (delay * self.sr) as u64, id: id as u8, layer: li as u8, inst, pitch, gain: g, pan: p, var };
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
    fn start_layer(&mut self, id: u8, layer: u8, inst: u32, pitch: f32, gain: f32, pan: f32, var: (f32, f32)) {
        // free voice, else the oldest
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
        let bright_root = mtof((72 + (self.tonic + self.parent).rem_euclid(12)) as f32);
        let tonic_root = mtof((72 + self.tonic.rem_euclid(12)) as f32);
        let sr = self.sr;
        let v = &mut self.sv[slot];
        v.reset_common(K_SFX, 255, 0, inst, inst.wrapping_mul(0x2545_f491) ^ layer as u32);
        v.sfx = id;
        v.inst = inst;
        start_layer(v, &DEFS[id as usize].ls[layer as usize], pitch, gain, pan, bright_root, tonic_root, sr, var);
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
                b.sl[i] = 0.0;
                b.sr[i] = 0.0;
                b.srvl[i] = 0.0;
                b.srvr[i] = 0.0;
            }
        }
        // ---- control rate
        let k = 1.0 - exp(-(n as f32) / (0.05 * sr));
        self.vm += (self.vm_t - self.vm) * k;
        self.vs += (self.vs_t - self.vs) * k;
        let ks = 1.0 - exp(-(n as f32) / (0.25 * sr));
        let rate_t = if self.slow { 0.82 } else { 1.0 };
        self.rate += (rate_t - self.rate) * ks;
        let sfxp_t = if self.slow { 0.88 } else { 1.0 };
        self.sfxp += (sfxp_t - self.sfxp) * ks;
        let mut dream = 0.0;
        let mut rev_rt = self.rt;
        let mut rev_damp = 6000.0;
        let mut rev_wet = 0.8;
        let mut dly_t = 0.375 * sr;
        let mut dly_fb = 0.38;
        let mut dly_wet = 0.8;
        if self.main >= 0 {
            let c = &self.comps[self.main as usize];
            if c.on {
                if c.dream {
                    dream = 1.0;
                }
                rev_rt = c.style.rev_rt;
                rev_damp = c.style.rev_damp;
                rev_wet = c.style.rev_wet;
                // tempo-synced echoes; not stretched by slow motion (that would bend their pitch)
                dly_t = c.style.dly_steps * c.spb;
                dly_fb = c.style.dly_fb;
                dly_wet = c.style.dly_wet;
                self.tonic = c.tonic;
                self.parent = parent_major(&c.mode);
            }
        }
        if dream > 0.0 {
            rev_rt *= 1.35;
            rev_wet *= 1.3;
            dly_fb = min(dly_fb + 0.12, 0.6);
        }
        self.rt += (rev_rt - self.rt) * k * 0.3;
        self.rev_m.set(self.rt, rev_damp);
        self.rev_wet += (rev_wet - self.rev_wet) * k;
        self.dly.dt = dly_t;
        self.dly.fb = dly_fb;
        self.dly_wet += (dly_wet - self.dly_wet) * k;
        // music low-pass: danger, choice dream, slow motion (lowest wins)
        let mut lt: f32 = 14.3;
        if self.danger {
            lt = min(lt, 9.6);
        }
        if self.slow {
            lt = min(lt, 11.2);
        }
        if dream > 0.0 {
            lt = min(lt, 10.0);
        }
        self.mlp_log += (lt - self.mlp_log) * (1.0 - exp(-(n as f32) / (0.3 * sr)));
        let q_t = if dream > 0.0 { 1.2 } else { 0.75 };
        self.mlp_q += (q_t - self.mlp_q) * k;
        for ci in 0..NC {
            let c = &mut self.comps[ci];
            if !c.on {
                continue;
            }
            c.pitch += (c.ptarget - c.pitch) * (1.0 - exp(-(n as f32) / (0.8 * sr)));
            c.cut += (c.ctarget - c.cut) * (1.0 - exp(-(n as f32) / (0.35 * sr)));
            c.lvl += (c.lvl_t - c.lvl) * (1.0 - exp(-(n as f32) / (0.4 * sr)));
            if c.style.wobble > 0.0 {
                c.wob += n as f32 * self.isr;
            }
        }
        // ---- sample-accurate event loop
        let mut pos = 0;
        loop {
            // fire everything due now
            for ci in 0..NC {
                let mut guard = 0;
                self.comps[ci].rate = self.rate;
                while self.comps[ci].on && self.comps[ci].pos <= 0.0001 && guard < 4 {
                    self.comps[ci].step(&mut self.pool, ci as u8);
                    if self.comps[ci].duck_trig {
                        self.comps[ci].duck_trig = false;
                        self.catk[ci] = 1.0;
                    }
                    guard += 1;
                }
            }
            for pi in 0..NP {
                let p = self.pool.pend[pi];
                if p.used && p.at <= self.now {
                    self.pool.pend[pi].used = false;
                    if (p.owner as usize) < NC && self.comps[p.owner as usize].on {
                        if p.kind != 0 {
                            self.pool.drum(p.owner, p.track, p.max, p.kind, p.vel, p.pan, &p.dp);
                        } else {
                            self.pool.synth(p.owner, p.track, p.max, p.patch, p.note, p.vel, p.gate, p.pan, p.bright, 0.0);
                        }
                    }
                }
            }
            for si in 0..NSP {
                let p = self.sp[si];
                if p.used && p.at <= self.now {
                    self.sp[si].used = false;
                    self.start_layer(p.id, p.layer, p.inst, p.pitch, p.gain, p.pan, p.var);
                }
            }
            if self.danger && self.heart <= 0.0 {
                self.sfx(SFX_COEUR as i32, 0.0, 1.0, 1.0);
                self.heart += 60.0 / 78.0 * sr;
            }
            if pos >= n {
                break;
            }
            // chunk until the next event
            let mut m = n - pos;
            for c in self.comps.iter() {
                if c.on {
                    m = m.min(c.until_step(self.rate).max(1));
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
            if self.danger {
                m = m.min((self.heart as usize).max(1));
            }
            self.render(pos, m);
            for c in self.comps.iter_mut() {
                if c.on {
                    c.advance(m, self.rate);
                }
            }
            self.now += m as u64;
            self.pool.now = self.now;
            if self.danger {
                self.heart -= m as f32;
            } else {
                self.heart = 0.0;
            }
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
        self.master(n);
    }

    fn render(&mut self, p0: usize, m: usize) {
        let sr = self.sr;
        let isr = self.isr;
        // per-composer gain ramps and sidechain envelopes
        for ci in 0..NC {
            let c = &mut self.comps[ci];
            if !c.on {
                continue;
            }
            let rel = exp(-isr / (0.12 * 120.0 / c.bpm));
            let depth = c.style.sc * if c.dream { 0.35 } else { 1.0 };
            let ainc = 1.0 / (0.004 * sr);
            let mut env = self.cdk[ci];
            let mut atk = self.catk[ci];
            for j in 0..m {
                if c.gain < c.gtarget {
                    c.gain = min(c.gain + c.gstep, c.gtarget);
                } else if c.gain > c.gtarget {
                    c.gain = max(c.gain - c.gstep, c.gtarget);
                }
                self.b.cg[ci][p0 + j] = c.gain * c.lvl;
                if atk > 0.0 {
                    env += ainc;
                    if env >= 1.0 {
                        env = 1.0;
                        atk = 0.0;
                    }
                } else {
                    env *= rel;
                    if env < 1e-6 {
                        env = 0.0;
                    }
                }
                self.b.cd[ci][p0 + j] = env * depth;
            }
            self.cdk[ci] = env;
            self.catk[ci] = atk;
        }
        // music voices
        let rate = self.rate;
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
            let mut pitch = c.pitch * rate;
            if c.style.wobble > 0.0 {
                pitch *= 1.0 + 0.0028 * sin2pi(c.wob * 0.53) + 0.0012 * sin2pi(c.wob * 1.37 + 0.3);
            }
            let rc = Rc { sr, isr, pitch, cut: c.cut };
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
            let muted = (self.mute >> (v.track as u32 & 31)) & 1 != 0;
            let (g0, sc, rev, dly) = (if muted { 0.0 } else { v.gain }, v.sc, v.rev, v.dly);
            let (pl, pr) = (v.pl, v.pr);
            let mono = v.mono;
            let cg = &b.cg[o];
            let cd = &b.cd[o];
            for j in 0..m {
                let mut g = g0 * cg[p0 + j] * (1.0 - sc * cd[p0 + j]);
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
        let sp = self.sfxp;
        for vi in 0..NS {
            let v = &mut self.sv[vi];
            if !v.on {
                continue;
            }
            let b = &mut self.b;
            let p = if v.l.mus > 0 { rate } else { sp };
            render_sfx(v, sr, isr, p, &mut b.tl, &mut b.tr, m);
            let (g0, rev, pl, pr, mono) = (v.gain, v.rev, v.pl, v.pr, v.mono);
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
                b.sl[p0 + j] += l * g;
                b.sr[p0 + j] += r * g;
                b.srvl[p0 + j] += l * g * rev;
                b.srvr[p0 + j] += r * g * rev;
            }
        }
    }

    fn master(&mut self, n: usize) {
        let sr = self.sr;
        let b = &mut self.b;
        // pads through the chorus, choir through formants then chorus
        self.form.update(sr, n);
        self.form.process(&mut b.hl, &mut b.hr, n);
        for i in 0..n {
            b.cl[i] += b.hl[i];
            b.cr[i] += b.hr[i];
        }
        self.cho.process(&mut b.cl, &mut b.cr, n);
        for i in 0..n {
            b.ml[i] += b.cl[i];
            b.mr[i] += b.cr[i];
        }
        // music reverb and ping-pong delay
        self.rev_m.process(&b.rvl, &b.rvr, &mut b.xl, &mut b.xr, n);
        let rw = self.rev_wet;
        for i in 0..n {
            b.ml[i] += b.xl[i] * rw;
            b.mr[i] += b.xr[i] * rw;
            b.dl[i] *= self.dly_wet;
        }
        self.dly.process(&b.dl, &mut b.ml, &mut b.mr, n);
        // music low-pass
        if self.mlp_log < 14.0 {
            let c = SvfC::new(exp2(self.mlp_log) / sr, self.mlp_q);
            for i in 0..n {
                b.ml[i] = self.mlp[0].lp(b.ml[i] + DENORM, &c);
                b.mr[i] = self.mlp[1].lp(b.mr[i] + DENORM, &c);
            }
        } else {
            self.mlp[0] = Svf { s1: 0.0, s2: 0.0 };
            self.mlp[1] = Svf { s1: 0.0, s2: 0.0 };
        }
        // the beam (nothing at all while it is silent)
        self.beam.render(sr, self.tonic, self.sfxp, &mut b.sl, &mut b.sr, &mut b.srvl, &mut b.srvr, n);
        // effects reverb
        self.rev_s.process(&b.srvl, &b.srvr, &mut b.xl, &mut b.xr, n);
        let vm = self.vm;
        let vs = self.vs;
        let duck_k = 1.0 - exp(-1.0 / (0.015 * sr));
        let lp_danger = if self.danger { db(-2.0) } else { 1.0 };
        if self.dk_t < 1e-6 {
            self.dk_t = 0.0;
        }
        if self.dk < 1e-6 {
            self.dk = 0.0;
        }
        for i in 0..n {
            self.dk_t *= self.dk_rel;
            self.dk += (self.dk_t - self.dk) * duck_k;
            let gm = vm * (1.0 - self.dk) * lp_danger;
            let l = b.ml[i] * gm + (b.sl[i] + b.xl[i] * 0.9) * vs;
            let r = b.mr[i] * gm + (b.sr[i] + b.xr[i] * 0.9) * vs;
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
