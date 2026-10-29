//! The engine: voice pools, sample-accurate scheduling of composers and delayed events, the
//! music, world and interface buses, the underwater master chain driven by depth, and the
//! events the sea and the hull produce on their own (creaks, groans, pings, the low-power beep).

use crate::amb::*;
use crate::comp::*;
use crate::dsp::*;
use crate::m::*;
use crate::sfx::*;
use crate::voice::*;

pub const NV: usize = 112;

/// The major scale whose notes the mode uses (so in-key effects never clash with the music).
fn parent_major(mode: &[i8; 7]) -> i32 {
    for off in 0..12 {
        const MAJ: [i32; 7] = [0, 2, 4, 5, 7, 9, 11];
        let ok = mode.iter().take(6).all(|&d| MAJ.iter().any(|&m| (off + m) % 12 == d as i32));
        if ok {
            return off;
        }
    }
    0
}
pub const NS: usize = 48;
pub const NC: usize = 3;
pub const NP: usize = 32;
pub const NSP: usize = 64;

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

pub const NLOG: usize = 4096;

pub struct Pool {
    pub v: [Voice; NV],
    pub sr: f32,
    pub stamp: u32,
    pub now: u64,
    pub pend: [Pend; NP],
    /// Gain lane given to the voices started now (set by the composer).
    pub g: u8,
    /// Debug note log (time in samples, owner*256+track, note or -kind, velocity).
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
            self.v[oldest].kill_slow(0.04, sr);
        }
        if free != usize::MAX {
            return free;
        }
        // steal the quietest, preferably one already fading out; drones and bass last
        let mut best = 0;
        let mut best_score = f32::MAX;
        for i in 0..NV {
            let v = &self.v[i];
            let lvl = if v.kind == K_SYNTH { v.env.lvl } else { 0.4 };
            let mut score = lvl;
            if !(v.env.stage == ENV_REL || v.kdec > 0.0) {
                score += 1.0;
            }
            let part = v.track & 31;
            if part == T_BASS || part == T_SUB || part == T_DRONE || part == T_LEAD {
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
        if self.log_on && (self.log_n as usize) < NLOG {
            self.log[self.log_n as usize] = [self.now as f32, (owner as u32 * 256 + track as u32) as f32, -(kind as f32), vel];
            self.log_n += 1;
        }
        let (sr, age, g) = (self.sr, self.stamp, self.g);
        let v = &mut self.v[i];
        v.reset_common(kind, owner, track, age, age.wrapping_mul(0x85eb_ca6b));
        v.grp = g;
        start_drum(v, kind, vel, pan, p, sr);
        let (rev, dly) = match kind {
            K_KICK => (0.06, 0.0),
            K_TOM => (0.35, 0.0),
            K_METAL => (0.5, 0.15),
            K_SHAKER => (0.2, 0.0),
            K_RISER => (0.4, 0.0),
            K_IMPACT => (0.35, 0.0),
            K_WIND => (0.5, 0.0),
            K_RIM => (0.15, 0.0),
            K_HEART => (0.08, 0.0),
            K_WHALE => (0.7, 0.2),
            K_WAVES => (0.25, 0.0),
            K_CHIRP => (0.5, 0.1),
            K_BUBBLES => (0.35, 0.0),
            _ => (0.0, 0.0),
        };
        v.rev = rev;
        v.dly = dly;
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

    pub fn release_group(&mut self, owner: u8, grp: u8) {
        for v in self.v.iter_mut() {
            if v.on && v.owner == owner && v.grp == grp {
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
    pub cm: f32,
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
    /// World bus (in the water: through the depth filter).
    pub sl: [f32; BLK],
    pub sr: [f32; BLK],
    /// Interface bus (dry).
    pub ul: [f32; BLK],
    pub ur: [f32; BLK],
    pub srvl: [f32; BLK],
    pub srvr: [f32; BLK],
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
    pub wlp: [Svf; 2],
    pub wlp_log: f32,
    pub lim: Limiter,
    /// Any voice on the choir bus (else the formant bank is skipped).
    pub choir: bool,
    pub dc: [f32; 4],
    pub vm: f32,
    pub vs: f32,
    pub vm_t: f32,
    pub vs_t: f32,
    pub lpg: f32,
    pub danger: f32,
    pub stress: f32,
    pub lowpower: bool,
    pub slow: bool,
    pub rate: f32,
    pub sfxp: f32,
    pub dk: f32,
    pub dk_t: f32,
    pub dk_rel: f32,
    pub now: u64,
    pub inst: u32,
    pub rng: Rng,
    pub rev_wet: f32,
    pub dly_wet: f32,
    pub rt: f32,
    pub srt: f32,
    pub srw: f32,
    pub peak: f32,
    pub tonic: i32,
    /// Semitones from the tonic to the major scale that contains the current mode.
    pub parent: i32,
    pub amb: Amb,
    /// Hull events: accumulated rate and the amount that triggers the next one; low-power beep timer.
    pub creak_acc: f32,
    pub creak_need: f32,
    pub beep_t: f32,
    /// Debug: parts (bit = part index) that are rendered but not heard.
    pub mute: u32,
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
        for c in self.comps.iter_mut() {
            c.on = false;
        }
        self.main = -1;
        // a big, dark hall for the music; a smaller one for the effects (it grows with depth)
        self.rev_m.init(arena, sr, 1.6, 30.0);
        self.rev_s.init(arena, sr, 1.0, 12.0);
        self.rev_s.set(1.8, 6500.0);
        self.dly.init(arena, sr, 2.0);
        self.dly.alp = 1.0 - exp(-2.0 * PI * 3200.0 / sr);
        self.cho.init(arena, sr);
        self.form.update(sr, 0);
        self.lim.init(sr);
        self.mlp_log = 14.3;
        self.wlp_log = 14.3;
        self.vm = 1.0;
        self.vs = 1.0;
        self.vm_t = 1.0;
        self.vs_t = 1.0;
        self.lpg = 1.0;
        self.rate = 1.0;
        self.sfxp = 1.0;
        self.dk_rel = decay_coef(1.6, sr);
        self.rng = Rng::new(seed);
        self.rev_wet = 1.0;
        self.dly_wet = 0.8;
        self.rt = 4.0;
        self.srt = 1.8;
        self.srw = 0.85;
        self.tonic = 9;
        self.parent = 3;
        self.amb.init(sr, seed);
        self.creak_acc = 0.0;
        self.creak_need = 0.6;
        self.beep_t = 0.0;
        self.ready = true;
    }

    // ------------------------------------------------------------ commands

    pub fn set_music(&mut self, scene: i32, zone: i32, seed: u32) {
        let sr = self.sr;
        if scene < 0 || scene > 6 {
            for c in self.comps.iter_mut() {
                if c.on && !c.dying {
                    c.dying = true;
                    c.gtarget = 0.0;
                    c.gstep = 1.0 / (2.0 * sr);
                }
            }
            self.main = -1;
            return;
        }
        let scene = scene as u8;
        let zone = zone.clamp(0, 4) as u8;
        let floor = scene == SC_DANGER;
        let real = if floor { SC_PLONGEE } else { scene };
        let mut inh: Option<Inherit> = None;
        let mut from = 255u8;
        if self.main >= 0 {
            let c = &mut self.comps[self.main as usize];
            if c.on && !c.dying {
                if c.scene == real && c.seed == seed {
                    if real == SC_PLONGEE {
                        // same dive: a zone change morphs in place, "danger" only adds the tension floor
                        c.set_zone(zone);
                        c.tens_floor = if floor { 1.0 } else { 0.0 };
                    }
                    return;
                }
                inh = Some(Inherit { tonic: c.tonic, bpm: c.bpm, motif: c.mseed });
                from = c.scene;
            }
        }
        let fade = match real {
            SC_NAUFRAGE => 0.6,
            SC_LEVIATHAN => 2.5,
            SC_REMONTEE => 3.0,
            _ => {
                if from == SC_LEVIATHAN {
                    3.5
                } else {
                    2.5
                }
            }
        };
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
        // only the descent's own scenes inherit its key
        let inherit = if matches!(real, SC_LEVIATHAN | SC_REMONTEE | SC_NAUFRAGE) && matches!(from, SC_PLONGEE | SC_LEVIATHAN | SC_REMONTEE) { inh } else { None };
        let c = &mut self.comps[slot];
        c.start(real, zone, seed, inherit, sr, self.age);
        c.tens_floor = c.tens_floor.max(if floor { 1.0 } else { 0.0 });
        c.levels(self.danger, self.lowpower);
        c.gain = if real == SC_NAUFRAGE { 0.6 } else { 0.0 };
        c.gtarget = 1.0;
        c.gstep = 1.0 / (fade * sr);
        self.main = slot as i32;
        self.tonic = c.tonic;
        self.parent = parent_major(&c.mode);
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
        self.danger = 0.0;
        self.stress = 0.0;
        self.lowpower = false;
        self.slow = false;
        self.amb.stop();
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
        if d.rp > 0.0 {
            pitch *= 1.0 + d.rp * self.rng.bi();
        }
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
                let cm = if e == 0 { 1.0 } else { powf(l.ec, e as f32) };
                if delay <= 0.0 {
                    self.start_layer(id as u8, li as u8, inst, pitch, g, p, cm);
                } else {
                    for sp in self.sp.iter_mut() {
                        if !sp.used {
                            *sp = SPend { used: true, at: self.now + (delay * self.sr) as u64, id: id as u8, layer: li as u8, inst, pitch, gain: g, pan: p, cm };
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
    fn start_layer(&mut self, id: u8, layer: u8, inst: u32, pitch: f32, gain: f32, pan: f32, cm: f32) {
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
        let t = self.tonic.rem_euclid(12);
        let roots = [mtof((72 + (self.tonic + self.parent).rem_euclid(12)) as f32), mtof((72 + t) as f32), mtof((76 + (t - 4).rem_euclid(12)) as f32)];
        let sr = self.sr;
        let d = &DEFS[id as usize];
        let v = &mut self.sv[slot];
        v.reset_common(K_SFX, 255, 0, inst, inst.wrapping_mul(0x2545_f491) ^ layer as u32);
        v.sfx = id;
        v.inst = inst;
        start_layer(v, &d.ls[layer as usize], pitch, gain, pan, &roots, cm, sr);
        v.wet = d.wet;
    }

    // ------------------------------------------------------------ the sea and the hull

    fn events(&mut self, n: usize) {
        let sr = self.sr;
        let depth = self.amb.depth;
        // the hull creaks below ~800 m, more often deeper; stress adds creaks, groans and pings.
        // The rate is integrated, so a rising stress is heard at once.
        let deep = clamp((depth - 800.0) / 3200.0, 0.0, 1.0);
        let st = self.stress;
        let mut rate = if depth > 800.0 { 1.0 / 22.0 + deep * (1.0 / 7.0 - 1.0 / 22.0) } else { 0.0 };
        rate += st * 0.9 + st * st * 0.6;
        self.creak_acc += rate * n as f32 / sr;
        if self.creak_acc >= self.creak_need {
            self.creak_acc = 0.0;
            self.creak_need = 0.35 + 1.3 * self.rng.f();
            let r = self.rng.f();
            let p_ping = 0.12 + 0.3 * st;
            let p_groan = 0.25 + 0.15 * st;
            let id = if r < p_ping {
                SFX_TINTE
            } else if r < p_ping + p_groan {
                SFX_GEMISSEMENT
            } else {
                SFX_CRAQUE
            };
            let g = min(0.45 + 0.35 * deep + 0.65 * st, 1.4);
            let pan = self.rng.bi() * 0.8;
            let pitch = 0.8 + 0.45 * self.rng.f();
            self.sfx(id as i32, pan, pitch, g);
        }
        // low power: a soft alarm pulse
        if self.lowpower {
            self.beep_t -= n as f32;
            if self.beep_t <= 0.0 {
                self.sfx(SFX_BIP as i32, 0.0, 1.0, 1.0);
                self.beep_t = 2.4 * sr;
            }
        } else {
            self.beep_t = 0.0;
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
                b.sl[i] = 0.0;
                b.sr[i] = 0.0;
                b.ul[i] = 0.0;
                b.ur[i] = 0.0;
                b.srvl[i] = 0.0;
                b.srvr[i] = 0.0;
            }
        }
        // ---- control rate
        let kn = n as f32;
        let k = 1.0 - exp(-kn / (0.05 * sr));
        self.vm += (self.vm_t - self.vm) * k;
        self.vs += (self.vs_t - self.vs) * k;
        let ks = 1.0 - exp(-kn / (0.25 * sr));
        let rate_t = if self.slow { 0.82 } else { 1.0 };
        self.rate += (rate_t - self.rate) * ks;
        let sfxp_t = if self.slow { 0.88 } else { 1.0 };
        self.sfxp += (sfxp_t - self.sfxp) * ks;
        let lpg_t = if self.lowpower { db(-3.0) } else { 1.0 };
        self.lpg += (lpg_t - self.lpg) * (1.0 - exp(-kn / (0.8 * sr)));
        let d01 = depth01(self.amb.depth);
        let mut fx = [4.0, 5000.0, 1.0, 3.0, 0.4, 0.8];
        let mut spb = 0.25 * sr;
        if self.main >= 0 {
            let c = &self.comps[self.main as usize];
            if c.on {
                fx = c.fx();
                spb = c.spb;
                self.tonic = c.tonic;
                self.parent = parent_major(&c.mode);
            }
        }
        // deeper water: longer, darker, wetter
        let rev_rt = fx[0] * (1.0 + 0.2 * d01);
        let rev_damp = fx[1] * (1.0 - 0.3 * d01);
        let rev_wet = fx[2] * (1.0 + 0.15 * d01);
        self.rt += (rev_rt - self.rt) * k * 0.3;
        self.rev_m.set(self.rt, rev_damp);
        self.rev_wet += (rev_wet - self.rev_wet) * k;
        self.dly.dt = fx[3] * spb;
        self.dly.fb = fx[4];
        self.dly_wet += (fx[5] - self.dly_wet) * k;
        let srt_t = 1.6 + 3.2 * d01;
        self.srt += (srt_t - self.srt) * k * 0.3;
        self.rev_s.set(self.srt, 6500.0 - 3500.0 * d01);
        self.srw += (0.8 + 0.5 * d01 - self.srw) * k;
        // the underwater filter: music and world darken with depth; low power and slow motion dip
        let mut lt = 14.13 - 2.6 * d01;
        if self.lowpower {
            lt = min(lt, 10.9);
        }
        if self.slow {
            lt = min(lt, 11.2);
        }
        let kf = 1.0 - exp(-kn / (0.3 * sr));
        self.mlp_log += (lt - self.mlp_log) * kf;
        let wt = 14.13 - 2.2 * d01;
        self.wlp_log += (wt - self.wlp_log) * kf;
        for ci in 0..NC {
            let c = &mut self.comps[ci];
            if !c.on {
                continue;
            }
            c.levels(self.danger, self.lowpower);
            c.pitch += (c.ptarget - c.pitch) * (1.0 - exp(-kn / (0.8 * sr)));
            c.cut += (c.ctarget - c.cut) * (1.0 - exp(-kn / (0.35 * sr)));
            c.lvl += (c.lvl_t - c.lvl) * (1.0 - exp(-kn / (0.4 * sr)));
            // lanes move at a fixed rate (power, so sqrt gives an equal-power crossfade that ends):
            // zone layers in 5 s, the tension rises in 0.8 s and lets go in 2.5 s
            for g in 0..NG {
                let secs = if g == G_TENS as usize {
                    if c.grp_t[g] > c.grp[g] {
                        0.8
                    } else {
                        2.5
                    }
                } else {
                    5.0
                };
                let step = kn / (secs * sr);
                let d = c.grp_t[g] - c.grp[g];
                c.grp[g] = if abs(d) <= step { c.grp_t[g] } else { c.grp[g] + step * if d > 0.0 { 1.0 } else { -1.0 } };
                c.gg[g] = sqrt(c.grp[g]);
            }
        }
        self.events(n);
        // ---- sample-accurate event loop
        let mut pos = 0;
        loop {
            for ci in 0..NC {
                let mut guard = 0;
                self.comps[ci].rate = self.rate;
                while self.comps[ci].on && self.comps[ci].pos <= 0.0001 && guard < 4 {
                    self.comps[ci].step(&mut self.pool, ci as u8);
                    guard += 1;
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
                    self.start_layer(p.id, p.layer, p.inst, p.pitch, p.gain, p.pan, p.cm);
                }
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
            self.render(pos, m);
            for c in self.comps.iter_mut() {
                if c.on {
                    c.advance(m, self.rate);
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
        if self.mute & (1 << 31) == 0 {
            let b = &mut self.b;
            self.amb.process(&mut b.sl, &mut b.sr, &mut b.srvl, &mut b.srvr, n);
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
            let gi = (self.pool.v[vi].grp as usize).min(NG - 1);
            // a lane that has faded away takes its voices with it
            if c.grp_t[gi] == 0.0 && c.grp[gi] <= 0.0 {
                self.pool.v[vi].kill_fast(sr);
            }
            let lane = c.gg[gi];
            let rc = Rc { sr, isr, pitch: c.pitch * rate, cut: c.cut };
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
            let (g0, rev, dly) = (if muted { 0.0 } else { v.gain * lane }, v.rev, v.dly);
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
        let sp = self.sfxp;
        for vi in 0..NS {
            let v = &mut self.sv[vi];
            if !v.on {
                continue;
            }
            let b = &mut self.b;
            let p = if v.l.mus > 0 { rate } else { sp };
            render_sfx(v, sr, isr, p, &mut b.tl, &mut b.tr, m);
            let (g0, rev, pl, pr, mono, w) = (v.gain, v.rev, v.pl, v.pr, v.mono, v.wet);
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
                b.sl[p0 + j] += l * w;
                b.sr[p0 + j] += r * w;
                b.ul[p0 + j] += l - l * w;
                b.ur[p0 + j] += r - r * w;
                b.srvl[p0 + j] += l * rev;
                b.srvr[p0 + j] += r * rev;
            }
        }
    }

    fn master(&mut self, n: usize) {
        let sr = self.sr;
        let b = &mut self.b;
        // pads through the chorus, choir through formants then chorus
        self.form.update(sr, n);
        // (skipped while the choir bus is silent)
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
        // music reverb and ping-pong delay
        self.rev_m.process(&b.rvl, &b.rvr, &mut b.xl, &mut b.xr, n);
        let rw = self.rev_wet;
        for i in 0..n {
            b.ml[i] += b.xl[i] * rw;
            b.mr[i] += b.xr[i] * rw;
            b.dl[i] *= self.dly_wet;
        }
        self.dly.process(&b.dl, &mut b.ml, &mut b.mr, n);
        // the underwater filter on the music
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
        // effects reverb, then the underwater filter on everything in the water
        self.rev_s.process(&b.srvl, &b.srvr, &mut b.xl, &mut b.xr, n);
        let srw = self.srw;
        for i in 0..n {
            b.sl[i] += b.xl[i] * srw;
            b.sr[i] += b.xr[i] * srw;
        }
        if self.wlp_log < 14.0 {
            let c = SvfC::new(exp2(self.wlp_log) / sr, 0.6);
            for i in 0..n {
                b.sl[i] = self.wlp[0].lp(b.sl[i] + DENORM, &c);
                b.sr[i] = self.wlp[1].lp(b.sr[i] + DENORM, &c);
            }
        } else {
            self.wlp[0] = Svf { s1: 0.0, s2: 0.0 };
            self.wlp[1] = Svf { s1: 0.0, s2: 0.0 };
        }
        let vm = self.vm * self.lpg;
        let vs = self.vs;
        let duck_k = 1.0 - exp(-1.0 / (0.015 * sr));
        if self.dk_t < 1e-6 {
            self.dk_t = 0.0;
        }
        if self.dk < 1e-6 {
            self.dk = 0.0;
        }
        for i in 0..n {
            self.dk_t *= self.dk_rel;
            self.dk += (self.dk_t - self.dk) * duck_k;
            let gm = vm * (1.0 - self.dk);
            let l = b.ml[i] * gm + (b.sl[i] + b.ul[i]) * vs;
            let r = b.mr[i] * gm + (b.sr[i] + b.ur[i]) * vs;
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
