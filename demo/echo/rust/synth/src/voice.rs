//! Voices: the patch-driven synth voice (drones, pads, choir, strings, a distant piano, bowed
//! metal, music box, bells) and the modelled percussion and textures of the music (impacts,
//! toms, risers, wind, heartbeats, bubbles). Every voice renders up to one block into scratch
//! buffers; the engine then applies fades, layer gains, panning and sends. The effect layers
//! (sfx.rs) use the same voice structure.

use crate::dsp::*;
use crate::m::*;

pub const BLK: usize = 128;

// oscillators
pub const OSC_SS: u8 = 0; // supersaw: up to 7 detuned PolyBLEP saws, spread in stereo (SIMD)
pub const OSC_PULSE: u8 = 1; // PolyBLEP pulse with PWM
pub const OSC_SAWSQ: u8 = 2; // two saws + sub square
pub const OSC_FM: u8 = 3; // 2-operator FM (bells, glass, marimba) with a detuned twin carrier
pub const OSC_EP: u8 = 4; // FM electric piano / celesta with a tine transient and autopan
pub const OSC_SINE: u8 = 5; // sine/triangle blend with breath noise
pub const OSC_PIANO: u8 = 6; // additive piano: stretched partials, two strings beating, a hammer
pub const OSC_BOWED: u8 = 7; // bowed metal: inharmonic partials swelling and wavering, bow noise

pub const F_NONE: u8 = 0;
pub const F_LP: u8 = 1;
pub const F_LAD: u8 = 2;

// buses
pub const B_MAIN: u8 = 0;
pub const B_CHORUS: u8 = 1;
pub const B_CHOIR: u8 = 2;

// voice kinds
pub const K_SYNTH: u8 = 1;
pub const K_KICK: u8 = 2;
pub const K_TOM: u8 = 3;
pub const K_METAL: u8 = 4;
pub const K_RISER: u8 = 6;
pub const K_IMPACT: u8 = 7;
pub const K_WIND: u8 = 8;
pub const K_HEART: u8 = 10;
pub const K_BUBBLES: u8 = 14;
pub const K_SFX: u8 = 16;

#[derive(Clone, Copy)]
pub struct Patch {
    pub osc: u8,
    pub n: u8,
    pub det: f32,
    pub wid: f32,
    pub pw: f32,
    pub pwm: f32,
    pub fm_r: f32,
    pub fm_i: f32,
    pub fm_d: f32,
    /// FM index floor, as a fraction of fm_i (what remains after the fm_d decay).
    pub fmf: f32,
    pub sub: f32,
    pub noise: f32,
    pub a: f32,
    pub d: f32,
    pub s: f32,
    pub r: f32,
    pub flt: u8,
    pub cut: f32,
    pub key: f32,
    pub fenv: f32,
    pub fa: f32,
    pub fd: f32,
    pub q: f32,
    pub drive: f32,
    pub vib: f32,
    pub vrate: f32,
    pub vdel: f32,
    pub glide: f32,
    /// Slow filter motion: depth (octaves) and rate (Hz).
    pub flfo: f32,
    pub frate: f32,
    /// Slow pan sway (kelp): depth (0..1) and rate (Hz).
    pub plfo: f32,
    pub prate: f32,
    pub gain: f32,
    pub rev: f32,
    pub dly: f32,
    pub bus: u8,
}

const BASE: Patch = Patch {
    osc: OSC_SS,
    n: 2,
    det: 0.006,
    wid: 0.5,
    pw: 0.5,
    pwm: 0.0,
    fm_r: 1.0,
    fm_i: 0.0,
    fm_d: 0.3,
    fmf: 0.12,
    sub: 0.0,
    noise: 0.0,
    a: 0.005,
    d: 0.3,
    s: 0.7,
    r: 0.3,
    flt: F_LP,
    cut: 2000.0,
    key: 0.5,
    fenv: 0.0,
    fa: 0.001,
    fd: 0.2,
    q: 0.7,
    drive: 0.0,
    vib: 0.0,
    vrate: 5.5,
    vdel: 0.3,
    glide: 0.0,
    flfo: 0.0,
    frate: 0.1,
    plfo: 0.0,
    prate: 0.05,
    gain: 0.1,
    rev: 0.2,
    dly: 0.0,
    bus: B_MAIN,
};

pub const P_DRONE_DARK: u8 = 0;
pub const P_DRONE_HOLLOW: u8 = 1;
pub const P_SUB: u8 = 2;
pub const P_PAD_COLD: u8 = 3;
pub const P_CHOIR: u8 = 4;
pub const P_STRINGS: u8 = 5;
pub const P_STRINGS_HI: u8 = 6;
pub const P_SPICCATO: u8 = 7;
pub const P_BRASS: u8 = 8;
pub const P_PIANO: u8 = 9;
pub const P_PIANO_FELT: u8 = 10;
pub const P_MUSICBOX: u8 = 11;
pub const P_CELESTA: u8 = 12;
pub const P_BELL_DEEP: u8 = 13;
pub const P_BOWED: u8 = 14;
pub const P_GLASS: u8 = 15;
pub const P_PAD_WARM: u8 = 16;
pub const P_FALL: u8 = 17;
pub const P_ALIEN: u8 = 18;
pub const P_WHISTLE: u8 = 19;

