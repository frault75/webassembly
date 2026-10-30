//! Sound effects. Each effect is a short list of layers (sine, noise, FM, crackle, bubbles, modal
//! ring, impulse trains, a formant voice, a hand-clap burst) with pitch, filter and amplitude
//! envelopes. Layers can start late (with a random jitter), play with a probability, vary in
//! level, echo, glitch and crush. In-world effects are mono point sources: every layer of one
//! trigger feeds the same binaural emitter (a layer with `sp` gets its own emitter a little
//! away: debris, a stone rolling off). `hd` sends a layer to the head (non-positional) bus.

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
/// Modal ring, four partials: `pw` set (0 metal bar, 1 glass, 2 plate, 3 wood, 4 stone, 5 bell,
/// 6 bone), `i0` extra damping of the upper partials (1/s per partial), `fm` stretch.
pub const G_RING: u8 = 9;
/// Impulse train into the layer filter: `fm` clicks/s, `i0`..`i1` clicks, `vd` interval
/// ratio per click (< 1: a bouncing stone), `vr` level ratio per click. Every impulse layer of
/// one trigger shares the same timing.
pub const G_IMP: u8 = 10;
/// Formant voice: a jittered glottal saw (`jt` jitter, `sub` period doubling: roughness) and
/// aspiration noise (`ns` 0..1) through three formants morphing from vowel `v0` to `v1` over
/// `ct`; the pitch envelope is the voice's pitch. With `ns` 1: breath, a whisper.
pub const G_VOX: u8 = 11;
/// Hand clap: 3-4 micro-bursts of noise a few milliseconds apart, then a short noise tail.
pub const G_CLAP: u8 = 12;

pub const FL_NONE: u8 = 0;
pub const FL_LP: u8 = 1;
pub const FL_HP: u8 = 2;
pub const FL_BP: u8 = 3;

/// Effect kinds (routing).
pub const K_POS: u8 = 0;
pub const K_HEAD: u8 = 1;
pub const K_UI: u8 = 2;

/// One layer. Times in seconds, frequencies in Hz.
#[derive(Clone, Copy)]
pub struct L {
    pub g: u8,
    pub flt: u8,
    pub echo: u8,
    /// Extra echoes, random 0..=en.
    pub en: u8,
    /// Routing: 0 the effect's, 1 the head bus, 2 its own emitter even in a head effect.
    pub hd: u8,
    pub v0: u8,
    pub v1: u8,
    pub t0: f32,
    /// Random extra start delay 0..tj (s).
    pub tj: f32,
    /// Probability of playing (1: always).
    pub pr: f32,
    /// Random level variation (fraction, either way).
    pub rg: f32,
    /// Spread: own emitter, azimuth offset up to ±sp (radians), distance ±25 %.
    pub sp: f32,
    pub a: f32,
    pub h: f32,
    pub r: f32,
    pub rc: f32,
    pub f0: f32,
    pub f1: f32,
    pub ft: f32,
    pub fc: f32,
    /// Third pitch: from f1 (at ft) to f2 over t2 more seconds (0: hold f1).
    pub f2: f32,
    pub t2: f32,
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
    pub jt: f32,
    pub sub: f32,
    pub ns: f32,
    pub v: f32,
    pub pan: f32,
    /// Stereo width of noise layers on the head bus.
    pub w: f32,
    /// Drive (tanh saturation, > 0): odd harmonics so that low thuds reach phone speakers.
    pub dr: f32,
    pub rev: f32,
    pub edt: f32,
    /// Echo time jitter (fraction).
    pub ej: f32,
    pub eg: f32,
    /// Filter cutoff multiplier applied once more for every echo (< 1: each echo darker).
    pub ec: f32,
}

pub const D: L = L {
    g: G_SIN,
    flt: FL_NONE,
    echo: 0,
    en: 0,
    hd: 0,
    v0: 0,
    v1: 0,
    t0: 0.0,
    tj: 0.0,
    pr: 1.0,
    rg: 0.0,
    sp: 0.0,
    a: 0.001,
    h: 0.0,
    r: 0.1,
    rc: 2.0,
    f0: 440.0,
    f1: 440.0,
    ft: 0.1,
    fc: 1.0,
    f2: 0.0,
    t2: 0.0,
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
    jt: 0.0,
    sub: 0.0,
    ns: 0.0,
    v: 0.2,
    pan: 0.0,
    w: 0.0,
    dr: 0.0,
    rev: 0.5,
    edt: 0.1,
    ej: 0.0,
    eg: 0.5,
    ec: 1.0,
};

pub struct Def {
    pub name: &'static str,
    pub ls: &'static [L],
    /// Simultaneous instances; the oldest is faded out when exceeded.
    pub max: u8,
    /// How much the music and the ambience duck under this effect.
    pub duck: f32,
    /// Random pitch variation per trigger (fraction).
    pub rp: f32,
    /// Overall level.
    pub g: f32,
    /// K_POS (binaural), K_HEAD (centred, in the room), K_UI (dry, outside the world).
    pub kind: u8,
    /// Reverb send multiplier.
    pub rw: f32,
    /// Loop kind for voice() (0: a one-shot, repeated at `every` seconds when looped).
    pub lp: u8,
    /// Mean interval (s) when a one-shot is played as a loop.
    pub every: f32,
}

pub const LP_SOUFFLE: u8 = 1;
pub const LP_COURSE: u8 = 2;
pub const LP_BRUIT: u8 = 3;

macro_rules! def {
    ($name:expr, $max:expr, $duck:expr, $rp:expr, $g:expr, $kind:expr, $rw:expr, $every:expr, [$($l:expr),* $(,)?]) => {
        Def { name: $name, max: $max, duck: $duck, rp: $rp, g: $g, kind: $kind, rw: $rw, lp: 0, every: $every, ls: &[$($l),*] }
    };
}

