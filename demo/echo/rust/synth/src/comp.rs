//! The composer: one per playing scene, on a sample-accurate 16th-note clock inside the audio
//! thread. Every scene is seeded (the same seed composes the same piece).
//!
//! - "titre": a distant piano in a vast cold space, playing a slow motif in Aeolian over low
//!   drones; bowed metal swells, a far bell, sections where the piano falls silent; now and then
//!   a note slightly out of tune.
//! - "niveau": the level's ambience, coloured by the theme (0 caves, 1 sewers, 2 catacombs,
//!   3 sanctuary, 4 abyss): two drones that breathe and move every 15-30 s, beds (amb.rs),
//!   positional events around the listener (far drops, creaks, rumbles, pipes, bones, whispers,
//!   a bell, flesh, viscous bubbles, calls, wind) and musical events (bowed metal, clusters, a
//!   far choir, alien glides). The density breathes in sections, and windows of near silence
//!   open now and then. The tension layer (intensity) is built on top in four tiers: a dread
//!   minor second in the low strings and a dull pulse; toms in 3+3+2 and a spiccato ostinato;
//!   a high cluster and risers; braams and impacts.
//! - "poursuite": the same, with the tension held at full.
//! - "mort": the blow (an effect on the head bus), then a wide cluster gliding down while the
//!   music's filter closes, a heartbeat that slows and stops, then silence.
//! - "sortie": relief: a warm Lydian pad, a far choir, glass falling like light, a celesta.
//! - "carnet": a music box waltz in harmonic minor over a soft felt piano, intimate and close.

use crate::amb::*;
use crate::engine::Pool;
use crate::m::*;
use crate::sfx::*;
use crate::theory::*;
use crate::voice::*;

pub const SC_TITRE: u8 = 0;
pub const SC_NIVEAU: u8 = 1;
pub const SC_POURSUITE: u8 = 2;
pub const SC_MORT: u8 = 3;
pub const SC_SORTIE: u8 = 4;
pub const SC_CARNET: u8 = 5;
pub const SCENE_NAMES: [&str; 6] = ["titre", "niveau", "poursuite", "mort", "sortie", "carnet"];

/// Gain lanes: 0 always on, 1 the level's drones (silence windows), 2..5 the tension tiers.
pub const NG: usize = 6;
pub const G_ALL: u8 = 0;
pub const G_BED: u8 = 1;
pub const G_T1: u8 = 2;

// tracks
pub const T_DRONE: u8 = 0;
pub const T_DRONE2: u8 = 1;
pub const T_SUB: u8 = 2;
pub const T_PIANO: u8 = 3;
pub const T_LEFT: u8 = 4;
pub const T_BOWED: u8 = 5;
pub const T_BELL: u8 = 6;
pub const T_CHOIR: u8 = 7;
pub const T_PAD: u8 = 8;
pub const T_BOX: u8 = 9;
pub const T_GLASS: u8 = 10;
pub const T_FALL: u8 = 11;
pub const T_EVENT: u8 = 12;
pub const T_TSTR: u8 = 13;
pub const T_TPERC: u8 = 14;
pub const T_TOST: u8 = 15;
pub const T_THI: u8 = 16;
pub const T_TBRASS: u8 = 17;
pub const T_TFX: u8 = 18;
pub const T_WHISTLE: u8 = 20;
pub const T_HEART: u8 = 21;
pub const T_CEL: u8 = 22;
pub const T_TKICK: u8 = 23;

/// Level of a level's ambience (drones, beds, events) under the effects: low, with room for silence.
const BED: f32 = 0.56;

/// Power of the tension tiers (under the creatures, which must stay readable).
const TENS: f32 = 0.5;

/// A positional event the composer asks the engine for.
#[derive(Clone, Copy)]
pub struct Req {
    pub id: u16,
    pub az: f32,
    pub el: f32,
    pub dist: f32,
    pub gain: f32,
    pub pitch: f32,
}

/// One kind of ambient event: effect, rate (per second), distance range (m), level.
#[derive(Clone, Copy)]
struct Ev(u16, f32, f32, f32, f32);

struct Theme {
    root: i32,
    moves: [i32; 4],
    drone2: u8,
    air_hz: f32,
    beds: [f32; NB],
    fx: [f32; 6],
    ev: [Ev; 4],
}