pub static PATCHES: [Patch; 20] = [
    // P_DRONE_DARK: three low saws under a low, slowly breathing cutoff; driven a little so
    // phone speakers hear its harmonics
    Patch { osc: OSC_SS, n: 3, det: 0.004, wid: 0.8, a: 4.0, d: 2.0, s: 1.0, r: 6.0, cut: 190.0, key: 0.15, q: 1.1, flfo: 0.8, frate: 0.045, drive: 1.2, gain: 0.07, rev: 0.45, bus: B_CHORUS, ..BASE },
    // P_DRONE_HOLLOW: hollow FM octave drone (ratio 2, low index), wandering in space
    Patch { osc: OSC_FM, fm_r: 2.0, fm_i: 0.7, fmf: 0.6, fm_d: 4.0, wid: 0.9, a: 5.0, d: 3.0, s: 1.0, r: 6.0, flt: F_LP, cut: 900.0, key: 0.2, flfo: 0.45, frate: 0.03, plfo: 0.35, prate: 0.021, gain: 0.04, rev: 0.5, bus: B_CHORUS, ..BASE },
    // P_SUB: sine sub with a little triangle and drive (heard on phone speakers too)
    Patch { osc: OSC_SINE, pw: 0.15, a: 2.0, d: 2.0, s: 0.9, r: 3.0, cut: 500.0, key: 0.0, drive: 1.4, gain: 0.16, rev: 0.04, ..BASE },
    // P_PAD_COLD: glassy FM pad that blooms and settles
    Patch { osc: OSC_FM, fm_r: 2.0, fm_i: 1.0, fmf: 0.4, fm_d: 3.0, wid: 0.9, a: 3.0, d: 3.0, s: 0.85, r: 4.5, flt: F_LP, cut: 1800.0, key: 0.25, flfo: 0.5, frate: 0.05, gain: 0.028, rev: 0.7, bus: B_CHORUS, ..BASE },
    // P_CHOIR: thin saws into the vowel-formant bus: far voices
    Patch { osc: OSC_SS, n: 4, det: 0.005, wid: 0.9, vib: 0.12, vrate: 4.6, vdel: 0.6, a: 2.6, d: 1.5, s: 0.9, r: 3.5, cut: 2600.0, key: 0.2, q: 0.6, gain: 0.045, rev: 0.75, bus: B_CHOIR, ..BASE },
    // P_STRINGS: low strings, slight vibrato, a filter flutter like a tremolo
    Patch { osc: OSC_SS, n: 3, det: 0.005, wid: 0.7, vib: 0.07, vrate: 5.2, vdel: 0.6, a: 1.2, d: 2.0, s: 0.9, r: 1.8, cut: 700.0, key: 0.35, fenv: 0.6, fa: 1.2, fd: 2.5, q: 0.85, drive: 1.3, flfo: 0.5, frate: 6.5, gain: 0.055, rev: 0.45, bus: B_CHORUS, ..BASE },
    // P_STRINGS_HI: quiet high strings for the clusters of the chase
    Patch { osc: OSC_SS, n: 3, det: 0.004, wid: 0.9, vib: 0.12, vrate: 5.8, vdel: 0.3, a: 1.6, d: 2.0, s: 0.9, r: 2.0, cut: 2600.0, key: 0.2, gain: 0.022, rev: 0.65, bus: B_CHORUS, ..BASE },
    // P_SPICCATO: short bowed-saw ostinato
    Patch { osc: OSC_SAWSQ, det: 0.005, a: 0.004, d: 0.17, s: 0.0, r: 0.09, flt: F_LAD, cut: 360.0, key: 0.35, fenv: 2.0, fa: 0.001, fd: 0.11, q: 1.1, drive: 1.6, gain: 0.26, rev: 0.28, ..BASE },
    // P_BRASS: the "braam": a low swell whose filter tears open
    Patch { osc: OSC_SS, n: 5, det: 0.008, wid: 0.8, a: 0.25, d: 1.5, s: 0.7, r: 1.8, cut: 170.0, key: 0.3, fenv: 3.0, fa: 0.5, fd: 1.6, q: 0.9, drive: 1.8, gain: 0.085, rev: 0.5, ..BASE },
    // P_PIANO: the distant piano (additive, stretched partials, two strings, felt hammer)
    Patch { osc: OSC_PIANO, det: 0.0009, fm_i: 1.0, fm_d: 3.5, noise: 0.25, a: 0.001, d: 1.0, s: 1.0, r: 0.6, flt: F_LP, cut: 3800.0, key: 0.4, gain: 0.16, rev: 0.6, dly: 0.2, ..BASE },
    // P_PIANO_FELT: the same piano, close, soft and dark (the journal)
    Patch { osc: OSC_PIANO, det: 0.0007, fm_i: 0.6, fm_d: 2.6, noise: 0.12, a: 0.001, d: 1.0, s: 1.0, r: 0.45, flt: F_LP, cut: 1900.0, key: 0.4, gain: 0.13, rev: 0.32, dly: 0.05, ..BASE },
    // P_MUSICBOX: inharmonic comb tine
    Patch { osc: OSC_FM, fm_r: 5.4, fm_i: 0.7, fmf: 0.0, fm_d: 0.12, wid: 0.7, a: 0.001, d: 1.6, s: 0.0, r: 0.7, flt: F_LP, cut: 8000.0, key: 0.0, gain: 0.11, rev: 0.42, dly: 0.14, ..BASE },
    // P_CELESTA: FM tine, soft
    Patch { osc: OSC_EP, fm_r: 1.0, fm_i: 0.9, fm_d: 0.3, a: 0.001, d: 1.8, s: 0.0, r: 0.7, flt: F_LP, cut: 7000.0, key: 0.1, gain: 0.13, rev: 0.5, dly: 0.22, bus: B_CHORUS, ..BASE },
    // P_BELL_DEEP: inharmonic bell, far away
    Patch { osc: OSC_FM, fm_r: 1.41, fm_i: 1.8, fmf: 0.15, fm_d: 1.5, wid: 0.8, a: 0.002, d: 6.0, s: 0.0, r: 4.0, flt: F_LP, cut: 2400.0, key: 0.1, gain: 0.1, rev: 0.75, dly: 0.3, ..BASE },
    // P_BOWED: bowed metal (a waterphone, a bowed cymbal)
    Patch { osc: OSC_BOWED, fm_i: 0.15, wid: 0.8, a: 1.8, d: 2.0, s: 1.0, r: 3.0, flt: F_LP, cut: 6000.0, key: 0.0, gain: 0.04, rev: 0.75, dly: 0.1, ..BASE },
    // P_GLASS: FM glass bell (light falling at the exit)
    Patch { osc: OSC_FM, fm_r: 2.0, fm_i: 1.4, fm_d: 0.25, wid: 0.6, a: 0.002, d: 1.2, s: 0.0, r: 0.9, flt: F_NONE, gain: 0.12, rev: 0.6, dly: 0.3, ..BASE },
    // P_PAD_WARM: two saws, low-passed: the relief of the exit
    Patch { osc: OSC_SS, n: 3, det: 0.005, wid: 0.8, a: 2.5, d: 2.0, s: 0.9, r: 4.0, cut: 800.0, key: 0.4, q: 0.8, flfo: 0.25, frate: 0.08, gain: 0.05, rev: 0.55, bus: B_CHORUS, ..BASE },
    // P_FALL: the death: a wide detuned cluster gliding down while its filter closes
    Patch { osc: OSC_SS, n: 5, det: 0.009, wid: 1.0, a: 0.02, d: 6.0, s: 0.6, r: 6.0, cut: 1500.0, key: 0.2, fenv: 1.2, fa: 0.01, fd: 8.0, q: 0.8, drive: 1.5, glide: 5.0, gain: 0.06, rev: 0.65, bus: B_CHORUS, ..BASE },
    // P_ALIEN: inharmonic FM pad (ratio sqrt 2) that glides between notes (the abyss)
    Patch { osc: OSC_FM, fm_r: 1.414, fm_i: 1.2, fmf: 0.5, fm_d: 5.0, wid: 1.0, a: 3.0, d: 4.0, s: 0.85, r: 5.0, flt: F_LP, cut: 1400.0, key: 0.2, flfo: 0.6, frate: 0.03, plfo: 0.4, prate: 0.04, glide: 4.0, gain: 0.03, rev: 0.8, bus: B_CHORUS, ..BASE },
    // P_WHISTLE: a high, thin, gliding sine: something singing far below
    Patch { osc: OSC_SINE, pw: 0.05, noise: 0.01, a: 1.5, d: 1.0, s: 0.8, r: 2.0, cut: 3000.0, key: 0.0, vib: 0.15, vrate: 4.0, vdel: 0.5, glide: 1.5, gain: 0.03, rev: 0.85, dly: 0.3, ..BASE },
];

