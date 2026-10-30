//! Sound effects: each effect is a short list of layers (tone, noise, FM, debris, supersaw)
//! with pitch, filter and amplitude envelopes. Layers can start late, echo, glitch and crush.
//! Musical effects are tuned to the key of the music that is playing.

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

pub const FL_NONE: u8 = 0;
pub const FL_LP: u8 = 1;
pub const FL_HP: u8 = 2;
pub const FL_BP: u8 = 3;

/// One layer. Times in seconds, frequencies in Hz (or semitones above the key root when `mus` > 0).
#[derive(Clone, Copy)]
pub struct L {
    pub g: u8,
    pub flt: u8,
    /// 0: absolute pitch; 1: semitones above the bright (major) root; 2: semitones above the tonic.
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
    /// Per-trigger variation (one random draw per trigger, shared by its layers): filter
    /// cutoff by up to ±tv octaves, level by up to ±gv dB. Repeated sounds stay alive.
    pub tv: f32,
    pub gv: f32,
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
    tv: 0.0,
    gv: 0.0,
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
}

macro_rules! arp {
    ($t:expr, $semi:expr, $g:expr, $r:expr, $v:expr, $pan:expr) => {
        L { mus: 1, t0: $t, g: $g, a: 0.001, r: $r, f0: $semi, f1: $semi, fm: 3.5, i0: 1.6, i1: 0.0, pw: 0.25, flt: FL_LP, c0: 7000.0, c1: 2500.0, ct: 0.15, v: $v, pan: $pan, rev: 0.35, ..D }
    };
}