static THEMES: [Theme; 5] = [
    // 0 Les Caves: damp stone cellars
    Theme { root: 38, moves: [7, 3, 8, 10], drone2: P_DRONE_DARK, air_hz: 450.0, beds: [1.0, 0.18, 0.25, 0.0, 0.0], fx: [5.0, 3800.0, 1.0, 6.0, 0.35, 0.2], ev: [Ev(S_GOUTTE_LOIN, 0.3, 5.0, 22.0, 0.9), Ev(S_GRINCEMENT, 0.025, 6.0, 20.0, 0.8), Ev(S_GRONDEMENT, 0.012, 15.0, 40.0, 1.0), Ev(S_VENT, 0.02, 10.0, 30.0, 0.8)] },
    // 1 Les Égouts: sewers, water, metal pipes, dripping
    Theme { root: 36, moves: [7, 1, 10, 5], drone2: P_DRONE_HOLLOW, air_hz: 600.0, beds: [0.6, 1.0, 0.0, 0.7, 0.0], fx: [4.0, 4500.0, 0.9, 6.0, 0.35, 0.2], ev: [Ev(S_GOUTTE, 0.6, 3.0, 15.0, 0.75), Ev(S_TUYAU, 0.04, 8.0, 30.0, 0.9), Ev(S_BULLE, 0.08, 4.0, 15.0, 0.8), Ev(S_GRONDEMENT, 0.01, 15.0, 40.0, 0.9)] },
    // 2 Les Catacombes: bones, narrow galleries, dust
    Theme { root: 40, moves: [1, 6, 7, 3], drone2: P_DRONE_DARK, air_hz: 800.0, beds: [0.8, 0.0, 0.55, 0.0, 0.0], fx: [3.0, 3000.0, 0.8, 6.0, 0.3, 0.15], ev: [Ev(S_OS, 0.03, 6.0, 20.0, 0.8), Ev(S_GRAVATS, 0.015, 5.0, 20.0, 0.5), Ev(S_MURMURE, 0.02, 8.0, 25.0, 0.8), Ev(S_VENT, 0.03, 10.0, 30.0, 0.8)] },
    // 3 Le Sanctuaire: vast halls, ancient stone, the sacred
    Theme { root: 41, moves: [7, 5, 10, 3], drone2: P_DRONE_HOLLOW, air_hz: 380.0, beds: [1.0, 0.0, 0.35, 0.0, 0.0], fx: [8.0, 3000.0, 1.3, 8.0, 0.4, 0.25], ev: [Ev(S_CLOCHE, 0.012, 25.0, 50.0, 1.0), Ev(S_GOUTTE_LOIN, 0.08, 10.0, 30.0, 0.8), Ev(S_VENT, 0.02, 15.0, 40.0, 0.9), Ev(S_GRONDEMENT, 0.006, 20.0, 45.0, 0.8)] },
    // 4 L'Abîme: endless, alien, organic
    Theme { root: 37, moves: [1, 6, 11, 4], drone2: P_ALIEN, air_hz: 300.0, beds: [0.6, 0.3, 0.15, 0.0, 1.0], fx: [9.0, 2200.0, 1.4, 8.0, 0.45, 0.25], ev: [Ev(S_CHAIR, 0.05, 6.0, 25.0, 0.9), Ev(S_BULLE, 0.12, 3.0, 15.0, 0.9), Ev(S_APPEL, 0.02, 20.0, 45.0, 1.0), Ev(S_GRONDEMENT, 0.025, 15.0, 40.0, 0.9)] },
];

/// Waltz rhythms (start, length in 16ths) for one 3/4 bar.
static RH_WALTZ: [&[(u8, u8)]; 5] = [&[(0, 6), (6, 3), (9, 3)], &[(0, 4), (4, 4), (8, 4)], &[(0, 9), (9, 3)], &[(0, 12)], &[(0, 3), (3, 3), (6, 6)]];

/// Spiccato ostinato of the chase (1: root, 2: the minor second above, 0: rest).
const OST: [u8; 16] = [1, 0, 1, 1, 0, 1, 2, 0, 1, 0, 1, 1, 0, 2, 1, 0];
/// Toms in 3+3+2 (and 3+3+2), level per 16th.
const TOMS: [f32; 16] = [1.0, 0.0, 0.0, 0.6, 0.0, 0.0, 0.8, 0.0, 1.0, 0.0, 0.0, 0.6, 0.0, 0.0, 0.7, 0.45];

pub struct Comp {
    pub on: bool,
    pub dying: bool,
    pub scene: u8,
    pub theme: u8,
    pub theme_req: u8,
    pub seed: u32,
    pub gain: f32,
    pub gtarget: f32,
    pub gstep: f32,
    pub pitch: f32,
    pub ptarget: f32,
    pub cut: f32,
    pub ctarget: f32,
    pub cut_tau: f32,
    pub bpm: f32,
    pub spb: f32,
    pub pos: f32,
    pub st: u8,
    pub spbar: u8,
    pub bar: i32,
    pub tonic: i32,
    pub mode: [i8; 7],
    pub progs: [Prog; 2],
    pub bpc: u8,
    pub chord: Chord,
    pub mel: Melody,
    pub vz: [i32; 5],
    pub nvz: usize,
    pub rng: Rng,
    pub age: u32,
    pub rate: f32,
    pub lvl: f32,
    pub lvl_t: f32,
    pub grp: [f32; NG],
    pub grp_t: [f32; NG],
    pub gg: [f32; NG],
    pub tens: f32,
    pub tens_floor: f32,
    pub sec: u8,
    pub dens: f32,
    pub silent: i32,
    pub ev: [f32; 4],
    pub mev: [i32; 4],
    pub d2: i32,
    pub d2_bars: i32,
    pub req: [Req; 8],
    pub nreq: usize,
    pub amb: [f32; NB],
    pub amb_lvl: f32,
    pub air_hz: f32,
    pub fxv: [f32; 6],
    /// Seconds since the start.
    pub t: f32,
    pub wob: f32,
}

