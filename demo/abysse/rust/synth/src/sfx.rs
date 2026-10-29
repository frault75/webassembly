//! Sound effects: each effect is a short list of layers (tone, noise, FM, debris, supersaw,
//! bubbles, modal ring) with pitch, filter and amplitude envelopes. Layers can start late, echo
//! (each echo darker than the last), glitch and crush. Musical effects are tuned to the key of
//! the music that is playing.

use crate::dsp::*;
use crate::m::*;
use crate::voice::*;

pub const G_SIN: u8 = 0;
pub const G_TRI: u8 = 1;
pub const G_SQR: u8 = 2;
pub const G_SAW: u8 = 3;
pub const G_NOI: u8 = 4;
pub const G_FM: u8 = 5;
pub const G_CRK: u8 = 6;
pub const G_SS: u8 = 7;
/// Bubble cloud: `fm` bubbles/s at the start, `i1` at the end, `i0` spread (octaves),
/// `pw` bubble decay (s), `vd` rise of each bubble (octaves); the pitch envelope is the centre.
pub const G_BUB: u8 = 8;
/// Modal ring, four inharmonic partials: `pw` set (0 metal bar, 1 glass, 2 hull plate),
/// `i0` extra damping of the upper partials (1/s per partial), `fm` stretch (1 = nominal).
pub const G_RING: u8 = 9;

pub const FL_NONE: u8 = 0;
pub const FL_LP: u8 = 1;
pub const FL_HP: u8 = 2;
pub const FL_BP: u8 = 3;

/// One layer. Times in seconds, frequencies in Hz (or semitones above a key root when `mus` > 0).
#[derive(Clone, Copy)]
pub struct L {
    pub g: u8,
    pub flt: u8,
    /// 0: absolute pitch; 1: semitones above the bright (major) root; 2: above the tonic;
    /// 3: above the tonic folded into E5..D#6 (the sonar's register).
    pub mus: u8,
    pub echo: u8,
    pub t0: f32,
    pub a: f32,
    pub h: f32,
    pub r: f32,
    pub rc: f32,
    pub f0: f32,
    pub f1: f32,
    pub ft: f32,
    pub fc: f32,
    pub c0: f32,
    pub c1: f32,
    pub ct: f32,
    pub q: f32,
    pub fm: f32,
    pub i0: f32,
    pub i1: f32,
    pub vr: f32,
    pub vd: f32,
    pub am: f32,
    pub gl: f32,
    pub cr: f32,
    pub pw: f32,
    pub v: f32,
    pub pan: f32,
    pub ps: f32,
    pub pl: f32,
    pub w: f32,
    pub rev: f32,
    pub edt: f32,
    pub eg: f32,
    /// Filter cutoff multiplier applied once more for every echo (< 1: each echo darker).
    pub ec: f32,
}

pub const D: L = L {
    g: G_SIN,
    flt: FL_NONE,
    mus: 0,
    echo: 0,
    t0: 0.0,
    a: 0.001,
    h: 0.0,
    r: 0.1,
    rc: 2.0,
    f0: 440.0,
    f1: 440.0,
    ft: 0.1,
    fc: 1.0,
    c0: 8000.0,
    c1: 8000.0,
    ct: 0.1,
    q: 0.7,
    fm: 1.0,
    i0: 0.0,
    i1: 0.0,
    vr: 0.0,
    vd: 0.0,
    am: 0.0,
    gl: 0.0,
    cr: 0.0,
    pw: 0.5,
    v: 0.2,
    pan: 0.0,
    ps: 0.0,
    pl: 0.0,
    w: 0.0,
    rev: 0.08,
    edt: 0.1,
    eg: 0.5,
    ec: 1.0,
};

pub struct Def {
    pub name: &'static str,
    pub ls: &'static [L],
    /// Simultaneous instances; the oldest is faded out when exceeded.
    pub max: u8,
    /// How much the music ducks under this effect.
    pub duck: f32,
    /// Random pitch variation per trigger (fraction).
    pub rp: f32,
    /// Overall level of the effect.
    pub g: f32,
    /// Share through the underwater filter (1: a sound in the water; 0: interface, dry).
    pub wet: f32,
}

macro_rules! arp {
    ($t:expr, $semi:expr, $g:expr, $r:expr, $v:expr, $pan:expr) => {
        L { mus: 1, t0: $t, g: $g, a: 0.001, r: $r, f0: $semi, f1: $semi, fm: 3.5, i0: 1.5, i1: 0.0, pw: 0.25, flt: FL_LP, c0: 5500.0, c1: 2200.0, ct: 0.15, v: $v, pan: $pan, rev: 0.4, ..D }
    };
}
macro_rules! swell {
    ($t:expr, $semi:expr, $a:expr, $h:expr, $r:expr, $c0:expr, $c1:expr, $v:expr) => {
        L { mus: 1, t0: $t, g: G_SS, a: $a, h: $h, r: $r, f0: $semi, f1: $semi, flt: FL_LP, c0: $c0, c1: $c1, ct: $a + $h, v: $v, w: 1.0, rev: 0.6, ..D }
    };
}

