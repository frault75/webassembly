//! The composer: one per playing scene. It owns a key, a mode, two progressions (A and B), the
//! dive motif written three ways (A, A' ornamented, B) and an arrangement that breathes on
//! 8-bar sections. It runs on 16th-note steps, sample-accurately, inside the audio thread.
//!
//! "plongee" is one continuous piece: the seed fixes the tonic, the tempo and the motif; the
//! zone fixes the mode (Lydian, Dorian, Aeolian, Phrygian, clusters), the progressions and the
//! instruments. A zone change re-harmonises on the next bar line while each zone's instruments
//! fade on their own gain lane, so the descent never stops or jumps. The tension layer (danger)
//! has its own lane too, on top of whatever zone is playing.

use crate::engine::Pool;
use crate::m::*;
use crate::theory::*;
use crate::voice::*;

pub const SC_BASE: u8 = 0;
pub const SC_PLONGEE: u8 = 1;
pub const SC_DANGER: u8 = 2;
pub const SC_LEVIATHAN: u8 = 3;
pub const SC_REMONTEE: u8 = 4;
pub const SC_NAUFRAGE: u8 = 5;
pub const SC_CODEX: u8 = 6;
pub const SCENE_NAMES: [&str; 7] = ["base", "plongee", "danger", "leviathan", "remontee", "naufrage", "codex"];

/// Gain lanes: 0 always on, 1..=5 the zone layers of "plongee", 6 the tension layer.
pub const NG: usize = 8;
pub const G_ALL: u8 = 0;
pub const G_TENS: u8 = 6;

// parts; a zone layer's track is part | zone << 5
pub const T_PAD: u8 = 0;
pub const T_PAD2: u8 = 1;
pub const T_BASS: u8 = 2;
pub const T_ARP: u8 = 3;
pub const T_LEAD: u8 = 4;
pub const T_BELL: u8 = 5;
pub const T_GRAIN: u8 = 6;
pub const T_PULSE: u8 = 7;
pub const T_PERC: u8 = 8;
pub const T_TEX: u8 = 9;
pub const T_EVENT: u8 = 10;
pub const T_DRONE: u8 = 11;
pub const T_SUB: u8 = 12;
pub const T_FX: u8 = 13;
pub const T_KEYS: u8 = 14;
pub const T_CEL: u8 = 15;
pub const T_TPAD: u8 = 16;
pub const T_OST: u8 = 17;
pub const T_TPULSE: u8 = 18;
pub const T_TOM: u8 = 19;
pub const T_TICK: u8 = 20;
pub const T_THIGH: u8 = 21;
pub const T_HEART: u8 = 22;
pub const T_BRASS: u8 = 23;
pub const T_CHOIR: u8 = 24;

#[inline]
pub fn zt(t: u8, z: usize) -> u8 {
    t | ((z as u8) << 5)
}

static ARP_PATS: [&[u8]; 5] = [
    &[0, 1, 2, 3, 4, 3, 2, 1], // up and down
    &[0, 2, 1, 3, 2, 4, 3, 1], // swaying
    &[0, 1, 2, 3, 4, 5, 6, 7], // rising
    &[0, 2, 4, 6, 5, 3, 1, 3],
    &[0, 3, 1, 4, 2, 5, 3, 6],
];

const ACC: [f32; 16] = [1.0, 0.55, 0.72, 0.55, 0.9, 0.55, 0.72, 0.58, 0.95, 0.55, 0.72, 0.55, 0.9, 0.55, 0.75, 0.62];

/// Arrangement templates (tier per section) for the slow scenes.
const TIERS: [[u8; 4]; 4] = [[0, 1, 2, 1], [1, 2, 2, 1], [1, 1, 2, 2], [2, 1, 2, 1]];

/// Reverb and delay per zone: rt60, damping Hz, wet, delay (16ths), feedback, delay wet.
const ZFX: [[f32; 6]; 5] = [
    [4.2, 6000.0, 1.0, 3.0, 0.42, 0.85],
    [5.2, 5000.0, 1.1, 3.0, 0.45, 0.8],
    [6.5, 4000.0, 1.2, 6.0, 0.5, 0.9],
    [8.0, 3200.0, 1.3, 6.0, 0.5, 0.8],
    [9.5, 2800.0, 1.4, 8.0, 0.55, 0.75],
];

#[derive(Clone, Copy)]
pub struct Style {
    pub gain: f32,
    pub fx: [f32; 6],
}

/// What a new composer inherits from the one it replaces (the descent keeps its key).
#[derive(Clone, Copy)]
pub struct Inherit {
    pub tonic: i32,
    pub bpm: f32,
    /// The seed of the motif: the ascent and the leviathan sing the dive's tune.
    pub motif: u32,
}

pub struct Comp {
    pub on: bool,
    pub dying: bool,
    pub scene: u8,
    pub zone: u8,
    pub zone_req: u8,
    pub seed: u32,
    /// Seed of the motif (the dive's, when this scene continues a dive).
    pub mseed: u32,
    pub gain: f32,
    pub gtarget: f32,
    pub gstep: f32,
    pub pitch: f32,
    pub ptarget: f32,
    pub cut: f32,
    pub ctarget: f32,
    pub bpm: f32,
    pub swing: f32,
    pub spb: f32,
    pub pos: f32,
    pub st: u8,
    pub bar: i32,
    pub tonic: i32,
    pub mode: [i8; 7],
    pub progs: [Prog; 2],
    pub bpc: u8,
    pub form: [u8; 4],
    pub mel: [Melody; 3],
    pub rh: [u8; 2],
    pub con: [[i32; 16]; 2],
    pub anchor: i32,
    pub seq: i32,
    pub penta: bool,
    pub tiers: [u8; 4],
    pub tier: u8,
    pub chord: Chord,
    /// Pad voicings with voice leading: one per zone, [5] for the scene's own pads.
    pub vz: [[i32; 5]; 6],
    pub nvz: [usize; 6],
    pub pad_on: [bool; 6],
    pub tex_on: [bool; 6],
    pub drone_on: [bool; 6],
    pub arp_i: u32,
    pub last_bass: f32,
    pub last_lead: f32,
    pub rng: Rng,
    pub mrng: Rng,
    pub sec_i: u8,
    pub kind: u8,
    pub bar_in: u8,
    pub cycle: u32,
    pub age: u32,
    pub rate: f32,
    pub lvl: f32,
    pub lvl_t: f32,
    pub grp: [f32; NG],
    pub grp_t: [f32; NG],
    /// Equal-power gains of the lanes (sqrt of grp), used at render.
    pub gg: [f32; NG],
    pub tens: f32,
    pub tens_floor: f32,
    pub tens_on: bool,
    pub tens_seen: u8,
    pub thin: bool,
    pub style: Style,
    /// Bars until the next rare event (whale, gull, celestial chord...).
    pub ev: [i32; 4],
}