impl Comp {
    pub fn start(&mut self, scene: u8, theme: u8, seed: u32, sr: f32, age: u32) {
        self.on = true;
        self.dying = false;
        self.scene = scene;
        self.theme = theme.min(4);
        self.theme_req = self.theme;
        self.seed = seed;
        self.gain = 0.0;
        self.gtarget = 1.0;
        self.gstep = 0.0;
        self.pitch = 1.0;
        self.ptarget = 1.0;
        self.cut = 1.0;
        self.ctarget = 1.0;
        self.cut_tau = 0.35;
        self.st = 0;
        self.spbar = 16;
        self.bar = 0;
        self.bpc = 2;
        self.vz = [0; 5];
        self.nvz = 0;
        self.age = age;
        self.pos = 0.0;
        self.rate = 1.0;
        self.lvl = 1.0;
        self.lvl_t = 1.0;
        self.grp = [0.0; NG];
        self.grp_t = [0.0; NG];
        self.gg = [0.0; NG];
        for g in 0..2 {
            self.grp[g] = 1.0;
            self.grp_t[g] = 1.0;
            self.gg[g] = 1.0;
        }
        self.tens = 0.0;
        self.tens_floor = if scene == SC_POURSUITE { 1.0 } else { 0.0 };
        self.sec = 0;
        self.dens = 1.0;
        self.silent = 0;
        self.mev = [2, 3, 5, 7];
        self.nreq = 0;
        self.amb = [0.0; NB];
        self.amb_lvl = 0.0;
        self.air_hz = 500.0;
        self.t = 0.0;
        self.wob = 0.0;
        self.mel = Melody::EMPTY;
        self.mode = AEOLIAN;
        self.rng = Rng::new(seed.wrapping_mul(0x9e37_79b1) ^ ((scene as u32) << 20) ^ ((self.theme as u32) << 12) ^ age);
        for e in self.ev.iter_mut() {
            *e = 1.0 + 4.0 * self.rng.f();
        }
        let mut r = Rng::new(seed.wrapping_mul(0x85eb_ca6b) ^ ((scene as u32) << 24));
        match scene {
            SC_TITRE => {
                self.tonic = [2, 9, 4][r.int(3) as usize];
                self.bpm = 54.0;
                self.progs = P_TITRE;
                self.write_motif(&mut r, -12);
                self.fxv = [7.5, 3200.0, 1.3, 6.0, 0.38, 0.45];
                self.lvl_t = 1.9;
            }
            SC_CARNET => {
                self.tonic = [9, 4, 2][r.int(3) as usize];
                self.bpm = 66.0;
                self.spbar = 12;
                self.bpc = 1;
                self.progs = P_CARNET;
                self.write_waltz(&mut r);
                self.fxv = [2.4, 5000.0, 0.75, 3.0, 0.25, 0.25];
                self.lvl_t = 2.2;
            }
            SC_SORTIE => {
                self.tonic = [5, 0, 7][r.int(3) as usize];
                self.bpm = 60.0;
                self.mode = LYDIAN;
                self.progs = P_SORTIE;
                self.write_motif(&mut r, 0);
                self.fxv = [5.5, 5500.0, 1.1, 3.0, 0.4, 0.5];
                self.lvl_t = 1.2;
            }
            SC_MORT => {
                self.tonic = 2;
                self.bpm = 60.0;
                self.progs = P_TITRE;
                self.fxv = [9.0, 2500.0, 1.4, 8.0, 0.45, 0.3];
                self.cut_tau = 3.0;
                self.gain = 1.0;
            }
            _ => {
                self.scene = if scene == SC_POURSUITE { SC_POURSUITE } else { SC_NIVEAU };
                self.bpm = 104.0;
                self.theme_setup();
            }
        }
        self.chord = self.progs[0][0];
        self.lvl = self.lvl_t;
        self.spb = sr * 60.0 / self.bpm / 4.0;
    }

    fn level(&self) -> bool {
        self.scene == SC_NIVEAU || self.scene == SC_POURSUITE
    }

    fn theme_setup(&mut self) {
        let th = &THEMES[self.theme as usize];
        self.tonic = th.root % 12;
        self.mode = if self.theme == 3 { DORIAN } else { PHRYGIAN };
        self.progs = P_CHOEUR;
        self.fxv = th.fx;
        self.air_hz = th.air_hz;
        self.d2 = th.root + th.moves[0];
        self.d2_bars = 4;
    }

    /// The motif of the title (piano) and of the exit (celesta): one 8-bar section.
    fn write_motif(&mut self, r: &mut Rng, transpose: i32) {
        let a = r.int(5) as usize;
        let mut c = [0i32; 16];
        contour(r, RH_SLOW[a].len(), &mut c);
        let seq = [1, -1, 2, -2][r.int(4) as usize];
        let anchor = [2, 4, 4, 0][r.int(4) as usize];
        let mut m = write_section(r, &SecSpec { rhythm: RH_SLOW[a], contour: &c, prog: &self.progs[0], bpc: self.bpc, mode: &self.mode, tonic: self.tonic, anchor, seq, ornament: false });
        for i in 0..m.n as usize {
            m.notes[i].pitch = (m.notes[i].pitch as i32 + transpose).clamp(36, 100) as u8;
        }
        self.mel = m;
    }

    /// The journal's waltz: 8 bars of 3/4, a contour in scale degrees, chord tones on the downbeats,
    /// home to the tonic at the end.
    fn write_waltz(&mut self, r: &mut Rng) {
        let mut con = [0i32; 16];
        contour(r, 16, &mut con);
        let base = 72 + self.tonic;
        let mut mel = Melody::EMPTY;
        let mut k = 0;
        let mut prev = 0;
        for bar in 0..8i32 {
            let ch = self.progs[(bar / 4) as usize % 2][(bar % 4) as usize];
            let scale = local_scale(&self.mode, ch);
            let rh: &[(u8, u8)] = if bar == 7 {
                RH_WALTZ[3]
            } else if bar == 3 {
                RH_WALTZ[2]
            } else {
                RH_WALTZ[[0, 1, 4, 0, 1, 0, 4][(bar as usize + r.int(2) as usize) % 7]]
            };
            for &(st, len) in rh {
                let mut m = deg_midi(2 + con[k % 16], base, &scale);
                k += 1;
                if st == 0 {
                    m = snap_near(m, prev, self.tonic, ch);
                }
                if bar == 7 {
                    let mut home = base;
                    while home < prev - 6 {
                        home += 12;
                    }
                    while home > prev + 6 {
                        home -= 12;
                    }
                    m = home;
                }
                while m > 90 {
                    m -= 12;
                }
                while m < 67 {
                    m += 12;
                }
                mel.push(bar * 12 + st as i32, len as i32, m);
                prev = m;
            }
        }
        self.mel = mel;
    }