pub static DEFS: [Def; 35] = [
    // ------------------------------------------------------------ the sub
    Def { name: "sonar", max: 2, duck: 0.15, rp: 0.0, g: 1.0, wet: 0.45, ls: &[
        // the ping: pure, in the key of the music, drifting down a hair; three echoes, each darker
        L { mus: 3, g: G_SIN, a: 0.002, h: 0.04, r: 1.7, rc: 3.0, f0: 0.0, f1: -0.12, ft: 1.5, flt: FL_LP, c0: 7000.0, c1: 5000.0, ct: 1.5, v: 0.26, rev: 0.55, echo: 3, edt: 0.78, eg: 0.34, ec: 0.5, ..D },
        // a twin a few cents away: the slow shimmer of the tail
        L { mus: 3, g: G_SIN, a: 0.004, h: 0.02, r: 2.2, rc: 2.5, f0: 0.07, f1: -0.05, ft: 2.0, v: 0.1, pan: 0.15, rev: 0.6, ..D },
        // the transducer's strike, an octave up, gone in 0.2 s
        L { mus: 3, g: G_FM, a: 0.001, r: 0.25, rc: 2.5, f0: 12.0, f1: 12.0, fm: 1.5, i0: 1.2, i1: 0.0, v: 0.045, rev: 0.4, ..D },
        // a soft low body
        L { mus: 3, g: G_SIN, a: 0.002, r: 0.35, f0: -24.0, f1: -25.0, ft: 0.3, v: 0.08, rev: 0.2, ..D },
        // glass far above: the water answering
        L { mus: 3, t0: 0.05, g: G_RING, pw: 1.0, a: 0.01, r: 1.4, rc: 3.0, f0: 19.0, f1: 19.0, i0: 2.0, v: 0.018, pan: -0.3, rev: 0.8, ..D },
    ]},
    Def { name: "scan", max: 3, duck: 0.0, rp: 0.02, g: 1.0, wet: 0.25, ls: &[
        L { g: G_SIN, a: 0.001, r: 0.045, rc: 2.5, f0: 2350.0, f1: 2150.0, ft: 0.03, v: 0.055, rev: 0.12, ..D },
        L { g: G_FM, a: 0.001, r: 0.03, f0: 1175.0, f1: 1175.0, fm: 3.0, i0: 1.2, i1: 0.0, v: 0.03, rev: 0.1, ..D },
        L { g: G_NOI, a: 0.0005, r: 0.012, flt: FL_BP, c0: 4200.0, c1: 4200.0, q: 2.0, v: 0.02, rev: 0.0, ..D },
    ]},
    Def { name: "scan_fini", max: 2, duck: 0.08, rp: 0.0, g: 1.0, wet: 0.25, ls: &[
        arp!(0.0, 7.0, G_FM, 0.9, 0.1, -0.25),
        arp!(0.085, 12.0, G_FM, 1.4, 0.11, 0.25),
        L { mus: 1, t0: 0.085, g: G_SIN, a: 0.005, r: 1.6, f0: 24.0, f1: 24.0, v: 0.02, rev: 0.5, ..D },
        L { mus: 1, t0: 0.085, g: G_RING, pw: 1.0, a: 0.002, r: 1.2, rc: 3.0, f0: 12.0, f1: 12.0, i0: 1.5, v: 0.025, rev: 0.45, ..D },
    ]},
    Def { name: "decouverte", max: 1, duck: 0.3, rp: 0.0, g: 1.0, wet: 0.3, ls: &[
        // five, one, three, the major seventh... resolving down to the fifth: a question answered
        arp!(0.0, 7.0, G_FM, 1.2, 0.09, -0.4),
        arp!(0.11, 12.0, G_FM, 1.2, 0.09, -0.15),
        arp!(0.22, 16.0, G_FM, 1.3, 0.09, 0.15),
        arp!(0.33, 23.0, G_FM, 0.5, 0.07, 0.35),
        arp!(0.44, 19.0, G_FM, 2.2, 0.1, 0.1),
        L { mus: 1, t0: 0.44, g: G_RING, pw: 1.0, a: 0.003, r: 2.4, rc: 3.0, f0: 19.0, f1: 19.0, i0: 1.2, v: 0.03, rev: 0.6, ..D },
        // a soft bloom underneath (root, fifth, ninth)
        swell!(0.2, -12.0, 0.5, 0.4, 1.6, 500.0, 2200.0, 0.05),
        swell!(0.2, -5.0, 0.5, 0.4, 1.6, 500.0, 2200.0, 0.045),
        swell!(0.2, 2.0, 0.5, 0.4, 1.6, 500.0, 2200.0, 0.035),
        // sparkle dust
        L { t0: 0.3, g: G_NOI, a: 0.4, r: 1.0, flt: FL_HP, c0: 7000.0, c1: 9000.0, ct: 1.0, v: 0.018, w: 1.0, am: 9.0, rev: 0.5, ..D },
    ]},
    Def { name: "rare", max: 1, duck: 0.45, rp: 0.0, g: 1.0, wet: 0.3, ls: &[
        arp!(0.0, 0.0, G_FM, 0.7, 0.08, -0.6),
        arp!(0.06, 4.0, G_FM, 0.7, 0.08, -0.4),
        arp!(0.12, 7.0, G_FM, 0.7, 0.08, -0.2),
        arp!(0.18, 12.0, G_FM, 0.7, 0.08, 0.0),
        arp!(0.24, 16.0, G_FM, 0.7, 0.08, 0.2),
        arp!(0.3, 19.0, G_FM, 0.7, 0.08, 0.4),
        arp!(0.36, 24.0, G_FM, 0.9, 0.08, 0.6),
        // the arrival: bells and glass on a major chord, a pad, a sub swell
        arp!(0.52, 12.0, G_FM, 2.6, 0.08, -0.3),
        arp!(0.52, 16.0, G_FM, 2.6, 0.065, 0.3),
        arp!(0.52, 19.0, G_FM, 2.8, 0.06, 0.0),
        L { mus: 1, t0: 0.52, g: G_RING, pw: 1.0, a: 0.002, r: 2.8, rc: 3.0, f0: 24.0, f1: 24.0, i0: 1.2, v: 0.03, rev: 0.65, ..D },
        swell!(0.35, -12.0, 0.4, 0.8, 2.0, 600.0, 3200.0, 0.05),
        swell!(0.35, -5.0, 0.4, 0.8, 2.0, 600.0, 3200.0, 0.045),
        swell!(0.35, 4.0, 0.4, 0.8, 2.0, 600.0, 3200.0, 0.04),
        swell!(0.35, 11.0, 0.4, 0.8, 2.0, 600.0, 3200.0, 0.03),
        L { t0: 0.4, g: G_NOI, a: 0.5, h: 0.4, r: 1.6, flt: FL_HP, c0: 6500.0, c1: 9500.0, ct: 2.0, v: 0.022, w: 1.0, am: 11.0, rev: 0.55, ..D },
        L { mus: 1, t0: 0.45, g: G_SIN, a: 0.3, h: 0.5, r: 1.5, f0: -24.0, f1: -24.0, v: 0.12, rev: 0.1, ..D },
    ]},
    Def { name: "ramasse", max: 4, duck: 0.0, rp: 0.0, g: 1.0, wet: 0.6, ls: &[
        // a bloop that rises like a bubble, then the fifth
        L { mus: 1, g: G_SIN, a: 0.001, r: 0.11, rc: 2.0, f0: -3.0, f1: 2.0, ft: 0.04, fc: 0.6, v: 0.16, rev: 0.2, ..D },
        L { mus: 1, t0: 0.05, g: G_TRI, a: 0.001, r: 0.18, f0: 7.0, f1: 7.0, flt: FL_LP, c0: 3000.0, c1: 2000.0, ct: 0.15, v: 0.12, rev: 0.25, ..D },
        L { mus: 1, t0: 0.05, g: G_FM, a: 0.001, r: 0.12, f0: 19.0, f1: 19.0, fm: 2.0, i0: 0.8, i1: 0.0, v: 0.025, rev: 0.3, ..D },
        L { g: G_BUB, a: 0.002, h: 0.05, r: 0.2, f0: 900.0, f1: 1300.0, ft: 0.25, fm: 40.0, i1: 10.0, i0: 0.5, pw: 0.02, vd: 0.6, v: 0.05, rev: 0.2, ..D },
    ]},
    Def { name: "cristal", max: 3, duck: 0.05, rp: 0.0, g: 1.0, wet: 0.5, ls: &[
        L { mus: 1, g: G_RING, pw: 1.0, a: 0.001, r: 2.2, rc: 3.0, f0: 12.0, f1: 12.0, i0: 1.6, flt: FL_LP, c0: 9000.0, c1: 9000.0, v: 0.09, rev: 0.55, echo: 1, edt: 0.32, eg: 0.3, ec: 0.6, ..D },
        L { mus: 1, t0: 0.03, g: G_RING, pw: 1.0, a: 0.001, r: 1.8, rc: 3.0, f0: 19.0, f1: 19.0, i0: 2.2, v: 0.045, pan: 0.3, rev: 0.6, ..D },
        L { g: G_NOI, a: 0.0005, r: 0.03, flt: FL_HP, c0: 6000.0, c1: 8000.0, ct: 0.03, v: 0.04, w: 0.5, rev: 0.2, ..D },
        L { mus: 1, g: G_SIN, a: 0.003, r: 1.2, f0: 24.0, f1: 24.0, am: 5.0, v: 0.015, rev: 0.6, ..D },
    ]},
    Def { name: "tresor", max: 1, duck: 0.4, rp: 0.0, g: 1.0, wet: 0.45, ls: &[
        // the lid: a dull clunk and a short creak
        L { g: G_SIN, a: 0.001, r: 0.2, f0: 130.0, f1: 60.0, ft: 0.12, v: 0.35, rev: 0.1, ..D },
        L { g: G_NOI, a: 0.001, r: 0.12, flt: FL_BP, c0: 700.0, c1: 400.0, ct: 0.1, q: 1.5, v: 0.18, rev: 0.15, ..D },
        L { g: G_SQR, pw: 0.08, a: 0.02, h: 0.12, r: 0.12, f0: 45.0, f1: 75.0, ft: 0.25, flt: FL_BP, c0: 900.0, c1: 1300.0, ct: 0.25, q: 4.0, v: 0.05, rev: 0.25, ..D },
        // the treasure: an arpeggio up, a held chord, shimmer, bubbles
        arp!(0.22, 0.0, G_FM, 1.0, 0.08, -0.5),
        arp!(0.28, 4.0, G_FM, 1.0, 0.08, -0.3),
        arp!(0.34, 7.0, G_FM, 1.0, 0.08, -0.1),
        arp!(0.4, 11.0, G_FM, 1.0, 0.08, 0.1),
        arp!(0.46, 14.0, G_FM, 1.2, 0.08, 0.3),
        arp!(0.52, 19.0, G_FM, 2.4, 0.08, 0.5),
        swell!(0.25, -12.0, 0.35, 0.6, 1.8, 600.0, 3000.0, 0.05),
        swell!(0.25, -5.0, 0.35, 0.6, 1.8, 600.0, 3000.0, 0.045),
        swell!(0.25, 4.0, 0.35, 0.6, 1.8, 600.0, 3000.0, 0.04),
        L { mus: 1, t0: 0.5, g: G_RING, pw: 1.0, a: 0.002, r: 2.0, rc: 3.0, f0: 24.0, f1: 24.0, i0: 1.4, v: 0.03, rev: 0.6, ..D },
        L { t0: 0.3, g: G_NOI, a: 0.5, r: 1.4, flt: FL_HP, c0: 6500.0, c1: 9500.0, ct: 1.6, v: 0.025, w: 1.0, am: 11.0, rev: 0.5, ..D },
        L { t0: 0.2, g: G_BUB, a: 0.01, h: 0.3, r: 0.8, f0: 700.0, f1: 1400.0, ft: 1.0, fm: 35.0, i1: 8.0, i0: 0.6, pw: 0.025, vd: 0.7, v: 0.05, rev: 0.3, ..D },
    ]},
    // ------------------------------------------------------------ the world
    Def { name: "impact", max: 3, duck: 0.12, rp: 0.08, g: 1.0, wet: 1.0, ls: &[
        L { g: G_SIN, a: 0.001, r: 0.38, rc: 2.5, f0: 95.0, f1: 42.0, ft: 0.15, v: 0.5, rev: 0.15, ..D },
        L { g: G_NOI, a: 0.001, r: 0.3, rc: 2.5, flt: FL_LP, c0: 1100.0, c1: 180.0, ct: 0.25, v: 0.3, w: 0.6, rev: 0.25, ..D },
        L { t0: 0.02, g: G_CRK, a: 0.002, r: 0.7, f0: 70.0, flt: FL_BP, c0: 1600.0, c1: 700.0, ct: 0.6, q: 1.0, v: 0.18, w: 0.9, rev: 0.35, ..D },
        L { t0: 0.04, g: G_BUB, a: 0.005, h: 0.1, r: 0.6, f0: 500.0, f1: 800.0, ft: 0.6, fm: 30.0, i1: 4.0, i0: 0.7, pw: 0.03, vd: 0.5, v: 0.06, rev: 0.3, ..D },
    ]},
    Def { name: "degats", max: 2, duck: 0.3, rp: 0.05, g: 1.0, wet: 1.0, ls: &[
        L { g: G_SIN, a: 0.001, r: 0.35, f0: 120.0, f1: 45.0, ft: 0.2, v: 0.42, rev: 0.1, ..D },
        // the hull plate rings
        L { g: G_RING, pw: 2.0, a: 0.001, r: 1.1, rc: 2.5, f0: 310.0, f1: 290.0, ft: 1.0, i0: 1.5, v: 0.12, rev: 0.45, ..D },
        L { g: G_RING, pw: 0.0, a: 0.001, r: 0.7, rc: 2.5, f0: 870.0, f1: 840.0, ft: 0.7, i0: 2.5, v: 0.05, pan: 0.3, rev: 0.4, ..D },
        // crunch
        L { g: G_CRK, a: 0.001, r: 0.28, f0: 400.0, flt: FL_BP, c0: 2600.0, c1: 1200.0, ct: 0.25, q: 0.9, v: 0.22, w: 0.8, rev: 0.25, ..D },
        L { g: G_SAW, a: 0.001, h: 0.03, r: 0.12, f0: 260.0, f1: 90.0, ft: 0.15, gl: 35.0, cr: 4.0, flt: FL_LP, c0: 3000.0, c1: 800.0, ct: 0.15, v: 0.08, rev: 0.15, ..D },
        // a jet of water hissing through a seam
        L { t0: 0.05, g: G_NOI, a: 0.03, h: 0.3, r: 0.9, flt: FL_BP, c0: 4200.0, c1: 3000.0, ct: 1.2, q: 1.2, v: 0.09, w: 0.8, am: 17.0, rev: 0.3, ..D },
    ]},
    Def { name: "breche", max: 1, duck: 0.75, rp: 0.0, g: 1.0, wet: 1.0, ls: &[
        L { g: G_SIN, a: 0.002, h: 0.08, r: 2.2, rc: 2.2, f0: 75.0, f1: 26.0, ft: 0.9, fc: 0.6, v: 0.7, rev: 0.1, ..D },
        L { g: G_NOI, a: 0.001, h: 0.05, r: 0.6, rc: 2.5, flt: FL_LP, c0: 3500.0, c1: 300.0, ct: 0.5, v: 0.4, w: 0.8, rev: 0.35, ..D },
        // the hull tears
        L { g: G_SAW, a: 0.01, h: 0.4, r: 1.0, f0: 340.0, f1: 70.0, ft: 1.4, vr: 11.0, vd: 1.5, gl: 18.0, flt: FL_BP, c0: 1800.0, c1: 500.0, ct: 1.4, q: 2.5, v: 0.12, rev: 0.45, ..D },
        L { g: G_RING, pw: 2.0, a: 0.001, r: 2.8, rc: 2.5, f0: 190.0, f1: 170.0, ft: 2.5, i0: 0.8, v: 0.14, rev: 0.55, ..D },
        L { g: G_CRK, a: 0.002, r: 1.2, f0: 220.0, flt: FL_BP, c0: 2400.0, c1: 800.0, ct: 1.0, v: 0.22, w: 1.0, rev: 0.35, ..D },
        // the sea rushes in
        L { t0: 0.1, g: G_NOI, a: 0.6, h: 1.0, r: 2.2, rc: 2.0, flt: FL_LP, c0: 350.0, c1: 2400.0, ct: 1.0, q: 0.9, v: 0.42, w: 1.0, am: 6.0, rev: 0.4, ..D },
        L { t0: 0.15, g: G_BUB, a: 0.2, h: 1.2, r: 2.2, f0: 380.0, f1: 700.0, ft: 3.0, fm: 90.0, i1: 15.0, i0: 1.0, pw: 0.04, vd: 0.6, v: 0.14, rev: 0.4, ..D },
        L { g: G_SIN, a: 0.5, h: 1.0, r: 2.5, f0: 36.0, f1: 30.0, ft: 3.0, v: 0.25, rev: 0.0, ..D },
    ]},
    Def { name: "fusee", max: 2, duck: 0.05, rp: 0.04, g: 1.0, wet: 1.0, ls: &[
        L { g: G_SIN, a: 0.001, r: 0.12, f0: 190.0, f1: 80.0, ft: 0.08, v: 0.3, rev: 0.1, ..D },
        L { g: G_NOI, a: 0.001, r: 0.06, flt: FL_BP, c0: 1200.0, c1: 800.0, ct: 0.05, q: 1.5, v: 0.2, rev: 0.1, ..D },
        // whoosh away
        L { g: G_NOI, a: 0.04, h: 0.08, r: 0.6, flt: FL_BP, c0: 500.0, c1: 2600.0, ct: 0.5, q: 1.6, v: 0.2, w: 0.8, ps: 0.5, rev: 0.3, ..D },
        // the fizz while it burns
        L { t0: 0.1, g: G_CRK, a: 0.08, h: 0.8, r: 0.9, f0: 900.0, flt: FL_HP, c0: 4000.0, c1: 3000.0, ct: 1.5, v: 0.05, w: 1.0, rev: 0.35, ..D },
        L { t0: 0.1, g: G_NOI, a: 0.1, h: 0.8, r: 0.9, flt: FL_BP, c0: 5500.0, c1: 4000.0, ct: 1.6, q: 2.0, v: 0.035, w: 1.0, am: 13.0, rev: 0.3, ..D },
        L { t0: 0.05, g: G_BUB, a: 0.01, h: 0.3, r: 0.8, f0: 700.0, f1: 1200.0, ft: 1.0, fm: 50.0, i1: 6.0, i0: 0.6, pw: 0.02, vd: 0.7, v: 0.06, ps: 0.4, rev: 0.25, ..D },
    ]},
    Def { name: "harpon", max: 3, duck: 0.05, rp: 0.05, g: 1.0, wet: 1.0, ls: &[
        L { g: G_NOI, a: 0.001, r: 0.14, rc: 3.0, flt: FL_HP, c0: 1400.0, c1: 2500.0, ct: 0.1, v: 0.26, w: 0.5, rev: 0.12, ..D },
        L { g: G_SIN, a: 0.001, r: 0.14, f0: 170.0, f1: 70.0, ft: 0.06, v: 0.42, rev: 0.08, ..D },
        L { g: G_SQR, pw: 0.3, a: 0.0005, r: 0.025, f0: 1100.0, f1: 500.0, ft: 0.02, flt: FL_LP, c0: 3000.0, c1: 3000.0, v: 0.06, rev: 0.05, ..D },
        // the cable whizzing out
        L { t0: 0.02, g: G_SAW, a: 0.005, r: 0.35, f0: 620.0, f1: 330.0, ft: 0.35, flt: FL_BP, c0: 1300.0, c1: 800.0, ct: 0.35, q: 3.0, v: 0.04, vr: 35.0, vd: 0.3, ps: 0.4, rev: 0.25, ..D },
        L { t0: 0.03, g: G_BUB, a: 0.002, h: 0.1, r: 0.4, f0: 800.0, f1: 1200.0, ft: 0.5, fm: 60.0, i1: 5.0, i0: 0.5, pw: 0.02, vd: 0.6, v: 0.05, rev: 0.2, ..D },
    ]},
    Def { name: "choc", max: 2, duck: 0.25, rp: 0.03, g: 1.0, wet: 1.0, ls: &[
        L { g: G_FM, a: 0.002, r: 1.1, rc: 2.0, f0: 190.0, f1: 150.0, ft: 1.0, fm: 1.5, i0: 6.0, i1: 0.3, vr: 7.0, vd: 0.3, flt: FL_LP, c0: 4000.0, c1: 800.0, ct: 0.8, v: 0.14, rev: 0.45, ..D },
        L { g: G_SIN, a: 0.002, r: 0.8, f0: 85.0, f1: 38.0, ft: 0.4, v: 0.4, rev: 0.1, ..D },
        // the bloom: a wave of noise that opens, then closes
        L { g: G_NOI, a: 0.05, h: 0.05, r: 0.9, flt: FL_BP, c0: 2500.0, c1: 300.0, ct: 0.9, q: 1.8, v: 0.22, w: 1.0, rev: 0.5, ..D },
        L { g: G_CRK, a: 0.001, r: 0.6, f0: 500.0, flt: FL_HP, c0: 2500.0, c1: 4000.0, ct: 0.5, v: 0.07, w: 1.0, rev: 0.3, ..D },
        L { g: G_SQR, pw: 0.5, a: 0.002, r: 0.3, f0: 100.0, f1: 60.0, ft: 0.3, gl: 25.0, flt: FL_LP, c0: 1500.0, c1: 500.0, ct: 0.3, v: 0.05, rev: 0.2, ..D },
    ]},
    Def { name: "morsure", max: 2, duck: 0.35, rp: 0.06, g: 1.0, wet: 1.0, ls: &[
        L { g: G_SIN, a: 0.001, r: 0.3, f0: 130.0, f1: 48.0, ft: 0.12, v: 0.48, rev: 0.1, ..D },
        // a wet, gurgling slap
        L { g: G_NOI, a: 0.001, r: 0.25, rc: 2.5, flt: FL_BP, c0: 900.0, c1: 450.0, ct: 0.2, q: 1.2, am: 32.0, v: 0.3, w: 0.6, rev: 0.25, ..D },
        // teeth on metal
        L { t0: 0.015, g: G_CRK, a: 0.001, r: 0.3, f0: 350.0, flt: FL_BP, c0: 2000.0, c1: 1200.0, ct: 0.25, q: 1.1, v: 0.26, w: 0.8, rev: 0.25, ..D },
        L { t0: 0.015, g: G_RING, pw: 2.0, a: 0.001, r: 0.5, f0: 560.0, f1: 520.0, ft: 0.4, i0: 3.0, v: 0.06, rev: 0.35, ..D },
        // a growl underneath
        L { g: G_SAW, a: 0.01, h: 0.08, r: 0.25, f0: 70.0, f1: 55.0, ft: 0.3, vr: 22.0, vd: 0.8, flt: FL_LP, c0: 600.0, c1: 300.0, ct: 0.3, v: 0.12, rev: 0.2, ..D },
        L { t0: 0.03, g: G_BUB, a: 0.003, h: 0.15, r: 0.6, f0: 450.0, f1: 700.0, ft: 0.7, fm: 70.0, i1: 8.0, i0: 0.9, pw: 0.03, vd: 0.6, v: 0.08, rev: 0.3, ..D },
    ]},
    Def { name: "electrique", max: 2, duck: 0.15, rp: 0.05, g: 1.0, wet: 0.9, ls: &[
        L { g: G_CRK, a: 0.001, r: 0.5, f0: 700.0, flt: FL_HP, c0: 2200.0, c1: 3500.0, ct: 0.4, v: 0.15, w: 0.9, rev: 0.25, ..D },
        L { g: G_SQR, pw: 0.5, a: 0.002, h: 0.1, r: 0.25, f0: 120.0, f1: 110.0, ft: 0.3, gl: 40.0, cr: 3.0, flt: FL_LP, c0: 2500.0, c1: 1200.0, ct: 0.35, v: 0.05, rev: 0.15, ..D },
        L { g: G_FM, a: 0.001, r: 0.16, f0: 2600.0, f1: 1300.0, ft: 0.15, fm: 1.41, i0: 3.0, i1: 0.5, v: 0.04, rev: 0.2, ..D },
        L { g: G_NOI, a: 0.001, r: 0.3, flt: FL_BP, c0: 6000.0, c1: 4000.0, ct: 0.3, q: 2.0, am: 50.0, v: 0.05, w: 0.8, rev: 0.2, ..D },
    ]},
    Def { name: "rugissement", max: 1, duck: 0.6, rp: 0.03, g: 1.0, wet: 1.0, ls: &[
        // the growl: low saws with a slow wide vibrato, a vowel band, a subharmonic
        L { g: G_SAW, a: 0.7, h: 1.3, r: 2.2, rc: 1.8, f0: 58.0, f1: 39.0, ft: 3.5, vr: 5.5, vd: 0.5, flt: FL_LP, c0: 500.0, c1: 260.0, ct: 3.0, q: 1.2, v: 0.32, rev: 0.6, ..D },
        L { g: G_SAW, a: 0.8, h: 1.2, r: 2.0, f0: 116.0, f1: 80.0, ft: 3.2, vr: 4.3, vd: 0.4, flt: FL_BP, c0: 560.0, c1: 380.0, ct: 3.0, q: 4.0, v: 0.12, pan: -0.2, rev: 0.6, ..D },
        L { g: G_FM, a: 0.9, h: 1.2, r: 2.4, f0: 44.0, f1: 33.0, ft: 3.4, fm: 0.5, i0: 2.5, i1: 5.0, v: 0.18, rev: 0.5, ..D },
        // the breath: turbulent, fluttering
        L { g: G_NOI, a: 0.8, h: 1.1, r: 2.4, flt: FL_BP, c0: 300.0, c1: 180.0, ct: 3.0, q: 2.5, am: 8.0, v: 0.4, w: 1.0, rev: 0.6, ..D },
        // the pressure wave
        L { g: G_SIN, a: 0.6, h: 1.4, r: 2.8, f0: 34.0, f1: 25.0, ft: 4.0, v: 0.45, rev: 0.0, ..D },
        // its echo off the walls of the trench
        L { t0: 1.1, g: G_NOI, a: 0.9, h: 0.6, r: 2.2, flt: FL_BP, c0: 220.0, c1: 150.0, ct: 2.5, q: 3.0, am: 6.0, v: 0.18, w: 1.0, pan: 0.4, rev: 0.8, ..D },
    ]},
    Def { name: "chant", max: 1, duck: 0.15, rp: 0.0, g: 1.0, wet: 1.0, ls: &[
        // three calls in the key of the music: an upsweep, a fall, a low moan
        L { mus: 2, g: G_FM, a: 0.35, h: 0.5, r: 0.7, rc: 1.5, f0: -17.0, f1: -9.0, ft: 1.3, fc: 0.8, fm: 1.0, i0: 0.6, i1: 0.3, vr: 5.0, vd: 0.15, flt: FL_LP, c0: 1800.0, c1: 1800.0, v: 0.12, pan: -0.25, rev: 0.75, ..D },
        L { mus: 2, t0: 1.35, g: G_FM, a: 0.25, h: 0.45, r: 0.8, f0: -7.0, f1: -14.0, ft: 1.2, fm: 1.0, i0: 0.5, i1: 0.2, vr: 4.5, vd: 0.2, flt: FL_LP, c0: 1800.0, c1: 1800.0, v: 0.11, pan: 0.2, rev: 0.75, echo: 1, edt: 0.9, eg: 0.3, ec: 0.6, ..D },
        L { mus: 2, t0: 2.6, g: G_FM, a: 0.4, h: 0.6, r: 1.3, f0: -24.0, f1: -19.0, ft: 0.7, fc: 0.6, fm: 1.0, i0: 0.8, i1: 0.3, vr: 3.8, vd: 0.25, flt: FL_LP, c0: 1400.0, c1: 1400.0, v: 0.13, rev: 0.8, ..D },
        L { mus: 2, g: G_SAW, a: 0.4, h: 0.4, r: 0.8, f0: -29.0, f1: -21.0, ft: 1.3, flt: FL_BP, c0: 700.0, c1: 900.0, ct: 1.3, q: 5.0, v: 0.03, rev: 0.7, ..D },
        L { mus: 2, t0: 2.6, g: G_SAW, a: 0.4, h: 0.5, r: 1.3, f0: -36.0, f1: -31.0, ft: 0.7, flt: FL_BP, c0: 500.0, c1: 600.0, ct: 1.0, q: 5.0, v: 0.035, rev: 0.7, ..D },
    ]},
    Def { name: "bulles", max: 3, duck: 0.0, rp: 0.08, g: 1.0, wet: 1.0, ls: &[
        L { g: G_BUB, a: 0.005, h: 0.25, r: 1.0, f0: 600.0, f1: 1100.0, ft: 1.2, fm: 70.0, i1: 8.0, i0: 0.8, pw: 0.03, vd: 0.7, v: 0.16, rev: 0.35, ..D },
        L { t0: 0.05, g: G_BUB, a: 0.005, h: 0.2, r: 0.9, f0: 1300.0, f1: 1900.0, ft: 1.0, fm: 50.0, i1: 5.0, i0: 0.5, pw: 0.015, vd: 0.8, v: 0.07, rev: 0.3, ..D },
        L { g: G_NOI, a: 0.01, h: 0.15, r: 0.6, flt: FL_LP, c0: 1400.0, c1: 600.0, ct: 0.8, v: 0.03, w: 1.0, am: 14.0, rev: 0.3, ..D },
    ]},
    Def { name: "vent_chaud", max: 2, duck: 0.0, rp: 0.06, g: 1.0, wet: 1.0, ls: &[
        L { g: G_NOI, a: 0.35, h: 1.2, r: 1.0, flt: FL_BP, c0: 2400.0, c1: 2000.0, ct: 2.5, q: 0.7, am: 7.0, v: 0.14, w: 1.0, rev: 0.35, ..D },
        L { g: G_NOI, a: 0.25, h: 1.3, r: 1.1, flt: FL_LP, c0: 260.0, c1: 220.0, ct: 2.5, v: 0.35, w: 1.0, am: 3.0, rev: 0.3, ..D },
        L { g: G_BUB, a: 0.2, h: 1.3, r: 1.0, f0: 900.0, f1: 1000.0, ft: 2.5, fm: 120.0, i1: 100.0, i0: 0.9, pw: 0.012, vd: 0.5, v: 0.06, rev: 0.3, ..D },
        L { g: G_CRK, a: 0.2, h: 1.2, r: 1.0, f0: 25.0, flt: FL_LP, c0: 700.0, c1: 600.0, ct: 2.5, v: 0.1, w: 1.0, rev: 0.3, ..D },
    ]},
    Def { name: "alarme", max: 1, duck: 0.2, rp: 0.0, g: 1.0, wet: 0.15, ls: &[
        // two soft two-tone beeps, the fifth falling to the tonic, over a low pulse
        L { mus: 2, g: G_TRI, a: 0.006, h: 0.1, r: 0.08, f0: 7.0, f1: 7.0, flt: FL_LP, c0: 3000.0, c1: 3000.0, v: 0.13, rev: 0.2, ..D },
        L { mus: 2, t0: 0.2, g: G_TRI, a: 0.006, h: 0.14, r: 0.12, f0: 0.0, f1: 0.0, flt: FL_LP, c0: 3000.0, c1: 3000.0, v: 0.13, rev: 0.2, ..D },
        L { mus: 2, t0: 0.55, g: G_TRI, a: 0.006, h: 0.1, r: 0.08, f0: 7.0, f1: 7.0, flt: FL_LP, c0: 3000.0, c1: 3000.0, v: 0.13, rev: 0.2, ..D },
        L { mus: 2, t0: 0.75, g: G_TRI, a: 0.006, h: 0.14, r: 0.3, f0: 0.0, f1: 0.0, flt: FL_LP, c0: 3000.0, c1: 3000.0, v: 0.13, rev: 0.25, ..D },
        L { mus: 2, g: G_SIN, a: 0.005, r: 0.35, f0: -24.0, f1: -24.0, v: 0.08, rev: 0.05, ..D },
        L { mus: 2, t0: 0.55, g: G_SIN, a: 0.005, r: 0.35, f0: -24.0, f1: -24.0, v: 0.08, rev: 0.05, ..D },
    ]},
    Def { name: "remontee", max: 1, duck: 0.25, rp: 0.0, g: 1.0, wet: 0.6, ls: &[
        L { g: G_NOI, a: 1.3, h: 0.3, r: 1.2, rc: 1.5, flt: FL_BP, c0: 220.0, c1: 2600.0, ct: 1.6, q: 1.4, v: 0.2, w: 1.0, rev: 0.45, ..D },
        L { g: G_BUB, a: 0.6, h: 0.8, r: 1.2, f0: 450.0, f1: 1400.0, ft: 2.4, fm: 15.0, i1: 70.0, i0: 0.7, pw: 0.03, vd: 0.8, v: 0.09, rev: 0.4, ..D },
        // the relief: a major chord opening as we rise
        swell!(0.3, -12.0, 1.1, 0.5, 1.8, 400.0, 3500.0, 0.05),
        swell!(0.3, -5.0, 1.1, 0.5, 1.8, 400.0, 3500.0, 0.045),
        swell!(0.3, 4.0, 1.1, 0.5, 1.8, 400.0, 3500.0, 0.04),
        swell!(0.3, 14.0, 1.1, 0.5, 1.8, 400.0, 3500.0, 0.03),
        arp!(1.4, 12.0, G_FM, 2.0, 0.07, -0.3),
        arp!(1.55, 19.0, G_FM, 2.2, 0.06, 0.3),
        L { g: G_SIN, a: 1.0, h: 0.4, r: 1.2, f0: 50.0, f1: 80.0, ft: 2.0, v: 0.15, rev: 0.1, ..D },
    ]},
    // ------------------------------------------------------------ the ship and the interface
    Def { name: "achat", max: 2, duck: 0.1, rp: 0.0, g: 1.0, wet: 0.0, ls: &[
        L { g: G_RING, pw: 0.0, a: 0.0005, r: 0.22, rc: 3.0, f0: 2400.0, f1: 2400.0, i0: 6.0, v: 0.05, pan: -0.2, rev: 0.15, ..D },
        L { t0: 0.04, g: G_RING, pw: 0.0, a: 0.0005, r: 0.3, rc: 3.0, f0: 3150.0, f1: 3150.0, i0: 6.0, v: 0.04, pan: 0.2, rev: 0.15, ..D },
        L { g: G_NOI, a: 0.0005, r: 0.02, flt: FL_HP, c0: 5000.0, c1: 5000.0, v: 0.04, rev: 0.0, ..D },
        arp!(0.07, 12.0, G_FM, 0.5, 0.09, -0.1),
        arp!(0.15, 19.0, G_FM, 0.9, 0.1, 0.1),
        L { mus: 1, t0: 0.15, g: G_SIN, a: 0.003, r: 0.8, f0: 24.0, f1: 24.0, v: 0.02, rev: 0.35, ..D },
    ]},
    Def { name: "amelioration", max: 1, duck: 0.15, rp: 0.0, g: 1.0, wet: 0.0, ls: &[
        // a part locking in
        L { g: G_SIN, a: 0.001, r: 0.14, f0: 150.0, f1: 62.0, ft: 0.08, v: 0.38, rev: 0.08, ..D },
        L { g: G_NOI, a: 0.001, r: 0.08, flt: FL_BP, c0: 800.0, c1: 500.0, ct: 0.06, q: 1.4, v: 0.22, rev: 0.1, ..D },
        L { g: G_RING, pw: 0.0, a: 0.001, r: 0.35, f0: 420.0, f1: 420.0, i0: 4.0, v: 0.05, rev: 0.2, ..D },
        L { t0: 0.09, g: G_SAW, a: 0.04, h: 0.1, r: 0.12, f0: 220.0, f1: 520.0, ft: 0.25, flt: FL_BP, c0: 900.0, c1: 1500.0, ct: 0.25, q: 2.0, vr: 30.0, vd: 0.15, v: 0.035, rev: 0.15, ..D },
        // the rising chime
        arp!(0.32, 0.0, G_FM, 0.6, 0.08, -0.4),
        arp!(0.38, 4.0, G_FM, 0.6, 0.08, -0.2),
        arp!(0.44, 7.0, G_FM, 0.6, 0.08, 0.0),
        arp!(0.5, 12.0, G_FM, 0.7, 0.08, 0.2),
        arp!(0.56, 16.0, G_FM, 1.0, 0.075, 0.35),
        arp!(0.62, 19.0, G_FM, 1.5, 0.075, 0.5),
        L { mus: 1, t0: 0.62, g: G_RING, pw: 1.0, a: 0.002, r: 1.4, rc: 3.0, f0: 24.0, f1: 24.0, i0: 1.5, v: 0.02, rev: 0.45, ..D },
    ]},
    Def { name: "contrat", max: 1, duck: 0.4, rp: 0.0, g: 1.0, wet: 0.0, ls: &[
        // a short brass-like call: the fifth below, the root, then a held major chord
        L { mus: 1, g: G_SS, a: 0.01, h: 0.1, r: 0.12, f0: -5.0, f1: -5.0, flt: FL_LP, c0: 900.0, c1: 2400.0, ct: 0.1, v: 0.07, w: 0.6, rev: 0.3, ..D },
        L { mus: 1, t0: 0.16, g: G_SS, a: 0.01, h: 0.1, r: 0.12, f0: 0.0, f1: 0.0, flt: FL_LP, c0: 900.0, c1: 2400.0, ct: 0.1, v: 0.07, w: 0.6, rev: 0.3, ..D },
        L { mus: 1, t0: 0.32, g: G_SS, a: 0.015, h: 0.55, r: 0.9, f0: 7.0, f1: 7.0, flt: FL_LP, c0: 900.0, c1: 3200.0, ct: 0.35, vr: 5.0, vd: 0.08, v: 0.075, w: 0.7, rev: 0.4, ..D },
        L { mus: 1, t0: 0.32, g: G_SS, a: 0.015, h: 0.55, r: 0.9, f0: 4.0, f1: 4.0, flt: FL_LP, c0: 900.0, c1: 3200.0, ct: 0.35, v: 0.05, w: 0.7, rev: 0.4, ..D },
        L { mus: 1, t0: 0.32, g: G_SS, a: 0.015, h: 0.55, r: 0.9, f0: 12.0, f1: 12.0, flt: FL_LP, c0: 900.0, c1: 3200.0, ct: 0.35, v: 0.055, w: 0.7, rev: 0.4, ..D },
        arp!(0.0, 7.0, G_FM, 0.25, 0.05, -0.3),
        arp!(0.16, 12.0, G_FM, 0.25, 0.05, 0.0),
        arp!(0.32, 19.0, G_FM, 1.6, 0.07, 0.3),
        L { mus: 1, t0: 0.32, g: G_SIN, a: 0.002, r: 0.6, f0: -24.0, f1: -25.0, ft: 0.3, v: 0.25, rev: 0.2, ..D },
    ]},
    Def { name: "clic", max: 2, duck: 0.0, rp: 0.0, g: 1.0, wet: 0.0, ls: &[
        L { g: G_SIN, a: 0.0005, r: 0.024, rc: 2.5, f0: 2000.0, f1: 1450.0, ft: 0.01, v: 0.1, rev: 0.03, ..D },
        L { g: G_NOI, a: 0.0003, r: 0.005, flt: FL_HP, c0: 5000.0, c1: 5000.0, v: 0.035, rev: 0.0, ..D },
    ]},
    Def { name: "survol", max: 2, duck: 0.0, rp: 0.0, g: 1.0, wet: 0.0, ls: &[
        L { g: G_SIN, a: 0.004, r: 0.04, f0: 2500.0, f1: 2700.0, ft: 0.03, v: 0.04, rev: 0.06, ..D },
    ]},
    Def { name: "valider", max: 2, duck: 0.0, rp: 0.0, g: 1.0, wet: 0.0, ls: &[
        L { mus: 1, g: G_FM, a: 0.001, r: 0.12, f0: 7.0, f1: 7.0, fm: 2.0, i0: 0.8, i1: 0.0, v: 0.09, rev: 0.1, ..D },
        L { mus: 1, t0: 0.055, g: G_FM, a: 0.001, r: 0.28, f0: 12.0, f1: 12.0, fm: 2.0, i0: 0.8, i1: 0.0, v: 0.085, rev: 0.15, ..D },
    ]},
    Def { name: "retour", max: 2, duck: 0.0, rp: 0.0, g: 1.0, wet: 0.0, ls: &[
        L { mus: 1, g: G_FM, a: 0.001, r: 0.1, f0: 12.0, f1: 12.0, fm: 2.0, i0: 0.6, i1: 0.0, flt: FL_LP, c0: 3500.0, c1: 3500.0, v: 0.075, rev: 0.1, ..D },
        L { mus: 1, t0: 0.055, g: G_FM, a: 0.001, r: 0.2, f0: 7.0, f1: 7.0, fm: 2.0, i0: 0.6, i1: 0.0, flt: FL_LP, c0: 3000.0, c1: 3000.0, v: 0.075, rev: 0.12, ..D },
    ]},
    Def { name: "zone", max: 1, duck: 0.45, rp: 0.0, g: 1.0, wet: 0.7, ls: &[
        L { g: G_SIN, a: 1.6, h: 0.6, r: 3.0, rc: 2.0, f0: 42.0, f1: 34.0, ft: 4.0, v: 0.3, rev: 0.05, ..D },
        L { g: G_NOI, a: 1.8, h: 0.3, r: 2.8, flt: FL_BP, c0: 160.0, c1: 520.0, ct: 2.2, q: 1.3, v: 0.22, w: 1.0, rev: 0.6, ..D },
        L { mus: 2, g: G_SS, a: 1.6, h: 0.7, r: 3.2, f0: -24.0, f1: -24.0, flt: FL_LP, c0: 250.0, c1: 1400.0, ct: 2.0, v: 0.07, w: 1.0, rev: 0.6, ..D },
        L { mus: 2, g: G_SS, a: 1.6, h: 0.7, r: 3.2, f0: -17.0, f1: -17.0, flt: FL_LP, c0: 250.0, c1: 1400.0, ct: 2.0, v: 0.06, w: 1.0, rev: 0.6, ..D },
        L { mus: 2, g: G_SS, a: 1.7, h: 0.6, r: 3.2, f0: -12.0, f1: -12.0, flt: FL_LP, c0: 250.0, c1: 1400.0, ct: 2.0, v: 0.055, w: 1.0, rev: 0.6, ..D },
        // the arrival: a boom, and a deep bell echoing away
        L { t0: 1.9, g: G_SIN, a: 0.004, h: 0.1, r: 2.6, f0: 62.0, f1: 28.0, ft: 1.2, fc: 0.6, v: 0.45, rev: 0.1, ..D },
        L { t0: 1.9, g: G_NOI, a: 0.003, r: 1.6, flt: FL_LP, c0: 1600.0, c1: 120.0, ct: 1.4, v: 0.18, w: 1.0, rev: 0.6, ..D },
        L { mus: 2, t0: 1.9, g: G_FM, a: 0.002, r: 4.0, rc: 2.5, f0: -12.0, f1: -12.0, fm: 1.41, i0: 2.2, i1: 0.0, flt: FL_LP, c0: 4000.0, c1: 3000.0, ct: 2.0, v: 0.07, rev: 0.75, echo: 2, edt: 0.85, eg: 0.4, ec: 0.6, ..D },
    ]},
    Def { name: "plouf", max: 1, duck: 0.2, rp: 0.0, g: 1.0, wet: 0.0, ls: &[
        // above: the splash and its spray
        L { g: G_NOI, a: 0.004, r: 0.55, rc: 2.5, flt: FL_HP, c0: 700.0, c1: 2500.0, ct: 0.4, v: 0.32, w: 1.0, rev: 0.2, ..D },
        L { g: G_NOI, a: 0.002, r: 0.3, flt: FL_BP, c0: 1400.0, c1: 900.0, ct: 0.3, q: 0.8, v: 0.22, w: 0.6, rev: 0.15, ..D },
        L { g: G_SIN, a: 0.002, r: 0.25, f0: 160.0, f1: 70.0, ft: 0.15, v: 0.3, rev: 0.05, ..D },
        L { t0: 0.05, g: G_CRK, a: 0.01, r: 1.0, f0: 120.0, flt: FL_HP, c0: 3000.0, c1: 4500.0, ct: 1.0, v: 0.09, w: 1.0, rev: 0.25, ..D },
        // below: a muffled rush, the hull settling, a cloud of bubbles
        L { t0: 0.28, g: G_NOI, a: 0.08, h: 0.2, r: 1.8, flt: FL_LP, c0: 700.0, c1: 220.0, ct: 1.6, v: 0.38, w: 1.0, rev: 0.45, ..D },
        L { t0: 0.28, g: G_SIN, a: 0.01, r: 0.9, f0: 75.0, f1: 40.0, ft: 0.6, v: 0.35, rev: 0.1, ..D },
        L { t0: 0.3, g: G_BUB, a: 0.03, h: 0.5, r: 1.8, f0: 380.0, f1: 800.0, ft: 2.0, fm: 90.0, i1: 4.0, i0: 0.9, pw: 0.035, vd: 0.6, v: 0.15, rev: 0.4, ..D },
        L { t0: 0.35, g: G_SIN, a: 0.6, h: 0.4, r: 1.5, f0: 48.0, f1: 44.0, ft: 2.0, v: 0.12, rev: 0.2, ..D },
    ]},
    // ------------------------------------------------------------ internal (not in the public list)
    Def { name: "_craque", max: 3, duck: 0.0, rp: 0.25, g: 1.0, wet: 1.0, ls: &[
        // stick-slip: a click train through a resonant band
        L { g: G_SQR, pw: 0.06, a: 0.08, h: 0.25, r: 0.35, rc: 1.5, f0: 32.0, f1: 58.0, ft: 0.6, vr: 6.0, vd: 2.0, flt: FL_BP, c0: 520.0, c1: 760.0, ct: 0.6, q: 5.0, v: 0.2, rev: 0.5, ..D },
        L { g: G_SAW, a: 0.1, h: 0.2, r: 0.3, f0: 180.0, f1: 230.0, ft: 0.6, flt: FL_BP, c0: 1300.0, c1: 1500.0, ct: 0.6, q: 8.0, v: 0.025, rev: 0.5, ..D },
    ]},
    Def { name: "_gemissement", max: 2, duck: 0.0, rp: 0.2, g: 1.0, wet: 1.0, ls: &[
        L { g: G_SAW, a: 0.5, h: 0.6, r: 1.3, f0: 52.0, f1: 44.0, ft: 2.2, vr: 2.7, vd: 0.7, flt: FL_BP, c0: 180.0, c1: 320.0, ct: 2.0, q: 3.0, v: 0.22, rev: 0.6, ..D },
        L { g: G_FM, a: 0.6, h: 0.5, r: 1.2, f0: 104.0, f1: 92.0, ft: 2.2, fm: 1.41, i0: 1.0, i1: 2.5, vr: 2.7, vd: 0.5, v: 0.05, rev: 0.6, ..D },
        L { g: G_NOI, a: 0.4, h: 0.6, r: 1.4, flt: FL_LP, c0: 220.0, c1: 160.0, ct: 2.2, v: 0.1, w: 1.0, rev: 0.5, ..D },
    ]},
    Def { name: "_tinte", max: 3, duck: 0.0, rp: 0.2, g: 1.0, wet: 1.0, ls: &[
        L { g: G_RING, pw: 0.0, a: 0.001, r: 1.8, rc: 3.0, f0: 2100.0, f1: 2080.0, ft: 1.5, i0: 1.4, flt: FL_LP, c0: 9000.0, c1: 9000.0, v: 0.05, rev: 0.7, echo: 1, edt: 0.45, eg: 0.3, ec: 0.5, ..D },
        L { g: G_RING, pw: 2.0, a: 0.001, r: 1.2, f0: 640.0, f1: 630.0, ft: 1.0, i0: 1.0, v: 0.03, rev: 0.6, ..D },
    ]},
    Def { name: "_bip", max: 1, duck: 0.0, rp: 0.0, g: 1.0, wet: 0.0, ls: &[
        L { mus: 2, g: G_TRI, a: 0.01, h: 0.07, r: 0.3, f0: 0.0, f1: 0.0, flt: FL_LP, c0: 2200.0, c1: 2200.0, v: 0.06, rev: 0.25, ..D },
        L { mus: 2, t0: 0.16, g: G_TRI, a: 0.01, h: 0.05, r: 0.35, f0: -5.0, f1: -5.0, flt: FL_LP, c0: 2200.0, c1: 2200.0, v: 0.05, rev: 0.25, ..D },
    ]},
];