#[derive(Clone, Copy)]
#[repr(C, align(16))]
pub struct Voice {
    pub ph: [f32; 8],
    pub inc: [f32; 8],
    pub wl: [f32; 8],
    pub wr: [f32; 8],
    pub on: bool,
    pub mono: bool,
    pub kind: u8,
    pub owner: u8,
    pub track: u8,
    pub bus: u8,
    pub sfx: u8,
    /// Gain lane of the composer (zone layer, tension layer...).
    pub grp: u8,
    pub age: u32,
    pub inst: u32,
    pub t: u32,
    pub gate: i32,
    pub note: f32,
    pub freq: f32,
    pub tfreq: f32,
    pub gco: f32,
    pub pl: f32,
    pub pr: f32,
    pub env: Env,
    pub fenv: Env,
    pub f: [Svf; 4],
    pub lad: Ladder,
    pub fc: SvfC,
    pub fc2: SvfC,
    pub lg: f32,
    pub rng: u32,
    pub rng2: u32,
    pub p: Patch,
    pub x: [f32; 24],
    pub bub: Bubbles,
    pub kill: f32,
    pub kdec: f32,
    pub bright: f32,
    pub gain: f32,
    pub rev: f32,
    pub dly: f32,
    /// Effect layers: reverb send multiplier of the effect.
    pub wet: f32,
    /// Effect layers: the emitter this layer feeds (255: the head or interface bus).
    pub em: u8,
    pub l: crate::sfx::L,
}

/// Per-owner render context.
#[derive(Clone, Copy)]
pub struct Rc {
    pub sr: f32,
    pub isr: f32,
    pub pitch: f32,
    pub cut: f32,
}

const SS7: [f32; 7] = [-1.0, -0.5716, -0.1775, 0.0, 0.181, 0.5651, 0.9768];

impl Voice {
    pub fn reset_common(&mut self, kind: u8, owner: u8, track: u8, age: u32, seed: u32) {
        self.on = true;
        self.kind = kind;
        self.owner = owner;
        self.track = track;
        self.age = age;
        self.t = 0;
        self.gate = i32::MAX;
        self.kill = 1.0;
        self.kdec = 0.0;
        self.f = [Svf { s1: 0.0, s2: 0.0 }; 4];
        self.lad = Ladder { s: [0.0; 4] };
        self.x = [0.0; 24];
        self.bub = Bubbles::ZERO;
        self.rng = hash(seed) | 1;
        self.rng2 = hash(seed ^ 0x55aa_1234) | 1;
        self.bright = 1.0;
        self.rev = 0.0;
        self.dly = 0.0;
        self.wet = 1.0;
        self.em = 255;
        self.bus = B_MAIN;
        self.mono = true;
        self.sfx = 255;
        self.grp = 0;
        self.inst = 0;
        self.env = Env { stage: 0, lvl: 0.0, ainc: 0.0, dco: 0.0, sus: 0.0, rco: 0.0 };
        self.fenv = self.env;
        let (l, r) = pan_gains(0.0);
        self.pl = l;
        self.pr = r;
    }
    pub fn set_pan(&mut self, p: f32) {
        if self.mono {
            let (l, r) = pan_gains(p);
            self.pl = l;
            self.pr = r;
        } else {
            self.pl = min(1.0, 1.0 - p);
            self.pr = min(1.0, 1.0 + p);
        }
    }
    /// Fade out over ~3 ms (voice stealing, stop()).
    pub fn kill_fast(&mut self, sr: f32) {
        if self.kdec == 0.0 {
            self.kdec = 1.0 / (0.003 * sr);
        }
    }
    /// Fade out over `t` seconds (layers that are no longer heard).
    pub fn kill_slow(&mut self, t: f32, sr: f32) {
        if self.kdec == 0.0 {
            self.kdec = 1.0 / (max(t, 0.003) * sr);
        }
    }
}

// ---------------------------------------------------------------- synth voice