    // ------------------------------------------------------------ control (engine, per block)

    /// Lane targets from the intensity.
    pub fn levels(&mut self, intensity: f32) {
        self.tens = if self.level() { max(intensity, self.tens_floor) } else { 0.0 };
        let t = self.tens;
        self.grp_t[G_ALL as usize] = 1.0;
        // the drones give way to the chase and to the silence windows
        let bed = if self.silent > 0 { 0.12 } else { 1.0 };
        self.grp_t[G_BED as usize] = BED * BED * bed * (1.0 - 0.45 * smoothstep(0.3, 0.9, t));
        const TH: [(f32, f32); 4] = [(0.08, 0.3), (0.3, 0.55), (0.55, 0.8), (0.8, 0.97)];
        for k in 0..4 {
            self.grp_t[G_T1 as usize + k] = TENS * smoothstep(TH[k].0, TH[k].1, t);
        }
        // the beds of a level (the chase covers them a little)
        if self.level() {
            let th = &THEMES[self.theme_req as usize];
            self.amb = th.beds;
            self.air_hz = th.air_hz;
            self.amb_lvl = BED * (if self.silent > 0 { 0.55 } else { 1.0 }) * (1.0 - 0.4 * smoothstep(0.4, 1.0, t));
        } else {
            self.amb = [0.0; NB];
            if self.scene == SC_TITRE {
                // a breath of cold air under the title
                self.amb[B_AIR] = 0.6;
                self.amb[B_WIND] = 0.25;
                self.air_hz = 420.0;
            }
            self.amb_lvl = 1.0;
        }
    }

    pub fn set_theme(&mut self, z: u8) {
        self.theme_req = z.min(4);
    }

    pub fn fx(&self) -> [f32; 6] {
        if self.level() {
            THEMES[self.theme_req as usize].fx
        } else {
            self.fxv
        }
    }

    // ------------------------------------------------------------ timing

    pub fn until_step(&self, rate: f32) -> usize {
        let n = self.pos / max(rate, 0.05);
        if n <= 0.0 {
            0
        } else {
            (n + 0.999) as usize
        }
    }
    pub fn advance(&mut self, n: usize, rate: f32) -> bool {
        self.pos -= n as f32 * rate;
        self.pos <= 0.0001
    }

    fn push(&mut self, id: u16, az: f32, el: f32, dist: f32, gain: f32, pitch: f32) {
        if self.nreq < self.req.len() && !self.dying {
            self.req[self.nreq] = Req { id, az, el, dist, gain, pitch };
            self.nreq += 1;
        }
    }

    /// An ambient event somewhere around the listener.
    fn around(&mut self, e: Ev) {
        let az = self.rng.f() * 2.0 * PI;
        let el = -0.25 + 0.75 * self.rng.f();
        let d = e.2 + (e.3 - e.2) * self.rng.f();
        let p = 0.85 + 0.3 * self.rng.f();
        let g = BED * e.4 * (0.7 + 0.3 * self.rng.f());
        self.push(e.0, az, el, d, g, p);
    }

    // ------------------------------------------------------------ the step

    pub fn step(&mut self, pool: &mut Pool, owner: u8) {
        let s = self.st;
        let dt = self.spb / max(self.rate, 0.3) / (pool.sr);
        if s == 0 {
            self.bar_start(pool, owner);
        }
        match self.scene {
            SC_TITRE => self.titre_step(pool, owner, s),
            SC_CARNET => self.carnet_step(pool, owner, s),
            SC_SORTIE => self.sortie_step(pool, owner, s),
            SC_MORT => self.mort_step(pool, owner, s),
            _ => {
                self.level_step(pool, owner, s, dt);
                self.tension_step(pool, owner, s);
            }
        }
        pool.g = G_ALL;
        self.t += dt;
        self.pos += self.spb;
        self.st += 1;
        if self.st >= self.spbar {
            self.st = 0;
            self.bar += 1;
        }
    }

    fn bar_start(&mut self, pool: &mut Pool, owner: u8) {
        let b = self.bar.max(0);
        self.chord = self.progs[((b / (8 * self.bpc as i32)) % 2) as usize][((b / self.bpc as i32) % 4) as usize];
        match self.scene {
            SC_TITRE => self.titre_bar(pool, owner),
            SC_CARNET => self.carnet_bar(pool, owner),
            SC_SORTIE => self.sortie_bar(pool, owner),
            SC_MORT => self.mort_bar(pool, owner),
            _ => {
                if self.theme_req != self.theme {
                    self.theme = self.theme_req;
                    self.theme_setup();
                }
                pool.g = G_BED;
                self.level_bar(pool, owner);
                pool.g = G_ALL;
                self.tension_bar(pool, owner);
            }
        }
        pool.g = G_ALL;
    }

    // ------------------------------------------------------------ building blocks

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