pub const PUBLIC_SFX: usize = 31;
pub const SFX_CRAQUE: usize = 31;
pub const SFX_GEMISSEMENT: usize = 32;
pub const SFX_TINTE: usize = 33;
pub const SFX_BIP: usize = 34;

/// Partial ratios and levels of the modal ring.
const RING_R: [[f32; 4]; 3] = [[1.0, 2.756, 5.404, 8.933], [1.0, 2.32, 4.25, 6.63], [1.0, 1.59, 2.14, 2.65]];
const RING_A: [[f32; 4]; 3] = [[1.0, 0.55, 0.35, 0.22], [1.0, 0.45, 0.3, 0.18], [1.0, 0.7, 0.5, 0.35]];

/// Prepares a voice for one layer. `roots`: bright root, tonic root, sonar root (Hz);
/// `cm`: cutoff multiplier (echoes).
#[allow(clippy::too_many_arguments)]
pub fn start_layer(v: &mut Voice, l: &L, pitch: f32, gain: f32, pan: f32, roots: &[f32; 3], cm: f32, sr: f32) {
    v.l = *l;
    let base = match l.mus {
        1 => roots[0],
        2 => roots[1],
        3 => roots[2],
        _ => 0.0,
    };
    let (f0, f1) = if l.mus > 0 { (base * exp2(l.f0 / 12.0), base * exp2(l.f1 / 12.0)) } else { (l.f0, l.f1) };
    let lc = log2(max(cm, 0.01));
    let x = &mut v.x;
    x[0] = log2(max(f0 * pitch, 1.0));
    x[1] = log2(max(f1 * pitch, 1.0));
    x[2] = log2(max(l.c0, 10.0)) + lc;
    x[3] = log2(max(l.c1, 10.0)) + lc;
    x[4] = max(l.a * sr, 1.0);
    x[5] = x[4] + l.h * sr;
    x[6] = max(l.r * sr, 1.0);
    x[7] = 0.0; // glitch offset
    x[8] = 0.0; // glitch counter
    x[9] = 0.0; // crush counter
    x[10] = 0.0;
    x[11] = 0.0;
    x[12] = 0.0; // debris L
    x[13] = 0.0; // amplitude at the last control point
    x[14] = 0.0; // debris R
    x[15] = pan + l.pan;
    if l.g == G_BUB {
        x[16] = decay_coef(max(l.pw, 0.004), sr);
        x[17] = chirp_coef(l.vd, max(l.pw, 0.004) * 0.5, sr);
    }
    let p0 = x[15];
    v.gain = l.v * gain;
    v.rev = l.rev;
    v.dly = 0.0;
    v.mono = !(((l.g == G_NOI || l.g == G_CRK || l.g == G_SS) && l.w > 0.0) || l.g == G_BUB);
    v.set_pan(p0);
    if l.g == G_SS {
        let n = 5;
        let mut rng = Rng::new(v.rng);
        for k in 0..8 {
            if k < n {
                let off = -1.0 + 2.0 * k as f32 / (n - 1) as f32;
                v.inc[k] = 1.0 + off * 0.016;
                let (a, b) = pan_gains(off * l.w);
                v.wl[k] = a * 0.63;
                v.wr[k] = b * 0.63;
            } else {
                v.inc[k] = 1.0;
                v.wl[k] = 0.0;
                v.wr[k] = 0.0;
            }
            v.ph[k] = rng.f();
        }
    } else {
        v.ph = [0.0; 8];
    }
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

fn amp_at(t: f32, x: &[f32; 24], rc: f32) -> f32 {
    if t < x[4] {
        t / x[4]
    } else if t < x[5] {
        1.0
    } else {
        let u = (t - x[5]) / x[6];
        if u >= 1.0 {
            0.0
        } else if rc == 1.0 {
            1.0 - u
        } else if rc == 2.0 {
            (1.0 - u) * (1.0 - u)
        } else {
            powf(1.0 - u, rc)
        }
    }
}

/// `pitch` is the global sfx pitch (slow motion).
pub fn render_sfx(v: &mut Voice, sr: f32, isr: f32, pitch: f32, tl: &mut [f32; BLK], tr: &mut [f32; BLK], n: usize) {
    let l = v.l;
    let total = v.x[5] + v.x[6];
    let lp = log2(pitch);
    let mut ra = [0.0f32; 16];
    let mut rb = [0.0f32; 16];
    let mut i = 0;
    while i < n {
        let m = (n - i).min(16);
        let t = v.t as f32;
        let ts = t * isr;
        let a0 = v.x[13];
        let mut a1 = amp_at(t + m as f32, &v.x, l.rc);
        if l.am > 0.0 {
            a1 *= 0.55 + 0.45 * sin2pi(l.am * ts);
        }
        v.x[13] = a1;
        // pitch
        let mut u = if l.ft > 0.0 { min(ts / l.ft, 1.0) } else { 1.0 };
        if l.fc != 1.0 && u > 0.0 {
            u = powf(u, l.fc);
        }
        let mut semis = 0.0;
        if l.vr > 0.0 {
            semis += l.vd * sin2pi(l.vr * ts);
        }
        if l.gl > 0.0 {
            v.x[8] -= m as f32;
            if v.x[8] <= 0.0 {
                v.x[8] = sr / l.gl;
                v.x[7] = nearest(noise(&mut v.rng) * 12.0);
            }
            semis += v.x[7];
        }
        let f = exp2(v.x[0] + (v.x[1] - v.x[0]) * u + semis * (1.0 / 12.0) + lp);
        let dt = min(f * isr, 0.45);
        // filter
        let uc = if l.ct > 0.0 { min(ts / l.ct, 1.0) } else { 1.0 };
        if l.flt != FL_NONE {
            let fcut = min(exp2(v.x[2] + (v.x[3] - v.x[2]) * uc), 0.45 * sr);
            v.fc = SvfC::new(fcut * isr, l.q);
        }
        // pan movement
        if l.ps != 0.0 || l.pl > 0.0 {
            let mut p = v.x[15] + l.ps * min(t / total, 1.0);
            if l.pl > 0.0 {
                p += 0.6 * sin2pi(l.pl * ts);
            }
            v.set_pan(clamp(p, -1.0, 1.0));
        }
        // generator
        match l.g {
            G_SIN | G_TRI => {
                let mut ph = v.ph[0];
                for j in 0..m {
                    ph += dt;
                    if ph >= 1.0 {
                        ph -= 1.0;
                    }
                    ra[j] = if l.g == G_SIN {
                        sin2pi(ph)
                    } else {
                        let mut q = ph + 0.25;
                        if q >= 1.0 {
                            q -= 1.0;
                        }
                        1.0 - 4.0 * abs(q - 0.5)
                    };
                }
                v.ph[0] = ph;
            }
            G_SQR => {
                let mut ph = v.ph[0];
                let pw = l.pw;
                let dc = 2.0 * pw - 1.0;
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
                    ra[j] = (s - blep(t2, dt) - dc) * 0.7;
                }
                v.ph[0] = ph;
            }
            G_SAW => {
                let mut ph = v.ph[0];
                for j in 0..m {
                    ph += dt;
                    if ph >= 1.0 {
                        ph -= 1.0;
                    }
                    ra[j] = (ph + ph - 1.0 - blep(ph, dt)) * 0.7;
                }
                v.ph[0] = ph;
            }
            G_FM => {
                let idx = (l.i0 + (l.i1 - l.i0) * min(t / total, 1.0)) * 0.159;
                let dm = dt * l.fm;
                let (mut pc, mut pm) = (v.ph[0], v.ph[1]);
                for j in 0..m {
                    pc += dt;
                    pm += dm;
                    if pc >= 1.0 {
                        pc -= 1.0;
                    }
                    if pm >= 1.0 {
                        pm -= floor(pm);
                    }
                    ra[j] = sin2pi(pc + sin2pi(pm) * idx);
                }
                v.ph[0] = pc;
                v.ph[1] = pm;
            }
            G_NOI => {
                for j in 0..m {
                    let a = noise(&mut v.rng);
                    ra[j] = a;
                    rb[j] = a + (noise(&mut v.rng2) - a) * l.w;
                }
            }
            G_CRK => {
                let dens = l.f0 * (1.0 - 0.7 * min(t / total, 1.0)) * isr;
                let (mut el, mut er) = (v.x[12], v.x[14]);
                for j in 0..m {
                    if noise(&mut v.rng) * 0.5 + 0.5 < dens {
                        el = noise(&mut v.rng);
                    }
                    if noise(&mut v.rng2) * 0.5 + 0.5 < dens {
                        er = noise(&mut v.rng2);
                    }
                    ra[j] = el * (0.6 + 0.4 * noise(&mut v.rng));
                    rb[j] = lerp(ra[j], er * (0.6 + 0.4 * noise(&mut v.rng2)), l.w);
                    el *= 0.985;
                    er *= 0.985;
                }
                v.x[12] = el;
                v.x[14] = er;
            }
            G_BUB => {
                let rate = l.fm + (l.i1 - l.fm) * min(t / total, 1.0);
                let (dco, chirp) = (v.x[16], v.x[17]);
                for j in 0..m {
                    let (a, b) = v.bub.run(&mut v.rng, rate, f, l.i0, dco, chirp, isr, sr);
                    ra[j] = a;
                    rb[j] = b;
                }
            }
            G_RING => {
                let set = (l.pw as usize).min(2);
                let mut d = [0.0f32; 4];
                let mut w = [0.0f32; 4];
                for k in 0..4 {
                    let r = 1.0 + (RING_R[set][k] - 1.0) * l.fm;
                    d[k] = f * r * isr;
                    w[k] = if d[k] < 0.45 { RING_A[set][k] * exp(-l.i0 * k as f32 * ts) } else { 0.0 };
                }
                let norm = 1.0 / (w[0] + w[1] + w[2] + w[3] + 0.3);
                for j in 0..m {
                    let mut s = 0.0;
                    for k in 0..4 {
                        let mut p = v.ph[k] + d[k];
                        if p >= 1.0 {
                            p -= floor(p);
                        }
                        v.ph[k] = p;
                        s += sin2pi(p) * w[k];
                    }
                    ra[j] = s * norm * 1.3;
                }
            }
            _ => {
                // G_SS
                let mut d8 = [0.0f32; 8];
                for k in 0..8 {
                    d8[k] = min(f * v.inc[k] * isr, 0.45);
                }
                supersaw(&mut v.ph, &d8, &v.wl, &v.wr, 5, &mut ra, &mut rb, m);
            }
        }
        // filter, crush, amplitude
        let fc = v.fc;
        let mono = v.mono;
        let src_stereo = l.g == G_NOI || l.g == G_CRK || l.g == G_SS || l.g == G_BUB;
        for j in 0..m {
            let a = a0 + (a1 - a0) * (j as f32 / m as f32);
            let (mut sl, mut sr_) = if src_stereo { (ra[j], rb[j]) } else { (ra[j], ra[j]) };
            if mono && src_stereo {
                sl = (sl + sr_) * 0.5;
            }
            match l.flt {
                FL_LP => {
                    sl = v.f[0].lp(sl, &fc);
                    if !mono {
                        sr_ = v.f[1].lp(sr_, &fc);
                    }
                }
                FL_HP => {
                    sl = v.f[0].hp(sl, &fc);
                    if !mono {
                        sr_ = v.f[1].hp(sr_, &fc);
                    }
                }
                FL_BP => {
                    sl = v.f[0].bp(sl, &fc) * 1.5;
                    if !mono {
                        sr_ = v.f[1].bp(sr_, &fc) * 1.5;
                    }
                }
                _ => {}
            }
            if l.cr > 0.0 {
                v.x[9] -= 1.0;
                if v.x[9] <= 0.0 {
                    v.x[9] = l.cr;
                    v.x[10] = nearest(sl * 8.0) * 0.125;
                    v.x[11] = nearest(sr_ * 8.0) * 0.125;
                }
                sl = v.x[10];
                sr_ = v.x[11];
            }
            tl[i + j] = sl * a;
            tr[i + j] = sr_ * a;
        }
        v.t += m as u32;
        i += m;
        if v.t as f32 >= total {
            v.on = false;
            for k in i..n {
                tl[k] = 0.0;
                tr[k] = 0.0;
            }
            return;
        }
    }
}