pub static DEFS: [Def; 47] = [
    // ------------------------------------------------------------ the player's footsteps
    // heel then toe (40-90 ms apart), grit under the sole, a scuff now and then; every step a
    // little different (pitch, timing, levels)
    def!("pas_pierre", 6, 0.0, 0.08, 0.70, K_POS, 1.0, 0.55, [
        L { g: G_NOI, a: 0.0005, r: 0.035, rc: 3.0, flt: FL_BP, c0: 2600.0, c1: 1700.0, ct: 0.025, q: 0.9, v: 0.32, rg: 0.15, rev: 0.6, ..D },
        L { g: G_SIN, a: 0.001, r: 0.06, f0: 118.0, f1: 72.0, ft: 0.03, dr: 1.8, v: 0.13, rg: 0.15, rev: 0.25, ..D },
        L { g: G_CRK, a: 0.001, h: 0.012, r: 0.05, f0: 900.0, flt: FL_HP, c0: 3500.0, c1: 3500.0, v: 0.09, rg: 0.3, rev: 0.4, ..D },
        L { t0: 0.05, tj: 0.035, g: G_NOI, a: 0.0005, r: 0.026, rc: 3.0, flt: FL_BP, c0: 3300.0, c1: 2400.0, ct: 0.02, q: 1.0, v: 0.2, rg: 0.25, rev: 0.6, ..D },
        L { t0: 0.055, tj: 0.035, g: G_CRK, a: 0.001, r: 0.04, f0: 1400.0, flt: FL_HP, c0: 4200.0, c1: 4200.0, v: 0.07, rg: 0.3, rev: 0.4, ..D },
        L { t0: 0.02, tj: 0.07, pr: 0.35, g: G_NOI, a: 0.01, h: 0.02, r: 0.05, flt: FL_BP, c0: 5200.0, c1: 3000.0, ct: 0.06, q: 1.2, v: 0.05, rev: 0.3, ..D },
    ]),
    def!("pas_eau", 6, 0.0, 0.1, 0.70, K_POS, 1.0, 0.55, [
        L { g: G_NOI, a: 0.002, h: 0.01, r: 0.18, rc: 2.5, flt: FL_BP, c0: 1900.0, c1: 650.0, ct: 0.15, q: 0.7, v: 0.3, rg: 0.15, rev: 0.6, ..D },
        L { g: G_BUB, a: 0.003, h: 0.06, r: 0.2, f0: 1200.0, f1: 2200.0, ft: 0.2, fm: 60.0, i1: 10.0, i0: 0.6, pw: 0.012, vd: 0.9, v: 0.12, rg: 0.3, rev: 0.5, ..D },
        L { g: G_NOI, a: 0.01, h: 0.03, r: 0.25, flt: FL_LP, c0: 480.0, c1: 240.0, ct: 0.25, am: 9.0, v: 0.25, rg: 0.2, rev: 0.4, ..D },
        L { g: G_SIN, a: 0.002, r: 0.07, f0: 92.0, f1: 60.0, ft: 0.05, v: 0.14, rev: 0.2, ..D },
        L { t0: 0.07, tj: 0.03, g: G_NOI, a: 0.002, r: 0.1, flt: FL_BP, c0: 2600.0, c1: 1200.0, ct: 0.08, q: 0.8, v: 0.15, rg: 0.25, rev: 0.6, ..D },
        L { t0: 0.22, tj: 0.25, pr: 0.5, g: G_SIN, a: 0.0005, r: 0.05, f0: 900.0, f1: 1700.0, ft: 0.02, fc: 0.6, v: 0.05, rev: 0.7, ..D },
    ]),
    def!("pas_metal", 6, 0.0, 0.1, 0.70, K_POS, 1.0, 0.55, [
        L { g: G_NOI, a: 0.0003, r: 0.02, rc: 3.0, flt: FL_HP, c0: 2500.0, c1: 2500.0, v: 0.25, rg: 0.15, rev: 0.6, ..D },
        L { g: G_RING, pw: 0.0, a: 0.0005, r: 0.6, rc: 3.0, f0: 420.0, f1: 418.0, ft: 0.5, i0: 4.0, v: 0.16, rg: 0.2, rev: 0.7, ..D },
        L { g: G_RING, pw: 2.0, a: 0.0005, r: 0.35, rc: 3.0, f0: 1240.0, f1: 1230.0, ft: 0.3, i0: 3.0, v: 0.07, rg: 0.3, rev: 0.6, ..D },
        L { g: G_CRK, a: 0.001, h: 0.03, r: 0.12, f0: 300.0, flt: FL_BP, c0: 3000.0, c1: 2500.0, q: 2.0, v: 0.08, rg: 0.3, rev: 0.5, ..D },
        L { g: G_SIN, a: 0.001, r: 0.06, f0: 140.0, f1: 80.0, ft: 0.04, v: 0.15, rev: 0.25, ..D },
        L { t0: 0.06, tj: 0.03, g: G_RING, pw: 0.0, a: 0.0005, r: 0.3, rc: 3.0, f0: 560.0, f1: 560.0, i0: 5.0, v: 0.07, rg: 0.3, rev: 0.6, ..D },
        L { t0: 0.06, tj: 0.03, g: G_NOI, a: 0.0003, r: 0.015, flt: FL_HP, c0: 3000.0, c1: 3000.0, v: 0.14, rg: 0.25, rev: 0.5, ..D },
    ]),
    def!("pas_bois", 6, 0.0, 0.08, 0.74, K_POS, 1.0, 0.55, [
        L { g: G_SIN, a: 0.001, r: 0.08, f0: 190.0, f1: 120.0, ft: 0.03, v: 0.2, rg: 0.15, rev: 0.3, ..D },
        L { g: G_NOI, a: 0.0005, r: 0.03, rc: 3.0, flt: FL_BP, c0: 950.0, c1: 600.0, ct: 0.03, q: 1.5, v: 0.32, rg: 0.15, rev: 0.6, ..D },
        L { g: G_RING, pw: 3.0, a: 0.0005, r: 0.12, rc: 3.0, f0: 260.0, f1: 255.0, i0: 8.0, v: 0.12, rg: 0.25, rev: 0.5, ..D },
        L { t0: 0.03, tj: 0.1, pr: 0.4, g: G_SQR, pw: 0.06, a: 0.03, h: 0.08, r: 0.1, f0: 38.0, f1: 55.0, ft: 0.2, vr: 7.0, vd: 1.5, flt: FL_BP, c0: 900.0, c1: 1200.0, ct: 0.2, q: 6.0, v: 0.07, rev: 0.6, ..D },
        L { t0: 0.06, tj: 0.03, g: G_NOI, a: 0.0005, r: 0.025, rc: 3.0, flt: FL_BP, c0: 1200.0, c1: 900.0, ct: 0.02, q: 1.4, v: 0.18, rg: 0.25, rev: 0.6, ..D },
    ]),
    def!("pas_os", 6, 0.0, 0.1, 0.76, K_POS, 1.0, 0.55, [
        L { g: G_CRK, a: 0.001, h: 0.02, r: 0.08, f0: 2500.0, flt: FL_HP, c0: 1800.0, c1: 2200.0, v: 0.16, rg: 0.2, rev: 0.5, ..D },
        L { g: G_NOI, a: 0.0003, r: 0.012, rc: 3.0, flt: FL_BP, c0: 3500.0, c1: 3000.0, q: 1.6, v: 0.3, rg: 0.2, rev: 0.6, ..D },
        L { g: G_IMP, fm: 60.0, i0: 2.0, i1: 5.0, vd: 0.9, vr: 0.8, a: 0.001, h: 0.06, r: 0.05, flt: FL_BP, c0: 2400.0, c1: 2400.0, q: 9.0, v: 0.6, rg: 0.2, rev: 0.6, ..D },
        L { t0: 0.03, tj: 0.03, sp: 0.5, g: G_IMP, fm: 30.0, i0: 2.0, i1: 4.0, vd: 0.85, vr: 0.75, a: 0.001, h: 0.12, r: 0.08, flt: FL_BP, c0: 1500.0, c1: 1500.0, q: 6.0, v: 0.45, rg: 0.3, rev: 0.6, ..D },
        L { g: G_SIN, a: 0.001, r: 0.05, f0: 120.0, f1: 75.0, ft: 0.03, v: 0.12, rev: 0.25, ..D },
        L { t0: 0.06, tj: 0.03, g: G_CRK, a: 0.001, r: 0.05, f0: 2000.0, flt: FL_HP, c0: 2200.0, c1: 2600.0, v: 0.11, rg: 0.3, rev: 0.5, ..D },
    ]),
    // ------------------------------------------------------------ stones, hands
    def!("pierre_lancer", 3, 0.0, 0.08, 0.68, K_POS, 0.8, 1.2, [
        L { g: G_NOI, a: 0.03, h: 0.04, r: 0.12, flt: FL_BP, c0: 600.0, c1: 2400.0, ct: 0.15, q: 1.6, v: 0.22, rev: 0.4, ..D },
        L { g: G_NOI, a: 0.01, r: 0.06, flt: FL_HP, c0: 3200.0, c1: 3200.0, v: 0.05, rev: 0.3, ..D },
        L { hd: 1, g: G_VOX, ns: 1.0, v0: 8, v1: 8, a: 0.01, h: 0.04, r: 0.12, v: 0.06, rev: 0.3, ..D },
    ]),
    def!("pierre_impact", 5, 0.0, 0.08, 0.53, K_POS, 1.0, 1.5, [
        L { g: G_NOI, a: 0.0002, r: 0.008, rc: 3.0, flt: FL_HP, c0: 3000.0, c1: 3000.0, v: 0.5, rev: 0.8, ..D },
        L { g: G_RING, pw: 4.0, a: 0.0002, r: 0.09, rc: 3.0, f0: 1800.0, f1: 1780.0, i0: 18.0, v: 0.22, rev: 0.7, ..D },
        L { g: G_SIN, a: 0.0005, r: 0.03, f0: 600.0, f1: 380.0, ft: 0.01, v: 0.14, rev: 0.4, ..D },
        L { t0: 0.07, tj: 0.05, sp: 0.15, g: G_IMP, fm: 12.0, i0: 2.0, i1: 5.0, vd: 0.62, vr: 0.7, a: 0.001, h: 0.4, r: 0.3, flt: FL_BP, c0: 2800.0, c1: 2600.0, ct: 0.5, q: 5.0, v: 0.5, rg: 0.2, rev: 0.7, ..D },
        L { t0: 0.05, g: G_CRK, a: 0.002, h: 0.1, r: 0.2, f0: 400.0, flt: FL_HP, c0: 3000.0, c1: 3000.0, v: 0.04, rev: 0.4, ..D },
    ]),
    def!("pierre_eau", 3, 0.0, 0.1, 0.54, K_POS, 1.0, 1.5, [
        L { g: G_SIN, a: 0.001, r: 0.12, rc: 2.0, f0: 380.0, f1: 900.0, ft: 0.06, fc: 0.5, v: 0.26, rev: 0.6, ..D },
        L { g: G_NOI, a: 0.001, h: 0.01, r: 0.25, flt: FL_BP, c0: 2500.0, c1: 1000.0, ct: 0.2, q: 0.8, v: 0.16, rev: 0.6, ..D },
        L { g: G_SIN, a: 0.001, r: 0.08, f0: 120.0, f1: 60.0, ft: 0.05, v: 0.14, rev: 0.3, ..D },
        L { t0: 0.08, g: G_BUB, a: 0.003, h: 0.2, r: 0.3, f0: 1500.0, f1: 2500.0, ft: 0.4, fm: 40.0, i1: 5.0, i0: 0.6, pw: 0.015, vd: 1.0, v: 0.09, rev: 0.6, ..D },
        L { t0: 0.18, tj: 0.1, g: G_SIN, a: 0.0005, r: 0.06, f0: 700.0, f1: 1300.0, ft: 0.03, fc: 0.6, v: 0.06, rev: 0.7, ..D },
    ]),
    // the clap: a few micro-bursts through the cupped hands' resonance; its tail is the room
    def!("clap", 3, 0.0, 0.04, 1.18, K_POS, 1.7, 1.5, [
        L { g: G_CLAP, a: 0.0003, h: 0.004, r: 0.045, rc: 3.0, flt: FL_BP, c0: 1400.0, c1: 1200.0, ct: 0.04, q: 0.9, v: 0.45, rev: 1.0, ..D },
        L { g: G_CLAP, a: 0.0003, h: 0.003, r: 0.03, rc: 3.0, flt: FL_BP, c0: 2600.0, c1: 2400.0, ct: 0.03, q: 1.2, v: 0.3, rev: 1.0, ..D },
        L { g: G_CLAP, a: 0.0003, h: 0.002, r: 0.018, rc: 3.0, flt: FL_HP, c0: 4000.0, c1: 4000.0, v: 0.22, rev: 1.0, ..D },
        L { g: G_SIN, a: 0.0005, r: 0.012, f0: 320.0, f1: 240.0, ft: 0.008, v: 0.04, rev: 0.2, ..D },
    ]),
    def!("ramasse", 3, 0.0, 0.08, 1.70, K_POS, 0.8, 1.5, [
        L { g: G_CRK, a: 0.005, h: 0.04, r: 0.06, f0: 600.0, flt: FL_BP, c0: 2500.0, c1: 2500.0, q: 1.5, v: 0.08, rev: 0.4, ..D },
        L { g: G_NOI, a: 0.0005, r: 0.015, flt: FL_BP, c0: 1500.0, c1: 1500.0, q: 1.2, v: 0.12, rev: 0.4, ..D },
        L { g: G_RING, pw: 4.0, a: 0.0005, r: 0.05, rc: 3.0, f0: 1500.0, f1: 1500.0, i0: 15.0, v: 0.05, rev: 0.4, ..D },
        L { g: G_NOI, a: 0.02, h: 0.05, r: 0.1, flt: FL_HP, c0: 3500.0, c1: 3500.0, v: 0.025, rev: 0.3, ..D },
        L { t0: 0.18, tj: 0.04, g: G_IMP, fm: 22.0, i0: 1.0, i1: 2.0, vd: 0.8, vr: 0.6, a: 0.001, h: 0.05, r: 0.05, flt: FL_BP, c0: 2200.0, c1: 2200.0, q: 6.0, v: 0.35, rev: 0.4, ..D },
    ]),
    // a seal: glass a tritone apart, swelling in before the strike, a low hum and air
    def!("sceau", 2, 0.15, 0.0, 0.63, K_POS, 1.1, 3.0, [
        L { g: G_SIN, a: 0.18, h: 0.0, r: 0.02, f0: 1568.0, f1: 1568.0, v: 0.035, rev: 0.8, ..D },
        L { t0: 0.18, g: G_RING, pw: 1.0, a: 0.001, r: 3.0, rc: 3.0, f0: 1568.0, f1: 1568.0, i0: 1.2, v: 0.1, rev: 0.85, ..D },
        L { t0: 0.2, g: G_RING, pw: 1.0, a: 0.001, r: 2.5, rc: 3.0, f0: 2217.0, f1: 2217.0, i0: 1.6, v: 0.06, rev: 0.85, ..D },
        L { t0: 0.18, g: G_FM, a: 0.001, r: 2.2, rc: 2.5, f0: 784.0, f1: 784.0, fm: 3.51, i0: 2.0, i1: 0.2, v: 0.07, rev: 0.8, ..D },
        L { t0: 0.18, g: G_SIN, a: 0.4, h: 0.3, r: 2.0, f0: 392.0, f1: 392.0, vr: 5.5, vd: 0.12, v: 0.06, rev: 0.7, ..D },
        L { t0: 0.18, g: G_NOI, a: 0.3, h: 0.2, r: 1.2, flt: FL_HP, c0: 7000.0, c1: 7000.0, am: 13.0, v: 0.015, rev: 0.8, ..D },
        L { t0: 0.18, g: G_NOI, a: 0.0003, r: 0.006, flt: FL_BP, c0: 6000.0, c1: 6000.0, q: 2.0, v: 0.06, rev: 0.5, ..D },
    ]),
    // the exit: stone grinding against stone, the slab settling, then a resonant tone and a
    // breath of voices
    def!("porte", 1, 0.5, 0.0, 0.76, K_POS, 1.2, 9.0, [
        L { g: G_CRK, a: 0.3, h: 2.2, r: 0.8, f0: 700.0, flt: FL_BP, c0: 900.0, c1: 1100.0, ct: 2.5, q: 0.8, v: 0.2, rev: 0.7, ..D },
        L { g: G_NOI, a: 0.3, h: 2.3, r: 0.7, flt: FL_LP, c0: 320.0, c1: 220.0, ct: 2.5, am: 7.0, v: 0.35, rev: 0.6, ..D },
        L { g: G_SQR, pw: 0.05, a: 0.2, h: 2.2, r: 0.6, f0: 14.0, f1: 22.0, ft: 2.5, vr: 1.3, vd: 4.0, flt: FL_BP, c0: 420.0, c1: 620.0, ct: 2.5, q: 3.0, v: 0.25, rev: 0.6, ..D },
        L { g: G_TRI, a: 0.4, h: 2.2, r: 1.0, f0: 42.0, f1: 40.0, ft: 2.5, v: 0.22, rev: 0.3, ..D },
        L { t0: 0.5, sp: 0.6, g: G_CRK, a: 0.3, h: 1.8, r: 1.0, f0: 120.0, flt: FL_HP, c0: 4000.0, c1: 4000.0, v: 0.05, rev: 0.6, ..D },
        L { t0: 2.7, g: G_SIN, a: 0.002, r: 0.6, f0: 72.0, f1: 40.0, ft: 0.2, v: 0.5, rev: 0.4, ..D },
        L { t0: 2.7, g: G_NOI, a: 0.001, r: 0.4, flt: FL_LP, c0: 900.0, c1: 150.0, ct: 0.3, v: 0.35, rev: 0.6, ..D },
        L { t0: 2.75, g: G_RING, pw: 5.0, a: 0.01, r: 6.0, rc: 2.0, f0: 110.0, f1: 110.0, i0: 0.3, v: 0.22, rev: 0.9, ..D },
        L { t0: 2.75, g: G_FM, a: 0.05, r: 5.0, rc: 2.0, f0: 220.0, f1: 220.0, fm: 1.0, i0: 0.8, i1: 0.1, v: 0.07, rev: 0.9, ..D },
        L { t0: 2.75, g: G_SIN, a: 0.3, h: 1.5, r: 3.5, f0: 55.0, f1: 55.0, v: 0.2, rev: 0.3, ..D },
        L { t0: 2.9, g: G_VOX, a: 1.0, h: 1.5, r: 2.5, f0: 220.0, f1: 220.0, v0: 0, v1: 3, ct: 3.0, vr: 4.0, vd: 0.1, ns: 0.1, jt: 0.02, v: 0.06, rev: 1.0, ..D },
        L { t0: 2.95, g: G_VOX, a: 1.2, h: 1.4, r: 2.5, f0: 330.0, f1: 330.0, v0: 3, v1: 0, ct: 3.0, vr: 4.4, vd: 0.1, ns: 0.1, jt: 0.02, v: 0.04, rev: 1.0, ..D },
    ]),
    // the exit's chime: one soft strike, clear and easy to place (a crisp attack, bright partials)
    def!("carillon", 3, 0.0, 0.0, 2.00, K_POS, 1.0, 2.5, [
        L { g: G_RING, pw: 5.0, a: 0.001, r: 2.5, rc: 2.5, f0: 880.0, f1: 880.0, i0: 0.8, v: 0.11, rev: 0.6, ..D },
        L { g: G_FM, a: 0.001, r: 1.2, rc: 2.5, f0: 1760.0, f1: 1760.0, fm: 3.5, i0: 1.0, i1: 0.0, v: 0.035, rev: 0.6, ..D },
        L { g: G_NOI, a: 0.0003, r: 0.006, flt: FL_BP, c0: 5000.0, c1: 5000.0, q: 2.0, v: 0.07, rev: 0.4, ..D },
        L { g: G_SIN, a: 0.002, r: 1.6, f0: 2637.0, f1: 2637.0, am: 6.0, v: 0.015, rev: 0.7, ..D },
    ]),
    // ------------------------------------------------------------ the creatures
    // echolocation: a burst of 3-6 dry chitinous clicks (two bands sharing one timing)
    def!("clic", 6, 0.12, 0.1, 0.58, K_POS, 0.6, 1.8, [
        L { g: G_IMP, fm: 28.0, i0: 3.0, i1: 6.0, vd: 0.95, vr: 0.93, a: 0.0005, h: 0.2, r: 0.05, flt: FL_BP, c0: 4200.0, c1: 4000.0, ct: 0.25, q: 7.0, v: 0.7, rev: 0.4, ..D },
        L { g: G_IMP, fm: 28.0, i0: 3.0, i1: 6.0, vd: 0.95, vr: 0.93, a: 0.0005, h: 0.2, r: 0.05, flt: FL_BP, c0: 950.0, c1: 900.0, q: 4.0, v: 0.35, rev: 0.4, ..D },
        L { g: G_IMP, fm: 28.0, i0: 3.0, i1: 6.0, vd: 0.95, vr: 0.93, a: 0.0005, h: 0.2, r: 0.05, flt: FL_BP, c0: 7500.0, c1: 7500.0, q: 3.0, v: 0.3, rev: 0.3, ..D },
    ]),
    // creature breathing: a loop (voice); as a one-shot, one exhale
    Def { name: "souffle", max: 4, duck: 0.0, rp: 0.0, g: 1.0, kind: K_POS, rw: 0.7, lp: LP_SOUFFLE, every: 3.0, ls: &[] },
    def!("grognement", 3, 0.1, 0.06, 0.90, K_POS, 0.8, 2.6, [
        L { g: G_VOX, f0: 64.0, f1: 52.0, ft: 1.5, a: 0.12, h: 0.7, r: 0.7, jt: 0.3, sub: 0.65, ns: 0.3, v0: 5, v1: 3, ct: 1.4, vr: 9.0, vd: 0.6, dr: 1.6, v: 0.6, rev: 0.6, ..D },
        L { g: G_NOI, a: 0.15, h: 0.6, r: 0.7, flt: FL_BP, c0: 760.0, c1: 520.0, ct: 1.4, q: 1.2, am: 27.0, v: 0.24, rev: 0.6, ..D },
        L { g: G_SIN, a: 0.2, h: 0.6, r: 0.6, f0: 41.0, f1: 37.0, ft: 1.4, dr: 2.2, v: 0.12, rev: 0.3, ..D },
        L { g: G_SAW, a: 0.15, h: 0.6, r: 0.6, f0: 126.0, f1: 104.0, ft: 1.4, vr: 9.0, vd: 0.4, flt: FL_BP, c0: 1800.0, c1: 1500.0, ct: 1.4, q: 3.0, v: 0.09, rev: 0.6, ..D },
        L { t0: 1.2, tj: 0.2, g: G_IMP, fm: 15.0, i0: 1.0, i1: 2.0, vd: 1.0, vr: 0.8, a: 0.001, h: 0.1, r: 0.05, flt: FL_BP, c0: 2500.0, c1: 2500.0, q: 5.0, v: 0.3, rev: 0.5, ..D },
    ]),
    // the scream: two voices a dissonant ninth apart, rising then falling, shrieking noise and a
    // metallic edge, a roar underneath
    def!("cri", 2, 0.35, 0.05, 1.0, K_POS, 0.9, 4.0, [
        L { g: G_VOX, a: 0.03, h: 0.6, r: 0.6, rc: 2.0, f0: 620.0, f1: 1150.0, ft: 0.25, fc: 0.6, f2: 820.0, t2: 1.0, v0: 6, v1: 0, ct: 1.0, jt: 0.12, sub: 0.2, ns: 0.25, vr: 7.0, vd: 0.35, dr: 1.8, v: 0.4, rev: 0.7, ..D },
        L { g: G_VOX, a: 0.04, h: 0.55, r: 0.6, rc: 2.0, f0: 880.0, f1: 1620.0, ft: 0.28, fc: 0.6, f2: 1180.0, t2: 1.0, v0: 2, v1: 1, ct: 0.9, jt: 0.14, sub: 0.25, ns: 0.3, vr: 6.1, vd: 0.4, dr: 1.8, v: 0.26, rev: 0.7, ..D },
        L { g: G_NOI, a: 0.02, h: 0.6, r: 0.5, flt: FL_BP, c0: 3300.0, c1: 2600.0, ct: 1.0, q: 2.0, am: 47.0, v: 0.2, rev: 0.6, ..D },
        L { g: G_SAW, a: 0.06, h: 0.45, r: 0.5, f0: 2300.0, f1: 2900.0, ft: 0.3, f2: 2500.0, t2: 0.8, vr: 11.0, vd: 0.6, flt: FL_BP, c0: 3600.0, c1: 3600.0, q: 4.0, v: 0.05, rev: 0.6, ..D },
        L { g: G_FM, a: 0.05, h: 0.5, r: 0.4, f0: 1400.0, f1: 2100.0, ft: 0.3, f2: 1500.0, t2: 0.8, fm: 1.414, i0: 3.0, i1: 1.0, vr: 13.0, vd: 0.5, v: 0.06, rev: 0.6, ..D },
        L { g: G_VOX, a: 0.05, h: 0.6, r: 0.6, f0: 140.0, f1: 120.0, ft: 1.0, v0: 5, v1: 0, ct: 1.0, jt: 0.3, sub: 0.6, ns: 0.4, v: 0.3, rev: 0.5, ..D },
        L { g: G_NOI, a: 0.002, r: 0.05, flt: FL_HP, c0: 2000.0, c1: 2000.0, v: 0.2, rev: 0.5, ..D },
    ]),
    // heavy, wet footfall: a thud, a slap, a squelch, claws on stone
    def!("pas_creature", 6, 0.1, 0.1, 0.90, K_POS, 0.9, 0.6, [
        L { g: G_SIN, a: 0.002, r: 0.18, f0: 76.0, f1: 45.0, ft: 0.06, dr: 2.4, v: 0.26, rg: 0.15, rev: 0.4, ..D },
        L { g: G_NOI, a: 0.001, h: 0.01, r: 0.12, rc: 2.5, flt: FL_BP, c0: 950.0, c1: 450.0, ct: 0.1, q: 1.1, v: 0.42, rg: 0.2, rev: 0.6, ..D },
        L { g: G_NOI, a: 0.001, r: 0.05, rc: 2.5, flt: FL_BP, c0: 2400.0, c1: 1500.0, ct: 0.05, q: 1.5, v: 0.12, rg: 0.3, rev: 0.6, ..D },
        L { t0: 0.02, g: G_BUB, a: 0.003, h: 0.08, r: 0.15, f0: 350.0, f1: 600.0, ft: 0.2, fm: 50.0, i1: 8.0, i0: 0.5, pw: 0.03, vd: 0.4, v: 0.12, rg: 0.3, rev: 0.5, ..D },
        L { t0: 0.01, tj: 0.03, g: G_IMP, fm: 40.0, i0: 2.0, i1: 3.0, vd: 0.9, vr: 0.8, a: 0.001, h: 0.06, r: 0.04, flt: FL_BP, c0: 3800.0, c1: 3800.0, q: 5.0, v: 0.6, rg: 0.2, rev: 0.6, ..D },
        L { g: G_CRK, a: 0.001, r: 0.1, f0: 600.0, flt: FL_HP, c0: 3000.0, c1: 3000.0, v: 0.05, rev: 0.4, ..D },
    ]),
    // the creature charging: a loop (voice); as a one-shot, one stride
    Def { name: "course_creature", max: 3, duck: 0.0, rp: 0.0, g: 1.0, kind: K_POS, rw: 0.8, lp: LP_COURSE, every: 0.35, ls: &[] },
    // the grab: a blow to the head, a sub punch, a glitched roar, metal shrieking, flesh
    def!("saisie", 2, 0.9, 0.04, 1.25, K_HEAD, 0.8, 3.0, [
        L { g: G_NOI, a: 0.001, h: 0.03, r: 0.35, rc: 2.0, flt: FL_LP, c0: 7000.0, c1: 700.0, ct: 0.3, w: 1.0, v: 0.7, rev: 0.5, ..D },
        L { g: G_SIN, a: 0.001, h: 0.02, r: 0.5, f0: 95.0, f1: 30.0, ft: 0.2, dr: 2.0, v: 0.7, rev: 0.1, ..D },
        L { g: G_TRI, a: 0.001, h: 0.02, r: 0.3, f0: 95.0, f1: 40.0, ft: 0.2, v: 0.25, rev: 0.1, ..D },
        L { hd: 2, g: G_VOX, a: 0.005, h: 0.3, r: 0.4, f0: 185.0, f1: 110.0, ft: 0.5, v0: 6, v1: 5, ct: 0.6, jt: 0.4, sub: 0.7, ns: 0.5, gl: 25.0, cr: 3.0, v: 0.6, rev: 0.6, ..D },
        L { g: G_SQR, a: 0.001, h: 0.15, r: 0.2, f0: 90.0, f1: 40.0, ft: 0.3, gl: 40.0, cr: 5.0, flt: FL_LP, c0: 4000.0, c1: 2000.0, ct: 0.3, v: 0.18, rev: 0.3, ..D },
        L { g: G_FM, a: 0.001, h: 0.08, r: 0.3, f0: 2300.0, f1: 1900.0, ft: 0.3, fm: 1.41, i0: 4.0, i1: 1.0, v: 0.09, pan: 0.3, rev: 0.5, ..D },
        L { g: G_CRK, a: 0.001, h: 0.1, r: 0.2, f0: 2000.0, flt: FL_BP, c0: 1800.0, c1: 1500.0, q: 1.0, w: 1.0, v: 0.3, rev: 0.4, ..D },
        L { g: G_NOI, a: 0.002, h: 0.05, r: 0.1, flt: FL_HP, c0: 2500.0, c1: 2500.0, w: 1.0, v: 0.22, rev: 0.3, ..D },
    ]),
    // escaping a grab: a gasp, flesh tearing, the thing howling away
    def!("survie", 2, 0.5, 0.0, 1.15, K_POS, 0.8, 3.0, [
        L { hd: 1, g: G_VOX, a: 0.04, h: 0.15, r: 0.25, f0: 220.0, f1: 240.0, v0: 7, v1: 0, ct: 0.4, ns: 0.9, v: 0.3, rev: 0.4, ..D },
        L { g: G_CRK, a: 0.01, h: 0.25, r: 0.15, f0: 3000.0, flt: FL_BP, c0: 2200.0, c1: 1800.0, ct: 0.4, q: 0.9, v: 0.3, rev: 0.5, ..D },
        L { g: G_NOI, a: 0.02, h: 0.2, r: 0.12, flt: FL_BP, c0: 1200.0, c1: 2600.0, ct: 0.35, q: 1.4, am: 37.0, v: 0.2, rev: 0.5, ..D },
        L { g: G_SAW, a: 0.01, h: 0.2, r: 0.15, f0: 80.0, f1: 50.0, ft: 0.35, gl: 30.0, flt: FL_BP, c0: 600.0, c1: 500.0, q: 2.0, v: 0.1, rev: 0.4, ..D },
        L { hd: 1, t0: 0.3, g: G_SIN, a: 0.2, r: 1.0, f0: 55.0, f1: 50.0, ft: 1.0, dr: 1.5, v: 0.05, rev: 0.1, ..D },
        L { t0: 0.15, g: G_VOX, a: 0.05, h: 0.3, r: 0.6, f0: 300.0, f1: 180.0, ft: 0.8, v0: 6, v1: 3, ct: 0.8, jt: 0.2, sub: 0.3, ns: 0.3, v: 0.2, rev: 0.7, ..D },
    ]),
    // ------------------------------------------------------------ the world
    def!("goutte", 6, 0.0, 0.25, 1.40, K_POS, 1.2, 1.6, [
        L { g: G_SIN, a: 0.0005, r: 0.06, rc: 2.0, f0: 1100.0, f1: 2100.0, ft: 0.015, fc: 0.5, v: 0.2, rev: 0.9, ..D },
        L { g: G_NOI, a: 0.0002, r: 0.004, flt: FL_HP, c0: 4000.0, c1: 4000.0, v: 0.08, rev: 0.7, ..D },
        L { t0: 0.07, tj: 0.05, pr: 0.5, g: G_SIN, a: 0.0005, r: 0.035, f0: 1600.0, f1: 2600.0, ft: 0.01, fc: 0.5, v: 0.06, rev: 0.9, ..D },
    ]),
    def!("gravats", 3, 0.05, 0.1, 1.60, K_POS, 1.0, 4.0, [
        L { sp: 0.4, g: G_CRK, a: 0.05, h: 0.4, r: 0.6, f0: 250.0, flt: FL_BP, c0: 1800.0, c1: 1500.0, ct: 1.0, q: 0.8, v: 0.2, rev: 0.6, ..D },
        L { sp: 0.5, g: G_IMP, fm: 25.0, i0: 6.0, i1: 12.0, vd: 0.97, vr: 0.9, a: 0.001, h: 0.8, r: 0.4, flt: FL_BP, c0: 2600.0, c1: 2400.0, ct: 1.0, q: 4.0, v: 0.5, rev: 0.6, ..D },
        L { g: G_NOI, a: 0.2, h: 0.4, r: 0.8, flt: FL_HP, c0: 5000.0, c1: 5000.0, v: 0.025, rev: 0.6, ..D },
        L { t0: 0.05, g: G_SIN, a: 0.002, r: 0.2, f0: 90.0, f1: 55.0, ft: 0.1, dr: 2.0, v: 0.14, rev: 0.4, ..D },
        L { t0: 0.05, g: G_NOI, a: 0.01, h: 0.2, r: 0.4, flt: FL_LP, c0: 420.0, c1: 300.0, ct: 0.5, v: 0.16, rev: 0.5, ..D },
    ]),
    // ------------------------------------------------------------ outside the world
    // a perk: a sub blow and a dark, wide minor chord whose filter opens; a low bell
    def!("atout", 1, 0.4, 0.0, 0.80, K_UI, 0.6, 3.0, [
        L { g: G_SIN, a: 0.001, r: 0.45, f0: 72.0, f1: 45.0, ft: 0.3, v: 0.32, rev: 0.1, ..D },
        L { g: G_SS, a: 0.01, h: 0.4, r: 1.6, f0: 73.42, f1: 73.42, flt: FL_LP, c0: 400.0, c1: 1800.0, ct: 0.35, w: 1.0, v: 0.05, rev: 0.6, ..D },
        L { g: G_SS, a: 0.01, h: 0.4, r: 1.6, f0: 110.0, f1: 110.0, flt: FL_LP, c0: 400.0, c1: 1800.0, ct: 0.35, w: 1.0, v: 0.045, rev: 0.6, ..D },
        L { g: G_SS, a: 0.01, h: 0.4, r: 1.6, f0: 174.61, f1: 174.61, flt: FL_LP, c0: 400.0, c1: 1800.0, ct: 0.35, w: 1.0, v: 0.04, rev: 0.6, ..D },
        L { g: G_SS, a: 0.01, h: 0.4, r: 1.6, f0: 220.0, f1: 220.0, flt: FL_LP, c0: 400.0, c1: 1800.0, ct: 0.35, w: 1.0, v: 0.035, rev: 0.6, ..D },
        L { g: G_SS, a: 0.02, h: 0.4, r: 1.8, f0: 329.63, f1: 329.63, flt: FL_LP, c0: 400.0, c1: 2400.0, ct: 0.4, w: 1.0, v: 0.025, rev: 0.7, ..D },
        L { g: G_RING, pw: 5.0, a: 0.001, r: 2.0, rc: 2.5, f0: 293.66, f1: 293.66, i0: 0.8, v: 0.07, rev: 0.7, ..D },
        L { g: G_FM, a: 0.001, r: 1.5, f0: 587.33, f1: 587.33, fm: 3.5, i0: 1.2, i1: 0.0, v: 0.03, pan: 0.2, rev: 0.7, ..D },
    ]),
    // a journal page: paper, then a falling minor arpeggio on a music-box tine, a soft pad
    def!("souvenir", 1, 0.3, 0.0, 1.0, K_UI, 0.6, 3.0, [
        L { g: G_NOI, a: 0.02, h: 0.1, r: 0.2, flt: FL_BP, c0: 4000.0, c1: 3000.0, ct: 0.3, q: 0.8, am: 23.0, w: 0.6, v: 0.05, rev: 0.3, ..D },
        L { g: G_FM, a: 0.001, r: 1.6, rc: 2.5, f0: 659.26, f1: 659.26, fm: 5.4, i0: 0.7, i1: 0.0, v: 0.09, pan: 0.15, rev: 0.6, ..D },
        L { t0: 0.24, g: G_FM, a: 0.001, r: 2.0, rc: 2.5, f0: 523.25, f1: 523.25, fm: 5.4, i0: 0.7, i1: 0.0, v: 0.08, pan: -0.1, rev: 0.6, ..D },
        L { t0: 0.48, g: G_FM, a: 0.001, r: 2.6, rc: 2.5, f0: 440.0, f1: 440.0, fm: 5.4, i0: 0.7, i1: 0.0, v: 0.08, rev: 0.6, ..D },
        L { t0: 0.1, g: G_SS, a: 0.4, h: 0.6, r: 1.8, f0: 220.0, f1: 220.0, flt: FL_LP, c0: 900.0, c1: 900.0, w: 1.0, v: 0.03, rev: 0.6, ..D },
        L { t0: 0.1, g: G_SS, a: 0.4, h: 0.6, r: 1.8, f0: 261.63, f1: 261.63, flt: FL_LP, c0: 900.0, c1: 900.0, w: 1.0, v: 0.025, rev: 0.6, ..D },
        L { t0: 0.1, g: G_SS, a: 0.4, h: 0.6, r: 1.8, f0: 329.63, f1: 329.63, flt: FL_LP, c0: 900.0, c1: 900.0, w: 1.0, v: 0.02, rev: 0.6, ..D },
    ]),
    def!("clic_ui", 2, 0.0, 0.0, 1.40, K_UI, 0.0, 1.0, [
        L { g: G_SIN, a: 0.0005, r: 0.018, rc: 2.5, f0: 1800.0, f1: 1300.0, ft: 0.008, v: 0.07, rev: 0.03, ..D },
        L { g: G_NOI, a: 0.0003, r: 0.004, flt: FL_HP, c0: 5000.0, c1: 5000.0, v: 0.022, rev: 0.0, ..D },
    ]),
    def!("survol", 2, 0.0, 0.0, 2.00, K_UI, 0.0, 1.0, [
        L { g: G_SIN, a: 0.003, r: 0.03, f0: 2200.0, f1: 2400.0, ft: 0.025, v: 0.028, rev: 0.05, ..D },
    ]),
    def!("valider", 2, 0.0, 0.0, 1.33, K_UI, 0.0, 1.0, [
        L { g: G_FM, a: 0.001, r: 0.15, f0: 523.25, f1: 523.25, fm: 2.0, i0: 0.8, i1: 0.0, v: 0.065, rev: 0.12, ..D },
        L { t0: 0.06, g: G_FM, a: 0.001, r: 0.3, f0: 783.99, f1: 783.99, fm: 2.0, i0: 0.8, i1: 0.0, v: 0.06, rev: 0.15, ..D },
    ]),
    def!("retour", 2, 0.0, 0.0, 1.60, K_UI, 0.0, 1.0, [
        L { g: G_FM, a: 0.001, r: 0.1, f0: 783.99, f1: 783.99, fm: 2.0, i0: 0.6, i1: 0.0, flt: FL_LP, c0: 3500.0, c1: 3500.0, v: 0.055, rev: 0.1, ..D },
        L { t0: 0.06, g: G_FM, a: 0.001, r: 0.2, f0: 523.25, f1: 523.25, fm: 2.0, i0: 0.6, i1: 0.0, flt: FL_LP, c0: 3000.0, c1: 3000.0, v: 0.055, rev: 0.12, ..D },
    ]),
    // ------------------------------------------------------------ internal: loops and ambience
    // the creature breathing (souffle): a slow wet exhale, a whistling inhale
    def!("_expire", 12, 0.0, 0.06, 0.85, K_POS, 0.7, 3.0, [
        L { g: G_VOX, a: 0.15, h: 0.4, r: 0.7, f0: 72.0, f1: 62.0, ft: 1.2, v0: 5, v1: 8, ct: 1.1, jt: 0.3, sub: 0.5, ns: 0.85, v: 0.45, rg: 0.15, rev: 0.5, ..D },
        L { g: G_NOI, a: 0.2, h: 0.3, r: 0.6, flt: FL_BP, c0: 2600.0, c1: 1800.0, ct: 1.1, q: 2.0, am: 31.0, v: 0.08, rg: 0.3, rev: 0.5, ..D },
        L { g: G_NOI, a: 0.2, h: 0.4, r: 0.6, flt: FL_LP, c0: 380.0, c1: 300.0, ct: 1.0, v: 0.15, rev: 0.4, ..D },
        L { g: G_IMP, fm: 6.0, i0: 0.0, i1: 3.0, vd: 1.0, vr: 0.8, a: 0.001, h: 1.0, r: 0.1, flt: FL_BP, c0: 3000.0, c1: 2600.0, ct: 1.0, q: 4.0, v: 0.25, rev: 0.5, ..D },
        L { g: G_NOI, a: 0.12, h: 0.35, r: 0.6, flt: FL_HP, c0: 4500.0, c1: 3800.0, ct: 1.0, am: 19.0, v: 0.035, rg: 0.3, rev: 0.4, ..D },
    ]),
    def!("_inspire", 12, 0.0, 0.06, 0.85, K_POS, 0.7, 3.0, [
        L { g: G_VOX, a: 0.3, h: 0.2, r: 0.2, rc: 1.5, f0: 90.0, f1: 90.0, v0: 7, v1: 7, ns: 1.0, v: 0.3, rg: 0.15, rev: 0.5, ..D },
        L { g: G_NOI, a: 0.3, h: 0.15, r: 0.2, flt: FL_BP, c0: 1500.0, c1: 1900.0, ct: 0.6, q: 1.5, am: 23.0, v: 0.07, rg: 0.3, rev: 0.5, ..D },
    ]),
    // the charge (course_creature): footfalls, claws scrabbling, panting
    def!("_galop", 12, 0.0, 0.12, 1.0, K_POS, 0.8, 0.3, [
        L { g: G_SIN, a: 0.002, r: 0.1, f0: 80.0, f1: 50.0, ft: 0.05, dr: 2.4, v: 0.2, rg: 0.25, rev: 0.4, ..D },
        L { g: G_NOI, a: 0.001, h: 0.006, r: 0.08, rc: 2.5, flt: FL_BP, c0: 1200.0, c1: 600.0, ct: 0.07, q: 1.1, v: 0.32, rg: 0.25, rev: 0.6, ..D },
        L { tj: 0.02, g: G_IMP, fm: 50.0, i0: 1.0, i1: 3.0, vd: 0.9, vr: 0.8, a: 0.001, h: 0.04, r: 0.03, flt: FL_BP, c0: 3800.0, c1: 3800.0, q: 5.0, v: 0.55, rg: 0.25, rev: 0.6, ..D },
        L { tj: 0.03, pr: 0.6, g: G_NOI, a: 0.004, h: 0.02, r: 0.05, flt: FL_BP, c0: 4200.0, c1: 3000.0, ct: 0.06, q: 1.8, v: 0.1, rg: 0.3, rev: 0.5, ..D },
    ]),
    def!("_griffe", 10, 0.0, 0.15, 1.0, K_POS, 0.8, 0.5, [
        L { g: G_NOI, a: 0.005, h: 0.03, r: 0.06, flt: FL_BP, c0: 4600.0, c1: 3000.0, ct: 0.08, q: 2.0, v: 0.16, rg: 0.3, rev: 0.5, ..D },
        L { g: G_IMP, fm: 80.0, i0: 2.0, i1: 5.0, vd: 0.95, vr: 0.85, a: 0.001, h: 0.06, r: 0.03, flt: FL_BP, c0: 5000.0, c1: 4500.0, q: 6.0, v: 0.4, rg: 0.3, rev: 0.5, ..D },
    ]),
    def!("_halete", 8, 0.0, 0.08, 1.0, K_POS, 0.7, 0.4, [
        L { g: G_VOX, a: 0.03, h: 0.08, r: 0.1, f0: 92.0, f1: 80.0, ft: 0.2, v0: 8, v1: 5, ct: 0.2, jt: 0.3, sub: 0.5, ns: 0.8, v: 0.3, rg: 0.2, rev: 0.5, ..D },
    ]),
    // pink-ish test noise (measurements), looped by voice()
    Def { name: "_bruit", max: 2, duck: 0.0, rp: 0.0, g: 1.0, kind: K_POS, rw: 0.0, lp: LP_BRUIT, every: 1.0, ls: &[] },
    // ambience: far drops, creaks, rumbles, pipes, bones, whispers, a bell, flesh, viscous
    // bubbles, calls, wind
    def!("_goutte_loin", 8, 0.0, 0.3, 1.0, K_POS, 1.3, 2.0, [
        L { g: G_SIN, a: 0.0005, r: 0.07, rc: 2.0, f0: 1000.0, f1: 1900.0, ft: 0.018, fc: 0.5, v: 0.2, rev: 1.0, ..D },
        L { g: G_NOI, a: 0.0002, r: 0.004, flt: FL_HP, c0: 4000.0, c1: 4000.0, v: 0.06, rev: 0.8, ..D },
    ]),
    def!("_grincement", 2, 0.0, 0.25, 1.0, K_POS, 1.2, 8.0, [
        L { g: G_SQR, pw: 0.05, a: 0.2, h: 0.5, r: 0.4, f0: 24.0, f1: 40.0, ft: 1.0, vr: 5.0, vd: 2.0, flt: FL_BP, c0: 700.0, c1: 900.0, ct: 1.0, q: 5.0, v: 0.16, rev: 0.8, ..D },
        L { g: G_SAW, a: 0.25, h: 0.4, r: 0.4, f0: 180.0, f1: 230.0, ft: 1.0, flt: FL_BP, c0: 1300.0, c1: 1500.0, ct: 1.0, q: 8.0, v: 0.02, rev: 0.8, ..D },
    ]),
    def!("_grondement", 2, 0.0, 0.2, 1.0, K_POS, 1.0, 10.0, [
        L { g: G_NOI, a: 1.0, h: 1.5, r: 2.5, flt: FL_LP, c0: 180.0, c1: 140.0, ct: 4.0, v: 0.5, rev: 0.6, ..D },
        L { g: G_TRI, a: 1.0, h: 1.2, r: 2.0, f0: 38.0, f1: 33.0, ft: 4.0, v: 0.22, rev: 0.4, ..D },
        L { sp: 0.5, g: G_CRK, a: 1.0, h: 1.0, r: 2.0, f0: 30.0, flt: FL_LP, c0: 1200.0, c1: 800.0, ct: 4.0, v: 0.12, rev: 0.7, ..D },
    ]),
    def!("_tuyau", 2, 0.0, 0.2, 1.0, K_POS, 1.3, 8.0, [
        L { g: G_RING, pw: 2.0, a: 0.001, r: 3.0, rc: 2.0, f0: 180.0, f1: 178.0, ft: 3.0, i0: 0.6, v: 0.16, rev: 0.8, ..D },
        L { g: G_RING, pw: 0.0, a: 0.001, r: 1.5, rc: 2.5, f0: 523.0, f1: 520.0, ft: 1.5, i0: 2.0, v: 0.06, rev: 0.8, ..D },
        L { g: G_NOI, a: 0.0005, r: 0.02, flt: FL_BP, c0: 2000.0, c1: 2000.0, q: 1.5, v: 0.12, rev: 0.6, ..D },
        L { t0: 0.1, g: G_SAW, a: 1.2, h: 1.0, r: 1.5, f0: 65.0, f1: 63.0, ft: 3.0, vr: 0.3, vd: 0.3, flt: FL_BP, c0: 260.0, c1: 260.0, q: 8.0, v: 0.06, rev: 0.8, ..D },
    ]),
    def!("_os", 2, 0.0, 0.2, 1.0, K_POS, 1.1, 8.0, [
        L { sp: 0.3, g: G_IMP, fm: 30.0, i0: 4.0, i1: 9.0, vd: 0.95, vr: 0.88, a: 0.001, h: 0.4, r: 0.2, flt: FL_BP, c0: 1800.0, c1: 1600.0, ct: 0.6, q: 7.0, v: 0.45, rev: 0.7, ..D },
        L { g: G_CRK, a: 0.01, h: 0.2, r: 0.2, f0: 900.0, flt: FL_HP, c0: 2500.0, c1: 2500.0, v: 0.06, rev: 0.6, ..D },
    ]),
    def!("_murmure", 2, 0.0, 0.15, 1.0, K_POS, 1.3, 9.0, [
        L { g: G_VOX, a: 0.1, h: 0.6, r: 0.4, f0: 140.0, f1: 130.0, ft: 1.0, v0: 2, v1: 3, ct: 0.35, ns: 1.0, am: 6.0, v: 0.12, rev: 0.9, echo: 2, en: 1, edt: 0.55, ej: 0.3, eg: 0.8, ec: 0.85, ..D },
        L { t0: 0.25, g: G_VOX, a: 0.1, h: 0.4, r: 0.4, f0: 140.0, f1: 130.0, ft: 1.0, v0: 1, v1: 4, ct: 0.3, ns: 1.0, am: 7.5, v: 0.08, rev: 0.9, ..D },
    ]),
    def!("_cloche", 1, 0.0, 0.03, 1.0, K_POS, 1.4, 30.0, [
        L { g: G_RING, pw: 5.0, a: 0.002, r: 8.0, rc: 2.0, f0: 98.0, f1: 98.0, i0: 0.3, v: 0.2, rev: 1.0, ..D },
        L { g: G_FM, a: 0.002, r: 5.0, rc: 2.0, f0: 196.0, f1: 196.0, fm: 1.41, i0: 1.2, i1: 0.2, v: 0.06, rev: 1.0, ..D },
        L { g: G_SIN, a: 0.01, r: 6.0, f0: 49.0, f1: 49.0, v: 0.1, rev: 0.6, ..D },
    ]),
    def!("_chair", 2, 0.0, 0.2, 1.0, K_POS, 1.1, 7.0, [
        L { g: G_VOX, a: 0.3, h: 0.4, r: 0.6, f0: 46.0, f1: 40.0, ft: 1.2, v0: 4, v1: 3, ct: 1.0, jt: 0.5, sub: 0.5, ns: 0.6, v: 0.2, rev: 0.7, ..D },
        L { g: G_CRK, a: 0.2, h: 0.4, r: 0.5, f0: 80.0, flt: FL_BP, c0: 1200.0, c1: 900.0, ct: 1.0, q: 3.0, v: 0.08, rev: 0.7, ..D },
    ]),
    def!("_bulle", 4, 0.0, 0.25, 1.0, K_POS, 1.1, 2.5, [
        L { g: G_SIN, a: 0.005, r: 0.15, f0: 160.0, f1: 260.0, ft: 0.1, fc: 0.6, v: 0.18, rev: 0.7, ..D },
        L { g: G_BUB, a: 0.005, h: 0.2, r: 0.2, f0: 300.0, f1: 500.0, ft: 0.4, fm: 20.0, i1: 3.0, i0: 0.5, pw: 0.04, vd: 0.5, v: 0.1, rev: 0.7, ..D },
    ]),
    def!("_appel", 1, 0.0, 0.1, 1.0, K_POS, 1.4, 12.0, [
        L { g: G_FM, a: 0.6, h: 0.8, r: 1.4, f0: 330.0, f1: 247.0, ft: 1.6, fm: 1.5, i0: 1.5, i1: 0.5, vr: 4.0, vd: 0.3, flt: FL_LP, c0: 1500.0, c1: 1500.0, v: 0.08, rev: 1.0, ..D },
        L { g: G_SIN, a: 0.6, h: 0.8, r: 1.4, f0: 660.0, f1: 494.0, ft: 1.6, vr: 4.3, vd: 0.3, v: 0.035, rev: 1.0, ..D },
    ]),
    def!("_vent", 2, 0.0, 0.2, 1.0, K_POS, 1.2, 10.0, [
        L { g: G_NOI, a: 1.5, h: 1.0, r: 2.0, flt: FL_BP, c0: 380.0, c1: 760.0, ct: 3.0, q: 2.2, v: 0.12, rev: 0.8, ..D },
        L { g: G_NOI, a: 1.8, h: 0.8, r: 2.0, flt: FL_BP, c0: 1500.0, c1: 1100.0, ct: 3.0, q: 4.0, v: 0.03, rev: 0.8, ..D },
    ]),
    // the blow of death (head): a sub drop, a crash, a dissonant braam, crackling, a glitch
    def!("_mort_coup", 1, 0.0, 0.0, 1.0, K_HEAD, 0.9, 10.0, [
        L { g: G_SIN, a: 0.001, h: 0.05, r: 2.5, f0: 110.0, f1: 25.0, ft: 0.4, dr: 2.0, v: 0.65, rev: 0.2, ..D },
        L { g: G_TRI, a: 0.001, h: 0.05, r: 1.2, f0: 110.0, f1: 30.0, ft: 0.4, v: 0.2, rev: 0.2, ..D },
        L { g: G_NOI, a: 0.001, h: 0.05, r: 1.8, flt: FL_LP, c0: 8000.0, c1: 200.0, ct: 1.2, w: 1.0, v: 0.6, rev: 0.6, ..D },
        L { g: G_RING, pw: 2.0, a: 0.001, r: 4.0, rc: 2.0, f0: 140.0, f1: 120.0, ft: 3.0, i0: 0.5, v: 0.25, pan: -0.3, rev: 0.8, ..D },
        L { g: G_RING, pw: 0.0, a: 0.001, r: 3.0, rc: 2.0, f0: 377.0, f1: 360.0, ft: 3.0, i0: 1.0, v: 0.1, pan: 0.35, rev: 0.8, ..D },
        L { g: G_SS, a: 0.01, h: 0.6, r: 2.5, f0: 55.0, f1: 52.0, ft: 3.0, flt: FL_LP, c0: 300.0, c1: 1800.0, ct: 0.5, w: 1.0, v: 0.1, rev: 0.6, ..D },
        L { g: G_SS, a: 0.01, h: 0.6, r: 2.5, f0: 58.27, f1: 55.0, ft: 3.0, flt: FL_LP, c0: 300.0, c1: 1800.0, ct: 0.5, w: 1.0, v: 0.1, rev: 0.6, ..D },
        L { g: G_CRK, a: 0.001, h: 0.2, r: 1.0, f0: 1000.0, flt: FL_BP, c0: 1500.0, c1: 900.0, ct: 1.0, q: 1.0, w: 1.0, v: 0.22, rev: 0.6, ..D },
        L { g: G_SQR, a: 0.001, h: 0.2, r: 0.4, f0: 70.0, f1: 35.0, ft: 0.5, gl: 30.0, cr: 6.0, flt: FL_LP, c0: 3000.0, c1: 1000.0, ct: 0.5, v: 0.12, rev: 0.4, ..D },
    ]),
    // the player's heartbeat and breath (head bus): see body.rs; nothing here
];