impl Comp {
    pub fn start(&mut self, scene: u8, zone: u8, seed: u32, inh: Option<Inherit>, sr: f32, age: u32) {
        self.on = true;
        self.dying = false;
        self.scene = scene;
        self.zone = zone.min(4);
        self.zone_req = self.zone;
        self.seed = seed;
        self.gain = 0.0;
        self.gtarget = 1.0;
        self.gstep = 0.0;
        self.pitch = 1.0;
        self.ptarget = 1.0;
        self.cut = 0.8;
        self.ctarget = 0.8;
        self.swing = 0.0;
        self.st = 0;
        self.bar = 0;
        self.bpc = 2;
        self.form = [0, 0, 1, 0];
        self.penta = false;
        self.tiers = TIERS[0];
        self.tier = 0;
        self.vz = [[0; 5]; 6];
        self.nvz = [0; 6];
        self.pad_on = [false; 6];
        self.tex_on = [false; 6];
        self.drone_on = [false; 6];
        self.arp_i = 0;
        self.last_bass = 0.0;
        self.last_lead = 0.0;
        self.sec_i = 0;
        self.kind = 0;
        self.bar_in = 0;
        self.cycle = 0;
        self.age = age;
        self.pos = 0.0;
        self.rate = 1.0;
        self.lvl = 0.9;
        self.lvl_t = 0.9;
        self.grp = [0.0; NG];
        self.grp_t = [0.0; NG];
        self.gg = [0.0; NG];
        self.grp[0] = 1.0;
        self.grp_t[0] = 1.0;
        self.gg[0] = 1.0;
        self.tens = 0.0;
        self.tens_floor = 0.0;
        self.tens_on = false;
        self.tens_seen = 0;
        self.thin = false;
        self.ev = [2, 3, 5, 7];
        self.style = Style { gain: 1.0, fx: ZFX[0] };
        self.rng = Rng::new(seed.wrapping_mul(0x9e37_79b1) ^ ((scene as u32) << 20) ^ ((self.zone as u32) << 12) ^ age);
        // the motif belongs to the seed: the same run hears the same tune at every depth
        self.mseed = match inh {
            Some(i) if matches!(scene, SC_LEVIATHAN | SC_REMONTEE | SC_NAUFRAGE) => i.motif,
            _ => seed,
        };
        self.mrng = Rng::new(self.mseed ^ 0x6d2b_79f5);
        self.motif();
        let mut rng = Rng::new(seed.wrapping_mul(0x85eb_ca6b) ^ ((scene as u32) << 24));
        match scene {
            SC_BASE => self.setup_base(&mut rng),
            SC_LEVIATHAN => self.setup_leviathan(&mut rng, inh),
            SC_REMONTEE => self.setup_remontee(&mut rng, inh),
            SC_NAUFRAGE => self.setup_naufrage(inh),
            SC_CODEX => self.setup_codex(&mut rng),
            _ => {
                self.scene = SC_PLONGEE;
                self.setup_plongee(&mut rng);
            }
        }
        self.spb = sr * 60.0 / self.bpm / 4.0;
        self.write_melodies();
        if self.scene == SC_PLONGEE {
            self.grp[1 + self.zone as usize] = 1.0;
            self.gg[1 + self.zone as usize] = 1.0;
        }
        self.levels(0.0, false);
    }

    // ------------------------------------------------------------ scenes

    fn setup_plongee(&mut self, rng: &mut Rng) {
        // tonic and tempo from the seed alone: every zone of this dive shares them
        const T: [i32; 7] = [2, 4, 5, 7, 9, 10, 0];
        self.tonic = T[rng.int(7) as usize];
        self.bpm = 70.0 + rng.int(9) as f32;
        self.zone_harmony();
    }

    /// Mode and progressions of the current zone (seeded per zone, so a zone keeps its colour).
    fn zone_harmony(&mut self) {
        let z = self.zone as usize;
        let mut r = Rng::new(self.seed.wrapping_mul(0x2c1b_3c6d) ^ (z as u32 * 0x9e37));
        let (mode, a, b): ([i8; 7], Prog, Prog) = match z {
            0 => (LYDIAN, P_LYD_A[r.int(3) as usize], P_LYD_B[r.int(2) as usize]),
            1 => (DORIAN, P_DOR_A[r.int(3) as usize], P_DOR_B[r.int(2) as usize]),
            2 => (AEOLIAN, P_MIN_A[r.int(4) as usize], P_MIN_B[r.int(3) as usize]),
            3 => (PHRYGIAN, P_PHR_A[r.int(3) as usize], P_PHR_B[r.int(2) as usize]),
            _ => (PHRYGIAN, P_FOSSE_A[r.int(2) as usize], P_FOSSE_B[r.int(2) as usize]),
        };
        self.mode = mode;
        self.progs = [a, b];
        self.style = Style { gain: 1.2, fx: ZFX[z] };
    }

    fn setup_base(&mut self, rng: &mut Rng) {
        const T: [i32; 6] = [0, 2, 4, 5, 7, 9];
        self.tonic = T[rng.int(6) as usize];
        self.bpm = 88.0 + rng.int(6) as f32;
        self.swing = 0.17;
        self.mode = if rng.chance(0.4) { LYDIAN } else { IONIAN };
        let a = rng.int(4) as usize;
        let b = (a + 1 + rng.int(3) as usize) % 4;
        self.progs = [P_BASE[a], P_BASE[b]];
        self.bpc = 1;
        self.penta = true;
        self.tiers = [1, 2, 3, 2];
        self.style = Style { gain: 1.0, fx: [2.0, 7000.0, 0.55, 3.0, 0.3, 0.5] };
    }

    fn setup_leviathan(&mut self, rng: &mut Rng, inh: Option<Inherit>) {
        let (t, b) = match inh {
            Some(i) => (i.tonic, i.bpm),
            None => ([4, 2, 7, 9][rng.int(4) as usize], 72.0),
        };
        self.tonic = t;
        self.bpm = b;
        self.mode = PHRYGIAN;
        self.progs = [P_LEV_A[rng.int(2) as usize], P_LEV_B[rng.int(2) as usize]];
        self.tens_floor = 0.62;
        self.tiers = [1, 2, 2, 2];
        self.style = Style { gain: 1.0, fx: [7.5, 3000.0, 1.3, 6.0, 0.45, 0.6] };
    }

    fn setup_remontee(&mut self, rng: &mut Rng, inh: Option<Inherit>) {
        let (t, b) = match inh {
            Some(i) => (i.tonic, i.bpm),
            None => ([2, 4, 7, 9][rng.int(4) as usize], 76.0),
        };
        self.tonic = t;
        self.bpm = clamp(b * 1.08, 74.0, 86.0);
        self.mode = IONIAN;
        self.progs = [P_REM_A[rng.int(3) as usize], P_REM_B[rng.int(2) as usize]];
        self.bpc = 1;
        self.form = [0, 0, 1, 1];
        self.tiers = [0, 1, 2, 2];
        self.style = Style { gain: 1.0, fx: [4.5, 5500.0, 1.05, 3.0, 0.42, 0.8] };
    }

    fn setup_naufrage(&mut self, inh: Option<Inherit>) {
        self.tonic = inh.map(|i| i.tonic).unwrap_or(9);
        self.bpm = 60.0;
        self.mode = AEOLIAN;
        self.progs = [P_NAUF[0], P_NAUF[1]];
        self.tiers = [1, 1, 1, 1];
        self.style = Style { gain: 1.0, fx: [8.0, 2500.0, 1.35, 6.0, 0.5, 0.6] };
        self.cut = 0.7;
        self.ctarget = 0.55;
    }

    fn setup_codex(&mut self, rng: &mut Rng) {
        const T: [i32; 6] = [0, 2, 3, 5, 7, 8];
        self.tonic = T[rng.int(6) as usize];
        self.bpm = 63.0 + rng.int(5) as f32;
        self.mode = if rng.chance(0.5) { LYDIAN } else { IONIAN };
        let a = rng.int(3) as usize;
        self.progs = [P_CODEX[a], P_CODEX[(a + 1 + rng.int(2) as usize) % 3]];
        self.style = Style { gain: 1.6, fx: [3.2, 6000.0, 0.85, 3.0, 0.38, 0.7] };
    }

    // ------------------------------------------------------------ motif and melodies

    /// The motif: two slow two-bar rhythms and their contours, in scale degrees.
    fn motif(&mut self) {
        let mut r = self.mrng;
        let a = r.int(5) as usize;
        let b = (a + 1 + r.int(4) as usize) % 5;
        let mut ca = [0i32; 16];
        let mut cb = [0i32; 16];
        contour(&mut r, RH_SLOW[a].len(), &mut ca);
        contour(&mut r, RH_SLOW[b].len(), &mut cb);
        self.rh = [a as u8, b as u8];
        self.con = [ca, cb];
        self.seq = [1, -1, 2, -2][r.int(4) as usize];
        self.anchor = [2, 4, 4, 7][r.int(4) as usize];
        self.mrng = r;
    }