pub static DEFS: [Def; 27] = [
    // main guns, several per second: punchy but behind the music, never shrill
    Def { name: "tir", max: 3, duck: 0.0, rp: 0.05, g: 0.9, ls: &[
        L { g: G_TRI, a: 0.0012, r: 0.07, rc: 2.4, f0: 1000.0, f1: 380.0, ft: 0.045, fc: 0.5, flt: FL_LP, c0: 2600.0, c1: 900.0, ct: 0.05, q: 0.9, v: 0.13, rev: 0.03, tv: 0.5, gv: 1.5, ..D },
        L { g: G_SIN, a: 0.0015, r: 0.05, f0: 200.0, f1: 85.0, ft: 0.035, v: 0.045, rev: 0.0, gv: 1.5, ..D },
        L { g: G_NOI, a: 0.0008, r: 0.014, flt: FL_LP, c0: 3000.0, c1: 1000.0, ct: 0.012, v: 0.03, rev: 0.0, tv: 0.5, ..D },
    ]},
    Def { name: "tir_laser", max: 2, duck: 0.0, rp: 0.01, g: 1.0, ls: &[
        // lasts ~0.3 s: re-triggered every 0.25 s it overlaps into a continuous buzz
        L { g: G_SAW, a: 0.012, h: 0.22, r: 0.07, rc: 1.5, f0: 180.0, f1: 172.0, ft: 0.3, vr: 34.0, vd: 0.6, flt: FL_LP, c0: 2600.0, c1: 2200.0, ct: 0.3, q: 2.0, v: 0.11, rev: 0.05, ..D },
        L { g: G_SQR, pw: 0.3, a: 0.01, h: 0.22, r: 0.07, f0: 361.0, f1: 352.0, ft: 0.3, flt: FL_BP, c0: 1800.0, c1: 1500.0, ct: 0.3, q: 3.0, v: 0.06, ..D },
        L { g: G_FM, a: 0.01, h: 0.21, r: 0.06, f0: 1440.0, f1: 1400.0, ft: 0.3, fm: 0.5, i0: 2.0, i1: 1.0, v: 0.022, ..D },
    ]},
    Def { name: "missile", max: 4, duck: 0.0, rp: 0.06, g: 1.0, ls: &[
        L { g: G_SQR, a: 0.0008, r: 0.035, f0: 260.0, f1: 80.0, ft: 0.03, flt: FL_LP, c0: 1800.0, c1: 500.0, ct: 0.03, v: 0.13, ..D },
        L { g: G_NOI, a: 0.04, h: 0.16, r: 0.45, rc: 2.0, flt: FL_BP, c0: 500.0, c1: 1600.0, ct: 0.45, q: 1.3, v: 0.27, w: 0.5, rev: 0.12, tv: 0.25, gv: 1.5, ..D },
        L { g: G_SAW, a: 0.02, h: 0.15, r: 0.4, f0: 80.0, f1: 140.0, ft: 0.5, flt: FL_LP, c0: 800.0, c1: 450.0, ct: 0.5, v: 0.12, gv: 1.5, ..D },
    ]},
    Def { name: "rail", max: 3, duck: 0.08, rp: 0.03, g: 0.7, ls: &[
        L { g: G_NOI, a: 0.0008, r: 0.07, rc: 3.0, flt: FL_BP, c0: 3000.0, c1: 1500.0, ct: 0.07, q: 0.7, v: 0.3, w: 0.6, rev: 0.15, tv: 0.2, ..D },
        L { g: G_SAW, a: 0.0008, r: 0.16, f0: 2600.0, f1: 170.0, ft: 0.14, fc: 0.4, flt: FL_LP, c0: 6000.0, c1: 1400.0, ct: 0.15, v: 0.19, rev: 0.15, ..D },
        L { g: G_SIN, a: 0.001, r: 0.22, f0: 130.0, f1: 46.0, ft: 0.12, v: 0.32, rev: 0.0, ..D },
        L { g: G_FM, a: 0.001, r: 0.45, rc: 2.5, f0: 880.0, f1: 860.0, ft: 0.5, fm: 2.76, i0: 2.4, i1: 0.2, v: 0.05, rev: 0.3, echo: 1, edt: 0.11, eg: 0.4, ..D },
    ]},
    Def { name: "impact", max: 4, duck: 0.0, rp: 0.1, g: 1.0, ls: &[
        L { g: G_NOI, a: 0.0008, r: 0.035, rc: 2.0, flt: FL_BP, c0: 1500.0, c1: 700.0, ct: 0.03, q: 1.1, v: 0.1, rev: 0.02, tv: 0.35, gv: 1.5, ..D },
        L { g: G_SIN, a: 0.0008, r: 0.04, f0: 480.0, f1: 210.0, ft: 0.03, v: 0.055, rev: 0.0, gv: 1.5, ..D },
    ]},
    Def { name: "explosion_petite", max: 5, duck: 0.0, rp: 0.1, g: 0.6, ls: &[
        L { g: G_NOI, a: 0.001, r: 0.42, rc: 3.0, flt: FL_LP, c0: 3800.0, c1: 300.0, ct: 0.3, q: 0.8, v: 0.42, w: 0.5, rev: 0.15, tv: 0.25, gv: 1.5, ..D },
        L { g: G_SIN, a: 0.001, r: 0.3, f0: 140.0, f1: 42.0, ft: 0.15, v: 0.36, rev: 0.0, gv: 1.5, ..D },
        L { g: G_CRK, a: 0.001, r: 0.33, f0: 220.0, flt: FL_BP, c0: 2000.0, c1: 1000.0, ct: 0.3, q: 1.0, v: 0.26, w: 0.8, tv: 0.2, ..D },
    ]},
    Def { name: "explosion_moyenne", max: 4, duck: 0.15, rp: 0.08, g: 0.6, ls: &[
        L { g: G_NOI, a: 0.001, h: 0.03, r: 0.85, rc: 3.0, flt: FL_LP, c0: 5000.0, c1: 260.0, ct: 0.7, q: 0.9, v: 0.48, w: 0.7, rev: 0.25, tv: 0.2, gv: 1.0, ..D },
        L { g: G_SIN, a: 0.001, r: 0.7, f0: 120.0, f1: 36.0, ft: 0.3, v: 0.5, rev: 0.0, gv: 1.0, ..D },
        L { g: G_CRK, a: 0.002, r: 0.7, f0: 220.0, flt: FL_BP, c0: 2000.0, c1: 700.0, ct: 0.6, q: 1.0, v: 0.3, w: 0.9, rev: 0.2, tv: 0.15, ..D },
        L { g: G_SQR, a: 0.0005, r: 0.08, f0: 90.0, f1: 40.0, ft: 0.08, flt: FL_LP, c0: 1200.0, c1: 300.0, ct: 0.08, v: 0.2, cr: 4.0, rev: 0.0, ..D },
    ]},
    Def { name: "explosion_grosse", max: 3, duck: 0.35, rp: 0.05, g: 0.75, ls: &[
        L { g: G_SIN, a: 0.002, h: 0.05, r: 1.8, rc: 2.2, f0: 95.0, f1: 28.0, ft: 0.7, fc: 0.7, v: 0.75, rev: 0.0, ..D },
        L { g: G_NOI, a: 0.001, h: 0.05, r: 1.9, rc: 2.6, flt: FL_LP, c0: 8500.0, c1: 140.0, ct: 1.5, q: 0.8, v: 0.52, w: 0.9, rev: 0.35, ..D },
        L { g: G_CRK, a: 0.002, r: 1.5, f0: 180.0, flt: FL_BP, c0: 2500.0, c1: 700.0, ct: 1.2, q: 0.9, v: 0.32, w: 1.0, rev: 0.3, ..D },
        L { t0: 0.11, g: G_NOI, a: 0.002, r: 1.0, rc: 3.0, flt: FL_LP, c0: 1600.0, c1: 120.0, ct: 0.9, v: 0.35, w: 0.8, ..D },
        L { g: G_SAW, a: 0.001, r: 0.25, f0: 70.0, f1: 30.0, ft: 0.25, flt: FL_LP, c0: 900.0, c1: 200.0, ct: 0.25, v: 0.22, cr: 6.0, rev: 0.0, ..D },
    ]},
    Def { name: "touche", max: 2, duck: 0.3, rp: 0.04, g: 0.8, ls: &[
        L { g: G_SQR, a: 0.001, h: 0.1, r: 0.16, f0: 220.0, f1: 110.0, ft: 0.25, gl: 38.0, cr: 6.0, flt: FL_LP, c0: 5000.0, c1: 1500.0, ct: 0.25, v: 0.26, ..D },
        L { g: G_NOI, a: 0.0005, h: 0.05, r: 0.18, cr: 3.0, flt: FL_HP, c0: 900.0, c1: 2500.0, ct: 0.2, v: 0.24, w: 0.7, ..D },
        L { g: G_SIN, a: 0.001, r: 0.25, f0: 170.0, f1: 55.0, ft: 0.18, v: 0.5, rev: 0.0, ..D },
        L { g: G_SAW, a: 0.001, h: 0.04, r: 0.1, f0: 1200.0, f1: 300.0, ft: 0.12, gl: 60.0, flt: FL_BP, c0: 2000.0, c1: 800.0, ct: 0.12, q: 2.0, v: 0.12, ..D },
    ]},
    Def { name: "bouclier", max: 3, duck: 0.0, rp: 0.03, g: 1.0, ls: &[
        L { g: G_FM, a: 0.002, r: 0.55, f0: 620.0, f1: 600.0, ft: 0.5, fm: 1.414, i0: 5.0, i1: 0.4, vr: 7.0, vd: 0.25, v: 0.2, rev: 0.25, ..D },
        L { g: G_NOI, a: 0.005, r: 0.32, flt: FL_BP, c0: 1400.0, c1: 4200.0, ct: 0.3, q: 4.0, v: 0.18, w: 0.6, rev: 0.2, ..D },
        L { g: G_SIN, a: 0.003, r: 0.3, f0: 310.0, f1: 470.0, ft: 0.25, v: 0.12, ..D },
    ]},
    Def { name: "bombe", max: 2, duck: 0.6, rp: 0.0, g: 0.85, ls: &[
        L { g: G_NOI, a: 0.42, r: 0.05, rc: 1.0, flt: FL_BP, c0: 300.0, c1: 6500.0, ct: 0.45, q: 2.0, v: 0.32, w: 1.0, ..D },
        L { g: G_SS, a: 0.4, r: 0.08, f0: 110.0, f1: 440.0, ft: 0.45, fc: 1.4, flt: FL_LP, c0: 600.0, c1: 6000.0, ct: 0.45, v: 0.14, w: 0.8, ..D },
        L { t0: 0.44, g: G_SIN, a: 0.002, h: 0.1, r: 2.4, f0: 85.0, f1: 24.0, ft: 1.0, fc: 0.6, v: 0.8, rev: 0.0, ..D },
        L { t0: 0.44, g: G_NOI, a: 0.002, h: 0.08, r: 2.8, rc: 2.6, flt: FL_LP, c0: 9500.0, c1: 110.0, ct: 2.4, q: 0.8, v: 0.55, w: 1.0, rev: 0.45, ..D },
        L { t0: 0.44, g: G_CRK, a: 0.002, r: 2.0, f0: 160.0, flt: FL_BP, c0: 3000.0, c1: 600.0, ct: 1.8, v: 0.3, w: 1.0, rev: 0.35, ..D },
        L { t0: 0.44, g: G_SS, a: 0.005, h: 0.15, r: 1.6, f0: 55.0, f1: 41.0, ft: 1.5, flt: FL_LP, c0: 3000.0, c1: 200.0, ct: 1.4, v: 0.14, w: 1.0, rev: 0.3, ..D },
    ]},
    Def { name: "trou_noir", max: 2, duck: 0.3, rp: 0.0, g: 0.7, ls: &[
        L { g: G_NOI, a: 0.25, h: 1.4, r: 1.0, rc: 1.5, flt: FL_BP, c0: 2600.0, c1: 70.0, ct: 2.6, q: 3.5, v: 0.55, w: 1.0, pl: 0.8, rev: 0.35, ..D },
        L { g: G_SIN, a: 0.3, h: 1.3, r: 1.0, f0: 240.0, f1: 30.0, ft: 2.6, vr: 5.5, vd: 0.6, v: 0.42, rev: 0.05, ..D },
        L { g: G_FM, a: 0.4, h: 1.2, r: 0.9, f0: 110.0, f1: 40.0, ft: 2.5, fm: 0.5, i0: 2.0, i1: 7.0, flt: FL_LP, c0: 2000.0, c1: 300.0, ct: 2.5, v: 0.13, rev: 0.3, ..D },
    ]},
    Def { name: "overdrive", max: 1, duck: 0.15, rp: 0.0, g: 1.0, ls: &[
        L { g: G_SS, a: 1.0, h: 0.15, r: 0.25, rc: 1.5, f0: 110.0, f1: 440.0, ft: 1.15, fc: 1.6, flt: FL_LP, c0: 500.0, c1: 7500.0, ct: 1.15, q: 1.5, v: 0.22, w: 0.9, vr: 6.0, vd: 0.15, rev: 0.25, ..D },
        L { g: G_NOI, a: 1.1, r: 0.2, flt: FL_HP, c0: 600.0, c1: 9000.0, ct: 1.2, v: 0.14, w: 1.0, ..D },
        L { t0: 1.15, g: G_FM, a: 0.002, r: 0.8, f0: 1760.0, f1: 1760.0, fm: 2.0, i0: 2.5, i1: 0.1, v: 0.11, rev: 0.4, echo: 2, edt: 0.12, eg: 0.5, ..D },
        L { t0: 1.15, g: G_SIN, a: 0.002, r: 0.6, f0: 110.0, f1: 50.0, ft: 0.3, v: 0.4, rev: 0.0, ..D },
    ]},
    Def { name: "ramasse", max: 4, duck: 0.0, rp: 0.0, g: 1.0, ls: &[
        L { mus: 1, g: G_TRI, a: 0.002, r: 0.1, f0: 0.0, f1: 0.0, v: 0.15, rev: 0.12, ..D },
        L { mus: 1, t0: 0.045, g: G_TRI, a: 0.002, r: 0.15, f0: 7.0, f1: 7.0, v: 0.135, rev: 0.15, ..D },
        L { mus: 1, g: G_FM, a: 0.002, r: 0.1, f0: 12.0, f1: 12.0, fm: 2.0, i0: 0.7, i1: 0.0, v: 0.03, ..D },
    ]},
    Def { name: "amelioration", max: 2, duck: 0.1, rp: 0.0, g: 1.0, ls: &[
        arp!(0.0, 0.0, G_FM, 0.8, 0.12, -0.5),
        arp!(0.065, 4.0, G_FM, 0.8, 0.12, -0.3),
        arp!(0.13, 7.0, G_FM, 0.8, 0.12, -0.1),
        arp!(0.195, 11.0, G_FM, 0.8, 0.11, 0.1),
        arp!(0.26, 14.0, G_FM, 0.9, 0.1, 0.3),
        arp!(0.325, 19.0, G_FM, 1.2, 0.09, 0.5),
        L { g: G_NOI, a: 0.25, r: 0.7, flt: FL_HP, c0: 6000.0, c1: 9000.0, ct: 0.9, v: 0.04, w: 1.0, rev: 0.4, ..D },
        L { mus: 1, g: G_SS, a: 0.08, h: 0.25, r: 1.3, f0: -12.0, f1: -12.0, flt: FL_LP, c0: 2600.0, c1: 1200.0, ct: 1.2, v: 0.05, w: 1.0, rev: 0.45, ..D },
        L { mus: 1, g: G_SS, a: 0.08, h: 0.25, r: 1.3, f0: -5.0, f1: -5.0, flt: FL_LP, c0: 2600.0, c1: 1200.0, ct: 1.2, v: 0.045, w: 1.0, rev: 0.45, ..D },
    ]},
    Def { name: "niveau", max: 1, duck: 0.1, rp: 0.0, g: 1.0, ls: &[
        arp!(0.0, 0.0, G_SQR, 0.15, 0.09, -0.4),
        arp!(0.045, 4.0, G_SQR, 0.15, 0.09, -0.2),
        arp!(0.09, 7.0, G_SQR, 0.15, 0.09, 0.0),
        arp!(0.135, 12.0, G_SQR, 0.15, 0.09, 0.2),
        arp!(0.18, 16.0, G_SQR, 0.15, 0.09, 0.4),
        arp!(0.225, 19.0, G_SQR, 0.15, 0.09, 0.2),
        L { mus: 1, t0: 0.3, g: G_SS, a: 0.005, h: 0.2, r: 0.9, f0: 0.0, f1: 0.0, flt: FL_LP, c0: 5000.0, c1: 1500.0, ct: 0.9, v: 0.06, w: 0.9, rev: 0.35, ..D },
        L { mus: 1, t0: 0.3, g: G_SS, a: 0.005, h: 0.2, r: 0.9, f0: 4.0, f1: 4.0, flt: FL_LP, c0: 5000.0, c1: 1500.0, ct: 0.9, v: 0.05, w: 0.9, rev: 0.35, ..D },
        L { mus: 1, t0: 0.3, g: G_SS, a: 0.005, h: 0.2, r: 0.9, f0: 7.0, f1: 7.0, flt: FL_LP, c0: 5000.0, c1: 1500.0, ct: 0.9, v: 0.05, w: 0.9, rev: 0.35, ..D },
        arp!(0.3, 24.0, G_FM, 1.0, 0.07, 0.0),
    ]},
    Def { name: "alerte", max: 1, duck: 0.2, rp: 0.0, g: 1.2, ls: &[
        L { g: G_SAW, a: 0.04, h: 1.8, r: 0.15, rc: 1.0, f0: 640.0, f1: 640.0, ft: 2.0, vr: 2.5, vd: 4.0, flt: FL_LP, c0: 2600.0, c1: 2600.0, ct: 2.0, q: 1.5, v: 0.16, pl: 1.25, rev: 0.15, ..D },
        L { g: G_SQR, a: 0.04, h: 1.8, r: 0.15, f0: 320.0, f1: 320.0, ft: 2.0, vr: 2.5, vd: 4.0, flt: FL_LP, c0: 1500.0, c1: 1500.0, ct: 2.0, v: 0.09, ..D },
        L { g: G_TRI, a: 0.02, h: 1.85, r: 0.1, f0: 110.0, f1: 110.0, ft: 2.0, am: 5.0, v: 0.2, rev: 0.0, ..D },
    ]},
    Def { name: "boss_mort", max: 1, duck: 0.7, rp: 0.0, g: 0.8, ls: &[
        L { g: G_SIN, a: 0.002, h: 0.1, r: 1.2, f0: 90.0, f1: 30.0, ft: 0.6, v: 0.62, rev: 0.0, ..D },
        L { g: G_NOI, a: 0.001, h: 0.05, r: 1.2, rc: 2.5, flt: FL_LP, c0: 8000.0, c1: 200.0, ct: 1.0, v: 0.45, w: 0.9, rev: 0.5, ..D },
        L { t0: 0.35, g: G_NOI, a: 0.001, r: 0.8, rc: 2.5, flt: FL_LP, c0: 6000.0, c1: 250.0, ct: 0.7, v: 0.38, w: 1.0, pan: -0.4, rev: 0.5, ..D },
        L { t0: 0.35, g: G_SIN, a: 0.002, r: 0.6, f0: 110.0, f1: 40.0, ft: 0.3, v: 0.4, pan: -0.3, rev: 0.0, ..D },
        L { t0: 0.75, g: G_NOI, a: 0.001, r: 0.8, rc: 2.5, flt: FL_LP, c0: 6500.0, c1: 250.0, ct: 0.7, v: 0.38, w: 1.0, pan: 0.4, rev: 0.5, ..D },
        L { t0: 0.75, g: G_SIN, a: 0.002, r: 0.6, f0: 105.0, f1: 38.0, ft: 0.3, v: 0.4, pan: 0.3, rev: 0.0, ..D },
        L { g: G_CRK, a: 0.01, h: 1.0, r: 2.0, f0: 120.0, flt: FL_BP, c0: 2400.0, c1: 600.0, ct: 3.0, v: 0.26, w: 1.0, rev: 0.45, ..D },
        L { t0: 1.3, g: G_SIN, a: 0.003, h: 0.2, r: 3.8, f0: 70.0, f1: 22.0, ft: 2.0, fc: 0.6, v: 0.8, rev: 0.0, ..D },
        L { t0: 1.3, g: G_NOI, a: 0.002, h: 0.1, r: 4.2, rc: 2.4, flt: FL_LP, c0: 9000.0, c1: 80.0, ct: 3.8, v: 0.55, w: 1.0, rev: 0.65, ..D },
        L { t0: 1.3, g: G_SS, a: 0.01, h: 0.3, r: 3.5, f0: 49.0, f1: 36.0, ft: 3.0, flt: FL_LP, c0: 2500.0, c1: 150.0, ct: 3.0, v: 0.12, w: 1.0, rev: 0.5, ..D },
        L { mus: 2, t0: 1.3, g: G_FM, a: 0.002, r: 3.0, f0: 12.0, f1: 11.0, ft: 3.0, fm: 3.5, i0: 2.0, i1: 0.0, v: 0.05, rev: 0.7, echo: 2, edt: 0.27, eg: 0.5, ..D },
    ]},
    Def { name: "clic", max: 2, duck: 0.0, rp: 0.0, g: 1.0, ls: &[
        L { g: G_SIN, a: 0.0005, r: 0.03, f0: 1900.0, f1: 1300.0, ft: 0.012, v: 0.16, rev: 0.02, ..D },
        L { g: G_NOI, a: 0.0003, r: 0.006, flt: FL_HP, c0: 4000.0, c1: 4000.0, v: 0.07, rev: 0.0, ..D },
    ]},
    Def { name: "survol", max: 2, duck: 0.0, rp: 0.0, g: 1.4, ls: &[
        L { g: G_SIN, a: 0.003, r: 0.04, f0: 2300.0, f1: 2500.0, ft: 0.03, v: 0.06, rev: 0.05, ..D },
    ]},
    Def { name: "valider", max: 2, duck: 0.0, rp: 0.0, g: 1.0, ls: &[
        L { mus: 1, g: G_TRI, a: 0.001, r: 0.09, f0: 0.0, f1: 0.0, v: 0.16, rev: 0.08, ..D },
        L { mus: 1, t0: 0.06, g: G_TRI, a: 0.001, r: 0.22, f0: 7.0, f1: 7.0, v: 0.16, rev: 0.12, ..D },
        L { mus: 1, t0: 0.06, g: G_FM, a: 0.001, r: 0.25, f0: 19.0, f1: 19.0, fm: 3.0, i0: 1.0, i1: 0.0, v: 0.04, rev: 0.15, ..D },
    ]},
    Def { name: "retour", max: 2, duck: 0.0, rp: 0.0, g: 1.0, ls: &[
        L { mus: 1, g: G_TRI, a: 0.001, r: 0.08, f0: 7.0, f1: 7.0, flt: FL_LP, c0: 3000.0, c1: 3000.0, v: 0.14, rev: 0.08, ..D },
        L { mus: 1, t0: 0.06, g: G_TRI, a: 0.001, r: 0.16, f0: 0.0, f1: 0.0, flt: FL_LP, c0: 2500.0, c1: 2500.0, v: 0.14, rev: 0.1, ..D },
    ]},
    // a near miss: a soft airy brush, not a tick
    Def { name: "graze", max: 3, duck: 0.0, rp: 0.12, g: 1.0, ls: &[
        L { g: G_NOI, a: 0.004, r: 0.05, rc: 1.5, flt: FL_BP, c0: 5200.0, c1: 7500.0, ct: 0.04, q: 0.9, v: 0.05, w: 0.4, rev: 0.04, tv: 0.2, ..D },
        L { g: G_SIN, a: 0.003, r: 0.05, f0: 1320.0, f1: 1250.0, ft: 0.04, v: 0.014, rev: 0.04, ..D },
    ]},
    // a rising triad in the key: soft triangles an octave lower than before
    Def { name: "combo", max: 2, duck: 0.0, rp: 0.0, g: 1.0, ls: &[
        arp!(0.0, 0.0, G_TRI, 0.12, 0.11, -0.3),
        arp!(0.05, 4.0, G_TRI, 0.12, 0.11, 0.0),
        arp!(0.1, 7.0, G_TRI, 0.12, 0.11, 0.3),
        arp!(0.15, 12.0, G_TRI, 0.28, 0.12, 0.0),
        L { mus: 1, t0: 0.15, g: G_FM, a: 0.002, r: 0.5, f0: 12.0, f1: 12.0, fm: 3.0, i0: 0.8, i1: 0.0, v: 0.045, rev: 0.3, echo: 2, edt: 0.12, eg: 0.5, ..D },
    ]},
    Def { name: "vague", max: 2, duck: 0.0, rp: 0.03, g: 1.0, ls: &[
        L { g: G_NOI, a: 0.35, h: 0.05, r: 0.1, rc: 1.0, flt: FL_BP, c0: 250.0, c1: 2600.0, ct: 0.4, q: 2.2, v: 0.3, w: 0.6, pan: -0.7, ps: 0.7, rev: 0.25, ..D },
        L { t0: 0.38, g: G_NOI, a: 0.05, r: 0.65, rc: 1.6, flt: FL_BP, c0: 2600.0, c1: 400.0, ct: 0.6, q: 2.2, v: 0.3, w: 0.6, pan: 0.0, ps: 0.7, rev: 0.3, ..D },
        L { g: G_SIN, a: 0.2, h: 0.1, r: 0.6, f0: 90.0, f1: 60.0, ft: 0.9, v: 0.16, rev: 0.0, ..D },
    ]},
    Def { name: "secteur", max: 1, duck: 0.4, rp: 0.0, g: 0.75, ls: &[
        L { g: G_SIN, a: 0.002, h: 0.1, r: 2.4, f0: 80.0, f1: 30.0, ft: 0.8, fc: 0.6, v: 0.65, rev: 0.0, ..D },
        L { g: G_NOI, a: 0.001, h: 0.04, r: 1.8, rc: 2.8, flt: FL_LP, c0: 7000.0, c1: 180.0, ct: 1.5, v: 0.35, w: 1.0, rev: 0.45, ..D },
        L { mus: 2, g: G_SS, a: 0.008, h: 0.25, r: 2.6, f0: -24.0, f1: -24.0, flt: FL_LP, c0: 3200.0, c1: 500.0, ct: 2.0, v: 0.08, w: 1.0, rev: 0.5, ..D },
        L { mus: 2, g: G_SS, a: 0.008, h: 0.25, r: 2.6, f0: -17.0, f1: -17.0, flt: FL_LP, c0: 3200.0, c1: 500.0, ct: 2.0, v: 0.07, w: 1.0, rev: 0.5, ..D },
        L { mus: 2, g: G_SS, a: 0.008, h: 0.25, r: 2.6, f0: -12.0, f1: -12.0, flt: FL_LP, c0: 3200.0, c1: 500.0, ct: 2.0, v: 0.07, w: 1.0, rev: 0.5, ..D },
        L { mus: 2, g: G_SS, a: 0.008, h: 0.25, r: 2.6, f0: -9.0, f1: -9.0, flt: FL_LP, c0: 3200.0, c1: 500.0, ct: 2.0, v: 0.06, w: 1.0, rev: 0.5, ..D },
        L { mus: 2, g: G_FM, a: 0.001, r: 2.5, f0: 12.0, f1: 12.0, fm: 3.5, i0: 2.0, i1: 0.0, v: 0.06, rev: 0.6, echo: 3, edt: 0.18, eg: 0.5, ..D },
    ]},
    // internal (not in the public list): the low-hull heartbeat
    Def { name: "_coeur", max: 2, duck: 0.0, rp: 0.0, g: 1.0, ls: &[
        L { g: G_SIN, a: 0.002, r: 0.16, f0: 75.0, f1: 42.0, ft: 0.05, flt: FL_LP, c0: 300.0, c1: 200.0, ct: 0.1, v: 0.55, rev: 0.0, ..D },
        L { g: G_TRI, a: 0.002, r: 0.08, f0: 150.0, f1: 90.0, ft: 0.05, flt: FL_LP, c0: 500.0, c1: 400.0, ct: 0.1, v: 0.12, rev: 0.0, ..D },
        L { t0: 0.22, g: G_SIN, a: 0.002, r: 0.14, f0: 65.0, f1: 40.0, ft: 0.05, flt: FL_LP, c0: 260.0, c1: 180.0, ct: 0.1, v: 0.38, rev: 0.0, ..D },
        L { t0: 0.22, g: G_TRI, a: 0.002, r: 0.07, f0: 130.0, f1: 80.0, ft: 0.05, flt: FL_LP, c0: 450.0, c1: 350.0, ct: 0.1, v: 0.08, rev: 0.0, ..D },
    ]},
];