    /// Keeps exactly these notes held on a track.
    #[allow(clippy::too_many_arguments)]
    fn hold_set(pool: &mut Pool, owner: u8, track: u8, patch: u8, notes: &[i32], vel: f32, pan: f32) {
        pool.release_except(owner, track, notes);
        for (i, &n) in notes.iter().enumerate() {
            if !pool.has_note(owner, track, n as f32) {
                let p = if notes.len() > 1 { pan * if i % 2 == 0 { -1.0 } else { 1.0 } } else { pan };
                pool.synth(owner, track, 6, patch, n as f32, vel, i32::MAX, p, 1.0, 0.0);
            }
        }
    }

    /// Voice-led chord on a track.
    #[allow(clippy::too_many_arguments)]
    fn pad(&mut self, pool: &mut Pool, owner: u8, track: u8, patch: u8, center: i32, vel: f32, bright: f32) {
        let mut v = [0i32; 5];
        let k = voicing(&self.vz, self.nvz, self.chord, self.tonic, center, &mut v);
        pool.release_except(owner, track, &v[..k]);
        for &n in &v[..k] {
            if !pool.has_note(owner, track, n as f32) {
                pool.synth(owner, track, 8, patch, n as f32, vel, i32::MAX, 0.0, bright, 0.0);
            }
        }
        self.vz = v;
        self.nvz = k;
    }

    /// Melody notes that start on this step (8-bar loop of `spbar` steps per bar).
    #[allow(clippy::too_many_arguments)]
    fn play_mel(&mut self, pool: &mut Pool, owner: u8, track: u8, patch: u8, s: u8, vel: f32, prob: f32, detune: f32, pan: f32) {
        let at = ((self.bar.max(0) % 8) * self.spbar as i32 + s as i32) as u32;
        for i in 0..self.mel.n as usize {
            let nt = self.mel.notes[i];
            if nt.st as u32 != at {
                continue;
            }
            if !self.rng.chance(prob) {
                continue;
            }
            let gate = (nt.len as f32 * self.spb * 0.92) as i32;
            let mut p = nt.pitch as f32;
            if detune > 0.0 && self.rng.chance(detune) {
                // a note a little out of tune
                p += if self.rng.chance(0.5) { 0.32 } else { -0.27 };
            }
            let v = vel * (0.75 + 0.25 * self.rng.f());
            let pn = pan * if i % 2 == 0 { -1.0 } else { 1.0 };
            pool.synth(owner, track, 6, patch, p, v, gate, pn, 1.0, 0.0);
        }
    }

    fn chord_tone(&mut self, lo: i32) -> i32 {
        let mut t = [0i32; 8];
        let k = arp_tones(self.chord, self.tonic, lo, &mut t);
        t[self.rng.int(k.min(4) as u32) as usize]
    }

    // ------------------------------------------------------------ the title

    fn titre_bar(&mut self, pool: &mut Pool, owner: u8) {
        let b = self.bar;
        if b % 32 == 0 && b > 0 {
            // the motif comes back changed
            let mut r = Rng::new(self.seed ^ (b as u32).wrapping_mul(0x632b_e5ab));
            self.write_motif(&mut r, if (b / 32) % 2 == 1 { -5 } else { -12 });
        }
        if b % 8 == 0 {
            // sections: piano and drones, piano and bowed metal, or the piano silent
            self.sec = if b == 0 { 0 } else { [0, 1, 2, 1, 0, 2][self.rng.int(6) as usize] };
        }
        let t = self.tonic;
        let root = Self::fold(t, 36);
        Self::hold_set(pool, owner, T_DRONE, P_DRONE_DARK, &[root], 0.5, 0.0);
        let r2 = Self::fold(t + self.chord.0 as i32, 43);
        Self::hold_set(pool, owner, T_DRONE2, P_DRONE_HOLLOW, &[r2], 0.42, 0.0);
        if b % 8 == 4 {
            pool.release(owner, T_SUB);
            pool.synth(owner, T_SUB, 2, P_SUB, (root - 12) as f32, 0.28, (self.spb * 32.0) as i32, 0.0, 1.0, 0.0);
        }
        // the left hand at each chord
        if self.sec != 2 && b % self.bpc as i32 == 0 && self.rng.chance(0.8) {
            let r = Self::fold(t + self.chord.0 as i32, 40);
            let gate = (self.spb * 30.0) as i32;
            pool.synth(owner, T_LEFT, 4, P_PIANO, r as f32, 0.32, gate, -0.25, 1.0, 0.0);
            let fifth = r + if QUAL[self.chord.1 as usize].len() > 2 { QUAL[self.chord.1 as usize][2] as i32 } else { 7 };
            pool.later((self.spb * 0.5) as u32, owner, T_LEFT, 4, P_PIANO, fifth as f32, 0.24, gate, -0.15, 1.0);
        }
        // bowed metal
        self.mev[0] -= 1;
        if self.mev[0] <= 0 && self.sec != 0 {
            self.mev[0] = 3 + self.rng.int(4) as i32;
            let n = if self.rng.chance(0.25) { Self::fold(t + 1, 72) } else { self.chord_tone(69) };
            let pan = self.rng.bi() * 0.6;
            pool.synth(owner, T_BOWED, 3, P_BOWED, n as f32, 0.7, (self.spb * 48.0) as i32, pan, 1.0, 0.0);
        }
        // a far bell
        self.mev[1] -= 1;
        if self.mev[1] <= 0 {
            self.mev[1] = 9 + self.rng.int(7) as i32;
            pool.synth(owner, T_BELL, 2, P_BELL_DEEP, Self::fold(t, 48) as f32, 0.7, (self.spb * 8.0) as i32, self.rng.bi() * 0.5, 1.0, 0.0);
        }
    }