#[allow(clippy::too_many_arguments)]
pub fn start_synth(v: &mut Voice, p: &Patch, note: f32, vel: f32, gate: i32, pan: f32, bright: f32, from_note: f32, sr: f32) {
    v.p = *p;
    v.note = note;
    v.tfreq = mtof(note);
    v.freq = if p.glide > 0.0 && from_note > 0.0 { mtof(from_note) } else { v.tfreq };
    v.gco = exp(-16.0 / (max(p.glide, 0.001) * sr));
    v.gate = gate;
    v.gain = vel * p.gain;
    v.bright = bright;
    v.rev = p.rev;
    v.dly = p.dly;
    v.bus = p.bus;
    v.env.set(p.a, p.d, p.s, p.r, sr);
    v.env.start();
    v.fenv.set(p.fa, p.fd, 0.0, p.fd, sr);
    v.fenv.start();
    v.mono = !(p.osc == OSC_SS || p.osc == OSC_FM || p.osc == OSC_EP) || p.flt == F_LAD;
    v.set_pan(pan);
    v.x[18] = pan;
    // lanes (supersaw) and phases
    let mut rng = Rng::new(v.rng);
    let n = (p.n as usize).clamp(1, 7);
    let mut tot = 0.0;
    for k in 0..8 {
        if k < n {
            let off = if n == 7 { SS7[k] } else if n == 1 { 0.0 } else { -1.0 + 2.0 * k as f32 / (n - 1) as f32 };
            v.inc[k] = 1.0 + off * p.det;
            let g = if abs(off) < 0.01 { 1.0 } else { 0.78 };
            tot += g * g;
            let (l, r) = pan_gains(off * p.wid);
            v.wl[k] = g * l * 1.414;
            v.wr[k] = g * r * 1.414;
        } else {
            v.inc[k] = 1.0;
            v.wl[k] = 0.0;
            v.wr[k] = 0.0;
        }
        v.ph[k] = rng.f();
    }
    let norm = 1.0 / sqrt(max(tot, 1.0));
    for k in 0..8 {
        v.wl[k] *= norm;
        v.wr[k] *= norm;
    }
    if p.osc == OSC_FM || p.osc == OSC_EP {
        for k in 0..4 {
            v.ph[k] = 0.0;
        }
        v.x[0] = p.fm_i * 0.159; // index (turns)
        v.x[1] = decay_coef(p.fm_d, sr);
        v.x[2] = p.fm_i * 0.159 * p.fmf; // floor
        v.x[3] = 0.25; // tine level
        v.x[4] = decay_coef(0.03, sr);
    }
    if p.osc == OSC_PIANO {
        // partials 1..6 of one string, stretched like a real string (f k sqrt(1 + B k^2)),
        // then partials 1 and 2 of a second string a hair away: the beating of a unison
        let b = 0.0004 * exp2((note - 60.0) * (1.0 / 24.0));
        let bright = clamp(0.35 + 0.65 * vel, 0.2, 1.0) * p.fm_i;
        let kd = exp2(-(note - 60.0) * (1.0 / 30.0)); // low notes ring longer
        let mut tot = 0.0;
        for k in 0..8 {
            let (h, det, lvl) = match k {
                6 => (1.0, 1.0 + p.det, 0.55),
                7 => (2.0, 1.0 - p.det * 0.7, 0.4),
                _ => ((k + 1) as f32, 1.0, 1.0),
            };
            let ratio = h * sqrt(1.0 + b * h * h) * det;
            let audible = v.tfreq * ratio < 0.42 * sr;
            v.inc[k] = ratio;
            v.wl[k] = if audible { lvl * powf(h, -(1.75 - 0.9 * bright)) } else { 0.0 };
            // the higher partials die first
            let hh = h - 1.0;
            let tau = p.fm_d * kd * 1.4 / (1.0 + 0.6 * hh + 0.15 * hh * hh);
            v.wr[k] = decay_coef(max(tau, 0.08), sr);
            v.ph[k] = 0.0;
            tot += v.wl[k];
        }
        let g = 1.2 / max(tot, 0.5);
        for k in 0..8 {
            v.wl[k] *= g;
        }
        v.x[0] = p.noise * (0.4 + 0.6 * vel); // hammer
        v.x[1] = decay_coef(0.012, sr);
    }
    if p.osc == OSC_BOWED {
        // five inharmonic partials of a bowed plate; each one's level wanders on its own
        const R: [f32; 5] = [1.0, 1.51, 2.37, 2.93, 4.12];
        const A: [f32; 5] = [1.0, 0.75, 0.55, 0.42, 0.3];
        for k in 0..8 {
            if k < 5 {
                v.inc[k] = R[k] * (1.0 + 0.002 * rng.bi());
                let nominal = if v.tfreq * R[k] < 0.42 * sr { A[k] } else { 0.0 };
                v.x[1 + k] = nominal;
                v.wl[k] = 0.0;
                v.wr[k] = nominal * (0.4 + 0.6 * rng.f());
            } else {
                v.inc[k] = 1.0;
                v.wl[k] = 0.0;
                v.wr[k] = 0.0;
            }
            v.ph[k] = rng.f();
        }
        v.x[0] = 0.0;
        v.x[7] = rng.f();
        v.fc2 = SvfC::new(clamp(v.tfreq * 2.37, 100.0, 0.4 * sr) / sr, 4.0);
    }
    if p.drive > 0.0 {
        v.x[10] = 1.0 / tanh(p.drive);
    }
    v.x[15] = rng.f(); // vibrato / pwm phase
    v.x[16] = rng.f(); // filter LFO phase
    v.x[17] = rng.f(); // pan LFO phase
}

#[inline(always)]
fn blep(t: f32, dt: f32) -> f32 {
    if t < dt {
        let x = t / dt;
        x + x - x * x - 1.0
    } else if t > 1.0 - dt {
        let x = (t - 1.0) / dt;
        x * x + x + x + 1.0
    } else {
        0.0
    }
}

#[cfg(target_feature = "simd128")]
#[inline(always)]
pub fn supersaw(ph: &mut [f32; 8], dt: &[f32; 8], wl: &[f32; 8], wr: &[f32; 8], _n: usize, ol: &mut [f32; 16], or: &mut [f32; 16], m: usize) {
    use core::arch::wasm32::*;
    unsafe {
        let one = f32x4_splat(1.0);
        let two = f32x4_splat(2.0);
        let mut p0 = v128_load(ph.as_ptr() as *const v128);
        let mut p1 = v128_load(ph.as_ptr().add(4) as *const v128);
        let d0 = v128_load(dt.as_ptr() as *const v128);
        let d1 = v128_load(dt.as_ptr().add(4) as *const v128);
        let id0 = f32x4_div(one, d0);
        let id1 = f32x4_div(one, d1);
        let o0 = f32x4_sub(one, d0);
        let o1 = f32x4_sub(one, d1);
        let wl0 = v128_load(wl.as_ptr() as *const v128);
        let wl1 = v128_load(wl.as_ptr().add(4) as *const v128);
        let wr0 = v128_load(wr.as_ptr() as *const v128);
        let wr1 = v128_load(wr.as_ptr().add(4) as *const v128);
        #[inline(always)]
        unsafe fn saw(t: v128, dt: v128, idt: v128, omdt: v128, one: v128, two: v128) -> v128 {
            let naive = f32x4_sub(f32x4_add(t, t), one);
            let x1 = f32x4_mul(t, idt);
            let b1 = f32x4_sub(f32x4_mul(x1, f32x4_sub(two, x1)), one);
            let x2 = f32x4_mul(f32x4_sub(t, one), idt);
            let b2 = f32x4_add(f32x4_mul(x2, f32x4_add(x2, two)), one);
            let b = v128_bitselect(b1, v128_and(f32x4_gt(t, omdt), b2), f32x4_lt(t, dt));
            f32x4_sub(naive, b)
        }
        for j in 0..m {
            p0 = f32x4_add(p0, d0);
            p1 = f32x4_add(p1, d1);
            p0 = f32x4_sub(p0, v128_and(f32x4_ge(p0, one), one));
            p1 = f32x4_sub(p1, v128_and(f32x4_ge(p1, one), one));
            let s0 = saw(p0, d0, id0, o0, one, two);
            let s1 = saw(p1, d1, id1, o1, one, two);
            let l = f32x4_add(f32x4_mul(s0, wl0), f32x4_mul(s1, wl1));
            let r = f32x4_add(f32x4_mul(s0, wr0), f32x4_mul(s1, wr1));
            let a = i32x4_shuffle::<0, 2, 4, 6>(l, r);
            let b = i32x4_shuffle::<1, 3, 5, 7>(l, r);
            let c = f32x4_add(a, b);
            let d = f32x4_add(c, i32x4_shuffle::<1, 0, 3, 2>(c, c));
            ol[j] = f32x4_extract_lane::<0>(d);
            or[j] = f32x4_extract_lane::<2>(d);
        }
        v128_store(ph.as_mut_ptr() as *mut v128, p0);
        v128_store(ph.as_mut_ptr().add(4) as *mut v128, p1);
    }
}