/// Indices of the effects the engine and the composer trigger themselves.
pub const S_GOUTTE: u16 = 21;
pub const S_GRAVATS: u16 = 22;
pub const S_EXPIRE: u16 = 29;
pub const S_INSPIRE: u16 = 30;
pub const S_GALOP: u16 = 31;
pub const S_GRIFFE: u16 = 32;
pub const S_HALETE: u16 = 33;
pub const S_GOUTTE_LOIN: u16 = 35;
pub const S_GRINCEMENT: u16 = 36;
pub const S_GRONDEMENT: u16 = 37;
pub const S_TUYAU: u16 = 38;
pub const S_OS: u16 = 39;
pub const S_MURMURE: u16 = 40;
pub const S_CLOCHE: u16 = 41;
pub const S_CHAIR: u16 = 42;
pub const S_BULLE: u16 = 43;
pub const S_APPEL: u16 = 44;
pub const S_VENT: u16 = 45;
pub const S_MORT_COUP: u16 = 46;

/// Number of effects the game may name (the rest are internal).
pub const PUBLIC_SFX: usize = 29;


/// Partial ratios and levels of the modal ring.
const RING_R: [[f32; 4]; 7] = [
    [1.0, 2.756, 5.404, 8.933], // metal bar
    [1.0, 2.32, 4.25, 6.63],    // glass
    [1.0, 1.59, 2.14, 2.65],    // plate
    [1.0, 2.13, 3.62, 5.4],     // wood
    [1.0, 1.47, 2.09, 2.82],    // stone
    [0.5, 1.0, 1.19, 2.0],      // bell: hum, prime, minor tierce, nominal
    [1.0, 2.6, 5.1, 8.3],       // bone
];
const RING_A: [[f32; 4]; 7] = [
    [1.0, 0.55, 0.35, 0.22],
    [1.0, 0.45, 0.3, 0.18],
    [1.0, 0.7, 0.5, 0.35],
    [1.0, 0.5, 0.3, 0.15],
    [1.0, 0.8, 0.6, 0.45],
    [0.45, 1.0, 0.6, 0.4],
    [1.0, 0.5, 0.3, 0.2],
];