    fn titre_step(&mut self, pool: &mut Pool, owner: u8, s: u8) {
        if self.sec != 2 {
            let prob = if self.sec == 1 { 0.6 } else { 0.88 };
            self.play_mel(pool, owner, T_PIANO, P_PIANO, s, 0.62, prob, 0.06, 0.15);
        }
    }

    // ------------------------------------------------------------ the journal

    fn carnet_bar(&mut self, pool: &mut Pool, owner: u8) {
        let b = self.bar;
        let t = self.tonic;
        let ch = self.chord;
        // every fourth phrase rests for two bars, as if the box were winding down
        let rest = (b / 8) % 4 == 3 && b % 8 >= 6;
        if b % 32 == 0 && b > 0 {
            let mut r = Rng::new(self.seed ^ (b as u32).wrapping_mul(0x632b_e5ab));
            self.write_waltz(&mut r);
        }
        self.ptarget = if rest { 0.985 } else { 1.0 };
        if !rest {
            let r = Self::fold(t + ch.0 as i32, 45);
            pool.synth(owner, T_LEFT, 4, P_PIANO_FELT, r as f32, 0.42, (self.spb * 11.0) as i32, -0.15, 1.0, 0.0);
            self.pad(pool, owner, T_PAD, P_PAD_WARM, 55, 0.28, 0.8);
        } else {
            pool.release(owner, T_PAD);
        }
        if b % 8 == 0 {
            Self::hold_set(pool, owner, T_DRONE, P_DRONE_HOLLOW, &[Self::fold(t, 38)], 0.18, 0.0);
        }
    }

    fn carnet_step(&mut self, pool: &mut Pool, owner: u8, s: u8) {
        let b = self.bar;
        let rest = (b / 8) % 4 == 3 && b % 8 >= 6;
        if rest {
            return;
        }
        // the music box, a little unsteady
        self.wob += 0.37;
        self.ptarget = 1.0 + 0.003 * sin2pi(self.wob * 0.05);
        let first = b < 8;
        self.play_mel(pool, owner, T_BOX, P_MUSICBOX, s, if first { 0.55 } else { 0.62 }, 0.97, 0.0, 0.12);
        // felt piano: the two upper beats of the waltz
        if s == 4 || s == 8 {
            let mut tones = [0i32; 8];
            let k = arp_tones(self.chord, self.tonic, 57, &mut tones);
            let a = tones[1 % k];
            let c = tones[2 % k];
            let g = (self.spb * 3.5) as i32;
            pool.synth(owner, T_PIANO, 6, P_PIANO_FELT, a as f32, 0.2, g, 0.1, 1.0, 0.0);
            pool.synth(owner, T_PIANO, 6, P_PIANO_FELT, c as f32, 0.17, g, 0.2, 1.0, 0.0);
        }
    }

    // ------------------------------------------------------------ the way out

    fn sortie_bar(&mut self, pool: &mut Pool, owner: u8) {
        let b = self.bar;
        if b % 32 == 0 && b > 0 {
            let mut r = Rng::new(self.seed ^ (b as u32).wrapping_mul(0x632b_e5ab));
            self.write_motif(&mut r, 0);
        }
        if b % self.bpc as i32 == 0 {
            self.pad(pool, owner, T_PAD, P_PAD_WARM, 60, 0.62, 1.0);
            let r = Self::fold(self.tonic + self.chord.0 as i32, 36);
            pool.release(owner, T_SUB);
            pool.synth(owner, T_SUB, 2, P_SUB, r as f32, 0.32, (self.spb * 30.0) as i32, 0.0, 1.0, 0.0);
            if b >= 2 {
                let mut tones = [0i32; 8];
                let k = arp_tones(self.chord, self.tonic, 64, &mut tones);
                let a = tones[(k - 1).min(2)];
                let c = tones[(k - 1).min(3)];
                Self::hold_set(pool, owner, T_CHOIR, P_CHOIR, &[a, c], 0.5, 0.4);
            }
        }
        self.mev[0] -= 1;
        if self.mev[0] <= 0 {
            self.mev[0] = 6 + self.rng.int(5) as i32;
            let n = self.chord_tone(81);
            pool.synth(owner, T_BOWED, 2, P_BOWED, n as f32, 0.4, (self.spb * 40.0) as i32, self.rng.bi() * 0.6, 1.0, 0.0);
        }
    }

    fn sortie_step(&mut self, pool: &mut Pool, owner: u8, s: u8) {
        // glass falling like light
        if self.bar >= 1 && self.rng.chance(0.16) {
            let n = self.chord_tone(79) + if self.rng.chance(0.3) { 12 } else { 0 };
            let n = if n > 96 { n - 12 } else { n };
            pool.synth(owner, T_GLASS, 6, P_GLASS, n as f32, 0.35 + 0.25 * self.rng.f(), (self.spb * 2.0) as i32, self.rng.bi() * 0.8, 1.0, 0.0);
        }
        if self.bar >= 4 {
            self.play_mel(pool, owner, T_CEL, P_CELESTA, s, 0.5, 0.9, 0.0, 0.2);
        }
    }

    // ------------------------------------------------------------ death