#[cfg(not(target_feature = "simd128"))]
#[inline(always)]
pub fn supersaw(ph: &mut [f32; 8], dt: &[f32; 8], wl: &[f32; 8], wr: &[f32; 8], n: usize, ol: &mut [f32; 16], or: &mut [f32; 16], m: usize) {
    for j in 0..m {
        let mut l = 0.0;
        let mut r = 0.0;
        for k in 0..n {
            let mut t = ph[k] + dt[k];
            if t >= 1.0 {
                t -= 1.0;
            }
            ph[k] = t;
            let s = t + t - 1.0 - blep(t, dt[k]);
            l += s * wl[k];
            r += s * wr[k];
        }
        ol[j] = l;
        or[j] = r;
    }
}

/// Renders the synth voice into tl/tr (tr unused when the voice is mono).
pub fn render_synth(v: &mut Voice, c: &Rc, tl: &mut [f32; BLK], tr: &mut [f32; BLK], n: usize) {
    let p = v.p;
    let isr = c.isr;
    let mut ra = [0.0f32; 16];
    let mut rb = [0.0f32; 16];
    let gco16 = v.gco;
    let mut i = 0;
    while i < n {
        let m = min(16.0, (n - i) as f32) as usize;
        // ---- control rate
        if v.gate != i32::MAX {
            v.gate -= m as i32;
            if v.gate <= 0 {
                v.gate = i32::MAX;
                v.env.release();
                v.fenv.release();
            }
        }
        v.freq = v.tfreq + (v.freq - v.tfreq) * gco16;
        let tsec = v.t as f32 * isr;
        v.x[15] += p.vrate * m as f32 * isr;
        if v.x[15] >= 1.0 {
            v.x[15] -= 1.0;
        }
        let lfo = sin2pi(v.x[15]);
        let vib = if p.vib > 0.0 { exp2(p.vib * clamp((tsec - p.vdel) * 2.5, 0.0, 1.0) * lfo * (1.0 / 12.0)) } else { 1.0 };
        let f = v.freq * c.pitch * vib;
        let kt = exp2(p.key * (v.note - 60.0) * (1.0 / 12.0));
        let mut fl = 1.0;
        if p.flfo > 0.0 {
            v.x[16] += p.frate * m as f32 * isr;
            if v.x[16] >= 1.0 {
                v.x[16] -= 1.0;
            }
            fl = exp2(p.flfo * sin2pi(v.x[16]));
        }
        let fc = min(p.cut * kt * exp2(p.fenv * v.fenv.lvl) * v.bright * c.cut * fl, 0.45 * c.sr);
        match p.flt {
            F_LP => v.fc = SvfC::new(fc * isr, p.q),
            F_LAD => v.lg = ladder_g(fc * isr),
            _ => {}
        }
        // ---- oscillators
        match p.osc {
            OSC_SS => {
                let mut dt = [0.0f32; 8];
                for k in 0..8 {
                    dt[k] = min(f * v.inc[k] * isr, 0.45);
                }
                supersaw(&mut v.ph, &dt, &v.wl, &v.wr, p.n as usize, &mut ra, &mut rb, m);
            }
            OSC_PULSE => {
                let dt = min(f * isr, 0.45);
                let pw = clamp(p.pw + p.pwm * lfo, 0.05, 0.95);
                let dc = 2.0 * pw - 1.0;
                let mut ph = v.ph[0];
                for j in 0..m {
                    ph += dt;
                    if ph >= 1.0 {
                        ph -= 1.0;
                    }
                    let mut s = if ph < pw { 1.0 } else { -1.0 };
                    s += blep(ph, dt);
                    let mut t2 = ph - pw;
                    if t2 < 0.0 {
                        t2 += 1.0;
                    }
                    s -= blep(t2, dt);
                    ra[j] = (s - dc) * 0.7;
                }
                v.ph[0] = ph;
            }
            OSC_SAWSQ => {
                let d0 = min(f * isr, 0.45);
                let d1 = min(f * (1.0 + p.det) * isr, 0.45);
                let d2 = if f > 80.0 { d0 * 0.5 } else { d0 };
                let (mut a, mut b, mut q) = (v.ph[0], v.ph[1], v.ph[2]);
                for j in 0..m {
                    a += d0;
                    if a >= 1.0 {
                        a -= 1.0;
                    }
                    b += d1;
                    if b >= 1.0 {
                        b -= 1.0;
                    }
                    q += d2;
                    if q >= 1.0 {
                        q -= 1.0;
                    }
                    let s1 = a + a - 1.0 - blep(a, d0);
                    let s2 = b + b - 1.0 - blep(b, d1);
                    let mut sq = if q < 0.5 { 1.0 } else { -1.0 };
                    sq += blep(q, d2);
                    let mut t2 = q - 0.5;
                    if t2 < 0.0 {
                        t2 += 1.0;
                    }
                    sq -= blep(t2, d2);
                    ra[j] = (s1 * 0.55 + s2 * 0.45 + sq * p.sub) * 0.6;
                }
                v.ph[0] = a;
                v.ph[1] = b;
                v.ph[2] = q;
            }
            OSC_FM => {
                let dc = f * isr;
                let dm = f * p.fm_r * isr;
                let (mut pc, mut pc2, mut pm) = (v.ph[0], v.ph[1], v.ph[2]);
                let (mut ie, ico, fl) = (v.x[0], v.x[1], v.x[2]);
                let wa = 0.5 + 0.35 * p.wid;
                let wb = 1.0 - wa;
                for j in 0..m {
                    pc += dc;
                    pc2 += dc * 1.0035;
                    pm += dm;
                    if pc >= 1.0 {
                        pc -= 1.0;
                    }
                    if pc2 >= 1.0 {
                        pc2 -= 1.0;
                    }
                    if pm >= 1.0 {
                        pm -= floor(pm);
                    }
                    let mo = sin2pi(pm) * ie;
                    ie = fl + (ie - fl) * ico;
                    let c1 = sin2pi(pc + mo);
                    let c2 = sin2pi(pc2 + mo * 0.8);
                    ra[j] = c1 * wa + c2 * wb;
                    rb[j] = c1 * wb + c2 * wa;
                }
                v.ph[0] = pc;
                v.ph[1] = pc2;
                v.ph[2] = pm;
                v.x[0] = ie;
            }
            OSC_EP => {
                let dc = f * isr;
                let (mut pc, mut pt) = (v.ph[0], v.ph[1]);
                let (mut ie, ico, fl, mut te, tco) = (v.x[0], v.x[1], v.x[2], v.x[3], v.x[4]);
                let trem = 0.22 * sin2pi(v.x[15] * 0.8);
                for j in 0..m {
                    pc += dc;
                    if pc >= 1.0 {
                        pc -= 1.0;
                    }
                    pt += dc * 14.0;
                    if pt >= 1.0 {
                        pt -= floor(pt);
                    }
                    let mo = sin2pi(pc) * ie + sin2pi(pt) * te;
                    ie = fl + (ie - fl) * ico;
                    te *= tco;
                    let s = sin2pi(pc + mo);
                    ra[j] = s * (1.0 - trem);
                    rb[j] = s * (1.0 + trem);
                }
                v.ph[0] = pc;
                v.ph[1] = pt;
                v.x[0] = ie;
                v.x[3] = te;
            }
            OSC_PIANO => {
                let dt = f * isr;
                let (mut hn, hco) = (v.x[0], v.x[1]);
                for j in 0..m {
                    let mut s = 0.0;
                    for k in 0..8 {
                        let mut q = v.ph[k] + dt * v.inc[k];
                        if q >= 1.0 {
                            q -= floor(q);
                        }
                        v.ph[k] = q;
                        s += sin2pi(q) * v.wl[k];
                        v.wl[k] *= v.wr[k];
                    }
                    ra[j] = s + noise(&mut v.rng) * hn;
                    hn *= hco;
                }
                v.x[0] = hn;
            }
            OSC_BOWED => {
                // now and then one partial takes a new level (the bow's pressure and speed)
                v.x[0] -= m as f32;
                if v.x[0] <= 0.0 {
                    v.x[0] = (0.08 + 0.25 * (noise(&mut v.rng) * 0.5 + 0.5)) * c.sr;
                    let k = ((noise(&mut v.rng2) * 0.5 + 0.5) * 4.999) as usize;
                    v.wr[k] = v.x[1 + k] * (0.2 + 0.8 * (noise(&mut v.rng) * 0.5 + 0.5));
                }
                let kk = 1.0 - exp(-(m as f32) / (0.35 * c.sr));
                let mut amp = 0.0;
                for k in 0..5 {
                    v.wl[k] += (v.wr[k] - v.wl[k]) * kk;
                    amp += v.wl[k];
                }
                v.x[7] += 0.31 * m as f32 * isr;
                if v.x[7] >= 1.0 {
                    v.x[7] -= 1.0;
                }
                let mut dk = [0.0f32; 5];
                for k in 0..5 {
                    dk[k] = min(f * v.inc[k] * (1.0 + 0.0018 * sin2pi(v.x[7] + 0.23 * k as f32)) * isr, 0.45);
                }
                let fc2 = v.fc2;
                let bow = p.fm_i * amp;
                for j in 0..m {
                    let mut s = 0.0;
                    for k in 0..5 {
                        let mut q = v.ph[k] + dk[k];
                        if q >= 1.0 {
                            q -= 1.0;
                        }
                        v.ph[k] = q;
                        s += sin2pi(q) * v.wl[k];
                    }
                    ra[j] = s * 0.55 + v.f[1].bp(noise(&mut v.rng), &fc2) * bow;
                }
            }
            _ => {
                // OSC_SINE
                let dt = f * isr;
                let mut ph = v.ph[0];
                let tri = p.pw;
                for j in 0..m {
                    ph += dt;
                    if ph >= 1.0 {
                        ph -= 1.0;
                    }
                    let mut t = ph + 0.25;
                    if t >= 1.0 {
                        t -= 1.0;
                    }
                    let tr_ = 1.0 - 4.0 * abs(t - 0.5);
                    ra[j] = sin2pi(ph) * (1.0 - tri) + tr_ * tri + noise(&mut v.rng) * p.noise;
                }
                v.ph[0] = ph;
            }
        }
        // ---- filter, envelopes, drive
        let fcc = v.fc;
        let drive = p.drive;
        let nd = v.x[10];
        if v.mono {
            let stereo_src = p.osc == OSC_SS || p.osc == OSC_FM || p.osc == OSC_EP;
            for j in 0..m {
                let mut s = if stereo_src { (ra[j] + rb[j]) * 0.5 } else { ra[j] };
                s = match p.flt {
                    F_LP => v.f[0].lp(s, &fcc),
                    F_LAD => v.lad.run(s, v.lg, p.q),
                    _ => s,
                };
                if drive > 0.0 {
                    s = tanh(s * drive) * nd;
                }
                v.fenv.tick();
                tl[i + j] = s * v.env.tick();
            }
        } else {
            for j in 0..m {
                let (mut l, mut r) = (ra[j], rb[j]);
                if p.flt == F_LP {
                    l = v.f[0].lp(l, &fcc);
                    r = v.f[1].lp(r, &fcc);
                }
                if drive > 0.0 {
                    l = tanh(l * drive) * nd;
                    r = tanh(r * drive) * nd;
                }
                v.fenv.tick();
                let e = v.env.tick();
                tl[i + j] = l * e;
                tr[i + j] = r * e;
            }
        }
        for f in v.f.iter_mut() {
            f.flush();
        }
        v.t += m as u32;
        i += m;
    }
    if p.plfo > 0.0 {
        v.x[17] += p.prate * n as f32 * isr;
        if v.x[17] >= 1.0 {
            v.x[17] -= 1.0;
        }
        let pan = clamp(v.x[18] + p.plfo * sin2pi(v.x[17]), -1.0, 1.0);
        v.set_pan(pan);
    }
    if v.env.stage == ENV_IDLE {
        v.on = false;
    }
}