/// Formants (Hz) of the voice generator: a, é, i, o, u, throat, scream, inhale, exhale.
const VOW: [[f32; 3]; 9] = [
    [800.0, 1200.0, 2700.0],
    [420.0, 2000.0, 2650.0],
    [290.0, 2250.0, 3000.0],
    [450.0, 820.0, 2700.0],
    [320.0, 750.0, 2400.0],
    [380.0, 950.0, 2200.0],
    [1000.0, 1700.0, 3300.0],
    [1400.0, 2400.0, 3500.0],
    [700.0, 1250.0, 2600.0],
];
const VOW_Q: [f32; 3] = [5.0, 7.0, 8.0];
const VOW_G: [f32; 3] = [1.0, 0.6, 0.35];

/// Prepares a voice for one layer. `cm`: cutoff multiplier (echoes); `inst`: the trigger (the
/// impulse layers of one trigger share their timing).
#[allow(clippy::too_many_arguments)]
pub fn start_layer(v: &mut Voice, l: &L, pitch: f32, gain: f32, pan: f32, cm: f32, inst: u32, sr: f32) {
    v.l = *l;
    v.gco = 0.0;
    v.lg = 0.0;
    let lp = log2(max(pitch, 0.01));
    // filters follow the pitch: a smaller stone, a smaller creature, all of it higher
    let lc = log2(max(cm, 0.01)) + lp;
    let x = &mut v.x;
    x[0] = log2(max(l.f0 * pitch, 1.0));
    x[1] = log2(max(l.f1 * pitch, 1.0));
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
    x[18] = if l.f2 > 0.0 { log2(max(l.f2 * pitch, 1.0)) } else { x[1] };
    if l.g == G_BUB {
        x[16] = decay_coef(max(l.pw, 0.004), sr);
        x[17] = chirp_coef(l.vd, max(l.pw, 0.004) * 0.5, sr);
    }
    v.gain = l.v * gain;
    v.rev = l.rev;
    v.dly = 0.0;
    v.mono = !(((l.g == G_NOI || l.g == G_CRK || l.g == G_SS) && l.w > 0.0) || l.g == G_BUB);
    let p0 = x[15];
    v.set_pan(p0);
    match l.g {
        G_SS => {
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
        }
        G_IMP => {
            v.ph = [0.0; 8];
            let mut r = Rng::new(inst ^ 0x5bd1_e995);
            let lo = l.i0;
            let hi = max(l.i1, lo);
            let n = lo + (hi - lo + 1.0) * r.f();
            v.x[19] = 1.0; // first click now
            v.x[20] = floor(min(n, hi)); // clicks left
            v.x[21] = sr / max(l.fm * max(pitch, 0.3), 0.5); // interval
            v.x[22] = 1.0; // level
            v.rng2 = r.next() | 1;
        }
        G_CLAP => {
            v.ph = [0.0; 8];
            v.x[19] = 1.0;
            v.x[20] = 3.0 + (noise(&mut v.rng2) * 0.5 + 0.5) * 1.99;
            v.x[21] = 0.0;
            v.x[22] = exp(-1.0 / (0.0009 * sr));
        }
        G_VOX => {
            v.ph = [0.0; 8];
            v.x[19] = 1.0; // period factor (jitter)
            v.x[20] = 1.0; // shimmer
            v.x[21] = 0.0; // period parity (period doubling)
            v.x[22] = powf(max(pitch, 0.1), 0.4); // formant scale
            v.x[23] = 0.0; // glottal low-pass state
        }
        _ => {
            v.ph = [0.0; 8];
        }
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
        } else if rc == 3.0 {
            let w = 1.0 - u;
            w * w * w
        } else {
            powf(1.0 - u, rc)
        }
    }
}