    fn mort_bar(&mut self, pool: &mut Pool, owner: u8) {
        if self.bar == 0 {
            // the blow itself is an effect on the head bus
            self.push(S_MORT_COUP, 0.0, 0.0, 0.0, 1.0, 1.0);
            for (i, &n) in [50, 51, 57, 62, 38].iter().enumerate() {
                let pan = [-0.5, 0.5, -0.2, 0.3, 0.0][i];
                pool.synth(owner, T_FALL, 6, P_FALL, (n - 15) as f32, 0.75, (self.spb * 44.0) as i32, pan, 1.0, n as f32);
            }
            pool.synth(owner, T_SUB, 2, P_SUB, 26.0, 0.6, (self.spb * 28.0) as i32, 0.0, 1.0, 0.0);
            self.ctarget = 0.18;
        }
    }

    fn mort_step(&mut self, pool: &mut Pool, owner: u8, _s: u8) {
        // a heartbeat that slows and stops
        let step = self.bar * 16 + self.st as i32;
        const BEATS: [(i32, f32); 5] = [(5, 0.5), (9, 0.42), (14, 0.33), (21, 0.24), (31, 0.15)];
        for &(at, v) in BEATS.iter() {
            if step == at {
                pool.drum(owner, T_HEART, 2, K_HEART, v, 0.0, &[46.0, 0.34, 0.2, 0.6, 0.0, 0.0]);
            }
        }
    }

    // ------------------------------------------------------------ a level

    fn level_bar(&mut self, pool: &mut Pool, owner: u8) {
        let th = &THEMES[self.theme as usize];
        let b = self.bar;
        // sections of 16 bars: the density breathes; now and then a window of near silence
        if b % 16 == 0 {
            let r = self.rng.f();
            self.dens = if r < 0.3 { 0.5 } else if r < 0.75 { 1.0 } else { 1.5 };
            if b >= 32 && self.silent <= 0 && self.rng.chance(0.18) {
                self.silent = 6 + self.rng.int(5) as i32;
            }
        }
        if self.silent > 0 {
            self.silent -= 1;
        }
        // drones: the root, and a second voice that moves every 6-12 bars
        let root = th.root;
        Self::hold_set(pool, owner, T_DRONE, P_DRONE_DARK, &[root], 0.5, 0.0);
        self.d2_bars -= 1;
        if self.d2_bars <= 0 {
            self.d2_bars = 6 + self.rng.int(7) as i32;
            let mv = th.moves[self.rng.int(4) as usize];
            self.d2 = root + mv + if self.theme == 4 && self.rng.chance(0.5) { 12 } else { 0 };
        }
        let d2 = self.d2;
        if self.theme == 4 {
            // the abyss glides from one note to the next
            if !pool.has_note(owner, T_DRONE2, d2 as f32) {
                let from = pool.v.iter().find(|v| v.on && v.owner == owner && v.track == T_DRONE2 && v.env.stage != crate::dsp::ENV_REL).map(|v| v.note).unwrap_or(0.0);
                pool.release(owner, T_DRONE2);
                pool.synth(owner, T_DRONE2, 3, th.drone2, d2 as f32, 0.45, i32::MAX, 0.0, 1.0, from);
            }
        } else {
            Self::hold_set(pool, owner, T_DRONE2, th.drone2, &[d2], 0.38, 0.0);
        }
        // a sub swell now and then
        if b % 12 == 6 && self.rng.chance(0.6) {
            pool.release(owner, T_SUB);
            pool.synth(owner, T_SUB, 2, P_SUB, (root - 12) as f32, 0.3, (self.spb * 40.0) as i32, 0.0, 1.0, 0.0);
        }
        // musical events per theme
        self.mev[0] -= 1;
        if self.mev[0] <= 0 && self.silent <= 0 {
            let (lo, hi) = match self.theme {
                3 => (8, 14),
                4 => (6, 12),
                _ => (8, 16),
            };
            self.mev[0] = lo + self.rng.int((hi - lo) as u32) as i32;
            let pan = self.rng.bi() * 0.8;
            match self.theme {
                0 | 1 => {
                    let n = root + 24 + [0, 3, 7, 1][self.rng.int(4) as usize];
                    pool.synth(owner, T_BOWED, 2, P_BOWED, n as f32, 0.6, (self.spb * 64.0) as i32, pan, 1.0, 0.0);
                }
                2 => {
                    // a dissonant cluster swelling in the cold
                    let n = root + 12 + [0, 5, 7][self.rng.int(3) as usize];
                    let g = (self.spb * 48.0) as i32;
                    pool.synth(owner, T_EVENT, 4, P_PAD_COLD, n as f32, 0.6, g, -0.4, 1.0, 0.0);
                    pool.synth(owner, T_EVENT, 4, P_PAD_COLD, (n + 1) as f32, 0.55, g, 0.4, 1.0, 0.0);
                    if self.rng.chance(0.5) {
                        pool.synth(owner, T_BOWED, 2, P_BOWED, (n + 25) as f32, 0.5, g, pan, 1.0, 0.0);
                    }
                }
                3 => {
                    // the far choir: a slow Dorian chord, and a bell below
                    let ch = P_CHOEUR[self.rng.int(2) as usize][self.rng.int(4) as usize];
                    let tonic = root % 12;
                    let mut v = [0i32; 5];
                    let k = voicing(&[0; 5], 0, ch, tonic, 60, &mut v);
                    let g = (self.spb * 56.0) as i32;
                    for (i, &n) in v[..k].iter().enumerate() {
                        let p = if i % 2 == 0 { -0.6 } else { 0.6 };
                        pool.synth(owner, T_CHOIR, 6, P_CHOIR, n as f32, 0.5, g, p, 1.0, 0.0);
                    }
                    if self.rng.chance(0.4) {
                        pool.synth(owner, T_BELL, 2, P_BELL_DEEP, (root + 12) as f32, 0.6, g, pan, 1.0, 0.0);
                    }
                }
                _ => {
                    // something singing far below: a thin gliding whistle
                    let n = root + 48 + [0, 1, 6, 11][self.rng.int(4) as usize];
                    let from = n + [3, -2, 5, -4][self.rng.int(4) as usize];
                    pool.synth(owner, T_WHISTLE, 2, P_WHISTLE, n as f32, 0.6, (self.spb * 40.0) as i32, pan, 1.0, from as f32);
                }
            }
        }
    }