// ---------------------------------------------------------------- percussion and textures

/// `p` meaning depends on the kind (see each arm).
pub fn start_drum(v: &mut Voice, kind: u8, vel: f32, pan: f32, p: &[f32; 6], sr: f32) {
    v.gain = vel;
    v.mono = !matches!(kind, K_RISER | K_IMPACT | K_WIND | K_BUBBLES);
    v.set_pan(pan);
    let isr = 1.0 / sr;
    let x = &mut v.x;
    match kind {
        K_KICK => {
            // p: f_end, f_start, pitch tau (s), decay (s), click, drive
            x[0] = p[0];
            x[1] = p[1] - p[0];
            x[2] = exp(-isr / max(p[2], 0.002));
            x[3] = decay_coef(p[3], sr);
            x[4] = p[4];
            x[5] = max(p[5], 0.5);
            x[6] = 1.0 / tanh(x[5]);
            x[7] = 1.0;
            x[8] = 1.0;
            x[9] = 1.0;
            x[10] = exp(-isr / 0.0012);
        }
        K_TOM => {
            // p: freq, decay
            x[0] = p[0];
            x[1] = decay_coef(p[1], sr);
            x[2] = 1.0;
            x[3] = 1.0;
            x[4] = exp(-isr / 0.035);
            x[5] = 1.0;
            x[6] = decay_coef(0.04, sr);
        }
        K_METAL => {
            // p: freq, ratio, decay, index
            x[0] = p[0];
            x[1] = p[1];
            x[2] = decay_coef(p[2], sr);
            x[3] = 1.0;
            x[4] = p[3] * 0.159;
            x[5] = exp(-isr / 0.05);
        }
        K_RISER => {
            // p: cutoff from, cutoff to, duration (s), tone level, tone Hz
            x[0] = p[0];
            x[1] = p[1] / p[0];
            x[2] = max(p[2] * sr, 64.0);
            x[3] = p[3];
            x[4] = p[4];
        }
        K_IMPACT => {
            // p: f0, f1, decay, noise level (a deep thud, or a slow sub drop)
            x[0] = p[1];
            x[1] = p[0] - p[1];
            x[2] = exp(-isr / max(0.09, p[2] * 0.12));
            x[3] = decay_coef(p[2], sr);
            x[4] = 1.0;
            x[5] = 1.0;
            x[6] = 1.0;
            x[7] = decay_coef(p[2] * 0.5, sr);
            x[8] = p[3];
        }
        K_WIND => {
            // p: centre Hz, attack, release, Q (0: 2.2), wander (octaves, 0: 0.9)
            x[0] = p[0];
            x[1] = 0.0;
            x[2] = 0.33;
            x[3] = if p[3] > 0.0 { p[3] } else { 2.2 };
            x[4] = if p[4] > 0.0 { p[4] } else { 0.9 };
            v.env.set(p[1], 1.0, 1.0, p[2], sr);
            v.env.start();
        }
        K_HEART => {
            // p: freq, gap (s), decay (s), second beat level: lub-dub
            x[0] = p[0];
            x[1] = max(p[1] * sr, 1.0);
            x[2] = decay_coef(p[2], sr);
            x[3] = p[3];
            x[4] = exp(-isr / 0.025); // pitch envelope
            x[5] = 1.0; // amplitude
            x[6] = 1.0; // pitch envelope level
            x[7] = 0.0; // samples since the last beat
            x[8] = 0.0; // second beat done
            x[9] = 1.0 / (0.004 * sr); // attack ramp
        }
        K_BUBBLES => {
            // p: bubbles/s, centre Hz, spread (octaves), bubble decay (s), chirp (octaves), length (s; 0 = held)
            x[0] = p[0];
            x[1] = p[1];
            x[2] = p[2];
            x[3] = decay_coef(max(p[3], 0.005), sr);
            x[4] = chirp_coef(p[4], max(p[3], 0.005) * 0.5, sr);
            if p[5] > 0.0 {
                v.env.set(0.02, p[5], 0.0, 0.3, sr);
            } else {
                v.env.set(1.0, 1.0, 1.0, 1.5, sr);
            }
            v.env.start();
        }
        _ => {}
    }
}