pub fn render_sfx(v: &mut Voice, sr: f32, isr: f32, tl: &mut [f32; BLK], tr: &mut [f32; BLK], n: usize) {
    let l = v.l;
    let total = v.x[5] + v.x[6];
    let mut ra = [0.0f32; 32];
    let mut rb = [0.0f32; 32];
    let sr48 = sr * (1.0 / 48000.0);
    let mut i = 0;
    while i < n {
        let m = (n - i).min(32);
        let t = v.t as f32;
        let ts = t * isr;
        let a0 = v.x[13];
        let mut a1 = amp_at(t + m as f32, &v.x, l.rc);
        if l.am > 0.0 {
            a1 *= 0.55 + 0.45 * sin2pi(l.am * ts);
        }
        v.x[13] = a1;
        // pitch: f0 -> f1 over ft (curve fc), then -> f2 over t2 (cached once it settles)
        let settled = ts >= l.ft + l.t2 && l.vr == 0.0 && l.gl == 0.0;
        let f = if settled && v.gco == 1.0 { v.freq } else {
        let mut u = if l.ft > 0.0 { min(ts / l.ft, 1.0) } else { 1.0 };
        if l.fc != 1.0 && u > 0.0 {
            u = powf(u, l.fc);
        }
        let mut lf = v.x[0] + (v.x[1] - v.x[0]) * u;
        if l.t2 > 0.0 && ts > l.ft {
            let u2 = min((ts - l.ft) / l.t2, 1.0);
            lf = v.x[1] + (v.x[18] - v.x[1]) * u2;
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
        let f = exp2(lf + semis * (1.0 / 12.0));
        if settled {
            v.freq = f;
            v.gco = 1.0;
        }
        f
        };
        let dt = min(f * isr, 0.45);
        // filter (cached once its envelope is over)
        if l.flt != FL_NONE && v.lg != 1.0 {
            let uc = if l.ct > 0.0 { min(ts / l.ct, 1.0) } else { 1.0 };
            let fcut = min(exp2(v.x[2] + (v.x[3] - v.x[2]) * uc), 0.45 * sr);
            v.fc = SvfC::new(fcut * isr, l.q);
            if uc >= 1.0 {
                v.lg = 1.0;
            }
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
                let dco = exp(-1.0 / (0.0014 * sr));
                for j in 0..m {
                    if noise(&mut v.rng) * 0.5 + 0.5 < dens {
                        el = noise(&mut v.rng);
                    }
                    if noise(&mut v.rng2) * 0.5 + 0.5 < dens {
                        er = noise(&mut v.rng2);
                    }
                    ra[j] = el * (0.6 + 0.4 * noise(&mut v.rng));
                    rb[j] = lerp(ra[j], er * (0.6 + 0.4 * noise(&mut v.rng2)), l.w);
                    el *= dco;
                    er *= dco;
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
                let set = (l.pw as usize).min(6);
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
            G_IMP => {
                let (mut next, mut left, mut ivl, mut lvl) = (v.x[19], v.x[20], v.x[21], v.x[22]);
                let k = 7.0 * sr48;
                for j in 0..m {
                    let mut s = 0.0;
                    if left > 0.0 {
                        next -= 1.0;
                        if next <= 0.0 {
                            let u = noise(&mut v.rng2);
                            s = lvl * (0.65 + 0.35 * abs(u)) * if u < 0.0 { -k } else { k };
                            left -= 1.0;
                            ivl *= if l.vd > 0.0 { l.vd } else { 1.0 };
                            lvl *= if l.vr > 0.0 { l.vr } else { 1.0 };
                            next = max(ivl * (0.6 + 0.8 * (noise(&mut v.rng2) * 0.5 + 0.5)), 8.0);
                        }
                    }
                    ra[j] = s;
                }
                v.x[19] = next;
                v.x[20] = left;
                v.x[21] = ivl;
                v.x[22] = lvl;
            }
            G_CLAP => {
                let (mut next, mut left, mut be, co) = (v.x[19], v.x[20], v.x[21], v.x[22]);
                for j in 0..m {
                    if left >= 1.0 {
                        next -= 1.0;
                        if next <= 0.0 {
                            be += 0.85;
                            left -= 1.0;
                            next = (0.0016 + 0.0016 * (noise(&mut v.rng2) * 0.5 + 0.5)) * sr;
                        }
                    }
                    be *= co;
                    ra[j] = noise(&mut v.rng) * (be + 0.28);
                }
                v.x[19] = next;
                v.x[20] = left;
                v.x[21] = be;
            }
            G_VOX => {
                // three formants for this control step
                let uv = if l.ct > 0.0 { min(ts / l.ct, 1.0) } else { 1.0 };
                let (a, b) = ((l.v0 as usize).min(8), (l.v1 as usize).min(8));
                let fs = v.x[22];
                let mut fcs = [SvfC { k: 0.0, a1: 0.0, a2: 0.0, a3: 0.0 }; 3];
                for k in 0..3 {
                    let ff = lerp(VOW[a][k], VOW[b][k], uv) * fs;
                    fcs[k] = SvfC::new(min(ff, 0.45 * sr) * isr, VOW_Q[k]);
                }
                let (mut pj, mut sh, mut par, mut gs) = (v.x[19], v.x[20], v.x[21], v.x[23]);
                let mut ph = v.ph[0];
                let voiced = 1.0 - l.ns;
                let asp = l.ns * 1.3;
                if voiced <= 0.0 {
                    // breath, a whisper: noise through the formants only
                    for j in 0..m {
                        let src = noise(&mut v.rng) * asp;
                        let mut o = 0.0;
                        for k in 0..3 {
                            o += v.f[k + 1].bp(src, &fcs[k]) * VOW_G[k];
                        }
                        ra[j] = o * 2.2;
                    }
                }
                for j in 0..if voiced > 0.0 { m } else { 0 } {
                    let d = min(dt * pj, 0.45);
                    ph += d;
                    if ph >= 1.0 {
                        ph -= 1.0;
                        // a new glottal period: jitter, shimmer, period doubling
                        pj = 1.0 + l.jt * 0.5 * noise(&mut v.rng2);
                        sh = 1.0 - 0.35 * l.jt * (noise(&mut v.rng2) * 0.5 + 0.5);
                        par = 1.0 - par;
                    }
                    let saw = ph + ph - 1.0 - blep(ph, d);
                    // soften the glottal source a little (one pole)
                    gs += 0.45 * (saw - gs);
                    let g = gs * sh * (1.0 - l.sub * par);
                    let src = g * voiced + noise(&mut v.rng) * asp;
                    let mut o = 0.0;
                    for k in 0..3 {
                        o += v.f[k + 1].bp(src, &fcs[k]) * VOW_G[k];
                    }
                    ra[j] = o * 2.2;
                }
                v.ph[0] = ph;
                v.x[19] = pj;
                v.x[20] = sh;
                v.x[21] = par;
                v.x[23] = gs;
            }
            _ => {
                // G_SS
                let mut d8 = [0.0f32; 8];
                for k in 0..8 {
                    d8[k] = min(f * v.inc[k] * isr, 0.45);
                }
                let mut ta = [0.0f32; 16];
                let mut tb = [0.0f32; 16];
                let mut j = 0;
                while j < m {
                    let mm = (m - j).min(16);
                    supersaw(&mut v.ph, &d8, &v.wl, &v.wr, 5, &mut ta, &mut tb, mm);
                    ra[j..j + mm].copy_from_slice(&ta[..mm]);
                    rb[j..j + mm].copy_from_slice(&tb[..mm]);
                    j += mm;
                }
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
            if l.dr > 0.0 {
                let k = 1.0 / tanh(l.dr);
                sl = tanh(sl * l.dr) * k;
                sr_ = tanh(sr_ * l.dr) * k;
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
            tr[i + j] = if mono { sl * a } else { sr_ * a };
        }
        for f in v.f.iter_mut() {
            f.flush();
        }
        if abs(v.x[12]) < 1e-15 {
            v.x[12] = 0.0;
        }
        if abs(v.x[14]) < 1e-15 {
            v.x[14] = 0.0;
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