    fn level_step(&mut self, _pool: &mut Pool, _owner: u8, _s: u8, dt: f32) {
        // ambient events around the listener (fewer while the chase covers them)
        let th = &THEMES[self.theme as usize];
        let quiet = if self.silent > 0 { 0.3 } else { 1.0 };
        let k = self.dens * quiet * (1.0 - 0.7 * smoothstep(0.3, 0.9, self.tens));
        for i in 0..4 {
            let e = th.ev[i];
            self.ev[i] -= dt * k;
            if self.ev[i] <= 0.0 {
                // exponential intervals around the mean (clusters and gaps, like the real thing)
                let u = max(self.rng.f(), 0.02);
                self.ev[i] = -log2(u) * 0.693 / max(e.1, 0.001);
                self.around(e);
                // sewers and caves: drops come in little runs
                if (e.0 == S_GOUTTE || e.0 == S_GOUTTE_LOIN) && self.rng.chance(0.3) {
                    self.ev[i] = 0.15 + 0.4 * self.rng.f();
                }
            }
        }
    }

    // ------------------------------------------------------------ the tension layer

    fn tension_bar(&mut self, pool: &mut Pool, owner: u8) {
        let root = THEMES[self.theme as usize].root;
        let b = self.bar;
        let lanes = self.grp_t;
        // tier 1: the dread of a minor second in the low strings, a dull pulse
        if lanes[G_T1 as usize] > 0.0 {
            pool.g = G_T1;
            Self::hold_set(pool, owner, T_TSTR, P_STRINGS, &[root + 12, root + 13], 0.7, 0.5);
        }
        // tier 3: a high cluster, a riser every four bars
        if lanes[G_T1 as usize + 2] > 0.0 {
            pool.g = G_T1 + 2;
            Self::hold_set(pool, owner, T_THI, P_STRINGS_HI, &[root + 36, root + 37, root + 42], 0.7, 0.7);
            if b % 4 == 2 {
                let dur = self.spb * 32.0 / pool.sr;
                pool.drum(owner, T_TFX, 1, K_RISER, 0.12, 0.0, &[300.0, 5000.0, dur, 0.15, 80.0, 0.0]);
            }
        }
        // tier 4: braams, impacts
        if lanes[G_T1 as usize + 3] > 0.0 && b % 2 == 0 {
            pool.g = G_T1 + 3;
            let g = (self.spb * 24.0) as i32;
            for &(n, v) in [(root, 0.9), (root + 1, 0.7), (root + 7, 0.6)].iter() {
                pool.synth(owner, T_TBRASS, 6, P_BRASS, n as f32, v, g, 0.0, 1.0, 0.0);
            }
            pool.drum(owner, T_TFX, 2, K_IMPACT, 0.5, 0.0, &[90.0, 30.0, 1.4, 0.5, 0.0, 0.0]);
        }
        pool.g = G_ALL;
    }

    fn tension_step(&mut self, pool: &mut Pool, owner: u8, s: u8) {
        let root = THEMES[self.theme as usize].root;
        let lanes = self.grp_t;
        if lanes[G_T1 as usize] > 0.0 && (s == 0 || s == 10) {
            pool.g = G_T1;
            let f = mtof((root - 12) as f32) * 1.5;
            pool.drum(owner, T_TKICK, 2, K_KICK, if s == 0 { 0.35 } else { 0.22 }, 0.0, &[f, f * 2.2, 0.04, 0.4, 0.0, 1.2]);
        }
        if lanes[G_T1 as usize + 1] > 0.0 {
            pool.g = G_T1 + 1;
            let t = TOMS[s as usize];
            if t > 0.0 {
                let f = mtof((root + 7) as f32) * if s == 6 || s == 14 { 1.33 } else { 1.0 };
                pool.drum(owner, T_TPERC, 4, K_TOM, 0.32 * t, if s % 2 == 0 { -0.3 } else { 0.3 }, &[f, 0.45, 0.0, 0.0, 0.0, 0.0]);
            }
            let o = OST[s as usize];
            if o > 0 {
                let n = root + 12 + if o == 2 { 1 } else { 0 };
                let v = if s % 4 == 0 { 0.8 } else { 0.55 };
                pool.release(owner, T_TOST);
                pool.synth(owner, T_TOST, 3, P_SPICCATO, n as f32, v, (self.spb * 0.7) as i32, 0.0, 1.0, 0.0);
            }
        }
        if lanes[G_T1 as usize + 2] > 0.0 && s % 8 == 4 && self.rng.chance(0.25) {
            pool.g = G_T1 + 2;
            let n = root + 30 + self.rng.int(12) as i32;
            pool.synth(owner, T_BOWED, 3, P_BOWED, n as f32, 0.6, (self.spb * 6.0) as i32, self.rng.bi() * 0.7, 1.0, 0.0);
        }
        pool.g = G_ALL;
    }
}