pub const PUBLIC_SFX: usize = 26;
pub const SFX_COEUR: usize = 26;

/// Prepares a voice for one layer.
#[allow(clippy::too_many_arguments)]
pub fn start_layer(v: &mut Voice, l: &L, pitch: f32, gain: f32, pan: f32, bright_root: f32, tonic_root: f32, sr: f32, var: (f32, f32)) {
    v.l = *l;
    let (f0, f1) = match l.mus {
        1 => (bright_root * exp2(l.f0 / 12.0), bright_root * exp2(l.f1 / 12.0)),
        2 => (tonic_root * exp2(l.f0 / 12.0), tonic_root * exp2(l.f1 / 12.0)),
        _ => (l.f0, l.f1),
    };
    let x = &mut v.x;
    x[0] = log2(max(f0 * pitch, 1.0));
    x[1] = log2(max(f1 * pitch, 1.0));
    x[2] = log2(max(l.c0, 10.0)) + var.0 * l.tv;
    x[3] = log2(max(l.c1, 10.0)) + var.0 * l.tv;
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
    let p0 = x[15];
    v.gain = l.v * gain * if l.gv > 0.0 { db(var.1 * l.gv) } else { 1.0 };
    v.rev = l.rev;
    v.dly = 0.0;
    v.mono = !((l.g == G_NOI || l.g == G_CRK || l.g == G_SS) && l.w > 0.0);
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

fn amp_at(t: f32, x: &[f32; 20], rc: f32) -> f32 {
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
            _ => {
                // G_SS
                let mut d8 = [0.0f32; 8];
                for k in 0..8 {
                    d8[k] = min(f * v.inc[k] * isr, 0.45);
                }
                supersaw_any(&mut v.ph, &d8, &v.wl, &v.wr, &mut ra, &mut rb, m);
            }
        }
        // filter, crush, amplitude
        let fc = v.fc;
        let mono = v.mono;
        let src_stereo = l.g == G_NOI || l.g == G_CRK || l.g == G_SS;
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

#[inline(always)]
fn supersaw_any(ph: &mut [f32; 8], dt: &[f32; 8], wl: &[f32; 8], wr: &[f32; 8], ol: &mut [f32; 16], or: &mut [f32; 16], m: usize) {
    for j in 0..m {
        let mut l = 0.0;
        let mut r = 0.0;
        for k in 0..5 {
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