pub fn render_drum(v: &mut Voice, c: &Rc, tl: &mut [f32; BLK], tr: &mut [f32; BLK], n: usize) {
    let isr = c.isr;
    let sr = c.sr;
    let x = &mut v.x;
    let alive;
    match v.kind {
        K_KICK => {
            let (f1, df, pco, aco, click, drive, nd) = (x[0], x[1], x[2], x[3], x[4], x[5], x[6]);
            let (mut pe, mut ae, mut ce, cco) = (x[7], x[8], x[9], x[10]);
            let mut ph = v.ph[0];
            for i in 0..n {
                let f = (f1 + df * pe) * c.pitch;
                pe *= pco;
                ph += f * isr;
                if ph >= 1.0 {
                    ph -= 1.0;
                }
                let cl = noise(&mut v.rng) * ce * click;
                ce *= cco;
                tl[i] = tanh((sin2pi(ph) * ae + cl) * drive) * nd * min(ae * 4.0, 1.0);
                ae *= aco;
            }
            v.ph[0] = ph;
            x[7] = pe;
            x[8] = ae;
            x[9] = ce;
            alive = ae > 0.0003;
        }
        K_TOM => {
            let (f, aco, pco, nco) = (x[0], x[1], x[4], x[6]);
            let (mut ae, mut pe, mut ne) = (x[2], x[3], x[5]);
            let mut ph = v.ph[0];
            for i in 0..n {
                ph += f * (1.0 + 0.6 * pe) * isr * c.pitch;
                if ph >= 1.0 {
                    ph -= 1.0;
                }
                pe *= pco;
                let s = sin2pi(ph) * ae + noise(&mut v.rng) * ne * 0.12;
                tl[i] = tanh(s * 1.5) * 0.85;
                ae *= aco;
                ne *= nco;
            }
            v.ph[0] = ph;
            x[2] = ae;
            x[3] = pe;
            x[5] = ne;
            alive = ae > 0.0003;
        }
        K_METAL => {
            let (f, ratio, aco, ico) = (x[0] * c.pitch, x[1], x[2], x[5]);
            let (mut ae, mut ie) = (x[3], x[4]);
            let (mut pc, mut pm, mut p2) = (v.ph[0], v.ph[1], v.ph[2]);
            for i in 0..n {
                pc += f * isr;
                pm += f * ratio * isr;
                p2 += f * 2.76 * isr;
                if pc >= 1.0 {
                    pc -= 1.0;
                }
                if pm >= 1.0 {
                    pm -= floor(pm);
                }
                if p2 >= 1.0 {
                    p2 -= 1.0;
                }
                let mo = sin2pi(pm) * ie;
                tl[i] = (sin2pi(pc + mo) + sin2pi(p2 + mo * 0.5) * 0.4) * ae * 0.75;
                ae *= aco;
                ie *= ico;
            }
            v.ph[0] = pc;
            v.ph[1] = pm;
            v.ph[2] = p2;
            x[3] = ae;
            x[4] = ie;
            alive = ae > 0.0003;
        }
        K_RISER => {
            let (f0, ratio, dur, tone, tf) = (x[0], x[1], x[2], x[3], x[4]);
            let mut i = 0;
            while i < n {
                let m = (n - i).min(16);
                let u = min(v.t as f32 / dur, 1.0);
                let fc = SvfC::new(min(f0 * powf(ratio, u), 0.42 * c.sr) * isr, 2.2);
                let fade = if (v.t as f32) < dur { 1.0 } else { max(0.0, 1.0 - (v.t as f32 - dur) / 240.0) };
                let amp = u * u * fade;
                let dt = tf * (1.0 + u) * isr * c.pitch;
                for j in 0..m {
                    let mut p = v.ph[0] + dt;
                    if p >= 1.0 {
                        p -= 1.0;
                    }
                    v.ph[0] = p;
                    let saw = (p + p - 1.0) * tone;
                    tl[i + j] = (v.f[0].bp(noise(&mut v.rng), &fc) * 1.4 + saw * 0.3) * amp;
                    tr[i + j] = (v.f[1].bp(noise(&mut v.rng2), &fc) * 1.4 + saw * 0.3) * amp;
                }
                v.t += m as u32;
                i += m;
            }
            alive = (v.t as f32) < dur + 250.0;
            if !alive {
                v.on = false;
            }
            return;
        }
        K_IMPACT => {
            let (f1, df, pco, aco, nco, nl) = (x[0], x[1], x[2], x[3], x[7], x[8]);
            let (mut pe, mut ae, mut ne) = (x[4], x[5], x[6]);
            let mut i = 0;
            let mut ph = v.ph[0];
            while i < n {
                let m = (n - i).min(16);
                let fc = SvfC::new((120.0 + 1800.0 * ne * ne) * isr, 0.7);
                for j in 0..m {
                    ph += (f1 + df * pe) * isr * c.pitch;
                    if ph >= 1.0 {
                        ph -= 1.0;
                    }
                    pe *= pco;
                    let s = tanh(sin2pi(ph) * ae * 1.6) * 0.85;
                    let l = v.f[0].lp(noise(&mut v.rng), &fc) * ne * nl;
                    let r = v.f[1].lp(noise(&mut v.rng2), &fc) * ne * nl;
                    tl[i + j] = s + l;
                    tr[i + j] = s + r;
                    ae *= aco;
                    ne *= nco;
                }
                i += m;
            }
            v.ph[0] = ph;
            x[4] = pe;
            x[5] = ae;
            x[6] = ne;
            alive = ae > 0.0003 || ne > 0.0003;
        }
        K_WIND => {
            let (ctr, q, wander) = (x[0], x[3], x[4]);
            let mut i = 0;
            while i < n {
                let m = (n - i).min(16);
                x[1] += m as f32 * 0.071 * isr;
                x[2] += m as f32 * 0.029 * isr;
                if x[1] >= 1.0 {
                    x[1] -= 1.0;
                }
                if x[2] >= 1.0 {
                    x[2] -= 1.0;
                }
                let f = ctr * exp2(wander * sin2pi(x[1]) + 0.45 * wander * sin2pi(x[2]));
                let fc = SvfC::new(min(f, 0.4 * sr) * isr, q);
                for j in 0..m {
                    let e = v.env.tick();
                    tl[i + j] = v.f[0].bp(noise(&mut v.rng), &fc) * e;
                    tr[i + j] = v.f[1].bp(noise(&mut v.rng2), &fc) * e;
                }
                i += m;
            }
            alive = v.env.stage != ENV_IDLE;
        }
        K_HEART => {
            let (f, gap, aco, g2, pco, ainc) = (x[0], x[1], x[2], x[3], x[4], x[9]);
            let (mut ae, mut pe, mut since, mut second) = (x[5], x[6], x[7], x[8]);
            let mut ph = v.ph[0];
            for i in 0..n {
                if second == 0.0 && (v.t as f32 + i as f32) >= gap {
                    second = 1.0;
                    ae = g2;
                    pe = 1.0;
                    since = 0.0;
                }
                let atk = min(since * ainc, 1.0);
                since += 1.0;
                let fi = f * (1.0 + 0.8 * pe) * c.pitch;
                pe *= pco;
                ph += fi * isr;
                if ph >= 1.0 {
                    ph -= 1.0;
                }
                let s = (sin2pi(ph) + 0.22 * sin2pi(ph + ph)) * ae * atk;
                tl[i] = tanh(s * 1.3) * 0.9;
                ae *= aco;
            }
            v.ph[0] = ph;
            x[5] = ae;
            x[6] = pe;
            x[7] = since;
            x[8] = second;
            alive = second == 0.0 || ae > 0.0003;
        }
        K_BUBBLES => {
            let (rate, f, spread, dco, chirp) = (x[0], x[1] * c.pitch, x[2], x[3], x[4]);
            for i in 0..n {
                let e = v.env.tick();
                let (l, r) = v.bub.run(&mut v.rng, rate * e, f, spread, dco, chirp, isr, sr);
                tl[i] = l * e;
                tr[i] = r * e;
            }
            alive = v.env.stage != ENV_IDLE || v.bub.amp.iter().any(|&a| a > 1e-3);
        }
        _ => alive = false,
    }
    v.t += n as u32;
    if !alive {
        v.on = false;
    }
}