    fn write_melodies(&mut self) {
        let mut r = Rng::new(self.mseed ^ 0x51ed_270b ^ self.cycle.wrapping_mul(0x632b_e5ab));
        let ra = RH_SLOW[self.rh[0] as usize % 5];
        let rb = RH_SLOW[self.rh[1] as usize % 5];
        let (ca, cb) = (self.con[0], self.con[1]);
        let mk = |rng: &mut Rng, rh: &'static [(u8, u8)], c: &[i32; 16], p: &Prog, an: i32, sq: i32, orn: bool, s: &Comp| -> Melody {
            write_section(rng, &SecSpec { rhythm: rh, contour: c, prog: p, bpc: s.bpc, mode: &s.mode, tonic: s.tonic, anchor: an, seq: sq, ornament: orn })
        };
        let m0 = mk(&mut r, ra, &ca, &self.progs[0], self.anchor, self.seq, false, self);
        let m1 = mk(&mut r, ra, &ca, &self.progs[0], self.anchor, self.seq, true, self);
        let m2 = mk(&mut r, rb, &cb, &self.progs[1], self.anchor + 2, -self.seq, false, self);
        self.mel = [m0, m1, m2];
        if self.penta {
            for m in self.mel.iter_mut() {
                for i in 0..m.n as usize {
                    m.notes[i].pitch = penta(m.notes[i].pitch as i32, self.tonic).clamp(36, 100) as u8;
                }
            }
        }
    }

    fn mel_index(&self) -> usize {
        if self.kind == 1 {
            2
        } else if self.sec_i == 3 {
            1
        } else {
            0
        }
    }

    // ------------------------------------------------------------ control (engine, per block)

    /// Lane targets from the tension and the low-power state.
    pub fn levels(&mut self, danger: f32, lowpower: bool) {
        self.thin = lowpower;
        let tension_ok = self.scene == SC_PLONGEE || self.scene == SC_LEVIATHAN;
        self.tens = if tension_ok { max(danger, self.tens_floor) } else { 0.0 };
        let t = if self.scene == SC_PLONGEE { self.tens } else { 0.0 };
        // the music gives way to the tension, and thins out on low power
        let duck = (1.0 - 0.4 * t) * if lowpower { 0.7 } else { 1.0 };
        for z in 0..5 {
            self.grp_t[1 + z] = if self.scene == SC_PLONGEE && z == self.zone_req as usize { duck } else { 0.0 };
        }
        self.grp_t[G_ALL as usize] = if lowpower { 0.75 } else { 1.0 };
        self.grp_t[G_TENS as usize] = self.tens;
    }

    pub fn set_zone(&mut self, z: u8) {
        self.zone_req = z.min(4);
    }

    /// Reverb and delay settings, blended across the zone lanes while they crossfade.
    pub fn fx(&self) -> [f32; 6] {
        if self.scene != SC_PLONGEE {
            return self.style.fx;
        }
        let mut o = [0.0f32; 6];
        let mut tot = 0.0;
        for z in 0..5 {
            let w = self.grp[1 + z];
            if w > 0.001 {
                for k in 0..6 {
                    o[k] += ZFX[z][k] * w;
                }
                tot += w;
            }
        }
        if tot < 0.001 {
            return ZFX[self.zone_req as usize];
        }
        for v in o.iter_mut() {
            *v /= tot;
        }
        o
    }

    fn zone_alive(&self, z: usize) -> bool {
        self.scene == SC_PLONGEE && (self.grp_t[1 + z] > 0.0 || self.grp[1 + z] > 0.12)
    }

    // ------------------------------------------------------------ timing

    /// Samples until the next 16th at the given tempo rate.
    pub fn until_step(&self, rate: f32) -> usize {
        let n = self.pos / max(rate, 0.05);
        if n <= 0.0 {
            0
        } else {
            (n + 0.999) as usize
        }
    }
    /// Advance by `n` samples; true when a step is due.
    pub fn advance(&mut self, n: usize, rate: f32) -> bool {
        self.pos -= n as f32 * rate;
        self.pos <= 0.0001
    }
    fn next_len(&self) -> f32 {
        let sw = self.swing * self.spb;
        if self.st % 2 == 1 {
            self.spb + sw
        } else {
            self.spb - sw
        }
    }

    // ------------------------------------------------------------ the step

    /// One 16th note. `owner` is this composer's slot in the engine.
    pub fn step(&mut self, pool: &mut Pool, owner: u8) {
        let s = self.st;
        let spb_nominal = self.spb;
        self.spb = spb_nominal / max(self.rate, 0.3);
        if s == 0 {
            self.bar_start(pool, owner);
        }
        match self.scene {
            SC_PLONGEE => {
                for z in 0..5 {
                    if self.zone_alive(z) {
                        pool.g = 1 + z as u8;
                        self.zone_step(pool, owner, z, s);
                    }
                }
            }
            SC_BASE => self.base_step(pool, owner, s),
            SC_LEVIATHAN => self.lev_step(pool, owner, s),
            SC_REMONTEE => self.rem_step(pool, owner, s),
            SC_NAUFRAGE => self.nauf_step(pool, owner, s),
            _ => self.codex_step(pool, owner, s),
        }
        pool.g = G_ALL;
        self.tension_step(pool, owner, s);
        pool.g = G_ALL;
        self.spb = spb_nominal;
        self.pos += self.next_len();
        self.st += 1;
        if self.st >= 16 {
            self.st = 0;
            self.bar += 1;
        }
    }

    fn bar_start(&mut self, pool: &mut Pool, owner: u8) {
        let b = self.bar.max(0) as u32;
        self.sec_i = ((b / 8) % 4) as u8;
        self.kind = self.form[self.sec_i as usize];
        self.bar_in = (b % 8) as u8;
        let cycle = b / 32;
        if cycle != self.cycle {
            self.cycle = cycle;
            self.tiers = TIERS[1 + self.rng.int(3) as usize];
            if self.scene == SC_BASE {
                self.tiers = [[2, 3, 3, 2], [1, 2, 3, 3], [2, 2, 3, 1]][self.rng.int(3) as usize];
            }
            // the motif returns with new ornaments
            self.write_melodies();
        }
        if self.scene == SC_PLONGEE && self.zone_req != self.zone {
            // the harmony follows the new zone on the bar line; its instruments are already fading in
            self.zone = self.zone_req;
            self.zone_harmony();
            self.write_melodies();
        }
        self.tier = self.tiers[self.sec_i as usize & 3];
        if self.scene == SC_NAUFRAGE {
            self.tier = 1;
        }
        self.chord = self.progs[self.kind as usize][((self.bar_in / self.bpc) % 4) as usize];
        let t = self.tier.min(3) as usize;
        self.lvl_t = self.style.gain * [0.84, 0.93, 1.0, 1.0][t];
        // slow filter motion: an arc over 16 bars on top of the arrangement
        if self.scene != SC_NAUFRAGE {
            let arc = sin2pi(self.bar as f32 / 16.0);
            self.ctarget = [0.72, 0.86, 1.0, 1.08][t] * (1.0 + 0.14 * arc);
        }
        for e in self.ev.iter_mut() {
            *e -= 1;
        }
        match self.scene {
            SC_PLONGEE => {
                for z in 0..5 {
                    pool.g = 1 + z as u8;
                    if self.zone_alive(z) {
                        self.zone_bar(pool, owner, z);
                    } else if self.pad_on[z] || self.tex_on[z] || self.drone_on[z] {
                        pool.release_group(owner, 1 + z as u8);
                        self.pad_on[z] = false;
                        self.tex_on[z] = false;
                        self.drone_on[z] = false;
                    }
                }
            }
            SC_BASE => self.base_bar(pool, owner),
            SC_LEVIATHAN => self.lev_bar(pool, owner),
            SC_REMONTEE => self.rem_bar(pool, owner),
            SC_NAUFRAGE => self.nauf_bar(pool, owner),
            _ => self.codex_bar(pool, owner),
        }
        pool.g = G_ALL;
        self.tension_bar(pool, owner);
        pool.g = G_ALL;
    }

    // ------------------------------------------------------------ building blocks

    fn chord_start(&self) -> bool {
        self.bar_in % self.bpc == 0
    }

    /// Voice-led pad on `slot` (a zone, or 5 for the scene). Retriggers only changed notes.
    #[allow(clippy::too_many_arguments)]
    fn pad(&mut self, pool: &mut Pool, owner: u8, slot: usize, track: u8, patch: u8, center: i32, vel: f32, bright: f32, ch: Chord, force: bool) {
        if !force && self.pad_on[slot] && !self.chord_start() {
            return;
        }
        let mut v = [0i32; 5];
        let k = voicing(&self.vz[slot], self.nvz[slot], ch, self.tonic, center, &mut v);
        pool.release_except(owner, track, &v[..k]);
        for &n in &v[..k] {
            if !pool.has_note(owner, track, n as f32) {
                pool.synth(owner, track, 8, patch, n as f32, vel, i32::MAX, 0.0, bright, 0.0);
            }
        }
        self.vz[slot] = v;
        self.nvz[slot] = k;
        self.pad_on[slot] = true;
    }

    fn fold(n: i32, lo: i32) -> i32 {
        let mut n = n;
        while n < lo {
            n += 12;
        }
        while n >= lo + 12 {
            n -= 12;
        }
        n
    }

    #[allow(clippy::too_many_arguments)]
    fn arp_note(&mut self, pool: &mut Pool, owner: u8, track: u8, patch: u8, lo: i32, pat: usize, vel: f32, every: u8, s: u8, pan: f32, penta_: bool) {
        let mut tones = [0i32; 8];
        let k = arp_tones(self.chord, self.tonic, lo, &mut tones);
        let p = ARP_PATS[pat % ARP_PATS.len()];
        let idx = p[self.arp_i as usize % p.len()] as usize % k;
        self.arp_i += 1;
        let mut note = tones[idx];
        if penta_ {
            note = penta(note, self.tonic);
        }
        let pn = if self.arp_i % 2 == 0 { -pan } else { pan };
        let gate = (self.spb * every as f32 * 0.7) as i32;
        let v = vel * (ACC[s as usize] * 0.3 + 0.7);
        pool.synth(owner, track, 6, patch, note as f32, v, gate, pn, 1.0, 0.0);
    }

    #[allow(clippy::too_many_arguments)]
    fn bass_pat(&mut self, pool: &mut Pool, owner: u8, track: u8, patch: u8, pat: &[u8; 16], lo: i32, s: u8, vel: f32) {
        let c = pat[s as usize];
        if c == b'.' || c == b'-' {
            return;
        }
        let mut ties = 0;
        while (s as usize) + 1 + ties < 16 && pat[s as usize + 1 + ties] == b'-' {
            ties += 1;
        }
        let gate = ((ties + 1) as f32 + 0.25) * self.spb * if ties == 0 { 0.6 } else { 1.0 };
        let root = Self::fold(self.tonic + self.chord.0 as i32, lo);
        let note = match c {
            b'O' => root + 12,
            b'F' => root + 7,
            b'A' => {
                // approach the next chord's root by a step
                let nb = self.bar_in as i32 + 1;
                let nc = if nb >= 8 { self.progs[self.form[(self.sec_i as usize + 1) % 4] as usize][0] } else { self.progs[self.kind as usize][((nb / self.bpc as i32) % 4) as usize] };
                let nr = Self::fold(self.tonic + nc.0 as i32, lo);
                // a scale step next to the next root, from the side we are on
                let step = |from: i32, dir: i32| -> i32 {
                    let mut m = from + dir;
                    for _ in 0..3 {
                        if self.mode.contains(&(pc(m - self.tonic) as i8)) {
                            return m;
                        }
                        m += dir;
                    }
                    from + dir
                };
                if nr == root {
                    root + 7
                } else if nr > root {
                    step(nr, -1)
                } else {
                    step(nr, 1)
                }
            }
            _ => root,
        };
        pool.release(owner, track);
        let v = vel * (ACC[s as usize] * 0.25 + 0.75);
        pool.synth(owner, track, 3, patch, note as f32, v, gate as i32, 0.0, 1.0, self.last_bass);
        self.last_bass = note as f32;
    }

    /// The motif. `segs`: bit mask of the two-bar segments to play (call, response, call, answer).
    #[allow(clippy::too_many_arguments)]
    fn melody(&mut self, pool: &mut Pool, owner: u8, track: u8, patch: u8, transpose: i32, segs: u8, vel: f32, s: u8, legato: bool) {
        if self.sec_i == 0 {
            return; // the first section of every cycle breathes
        }
        let at = self.bar_in as u32 * 16 + s as u32;
        if segs & (1 << (at / 32)) == 0 {
            return;
        }
        let mi = self.mel_index();
        for i in 0..self.mel[mi].n as usize {
            let note = self.mel[mi].notes[i];
            if note.st as u32 != at {
                continue;
            }
            let gate = (note.len as f32 * self.spb * 0.92) as i32;
            let p = (note.pitch as i32 + transpose) as f32;
            if legato {
                pool.release(owner, track);
            }
            let pan = if i % 2 == 0 { -0.18 } else { 0.18 };
            let from = if legato { self.last_lead } else { 0.0 };
            pool.synth(owner, track, 4, patch, p, vel, gate, pan, 1.0, from);
            self.last_lead = p;
        }
    }

    fn grain(&mut self, pool: &mut Pool, owner: u8, track: u8, patch: u8, lo: i32, vel: f32) {
        let mut tones = [0i32; 8];
        let k = arp_tones(self.chord, self.tonic, lo, &mut tones);
        let mut n = tones[self.rng.int(k as u32) as usize] + if self.rng.chance(0.3) { 12 } else { 0 };
        while n > 96 {
            n -= 12; // sparkles, never shrill
        }
        let pan = self.rng.bi() * 0.8;
        let v = vel * (0.55 + 0.45 * self.rng.f());
        pool.synth(owner, track, 6, patch, n as f32, v, (self.spb * 2.0) as i32, pan, 1.0, 0.0);
    }

    fn soft_kick(&mut self, pool: &mut Pool, owner: u8, track: u8, vel: f32) {
        let mut fe = mtof((24 + self.tonic.rem_euclid(12)) as f32);
        if fe < 42.0 {
            fe *= 1.5;
        }
        pool.drum(owner, track, 2, K_KICK, 0.3 * vel, 0.0, &[fe, fe * 2.0, 0.035, 0.32, 0.0, 0.9]);
    }

    fn shaker(&mut self, pool: &mut Pool, owner: u8, track: u8, vel: f32, pan: f32) {
        pool.drum(owner, track, 3, K_SHAKER, 0.15 * vel, pan, &[0.045, 4800.0, 0.0, 0.0, 0.0, 0.0]);
    }

    /// A held note (drone) that stays until released.
    fn hold(&mut self, pool: &mut Pool, owner: u8, track: u8, patch: u8, note: i32, vel: f32) {
        if !pool.has_note(owner, track, note as f32) {
            pool.release(owner, track);
            pool.synth(owner, track, 2, patch, note as f32, vel, i32::MAX, 0.0, 1.0, 0.0);
        }
    }

    fn whale(&mut self, pool: &mut Pool, owner: u8, track: u8, lo: i32, vel: f32, dur: f32) {
        let mut tones = [0i32; 8];
        let k = arp_tones(self.chord, self.tonic, lo, &mut tones);
        let n0 = tones[self.rng.int(k.min(4) as u32) as usize];
        let up = [2, 3, 5, 7][self.rng.int(4) as usize];
        let f0 = mtof(n0 as f32);
        let f1 = mtof((n0 + up) as f32);
        let f2 = mtof((n0 - [0, 2, 5][self.rng.int(3) as usize]) as f32);
        let pan = self.rng.bi() * 0.7;
        let i = pool.drum(owner, track, 2, K_WHALE, vel, pan, &[f0, f1, f2, dur, 380.0 + 300.0 * self.rng.f(), 0.25]);
        pool.v[i].rev = 0.55;
        pool.v[i].dly = 0.2;
    }

    // ------------------------------------------------------------ plongee: the zones

    fn zone_bar(&mut self, pool: &mut Pool, owner: u8, z: usize) {
        let ch = self.chord;
        let t = self.tier;
        match z {
            0 => {
                self.pad(pool, owner, 0, zt(T_PAD, 0), P_PAD_GLASS, 64, 0.9, 1.0, ch, false);
                if !self.tex_on[0] {
                    pool.drum(owner, zt(T_TEX, 0), 1, K_BUBBLES, 0.05, 0.0, &[2.5, 950.0, 0.8, 0.025, 0.6, 0.0]);
                    self.tex_on[0] = true;
                }
            }
            1 => {
                self.pad(pool, owner, 1, zt(T_PAD, 1), P_PAD_SWAY, 60, 0.9, 1.0, ch, false);
                if !self.tex_on[1] {
                    pool.drum(owner, zt(T_TEX, 1), 1, K_WIND, 0.055, 0.0, &[420.0, 3.0, 3.0, 1.2, 0.8, 0.0]);
                    self.tex_on[1] = true;
                }
            }
            2 => {
                self.pad(pool, owner, 2, zt(T_PAD, 2), P_PAD_DARK, 57, 0.9, 1.0, ch, false);
                if !self.tex_on[2] {
                    pool.drum(owner, zt(T_TEX, 2), 1, K_WIND, 0.065, 0.0, &[300.0, 3.0, 3.0, 1.4, 0.7, 0.0]);
                    self.tex_on[2] = true;
                }
                // a long sub under each chord
                if self.chord_start() {
                    let r = Self::fold(self.tonic + ch.0 as i32, 33);
                    pool.release(owner, zt(T_SUB, 2));
                    pool.synth(owner, zt(T_SUB, 2), 2, P_SUB, r as f32, 0.4, (self.spb * 16.0 * self.bpc as f32 * 0.95) as i32, 0.0, 1.0, 0.0);
                }
            }
            3 => {
                self.pad(pool, owner, 3, zt(T_PAD, 3), P_PAD_DEEP, 50, 0.9, 1.0, ch, false);
                // drones: the tonic and its fifth, held through every chord
                let r = Self::fold(self.tonic, 33);
                self.hold(pool, owner, zt(T_SUB, 3), P_SUB, r, 0.45);
                self.hold(pool, owner, zt(T_DRONE, 3), P_DRONE, r + 19, 0.6);
                self.drone_on[3] = true;
                if !self.tex_on[3] {
                    pool.drum(owner, zt(T_TEX, 3), 1, K_WIND, 0.075, 0.0, &[180.0, 4.0, 4.0, 1.6, 0.6, 0.0]);
                    self.tex_on[3] = true;
                }
                // a whale-like call, now and then
                if self.ev[0] <= 0 {
                    let d = 2.6 + 1.4 * self.rng.f();
                    self.whale(pool, owner, zt(T_EVENT, 3), 46, 0.06, d);
                    self.ev[0] = 3 + self.rng.int(4) as i32;
                }
                // a deep bell, rarely
                if t >= 1 && self.bar_in % 4 == 2 && self.rng.chance(0.35) {
                    let mut tones = [0i32; 8];
                    let k = arp_tones(ch, self.tonic, 57, &mut tones);
                    let n = tones[self.rng.int(k.min(3) as u32) as usize];
                    let pan = self.rng.bi() * 0.6;
                    pool.synth(owner, zt(T_BELL, 3), 3, P_BELL_DEEP, n as f32, 0.55, (self.spb * 12.0) as i32, pan, 0.8, 0.0);
                }
            }
            _ => {
                self.pad(pool, owner, 4, zt(T_PAD, 4), P_PAD_CLUSTER, 55, 0.9, 1.0, ch, false);
                let r = Self::fold(self.tonic, 26);
                self.hold(pool, owner, zt(T_SUB, 4), P_SUB, r, 0.5);
                self.hold(pool, owner, zt(T_DRONE, 4), P_DRONE, r + 12, 0.6);
                self.drone_on[4] = true;
                if !self.tex_on[4] {
                    pool.drum(owner, zt(T_TEX, 4), 1, K_WIND, 0.08, 0.0, &[125.0, 4.0, 4.0, 1.8, 0.5, 0.0]);
                    self.tex_on[4] = true;
                }
                // the rare celestial chord: something vast and bright, far above
                if self.bar_in == 4 && (self.sec_i == 1 || self.sec_i == 3) && self.rng.chance(0.65) {
                    let cc = CELESTIAL[self.rng.int(4) as usize];
                    let mut v = [0i32; 5];
                    let k = voicing(&self.vz[5], self.nvz[5], cc, self.tonic, 76, &mut v);
                    let gate = (self.spb * 16.0 * 3.0) as i32;
                    for &n in &v[..k] {
                        pool.synth(owner, zt(T_CEL, 4), 8, P_CELESTIAL, n as f32, 0.4, gate, 0.0, 1.0, 0.0);
                        pool.synth(owner, zt(T_CHOIR, 4), 8, P_CHOIR, (n - 12) as f32, 0.25, gate, 0.0, 0.8, 0.0);
                    }
                    self.vz[5] = v;
                    self.nvz[5] = k;
                }
                // distant metal, groaning
                if t >= 1 && self.rng.chance(0.18) {
                    let f = 55.0 + 50.0 * self.rng.f();
                    let pan = self.rng.bi() * 0.8;
                    let i = pool.drum(owner, zt(T_EVENT, 4), 2, K_METAL, 0.1, pan, &[f, 1.414, 4.0, 3.0, 0.0, 0.0]);
                    pool.v[i].rev = 0.7;
                }
                if self.ev[1] <= 0 {
                    let d = 3.5 + 1.5 * self.rng.f();
                    self.whale(pool, owner, zt(T_EVENT, 4), 38, 0.05, d);
                    self.ev[1] = 6 + self.rng.int(5) as i32;
                }
                if self.bar_in == 0 && self.sec_i % 2 == 0 {
                    pool.drum(owner, zt(T_FX, 4), 1, K_IMPACT, 0.3, 0.0, &[50.0, 24.0, 3.5, 0.06, 0.0, 0.0]);
                }
            }
        }
    }

    fn zone_step(&mut self, pool: &mut Pool, owner: u8, z: usize, s: u8) {
        let t = self.tier;
        let thin = self.thin || self.tens > 0.6;
        let mel_on = self.sec_i != 0 && t >= 1;
        match z {
            0 => {
                // Récif: glass bells arpeggiated, a light pulse, sparkles
                let every = if t == 0 || thin { 4 } else { 2 };
                if s % every == 0 {
                    let v = if mel_on { 0.55 } else { 0.75 };
                    self.arp_note(pool, owner, zt(T_ARP, 0), P_ARP_GLASS, 57, 0, v, every, s, 0.45, false);
                    if t >= 2 && !thin && s % 4 == 2 && self.rng.chance(0.25) {
                        // a 16th flourish
                        let mut tones = [0i32; 8];
                        let k = arp_tones(self.chord, self.tonic, 69, &mut tones);
                        let n = tones[self.rng.int(k as u32) as usize];
                        pool.later((self.spb) as u32, owner, zt(T_ARP, 0), 6, P_ARP_GLASS, n as f32, 0.45, (self.spb * 1.2) as i32, -0.3, 1.0);
                    }
                }
                if t >= 1 {
                    self.bass_pat(pool, owner, zt(T_BASS, 0), P_BASS_ROUND, b"R-------F-------", 36, s, 0.75);
                }
                let pm: u16 = [0x0001, 0x0101, 0x1111][t.min(2) as usize];
                if pm & (1 << s) != 0 {
                    self.soft_kick(pool, owner, zt(T_PULSE, 0), 0.55 + 0.25 * ACC[s as usize]);
                }
                if t >= 2 && !thin && s % 2 == 0 {
                    let v = if s % 4 == 2 { 0.9 } else { 0.5 };
                    self.shaker(pool, owner, zt(T_PERC, 0), v, 0.3);
                }
                if mel_on {
                    self.melody(pool, owner, zt(T_LEAD, 0), P_BELL, 0, 0xF, 0.8, s, false);
                }
                if !thin && s % 2 == 1 && self.rng.chance(0.1 + 0.05 * t as f32) {
                    self.grain(pool, owner, zt(T_GRAIN, 0), P_GRAIN, 76, 0.8);
                }
            }
            1 => {
                // Pente: swaying marimba, flowing bass, a flute-like line
                let every = if t == 0 || thin { 4 } else { 2 };
                if s % every == 0 {
                    let v = if mel_on { 0.6 } else { 0.8 };
                    self.arp_note(pool, owner, zt(T_ARP, 1), P_MARIMBA, 55, 1, v, every, s, 0.4, false);
                }
                if t >= 1 {
                    self.bass_pat(pool, owner, zt(T_BASS, 1), P_BASS_ROUND, b"R-------F---O---", 33, s, 0.75);
                    if s == 0 || s == 8 {
                        self.soft_kick(pool, owner, zt(T_PULSE, 1), if s == 0 { 0.75 } else { 0.55 });
                    }
                }
                if t >= 2 && !thin && s % 4 == 2 {
                    self.shaker(pool, owner, zt(T_PERC, 1), 0.7, if s % 8 == 2 { -0.35 } else { 0.35 });
                }
                if mel_on {
                    self.melody(pool, owner, zt(T_LEAD, 1), P_LEAD_SOFT, 0, 0xF, 0.85, s, true);
                }
                if !thin && t >= 2 && s % 4 == 3 && self.rng.chance(0.08) {
                    self.grain(pool, owner, zt(T_GRAIN, 1), P_GRAIN, 72, 0.7);
                }
            }
            2 => {
                // Crépuscule: a slow pulse and distant bells
                if t >= 1 && (s == 0 || (t >= 2 && s == 8)) {
                    let r = Self::fold(self.tonic + self.chord.0 as i32, 36);
                    let v = if s == 0 { 0.7 } else { 0.45 };
                    pool.synth(owner, zt(T_PULSE, 2), 2, P_PULSE, r as f32, v, (self.spb * 3.0) as i32, 0.0, 1.0, 0.0);
                }
                let first = s == 0 && self.bar_in % 2 == 0 && self.rng.chance(0.75);
                let second = s == 10 && !thin && self.rng.chance(0.22);
                if (first || second) && !mel_on {
                    let mut tones = [0i32; 8];
                    let k = arp_tones(self.chord, self.tonic, 67, &mut tones);
                    let n = tones[[1usize, 2, 3, 2][self.rng.int(4) as usize] % k];
                    let pan = self.rng.bi() * 0.6;
                    pool.synth(owner, zt(T_BELL, 2), 6, P_BELL_DEEP, n as f32, if first { 0.7 } else { 0.45 }, (self.spb * 8.0) as i32, pan, 1.0, 0.0);
                }
                if mel_on {
                    self.melody(pool, owner, zt(T_LEAD, 2), P_BELL_DEEP, 0, 0b0101, 0.75, s, false);
                }
            }
            3 => {
                // Abysses: a slow heartbeat; the motif, rarely, as a voice in the dark
                if s == 0 || s == 8 {
                    let v = if t == 0 { 0.4 } else { 0.55 };
                    let mut f = mtof((24 + self.tonic.rem_euclid(12)) as f32);
                    if f < 40.0 {
                        f *= 1.5;
                    }
                    pool.drum(owner, zt(T_HEART, 3), 2, K_HEART, 0.45 * v, 0.0, &[f, 0.27, 0.22, 0.6, 0.0, 0.0]);
                }
                if t >= 2 {
                    self.melody(pool, owner, zt(T_LEAD, 3), P_LEAD_WHALE, -12, 0b0001, 0.8, s, true);
                }
            }
            _ => {
                // Fosse: alien grains drifting
                if s % 4 == 0 && !thin && self.rng.chance(0.13) {
                    let lo = 60 + 12 * self.rng.int(2) as i32;
                    self.grain(pool, owner, zt(T_GRAIN, 4), P_GRAIN_ALIEN, lo, 0.9);
                }
            }
        }
    }

    // ------------------------------------------------------------ danger: the tension layer

    fn tension_bar(&mut self, pool: &mut Pool, owner: u8) {
        if !(self.scene == SC_PLONGEE || self.scene == SC_LEVIATHAN) {
            return;
        }
        let x = self.tens;
        let lvl: u8 = if x < 0.02 {
            0
        } else if x < 0.5 {
            1
        } else if x < 0.8 {
            2
        } else {
            3
        };
        pool.g = G_TENS;
        if lvl == 0 {
            if self.tens_on {
                pool.release(owner, T_TPAD);
                pool.release(owner, T_THIGH);
                self.tens_on = false;
            }
            self.tens_seen = 0;
            return;
        }
        if !self.tens_on || lvl != self.tens_seen || self.bar_in % 4 == 0 {
            // low strings on the tonic and its fifth; the flat ninth creeps in as danger grows
            let r = Self::fold(self.tonic, 36);
            let mut notes = [r, r + 7, r + 12, r + 13];
            let k = if lvl >= 2 { 4 } else { 3 };
            if lvl < 2 {
                notes[3] = 0;
            }
            pool.release_except(owner, T_TPAD, &notes[..k]);
            for &n in &notes[..k] {
                if !pool.has_note(owner, T_TPAD, n as f32) {
                    pool.synth(owner, T_TPAD, 6, P_STRINGS, n as f32, 0.55, i32::MAX, 0.0, 0.9 + 0.3 * x, 0.0);
                }
            }
            if lvl >= 3 {
                let hi = [r + 36, r + 37];
                pool.release_except(owner, T_THIGH, &hi);
                for &n in &hi {
                    if !pool.has_note(owner, T_THIGH, n as f32) {
                        pool.synth(owner, T_THIGH, 4, P_STRINGS_HI, n as f32, 0.8, i32::MAX, 0.0, 1.0, 0.0);
                    }
                }
            } else {
                pool.release(owner, T_THIGH);
            }
        }
        if lvl >= 2 && self.bar_in % 4 == 0 {
            // a swell that rises over four bars
            let d = 4.0 * 16.0 * self.spb / pool.sr;
            let f = mtof((Self::fold(self.tonic, 48)) as f32);
            pool.drum(owner, T_FX, 2, K_RISER, 0.11, 0.0, &[220.0, 2600.0, d, 0.2, f, 0.0]);
        }
        self.tens_on = true;
        self.tens_seen = lvl;
    }

    fn tension_step(&mut self, pool: &mut Pool, owner: u8, s: u8) {
        if !(self.scene == SC_PLONGEE || self.scene == SC_LEVIATHAN) {
            return;
        }
        let x = self.tens;
        if x < 0.3 {
            return;
        }
        pool.g = G_TENS;
        let root = Self::fold(self.tonic, 38);
        // the ostinato: eighths, sixteenths at full danger; a semitone that will not resolve
        let every: u8 = if x > 0.8 { 1 } else { 2 };
        if s % every == 0 {
            const OST: [[i32; 8]; 2] = [[0, 0, 12, 0, 1, 0, 12, 0], [0, 0, 12, 0, 8, 7, 1, 0]];
            let pat = OST[(self.bar_in % 4 == 3) as usize];
            let i = ((s / every) as usize + if every == 1 { (self.bar_in as usize & 1) * 16 } else { 0 }) % 8;
            let n = root + pat[i];
            let v = (0.55 + 0.35 * ACC[s as usize]) * (0.6 + 0.4 * x);
            let pan = if (s / every) % 2 == 0 { -0.15 } else { 0.15 };
            pool.synth(owner, T_OST, 3, P_SPICCATO, n as f32, v, (self.spb * every as f32 * 0.7) as i32, pan, 0.8 + 0.4 * x, 0.0);
        }
        // rising pulses: one per beat, louder through each four-bar phrase
        if x > 0.55 && s % 4 == 0 {
            let k = (self.bar_in % 4) as f32 * 4.0 + (s / 4) as f32;
            let v = 0.35 + 0.65 * k / 15.0;
            let mut fe = mtof((24 + self.tonic.rem_euclid(12)) as f32);
            if fe < 42.0 {
                fe *= 1.5;
            }
            pool.drum(owner, T_TPULSE, 2, K_KICK, 0.3 * v, 0.0, &[fe, fe * 2.4, 0.03, 0.4, 0.04, 1.2]);
            if s == 0 || s == 8 {
                pool.drum(owner, T_HEART, 2, K_HEART, 0.22, 0.0, &[fe * 1.2, 0.2, 0.18, 0.7, 0.0, 0.0]);
            }
        }
        // full danger: low drums and a ticking
        if x > 0.78 {
            if s == 0 || s == 6 || s == 10 {
                let f = mtof((36 + self.tonic.rem_euclid(12)) as f32) * if s == 0 { 1.0 } else { 1.19 };
                let v = if s == 0 { 0.42 } else { 0.3 };
                pool.drum(owner, T_TOM, 3, K_TOM, v, if s == 6 { -0.3 } else if s == 10 { 0.3 } else { 0.0 }, &[f, 0.55, 0.0, 0.0, 0.0, 0.0]);
            }
            if s % 2 == 1 {
                let i = pool.drum(owner, T_TICK, 2, K_RIM, 0.05 + 0.03 * ACC[s as usize], 0.35, &[2400.0, 4200.0, 0.0, 0.0, 0.0, 0.0]);
                pool.v[i].rev = 0.25;
            }
        }
        pool.g = G_ALL;
    }

    // ------------------------------------------------------------ the ship (surface)

    fn base_bar(&mut self, pool: &mut Pool, owner: u8) {
        let ch = self.chord;
        self.pad(pool, owner, 5, T_PAD, P_WARM, 60, 0.75, 1.0, ch, false);
        if !self.tex_on[5] {
            pool.drum(owner, T_TEX, 1, K_WAVES, 0.14, 0.0, &[900.0, 7.0, 0.35, 0.0, 0.0, 0.0]);
            self.tex_on[5] = true;
        }
        if self.ev[2] <= 0 {
            // gulls, far away
            let f = 1500.0 + 600.0 * self.rng.f();
            let n = 2.0 + self.rng.int(3) as f32;
            let pan = self.rng.bi() * 0.8;
            let i = pool.drum(owner, T_EVENT, 2, K_CHIRP, 0.05, pan, &[f, n, 0.32, 0.24, 0.0, 0.0]);
            pool.v[i].rev = 0.55;
            self.ev[2] = 4 + self.rng.int(6) as i32;
        }
    }

    fn base_step(&mut self, pool: &mut Pool, owner: u8, s: u8) {
        let t = self.tier;
        let every = if t == 0 { 4 } else { 2 };
        if s % every == 0 {
            self.arp_note(pool, owner, T_ARP, P_MARIMBA, 60, 1, 0.7, every, s, 0.4, true);
        }
        if t >= 1 {
            self.bass_pat(pool, owner, T_BASS, P_BASS_ROUND, b"R-----.R--F---A.", 36, s, 0.75);
            if s == 0 || s == 8 {
                self.soft_kick(pool, owner, T_PULSE, if s == 0 { 0.8 } else { 0.6 });
            }
        }
        if t >= 2 {
            // the light shuffle (swung 16ths, accents off the beat)
            let v = if s % 4 == 2 { 0.85 } else if s % 2 == 1 { 0.35 } else { 0.5 };
            self.shaker(pool, owner, T_PERC, v, 0.25);
            if (s == 0 || s == 6 || s == 10) && self.nvz[5] > 0 {
                let vel = if s == 0 { 0.7 } else { 0.5 };
                for i in 0..self.nvz[5] {
                    let n = self.vz[5][i];
                    pool.synth(owner, T_KEYS, 8, P_EPIANO, n as f32, vel, (self.spb * if s == 0 { 5.0 } else { 3.0 }) as i32, 0.0, 1.0, 0.0);
                }
            }
            self.melody(pool, owner, T_LEAD, P_KALIMBA, 0, 0xF, 0.8, s, false);
        }
        if t >= 3 && (s == 4 || s == 12) {
            let i = pool.drum(owner, T_TICK, 2, K_RIM, 0.16, -0.2, &[0.0, 0.0, 0.0, 0.0, 0.0, 0.0]);
            pool.v[i].rev = 0.2;
        }
    }

    // ------------------------------------------------------------ the leviathan

    fn lev_bar(&mut self, pool: &mut Pool, owner: u8) {
        let ch = self.chord;
        // slow brass swells and a choir cluster on every chord
        if self.chord_start() {
            let mut v = [0i32; 5];
            let k = voicing(&self.vz[0], self.nvz[0], ch, self.tonic, 45, &mut v);
            let gate = (self.spb * (16.0 * self.bpc as f32 - 4.0)) as i32;
            for &n in &v[..k] {
                pool.synth(owner, T_BRASS, 10, P_BRASS, n as f32, 0.45, gate, 0.0, 1.0, 0.0);
            }
            self.vz[0] = v;
            self.nvz[0] = k;
        }
        self.pad(pool, owner, 5, T_CHOIR, P_CHOIR, 62, 0.55, 0.9, ch, false);
        let r = Self::fold(self.tonic, 26);
        self.hold(pool, owner, T_SUB, P_SUB, r, 0.5);
        self.hold(pool, owner, T_DRONE, P_DRONE, r + 12, 0.8);
        if !self.tex_on[5] {
            pool.drum(owner, T_TEX, 1, K_WIND, 0.08, 0.0, &[140.0, 3.0, 3.0, 1.6, 0.6, 0.0]);
            self.tex_on[5] = true;
        }
        if self.bar_in % 4 == 0 {
            pool.drum(owner, T_FX, 2, K_IMPACT, 0.3, 0.0, &[58.0, 22.0, 3.2, 0.12, 0.0, 0.0]);
        }
        if self.bar_in % 4 == 2 && self.rng.chance(0.7) {
            // the creature calls: huge, low, far
            let f = mtof((Self::fold(self.tonic, 33)) as f32);
            let pan = self.rng.bi() * 0.5;
            let i = pool.drum(owner, T_EVENT, 2, K_WHALE, 0.12, pan, &[f, f * 1.5, f * 0.8, 3.6, 330.0, 0.5]);
            pool.v[i].rev = 0.8;
        }
        if self.rng.chance(0.3) {
            let f = 60.0 + 40.0 * self.rng.f();
            let pan = self.rng.bi() * 0.8;
            let i = pool.drum(owner, T_PERC, 2, K_METAL, 0.12, pan, &[f, 1.414, 3.5, 3.5, 0.0, 0.0]);
            pool.v[i].rev = 0.7;
        }
    }

    fn lev_step(&mut self, pool: &mut Pool, owner: u8, s: u8) {
        let t = self.tier;
        // the low drums, like something enormous moving
        let hit = match s {
            0 => 1.0,
            3 => 0.45,
            8 => 0.8,
            11 => 0.4,
            14 | 15 => {
                if self.bar_in % 4 == 3 {
                    0.6
                } else {
                    0.0
                }
            }
            _ => 0.0,
        };
        if t >= 1 && hit > 0.0 {
            let f = mtof((31 + self.tonic.rem_euclid(12)) as f32) * if s == 8 { 1.5 } else { 1.0 };
            pool.drum(owner, T_TOM, 3, K_TOM, 0.4 * hit, 0.0, &[f, 0.7, 0.0, 0.0, 0.0, 0.0]);
        }
        // the motif, as a slow brass call far below
        if self.sec_i % 2 == 1 {
            self.melody(pool, owner, T_LEAD, P_BRASS, -24, 0b0001, 0.8, s, false);
        }
    }

    // ------------------------------------------------------------ the ascent

    fn rem_bar(&mut self, pool: &mut Pool, owner: u8) {
        let ch = self.chord;
        self.pad(pool, owner, 5, T_PAD, P_WARM, 60, 0.8, 1.0, ch, false);
        if self.tier >= 1 {
            self.pad(pool, owner, 0, T_PAD2, P_PAD_GLASS, 69, 0.7, 1.0, ch, false);
        } else if self.pad_on[0] {
            pool.release(owner, T_PAD2);
            self.pad_on[0] = false;
        }
        if !self.tex_on[5] {
            pool.drum(owner, T_TEX, 1, K_BUBBLES, 0.06, 0.0, &[4.0, 800.0, 0.8, 0.03, 0.9, 0.0]);
            self.tex_on[5] = true;
        }
        if self.bar_in == 7 {
            let d = 16.0 * self.spb / pool.sr;
            pool.drum(owner, T_FX, 2, K_RISER, 0.1, 0.0, &[300.0, 6000.0, d, 0.2, 220.0, 0.0]);
        }
    }

    fn rem_step(&mut self, pool: &mut Pool, owner: u8, s: u8) {
        let t = self.tier;
        if s % 2 == 0 {
            self.arp_note(pool, owner, T_ARP, P_ARP_GLASS, 60, 2, 0.65, 2, s, 0.4, false);
        }
        if t >= 1 {
            self.bass_pat(pool, owner, T_BASS, P_BASS_ROUND, b"R-------R---F---", 36, s, 0.75);
            if s == 0 || s == 8 {
                self.soft_kick(pool, owner, T_PULSE, if s == 0 { 0.75 } else { 0.55 });
            }
            self.melody(pool, owner, T_LEAD, P_BELL, 0, 0xF, 0.85, s, false);
        }
        if t >= 2 && s % 2 == 0 {
            self.shaker(pool, owner, T_PERC, if s % 4 == 2 { 0.8 } else { 0.45 }, 0.3);
        }
        if s % 2 == 1 && self.rng.chance(0.12) {
            self.grain(pool, owner, T_GRAIN, P_GRAIN, 79, 0.8);
        }
    }

    // ------------------------------------------------------------ the wreck

    fn nauf_bar(&mut self, pool: &mut Pool, owner: u8) {
        let b = self.bar;
        if b == 0 {
            pool.drum(owner, T_FX, 1, K_IMPACT, 0.4, 0.0, &[55.0, 22.0, 3.0, 0.35, 0.0, 0.0]);
            self.ctarget = 0.5;
        }
        if b < 4 {
            let ch = self.progs[0][((b / 2) % 4) as usize];
            self.pad(pool, owner, 5, T_PAD, P_PAD_DARK, 55, 0.9, 1.0, ch, b % 2 == 0);
            let r = Self::fold(self.tonic, 33);
            self.hold(pool, owner, T_SUB, P_SUB, r, 0.45);
        }
        if b == 1 {
            self.ptarget = 0.97;
        }
        if b == 2 {
            self.ptarget = 0.94; // sinking: a semitone lower
            self.ctarget = 0.32;
        }
        if b == 4 {
            pool.release(owner, T_PAD);
            pool.release(owner, T_SUB);
            self.ctarget = 0.22;
        }
        if b >= 4 {
            // then silence, and bubbles
            let p = if b < 10 { 0.55 } else { 0.3 };
            if self.rng.chance(p) {
                let rate = 10.0 + 15.0 * self.rng.f();
                let f = 500.0 + 400.0 * self.rng.f();
                let len = 1.5 + 1.5 * self.rng.f();
                let pan = self.rng.bi() * 0.6;
                let i = pool.drum(owner, T_TEX, 3, K_BUBBLES, 0.08 + 0.06 * self.rng.f(), pan, &[rate, f, 0.8, 0.03, 0.8, len]);
                pool.v[i].rev = 0.4;
            }
            if b < 12 && self.rng.chance(0.1) {
                let n = Self::fold(self.tonic, 57) + [0, 3, 7][self.rng.int(3) as usize];
                pool.synth(owner, T_BELL, 2, P_BELL_DEEP, n as f32, 0.4, (self.spb * 12.0) as i32, self.rng.bi() * 0.5, 0.6, 0.0);
            }
        }
    }

    fn nauf_step(&mut self, pool: &mut Pool, owner: u8, s: u8) {
        // the lament: 5 b6 5 4 b3 | 2 1, low and muffled
        const LINE: [(i32, u8, u8, i32); 7] = [(0, 0, 4, 7), (0, 4, 2, 8), (0, 6, 2, 7), (0, 8, 4, 5), (0, 12, 4, 3), (1, 0, 6, 2), (1, 8, 8, 0)];
        for &(b, st, len, semi) in LINE.iter() {
            if b + 1 == self.bar && st == s {
                let n = Self::fold(self.tonic, 62) + semi;
                pool.release(owner, T_LEAD);
                let from = self.last_lead;
                pool.synth(owner, T_LEAD, 2, P_LEAD_SOFT, n as f32, 0.85, (len as f32 * self.spb * 0.95) as i32, 0.0, 0.8, from);
                self.last_lead = n as f32;
            }
        }
    }

    // ------------------------------------------------------------ the bestiary

    fn codex_bar(&mut self, pool: &mut Pool, owner: u8) {
        let ch = self.chord;
        self.pad(pool, owner, 5, T_PAD, P_WARM, 57, 0.6, 0.9, ch, false);
        if self.tier >= 1 && self.chord_start() {
            let r = Self::fold(self.tonic + ch.0 as i32, 36);
            pool.release(owner, T_SUB);
            pool.synth(owner, T_SUB, 2, P_SUB, r as f32, 0.3, (self.spb * 16.0 * self.bpc as f32 * 0.95) as i32, 0.0, 1.0, 0.0);
        }
        if !self.tex_on[5] {
            pool.drum(owner, T_TEX, 1, K_WIND, 0.03, 0.0, &[520.0, 3.0, 3.0, 1.0, 0.6, 0.0]);
            self.tex_on[5] = true;
        }
    }

    fn codex_step(&mut self, pool: &mut Pool, owner: u8, s: u8) {
        let t = self.tier;
        if s % 2 == 0 && (s % 4 == 0 || self.rng.chance(0.6)) {
            self.arp_note(pool, owner, T_ARP, P_MUSICBOX, 72, 0, 0.6, 2, s, 0.35, false);
        }
        if t >= 1 {
            self.melody(pool, owner, T_LEAD, P_CELESTA, 0, 0xF, 0.8, s, false);
        }
        if s % 4 == 3 && self.rng.chance(0.06) {
            self.grain(pool, owner, T_GRAIN, P_GRAIN, 81, 0.6);
        }
    }
}
