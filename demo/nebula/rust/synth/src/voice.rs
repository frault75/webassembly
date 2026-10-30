//! Voices: the patch-driven synth voice (pads, basses, arps, leads, bells, keys) and the
//! modelled drums and textures. Every voice renders up to one block into scratch buffers;
//! the engine then applies fades, sidechain, panning and sends.

use crate::dsp::*;
use crate::m::*;

pub const BLK: usize = 128;

// oscillators
pub const OSC_SS: u8 = 0; // supersaw: up to 7 detuned PolyBLEP saws, spread in stereo (SIMD)
pub const OSC_PULSE: u8 = 1; // PolyBLEP pulse with PWM
pub const OSC_SAWSQ: u8 = 2; // two saws + sub square (bass)
pub const OSC_FM: u8 = 3; // 2-operator FM bell with a detuned twin carrier
pub const OSC_EP: u8 = 4; // FM electric piano with a tine transient and autopan
pub const OSC_SINE: u8 = 5; // sine/triangle blend with breath noise
/// Drawbar organ: two ranks of sine partials, the second detuned by `det`. Drawbars reuse
/// patch fields: `sub` 16', 8' is 1, `pw` 4', `pwm` 2 2/3', `fm_i` 2'; `wid` leaks each rank
/// into the other channel, `noise` adds wind.
pub const OSC_ORGAN: u8 = 6;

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
pub const K_SNARE: u8 = 3;
pub const K_CLAP: u8 = 4;
pub const K_HAT: u8 = 5;
pub const K_CRASH: u8 = 6;
pub const K_TOM: u8 = 7;
pub const K_METAL: u8 = 8;
pub const K_GLITCH: u8 = 9;
pub const K_SHAKER: u8 = 10;
pub const K_RISER: u8 = 11;
pub const K_IMPACT: u8 = 12;
pub const K_CRACKLE: u8 = 13;
pub const K_WIND: u8 = 14;
pub const K_RIM: u8 = 15;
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
    pub gain: f32,
    pub rev: f32,
    pub dly: f32,
    pub bus: u8,
    pub sc: f32,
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
    gain: 0.1,
    rev: 0.2,
    dly: 0.0,
    bus: B_MAIN,
    sc: 0.0,
};

pub const P_PAD: u8 = 0;
pub const P_PAD_DREAM: u8 = 1;
pub const P_PAD_DARK: u8 = 2;
pub const P_CHOIR: u8 = 3;
pub const P_WARM: u8 = 4;
pub const P_EPIANO: u8 = 5;
pub const P_BASS: u8 = 6;
pub const P_BASS_DIST: u8 = 7;
pub const P_BASS_SUB: u8 = 8;
pub const P_ARP: u8 = 9;
pub const P_ARP_GLASS: u8 = 10;
pub const P_ARP_GLITCH: u8 = 11;
pub const P_PLUCK: u8 = 12;
pub const P_STAB: u8 = 13;
pub const P_BRASS: u8 = 14;
pub const P_LEAD: u8 = 15;
pub const P_LEAD_SQ: u8 = 16;
pub const P_LEAD_SOFT: u8 = 17;
pub const P_BELL: u8 = 18;
pub const P_FLUTE: u8 = 19;
pub const P_BASS_ROUND: u8 = 20;
pub const P_LEAD_DIST: u8 = 21;
// sectors 5..9
pub const P_ICE_PAD: u8 = 22;
pub const P_GLASS_PAD: u8 = 23;
pub const P_GLASS_BELL: u8 = 24;
pub const P_ICE_PLUCK: u8 = 25;
pub const P_BASS_PULSE: u8 = 26;
pub const P_LEAD_ICE: u8 = 27;
pub const P_GRIND: u8 = 28;
pub const P_BASS_FORGE: u8 = 29;
pub const P_LEAD_FORGE: u8 = 30;
pub const P_ANVIL: u8 = 31;
pub const P_ORGAN_GHOST: u8 = 32;
pub const P_CHOIR_GHOST: u8 = 33;
pub const P_LEAD_GHOST: u8 = 34;
pub const P_MUSICBOX: u8 = 35;
pub const P_BASS_GHOST: u8 = 36;
pub const P_ARP_ZAP: u8 = 37;
pub const P_PAD_STORM: u8 = 38;
pub const P_LEAD_STORM: u8 = 39;
pub const P_BASS_ROLL: u8 = 40;
pub const P_HORN: u8 = 41;
pub const P_CHOIR_BIG: u8 = 42;
pub const P_ORGAN_PIPE: u8 = 43;
pub const P_SPICCATO: u8 = 44;
pub const P_BELL_TOLL: u8 = 45;

pub static PATCHES: [Patch; 46] = [
    // P_PAD: the synthwave supersaw pad
    Patch { osc: OSC_SS, n: 7, det: 0.011, wid: 0.9, a: 0.45, d: 1.5, s: 0.8, r: 1.4, cut: 1500.0, key: 0.3, fenv: 1.0, fa: 0.6, fd: 2.5, q: 0.75, gain: 0.058, rev: 0.32, bus: B_CHORUS, sc: 0.7, ..BASE },
    // P_PAD_DREAM: slower, wider, darker
    Patch { osc: OSC_SS, n: 7, det: 0.014, wid: 1.0, a: 1.2, d: 2.0, s: 0.85, r: 2.6, cut: 1150.0, key: 0.3, fenv: 0.8, fa: 1.5, fd: 3.0, q: 0.7, gain: 0.05, rev: 0.5, bus: B_CHORUS, sc: 0.25, ..BASE },
    // P_PAD_DARK: industrial, low and resonant
    Patch { osc: OSC_SS, n: 5, det: 0.009, wid: 0.8, a: 0.35, d: 1.2, s: 0.8, r: 1.2, cut: 800.0, key: 0.3, fenv: 0.6, fa: 0.4, fd: 1.5, q: 1.2, drive: 1.3, gain: 0.055, rev: 0.36, bus: B_CHORUS, sc: 0.6, ..BASE },
    // P_CHOIR: thin saws into the vowel-formant bus
    Patch { osc: OSC_SS, n: 4, det: 0.005, wid: 0.9, vib: 0.12, vrate: 5.0, vdel: 0.2, a: 0.7, d: 1.0, s: 0.9, r: 1.8, cut: 3600.0, key: 0.2, q: 0.6, gain: 0.05, rev: 0.45, bus: B_CHOIR, sc: 0.4, ..BASE },
    // P_WARM: two saws, low-passed: drones and calm pads
    Patch { osc: OSC_SS, n: 2, det: 0.004, wid: 0.7, a: 1.5, d: 2.0, s: 0.9, r: 3.5, cut: 700.0, key: 0.4, q: 0.8, gain: 0.06, rev: 0.45, bus: B_CHORUS, ..BASE },
    // P_EPIANO
    Patch { osc: OSC_EP, fm_r: 1.0, fm_i: 1.6, fm_d: 0.35, a: 0.002, d: 2.2, s: 0.0, r: 0.35, cut: 3600.0, key: 0.3, gain: 0.1, rev: 0.22, bus: B_CHORUS, sc: 0.2, ..BASE },
    // P_BASS: warm analog bass, ladder with envelope, sidechained
    Patch { osc: OSC_SAWSQ, sub: 0.5, det: 0.004, a: 0.002, d: 0.25, s: 0.7, r: 0.07, flt: F_LAD, cut: 420.0, key: 0.25, fenv: 2.4, fa: 0.001, fd: 0.17, q: 1.0, drive: 1.8, gain: 0.5, rev: 0.02, sc: 0.8, ..BASE },
    // P_BASS_DIST: industrial, driven hard
    Patch { osc: OSC_SAWSQ, sub: 0.4, det: 0.006, a: 0.002, d: 0.22, s: 0.65, r: 0.06, flt: F_LAD, cut: 480.0, key: 0.25, fenv: 2.8, fd: 0.2, q: 1.9, drive: 4.5, gain: 0.34, rev: 0.03, sc: 0.75, ..BASE },
    // P_BASS_SUB: round sub with a little triangle so it survives phone speakers
    Patch { osc: OSC_SINE, pw: 0.45, a: 0.006, d: 0.5, s: 0.8, r: 0.18, cut: 900.0, key: 0.0, drive: 1.6, gain: 0.22, rev: 0.0, sc: 0.4, ..BASE },
    // P_ARP: pulse pluck
    Patch { osc: OSC_PULSE, pw: 0.32, pwm: 0.08, a: 0.0025, d: 0.2, s: 0.0, r: 0.12, cut: 1100.0, key: 0.4, fenv: 2.6, fd: 0.15, q: 1.2, gain: 0.14, rev: 0.18, dly: 0.32, sc: 0.6, ..BASE },
    // P_ARP_GLASS: FM glass
    Patch { osc: OSC_FM, fm_r: 2.0, fm_i: 1.4, fm_d: 0.25, wid: 0.6, a: 0.002, d: 0.55, s: 0.0, r: 0.4, flt: F_NONE, gain: 0.085, rev: 0.38, dly: 0.42, sc: 0.3, ..BASE },
    // P_ARP_GLITCH
    Patch { osc: OSC_PULSE, pw: 0.5, a: 0.001, d: 0.11, s: 0.0, r: 0.06, cut: 1500.0, key: 0.4, fenv: 3.0, fd: 0.06, q: 2.0, gain: 0.13, rev: 0.12, dly: 0.25, sc: 0.6, ..BASE },
    // P_PLUCK: two saws, snappy filter
    Patch { osc: OSC_SS, n: 2, det: 0.007, wid: 0.6, a: 0.001, d: 0.3, s: 0.0, r: 0.2, cut: 800.0, key: 0.4, fenv: 3.0, fd: 0.11, q: 0.9, gain: 0.13, rev: 0.28, dly: 0.3, sc: 0.5, ..BASE },
    // P_STAB: supersaw chord stab
    Patch { osc: OSC_SS, n: 5, det: 0.012, wid: 0.8, a: 0.004, d: 0.3, s: 0.35, r: 0.18, cut: 1000.0, key: 0.3, fenv: 2.2, fa: 0.015, fd: 0.25, q: 0.9, gain: 0.075, rev: 0.28, dly: 0.1, sc: 0.6, ..BASE },
    // P_BRASS: slow-opening supersaw brass
    Patch { osc: OSC_SS, n: 5, det: 0.007, wid: 0.7, a: 0.03, d: 0.4, s: 0.6, r: 0.25, cut: 650.0, key: 0.3, fenv: 2.5, fa: 0.05, fd: 0.35, q: 0.8, drive: 1.2, gain: 0.085, rev: 0.32, sc: 0.5, ..BASE },
    // P_LEAD: three-saw lead with glide and delayed vibrato
    Patch { osc: OSC_SS, n: 3, det: 0.006, wid: 0.3, a: 0.006, d: 0.4, s: 0.8, r: 0.3, flt: F_LAD, cut: 1800.0, key: 0.4, fenv: 1.2, fd: 0.35, q: 0.6, vib: 0.15, vrate: 5.6, vdel: 0.3, glide: 0.045, gain: 0.24, rev: 0.25, dly: 0.3, sc: 0.3, ..BASE },
    // P_LEAD_SQ: square lead
    Patch { osc: OSC_PULSE, pw: 0.25, pwm: 0.12, a: 0.004, d: 0.3, s: 0.75, r: 0.25, cut: 2400.0, key: 0.4, fenv: 1.0, fd: 0.3, q: 0.9, vib: 0.18, vrate: 5.8, vdel: 0.25, glide: 0.04, gain: 0.16, rev: 0.25, dly: 0.35, sc: 0.3, ..BASE },
    // P_LEAD_SOFT: sine/triangle with breath, for dreamy hooks
    Patch { osc: OSC_SINE, pw: 0.5, noise: 0.03, a: 0.04, d: 0.5, s: 0.8, r: 0.5, cut: 2200.0, key: 0.3, vib: 0.2, vrate: 5.0, vdel: 0.35, glide: 0.06, gain: 0.12, rev: 0.42, dly: 0.38, ..BASE },
    // P_BELL: FM bell
    Patch { osc: OSC_FM, fm_r: 3.5, fm_i: 2.2, fm_d: 0.5, wid: 0.6, a: 0.001, d: 3.0, s: 0.0, r: 2.0, flt: F_NONE, gain: 0.055, rev: 0.48, dly: 0.25, ..BASE },
    // P_FLUTE: lo-fi synth flute
    Patch { osc: OSC_SINE, pw: 0.15, noise: 0.06, a: 0.06, d: 0.4, s: 0.85, r: 0.3, cut: 2500.0, key: 0.3, vib: 0.22, vrate: 4.8, vdel: 0.25, glide: 0.05, gain: 0.2, rev: 0.32, dly: 0.25, ..BASE },
    // P_BASS_ROUND: plucked round bass (lo-fi)
    Patch { osc: OSC_SINE, pw: 0.55, a: 0.004, d: 0.6, s: 0.35, r: 0.12, cut: 900.0, key: 0.2, fenv: 1.0, fd: 0.15, drive: 2.0, gain: 0.4, rev: 0.02, sc: 0.25, ..BASE },
    // P_LEAD_DIST: driven square lead (industrial)
    Patch { osc: OSC_PULSE, pw: 0.4, pwm: 0.05, a: 0.003, d: 0.3, s: 0.7, r: 0.2, cut: 1900.0, key: 0.4, fenv: 1.2, fd: 0.2, q: 1.4, drive: 2.5, vib: 0.12, vrate: 6.0, vdel: 0.3, glide: 0.03, gain: 0.15, rev: 0.22, dly: 0.28, sc: 0.3, ..BASE },
    // ---- Les Glaces
    // P_ICE_PAD: thin, slow, little detune: cold air
    Patch { osc: OSC_SS, n: 4, det: 0.005, wid: 1.0, a: 1.3, d: 2.0, s: 0.85, r: 2.0, cut: 1700.0, key: 0.3, fenv: 0.6, fa: 1.6, fd: 3.0, q: 0.9, gain: 0.046, rev: 0.55, bus: B_CHORUS, sc: 0.35, ..BASE },
    // P_GLASS_PAD: hollow FM (odd partials) that slowly turns purer: frost on the pad
    Patch { osc: OSC_FM, fm_r: 2.0, fm_i: 0.9, fm_d: 6.0, wid: 1.0, a: 1.8, d: 3.0, s: 0.8, r: 2.2, flt: F_NONE, gain: 0.03, rev: 0.6, dly: 0.12, bus: B_CHORUS, sc: 0.3, ..BASE },
    // P_GLASS_BELL: high FM partials that vanish at once: a crystal struck
    Patch { osc: OSC_FM, fm_r: 7.0, fm_i: 1.6, fm_d: 0.1, wid: 0.9, a: 0.001, d: 2.2, s: 0.0, r: 1.6, flt: F_NONE, gain: 0.062, rev: 0.5, dly: 0.3, ..BASE },
    // P_ICE_PLUCK: thin pulse, open filter, short: icy plucks
    Patch { osc: OSC_PULSE, pw: 0.18, pwm: 0.04, a: 0.001, d: 0.16, s: 0.0, r: 0.1, cut: 2300.0, key: 0.3, fenv: 2.0, fd: 0.05, q: 1.3, gain: 0.12, rev: 0.34, dly: 0.45, sc: 0.5, ..BASE },
    // P_BASS_PULSE: sub with a little triangle, strongly sidechained: the pulse under the ice
    Patch { osc: OSC_SINE, pw: 0.35, a: 0.003, d: 0.22, s: 0.55, r: 0.06, cut: 700.0, key: 0.0, drive: 2.2, gain: 0.27, rev: 0.0, sc: 0.85, ..BASE },
    // P_LEAD_ICE: FM lead, bright attack then glassy and pure, twin carriers
    Patch { osc: OSC_FM, fm_r: 1.0, fm_i: 1.4, fm_d: 1.5, wid: 0.5, a: 0.01, d: 0.6, s: 0.75, r: 0.35, cut: 4200.0, key: 0.2, vib: 0.15, vrate: 5.2, vdel: 0.3, glide: 0.04, gain: 0.13, rev: 0.36, dly: 0.36, sc: 0.3, ..BASE },
    // ---- La Forge
    // P_GRIND: power-chord chug: two saws and a sub, ladder, driven hard
    Patch { osc: OSC_SAWSQ, sub: 0.25, det: 0.007, a: 0.002, d: 0.2, s: 0.55, r: 0.07, flt: F_LAD, cut: 1200.0, key: 0.3, fenv: 1.6, fd: 0.12, q: 1.0, drive: 5.5, gain: 0.15, rev: 0.1, sc: 0.4, ..BASE },
    // P_BASS_FORGE: distorted, resonant, heavier than P_BASS_DIST
    Patch { osc: OSC_SAWSQ, sub: 0.6, det: 0.005, a: 0.002, d: 0.2, s: 0.6, r: 0.06, flt: F_LAD, cut: 340.0, key: 0.25, fenv: 3.0, fd: 0.13, q: 2.0, drive: 5.0, gain: 0.3, rev: 0.02, sc: 0.6, ..BASE },
    // P_LEAD_FORGE: screaming two-saw lead through a driven ladder
    Patch { osc: OSC_SS, n: 2, det: 0.005, wid: 0.2, a: 0.005, d: 0.4, s: 0.8, r: 0.25, flt: F_LAD, cut: 1500.0, key: 0.4, fenv: 1.5, fd: 0.3, q: 1.3, drive: 3.5, vib: 0.22, vrate: 5.8, vdel: 0.25, glide: 0.035, gain: 0.13, rev: 0.25, dly: 0.25, sc: 0.3, ..BASE },
    // P_ANVIL: inharmonic FM (sqrt 2), the strike decays fast and leaves the ring: a tuned anvil
    Patch { osc: OSC_FM, fm_r: 1.414, fm_i: 3.0, fm_d: 0.06, wid: 0.5, a: 0.001, d: 1.8, s: 0.0, r: 1.2, flt: F_NONE, gain: 0.085, rev: 0.4, dly: 0.15, ..BASE },
    // ---- Le Cimetière
    // P_ORGAN_GHOST: thin registration (8' 4' 2'), ranks 14 cents apart, tremulant: a dead organ
    Patch { osc: OSC_ORGAN, det: 0.008, sub: 0.0, pw: 0.5, pwm: 0.0, fm_i: 0.25, wid: 0.6, a: 0.25, d: 1.0, s: 0.9, r: 0.9, cut: 2400.0, key: 0.2, q: 0.7, vib: 0.08, vrate: 6.2, vdel: 0.0, gain: 0.042, rev: 0.5, bus: B_CHORUS, sc: 0.25, ..BASE },
    // P_CHOIR_GHOST: detuned saws into the vowel bus, slow and wavering
    Patch { osc: OSC_SS, n: 4, det: 0.01, wid: 1.0, vib: 0.22, vrate: 4.4, vdel: 0.3, a: 1.6, d: 1.5, s: 0.9, r: 1.1, cut: 3000.0, key: 0.2, q: 0.6, gain: 0.042, rev: 0.65, bus: B_CHOIR, sc: 0.2, ..BASE },
    // P_LEAD_GHOST: theremin: near sine, wide vibrato, long portamento
    Patch { osc: OSC_SINE, pw: 0.12, a: 0.06, d: 0.5, s: 0.85, r: 0.45, cut: 3000.0, key: 0.0, vib: 0.32, vrate: 5.4, vdel: 0.12, glide: 0.14, gain: 0.1, rev: 0.45, dly: 0.35, sc: 0.2, ..BASE },
    // P_MUSICBOX: harmonic FM pluck: a music box (played slightly out of tune)
    Patch { osc: OSC_FM, fm_r: 3.0, fm_i: 2.0, fm_d: 0.05, wid: 0.4, a: 0.001, d: 0.65, s: 0.0, r: 0.4, flt: F_NONE, gain: 0.05, rev: 0.55, dly: 0.3, ..BASE },
    // P_BASS_GHOST: dark resonant growl
    Patch { osc: OSC_SAWSQ, sub: 0.7, det: 0.003, a: 0.004, d: 0.4, s: 0.7, r: 0.12, flt: F_LAD, cut: 240.0, key: 0.2, fenv: 2.0, fd: 0.25, q: 2.6, drive: 3.0, gain: 0.36, rev: 0.03, sc: 0.55, ..BASE },
    // ---- La Tempête
    // P_ARP_ZAP: resonant pulse with a very fast filter snap: crackling arps
    Patch { osc: OSC_PULSE, pw: 0.5, pwm: 0.15, a: 0.001, d: 0.09, s: 0.0, r: 0.05, cut: 1300.0, key: 0.4, fenv: 3.6, fd: 0.035, q: 3.0, gain: 0.16, rev: 0.12, dly: 0.3, sc: 0.65, ..BASE },
    // P_PAD_STORM: wide supersaw, quick swell, pumped hard by the kick
    Patch { osc: OSC_SS, n: 7, det: 0.018, wid: 1.0, a: 0.08, d: 0.8, s: 0.75, r: 0.9, cut: 1300.0, key: 0.3, fenv: 1.6, fa: 0.02, fd: 0.5, q: 1.0, gain: 0.07, rev: 0.3, bus: B_CHORUS, sc: 0.95, ..BASE },
    // P_LEAD_STORM: four detuned saws, ladder, fast vibrato
    Patch { osc: OSC_SS, n: 4, det: 0.011, wid: 0.5, a: 0.004, d: 0.3, s: 0.8, r: 0.25, flt: F_LAD, cut: 2200.0, key: 0.4, fenv: 1.8, fd: 0.2, q: 0.9, vib: 0.18, vrate: 6.5, vdel: 0.2, glide: 0.025, gain: 0.2, rev: 0.25, dly: 0.35, sc: 0.35, ..BASE },
    // P_BASS_ROLL: short punchy rolling bass
    Patch { osc: OSC_SAWSQ, sub: 0.45, det: 0.004, a: 0.001, d: 0.1, s: 0.5, r: 0.04, flt: F_LAD, cut: 380.0, key: 0.25, fenv: 3.0, fd: 0.06, q: 1.4, drive: 2.4, gain: 0.46, rev: 0.0, sc: 0.8, ..BASE },
    // ---- Le Néant
    // P_HORN: a horn section: three saws, slow-opening ladder, gentle vibrato
    Patch { osc: OSC_SS, n: 3, det: 0.004, wid: 0.5, a: 0.08, d: 0.6, s: 0.75, r: 0.4, flt: F_LAD, cut: 520.0, key: 0.35, fenv: 2.2, fa: 0.1, fd: 0.5, q: 0.6, drive: 1.5, vib: 0.1, vrate: 5.0, vdel: 0.4, glide: 0.03, gain: 0.2, rev: 0.4, dly: 0.12, sc: 0.3, ..BASE },
    // P_CHOIR_BIG: six voices into the vowel bus
    Patch { osc: OSC_SS, n: 6, det: 0.007, wid: 1.0, vib: 0.14, vrate: 5.2, vdel: 0.2, a: 0.5, d: 1.0, s: 0.9, r: 1.3, cut: 4000.0, key: 0.2, q: 0.6, gain: 0.05, rev: 0.5, bus: B_CHOIR, sc: 0.4, ..BASE },
    // P_ORGAN_PIPE: full registration (16' 8' 4' 2 2/3' 2'), wind noise: the Architect's organ
    Patch { osc: OSC_ORGAN, det: 0.0025, sub: 0.5, pw: 0.8, pwm: 0.45, fm_i: 0.6, noise: 0.01, wid: 0.7, a: 0.06, d: 1.0, s: 0.95, r: 0.9, cut: 5000.0, key: 0.1, q: 0.6, gain: 0.04, rev: 0.6, sc: 0.3, ..BASE },
    // P_SPICCATO: short bowed-string ostinato
    Patch { osc: OSC_SS, n: 3, det: 0.006, wid: 0.6, a: 0.003, d: 0.12, s: 0.0, r: 0.08, cut: 1400.0, key: 0.4, fenv: 1.5, fd: 0.08, q: 0.7, gain: 0.1, rev: 0.35, dly: 0.1, sc: 0.4, ..BASE },
    // P_BELL_TOLL: a low, long bell (funeral toll, tubular bells)
    Patch { osc: OSC_FM, fm_r: 3.5, fm_i: 2.6, fm_d: 0.9, wid: 0.5, a: 0.001, d: 3.6, s: 0.0, r: 2.4, flt: F_NONE, gain: 0.07, rev: 0.6, dly: 0.1, ..BASE },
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
    pub f: [Svf; 2],
    pub lad: Ladder,
    pub fc: SvfC,
    pub fc2: SvfC,
    pub lg: f32,
    pub rng: u32,
    pub rng2: u32,
    pub p: Patch,
    pub x: [f32; 20],
    pub kill: f32,
    pub kdec: f32,
    pub bright: f32,
    pub gain: f32,
    pub rev: f32,
    pub dly: f32,
    pub sc: f32,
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
        self.f = [Svf { s1: 0.0, s2: 0.0 }; 2];
        self.lad = Ladder { s: [0.0; 4] };
        self.x = [0.0; 20];
        self.rng = hash(seed) | 1;
        self.rng2 = hash(seed ^ 0x55aa_1234) | 1;
        self.bright = 1.0;
        self.sc = 0.0;
        self.rev = 0.0;
        self.dly = 0.0;
        self.bus = B_MAIN;
        self.mono = true;
        self.sfx = 255;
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
    v.sc = p.sc;
    v.bus = p.bus;
    v.env.set(p.a, p.d, p.s, p.r, sr);
    v.env.start();
    v.fenv.set(p.fa, p.fd, 0.0, p.fd, sr);
    v.fenv.start();
    v.mono = !(p.osc == OSC_SS || p.osc == OSC_FM || p.osc == OSC_EP || p.osc == OSC_ORGAN) || p.flt == F_LAD;
    v.set_pan(pan);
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
        v.x[2] = p.fm_i * 0.159 * 0.12; // floor
        v.x[3] = 0.25; // tine level
        v.x[4] = decay_coef(0.03, sr);
    }
    if p.drive > 0.0 {
        v.x[10] = 1.0 / tanh(p.drive);
    }
    v.x[15] = rng.f(); // vibrato / pwm phase
    if p.osc == OSC_ORGAN {
        // three phasors (rank, detuned rank, sub-octave) as (cos, sin) pairs at random phases
        let r = [v.ph[0], v.ph[1], v.ph[2]];
        for k in 0..3 {
            v.ph[2 * k] = cos2pi(r[k]);
            v.ph[2 * k + 1] = sin2pi(r[k]);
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

#[cfg(target_feature = "simd128")]
#[inline(always)]
fn supersaw(ph: &mut [f32; 8], dt: &[f32; 8], wl: &[f32; 8], wr: &[f32; 8], n: usize, ol: &mut [f32; 16], or: &mut [f32; 16], m: usize) {
    use core::arch::wasm32::*;
    if n <= 4 {
        // lanes 4..7 have zero weight: one vector is enough (the same samples, half the work)
        supersaw4(ph, dt, wl, wr, ol, or, m);
        return;
    }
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

#[cfg(target_feature = "simd128")]
#[inline(always)]
fn supersaw4(ph: &mut [f32; 8], dt: &[f32; 8], wl: &[f32; 8], wr: &[f32; 8], ol: &mut [f32; 16], or: &mut [f32; 16], m: usize) {
    use core::arch::wasm32::*;
    unsafe {
        let one = f32x4_splat(1.0);
        let two = f32x4_splat(2.0);
        let mut p0 = v128_load(ph.as_ptr() as *const v128);
        let d0 = v128_load(dt.as_ptr() as *const v128);
        let id0 = f32x4_div(one, d0);
        let o0 = f32x4_sub(one, d0);
        let wl0 = v128_load(wl.as_ptr() as *const v128);
        let wr0 = v128_load(wr.as_ptr() as *const v128);
        for j in 0..m {
            p0 = f32x4_add(p0, d0);
            p0 = f32x4_sub(p0, v128_and(f32x4_ge(p0, one), one));
            let naive = f32x4_sub(f32x4_add(p0, p0), one);
            let x1 = f32x4_mul(p0, id0);
            let b1 = f32x4_sub(f32x4_mul(x1, f32x4_sub(two, x1)), one);
            let x2 = f32x4_mul(f32x4_sub(p0, one), id0);
            let b2 = f32x4_add(f32x4_mul(x2, f32x4_add(x2, two)), one);
            let b = v128_bitselect(b1, v128_and(f32x4_gt(p0, o0), b2), f32x4_lt(p0, d0));
            let s0 = f32x4_sub(naive, b);
            let l = f32x4_mul(s0, wl0);
            let r = f32x4_mul(s0, wr0);
            let a = i32x4_shuffle::<0, 2, 4, 6>(l, r);
            let b = i32x4_shuffle::<1, 3, 5, 7>(l, r);
            let c = f32x4_add(a, b);
            let d = f32x4_add(c, i32x4_shuffle::<1, 0, 3, 2>(c, c));
            ol[j] = f32x4_extract_lane::<0>(d);
            or[j] = f32x4_extract_lane::<2>(d);
        }
        v128_store(ph.as_mut_ptr() as *mut v128, p0);
    }
}

#[cfg(not(target_feature = "simd128"))]
#[inline(always)]
fn supersaw(ph: &mut [f32; 8], dt: &[f32; 8], wl: &[f32; 8], wr: &[f32; 8], n: usize, ol: &mut [f32; 16], or: &mut [f32; 16], m: usize) {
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
        let fc = min(p.cut * kt * exp2(p.fenv * v.fenv.lvl) * v.bright * c.cut, 0.45 * c.sr);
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
                let dc = 2.0 * pw - 1.0; // a pulse is not zero-mean: remove its DC (else every note thumps)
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
                        pm -= 1.0;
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
                    // the tine envelope would stay stuck at the smallest subnormal float
                    if te < 1e-30 {
                        te = 0.0;
                    }
                    let s = sin2pi(pc + mo);
                    ra[j] = s * (1.0 - trem);
                    rb[j] = s * (1.0 + trem);
                }
                v.ph[0] = pc;
                v.ph[1] = pt;
                v.x[0] = ie;
                v.x[3] = te;
            }
            OSC_ORGAN => {
                // Each rank is a phasor (cos, sin) turned by a fixed rotation every sample (the
                // rotation is recomputed at control rate, so vibrato and pitch still apply);
                // harmonics 2..4 come from the Chebyshev recurrence on that pair.
                let d1 = min(f * isr, 0.2);
                let d2 = d1 * (1.0 + p.det);
                let (w16, w4, w3, w2, cross, nz) = (p.sub, p.pw, p.pwm, p.fm_i, p.wid, p.noise);
                let (ra_c, ra_s) = (cos2pi(d1), sin2pi(d1));
                let (rb_c, rb_s) = (cos2pi(d2), sin2pi(d2));
                let (mut ac, mut as_, mut bc, mut bs) = (v.ph[0], v.ph[1], v.ph[2], v.ph[3]);
                // back onto the unit circle (one Newton step, once per block)
                let ga = (3.0 - (ac * ac + as_ * as_)) * 0.5;
                let gb = (3.0 - (bc * bc + bs * bs)) * 0.5;
                ac *= ga;
                as_ *= ga;
                bc *= gb;
                bs *= gb;
                let (mut cc, mut cs) = (v.ph[4], v.ph[5]);
                let (rc_c, rc_s) = if w16 > 0.0 {
                    let gc = (3.0 - (cc * cc + cs * cs)) * 0.5;
                    cc *= gc;
                    cs *= gc;
                    (cos2pi(d1 * 0.5), sin2pi(d1 * 0.5))
                } else {
                    (1.0, 0.0)
                };
                for j in 0..m {
                    let t = ac * ra_c - as_ * ra_s;
                    as_ = as_ * ra_c + ac * ra_s;
                    ac = t;
                    let t = bc * rb_c - bs * rb_s;
                    bs = bs * rb_c + bc * rb_s;
                    bc = t;
                    let s2 = 2.0 * as_ * ac;
                    let s3 = 2.0 * ac * s2 - as_;
                    let s4 = 2.0 * ac * s3 - s2;
                    let t2 = 2.0 * bs * bc;
                    let t3 = 2.0 * bc * t2 - bs;
                    let t4 = 2.0 * bc * t3 - t2;
                    let sub = if w16 > 0.0 {
                        let t = cc * rc_c - cs * rc_s;
                        cs = cs * rc_c + cc * rc_s;
                        cc = t;
                        cs * w16
                    } else {
                        0.0
                    };
                    let x = as_ + w4 * s2 + w3 * s3 + w2 * s4 + sub;
                    let y = bs + w4 * t2 + w3 * t3 + w2 * t4 + sub;
                    let n = if nz > 0.0 { noise(&mut v.rng) * nz } else { 0.0 };
                    ra[j] = (x + cross * y) * 0.5 + n;
                    rb[j] = (y + cross * x) * 0.5 + n;
                }
                v.ph[0] = ac;
                v.ph[1] = as_;
                v.ph[2] = bc;
                v.ph[3] = bs;
                v.ph[4] = cc;
                v.ph[5] = cs;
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
            let stereo_src = p.osc == OSC_SS || p.osc == OSC_FM || p.osc == OSC_EP || p.osc == OSC_ORGAN;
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
        v.t += m as u32;
        i += m;
    }
    if v.env.stage == ENV_IDLE {
        v.on = false;
    }
}

// ---------------------------------------------------------------- drums and textures

/// `p` meaning depends on the kind (see each arm).
pub fn start_drum(v: &mut Voice, kind: u8, vel: f32, pan: f32, p: &[f32; 6], sr: f32) {
    v.gain = vel;
    v.mono = !matches!(kind, K_CLAP | K_CRASH | K_RISER | K_IMPACT | K_WIND | K_CRACKLE);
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
        K_SNARE => {
            // p: tone Hz, tone decay, noise decay, noise mix, hp Hz, drive
            x[0] = p[0];
            x[1] = p[0] * 1.78;
            x[2] = decay_coef(p[1], sr);
            x[3] = decay_coef(p[2], sr);
            x[4] = p[3];
            x[5] = p[5];
            x[6] = if p[5] > 0.0 { 1.0 / tanh(p[5]) } else { 1.0 };
            x[7] = 1.0;
            x[8] = 1.0;
            x[9] = 1.0;
            x[10] = exp(-isr / 0.012);
            v.fc = SvfC::new(p[4] * isr, 0.7);
            v.fc2 = SvfC::new(9500.0 * isr, 0.6);
        }
        K_CLAP => {
            // p: band Hz, tail decay, stereo spread
            x[0] = (0.0095 * sr) as u32 as f32;
            x[1] = x[0] * 3.0;
            x[2] = exp(-isr / 0.0028);
            x[3] = decay_coef(p[1], sr);
            x[4] = 1.0;
            x[5] = 0.8;
            x[6] = 0.0;
            x[7] = p[2];
            v.fc = SvfC::new(p[0] * isr, 1.6);
        }
        K_HAT => {
            // p: decay, tone multiplier, brightness Hz
            const F: [f32; 6] = [205.3, 304.4, 369.6, 522.7, 540.0, 800.0];
            for k in 0..6 {
                v.inc[k] = F[k] * p[1] * isr;
                v.ph[k] = (k as f32) * 0.17;
            }
            x[0] = decay_coef(p[0], sr);
            x[1] = 1.0;
            v.fc = SvfC::new(p[2] * isr, 1.1);
            v.fc2 = SvfC::new(p[2] * 0.72 * isr, 0.7);
        }
        K_CRASH => {
            // p: decay, tone multiplier
            const F: [f32; 6] = [245.0, 357.0, 453.0, 612.0, 687.0, 931.0];
            for k in 0..6 {
                v.inc[k] = F[k] * p[1] * isr;
                v.ph[k] = (k as f32) * 0.23;
            }
            x[0] = decay_coef(p[0], sr);
            x[1] = 1.0;
            x[2] = 0.0; // attack ramp
            x[3] = 1.0 / (0.003 * sr);
            v.fc = SvfC::new(4800.0 * isr, 0.8);
            v.fc2 = SvfC::new(11000.0 * isr, 0.7);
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
        K_GLITCH => {
            // p: freq, hold (s), decay
            x[0] = p[0];
            x[1] = max(p[1] * sr, 8.0);
            x[2] = 0.0;
            x[3] = decay_coef(p[2], sr);
            x[4] = 1.0;
            x[5] = p[0];
        }
        K_SHAKER => {
            // p: decay, band Hz
            x[0] = 1.0 / (0.004 * sr);
            x[1] = decay_coef(p[0], sr);
            x[2] = 0.0;
            x[3] = 0.0;
            v.fc = SvfC::new(p[1] * isr, 1.3);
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
            // p: f0, f1, decay, noise level
            x[0] = p[1];
            x[1] = p[0] - p[1];
            x[2] = exp(-isr / 0.09);
            x[3] = decay_coef(p[2], sr);
            x[4] = 1.0;
            x[5] = 1.0;
            x[6] = 1.0;
            x[7] = decay_coef(p[2] * 0.5, sr);
            x[8] = p[3];
        }
        K_CRACKLE => {
            // p: clicks per second, hiss level
            x[0] = p[0] * isr;
            x[1] = p[1];
            x[2] = 0.0;
            v.fc = SvfC::new(3200.0 * isr, 0.7);
            v.fc2 = SvfC::new(2500.0 * isr, 0.7);
            v.env.set(1.0, 1.0, 1.0, 1.5, sr);
            v.env.start();
        }
        K_WIND => {
            // p: centre Hz, attack, release
            x[0] = p[0];
            x[1] = 0.0;
            x[2] = 0.33;
            v.env.set(p[1], 1.0, 1.0, p[2], sr);
            v.env.start();
        }
        K_RIM => {
            x[0] = decay_coef(0.025, sr);
            x[1] = 1.0;
            x[2] = decay_coef(0.008, sr);
            x[3] = 1.0;
            v.fc = SvfC::new(3200.0 * isr, 2.0);
        }
        _ => {}
    }
}

pub fn render_drum(v: &mut Voice, c: &Rc, tl: &mut [f32; BLK], tr: &mut [f32; BLK], n: usize) {
    let isr = c.isr;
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
                // the click envelope would otherwise sink into subnormal floats (very slow on x86)
                if ce < 1e-20 {
                    ce = 0.0;
                }
                tl[i] = tanh((sin2pi(ph) * ae + cl) * drive) * nd * min(ae * 4.0, 1.0);
                ae *= aco;
            }
            v.ph[0] = ph;
            x[7] = pe;
            x[8] = ae;
            x[9] = ce;
            alive = ae > 0.0003;
        }
        K_SNARE => {
            let (f1, f2, tco, nco, mix, drive, nd) = (x[0], x[1], x[2], x[3], x[4], x[5], x[6]);
            let (mut te, mut ne, mut pe, pco) = (x[7], x[8], x[9], x[10]);
            let (mut a, mut b) = (v.ph[0], v.ph[1]);
            let (fc, fc2) = (v.fc, v.fc2);
            for i in 0..n {
                pe *= pco;
                a += f1 * (1.0 + 0.5 * pe) * isr * c.pitch;
                b += f2 * (1.0 + 0.5 * pe) * isr * c.pitch;
                if a >= 1.0 {
                    a -= 1.0;
                }
                if b >= 1.0 {
                    b -= 1.0;
                }
                let tone = (sin2pi(a) * 0.65 + sin2pi(b) * 0.35) * te;
                let h = v.f[0].hp(noise(&mut v.rng), &fc);
                let nz = v.f[1].lp(h, &fc2) * ne;
                let mut y = tone * (1.0 - mix) + nz * mix * 1.7;
                if drive > 0.0 {
                    y = tanh(y * drive) * nd;
                }
                tl[i] = y;
                te *= tco;
                ne *= nco;
            }
            v.ph[0] = a;
            v.ph[1] = b;
            x[7] = te;
            x[8] = ne;
            x[9] = pe;
            alive = ne > 0.0003 || te > 0.0003;
        }
        K_CLAP => {
            let (slen, tstart, sco, tco, spread) = (x[0], x[1], x[2], x[3], x[7]);
            let (mut se, mut te, mut cnt) = (x[4], x[5], x[6]);
            let fc = v.fc;
            for i in 0..n {
                let t = (v.t as usize + i) as f32;
                let e = if t < tstart {
                    cnt += 1.0;
                    if cnt >= slen {
                        cnt = 0.0;
                        se = 1.0;
                    }
                    let e = se;
                    se *= sco;
                    e
                } else {
                    let e = te;
                    te *= tco;
                    e
                };
                let a = noise(&mut v.rng);
                let b = noise(&mut v.rng2);
                let l = v.f[0].bp(a, &fc) * e * 2.6;
                let r = v.f[1].bp(lerp(a, b, spread), &fc) * e * 2.6;
                tl[i] = l;
                tr[i] = r;
            }
            x[4] = se;
            x[5] = te;
            x[6] = cnt;
            alive = (v.t as f32) < tstart || te > 0.0003;
        }
        K_HAT => {
            let aco = x[0];
            let mut ae = x[1];
            let (fc, fc2) = (v.fc, v.fc2);
            for i in 0..n {
                let mut sq = 0.0;
                for k in 0..6 {
                    let mut p = v.ph[k] + v.inc[k];
                    if p >= 1.0 {
                        p -= 1.0;
                    }
                    v.ph[k] = p;
                    sq += if p < 0.5 { 1.0 } else { -1.0 };
                }
                let s = v.f[0].bp(sq * 0.16 + noise(&mut v.rng) * 0.55, &fc);
                tl[i] = v.f[1].hp(s, &fc2) * ae * 1.8;
                ae *= aco;
            }
            x[1] = ae;
            alive = ae > 0.0003;
        }
        K_CRASH => {
            let aco = x[0];
            let (mut ae, mut at, ainc) = (x[1], x[2], x[3]);
            let fc = v.fc;
            for i in 0..n {
                let mut sq = 0.0;
                for k in 0..6 {
                    let mut p = v.ph[k] + v.inc[k];
                    if p >= 1.0 {
                        p -= 1.0;
                    }
                    v.ph[k] = p;
                    sq += if p < 0.5 { 1.0 } else { -1.0 };
                }
                at = min(at + ainc, 1.0);
                let e = ae * at;
                let m = sq * 0.07;
                let l = v.f[0].hp(noise(&mut v.rng) + m, &fc);
                let r = v.f[1].hp(noise(&mut v.rng2) + m, &fc);
                tl[i] = l * e * 0.8;
                tr[i] = r * e * 0.8;
                ae *= aco;
            }
            x[1] = ae;
            x[2] = at;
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
                if ne < 1e-20 {
                    ne = 0.0;
                }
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
                    pm -= 1.0;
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
        K_GLITCH => {
            let (f0, hold, aco) = (x[0], x[1], x[3]);
            let (mut cnt, mut ae, mut f) = (x[2], x[4], x[5]);
            let mut ph = v.ph[0];
            for i in 0..n {
                cnt -= 1.0;
                if cnt <= 0.0 {
                    cnt = hold;
                    f = f0 * exp2(noise(&mut v.rng) * 1.5);
                }
                ph += f * isr;
                if ph >= 1.0 {
                    ph -= 1.0;
                }
                let s = if ph < 0.5 { 1.0 } else { -1.0 };
                tl[i] = floor(s * ae * 3.0 + 0.5) * (1.0 / 3.0) * 0.6;
                ae *= aco;
            }
            v.ph[0] = ph;
            x[2] = cnt;
            x[4] = ae;
            x[5] = f;
            alive = ae > 0.002;
        }
        K_SHAKER => {
            let (ainc, aco) = (x[0], x[1]);
            let (mut ae, mut st) = (x[2], x[3]);
            let fc = v.fc;
            for i in 0..n {
                if st == 0.0 {
                    ae += ainc;
                    if ae >= 1.0 {
                        ae = 1.0;
                        st = 1.0;
                    }
                } else {
                    ae *= aco;
                }
                tl[i] = v.f[0].bp(noise(&mut v.rng), &fc) * ae * 1.6;
            }
            x[2] = ae;
            x[3] = st;
            alive = st == 0.0 || ae > 0.0003;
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
                let fc = SvfC::new((150.0 + 2600.0 * ne * ne) * isr, 0.7);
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
        K_CRACKLE => {
            let (prob, hiss) = (x[0], x[1]);
            let mut ce = x[2];
            let (fc, fc2) = (v.fc, v.fc2);
            for i in 0..n {
                let e = v.env.tick();
                if (noise(&mut v.rng) * 0.5 + 0.5) < prob {
                    ce = noise(&mut v.rng2) * 0.9;
                }
                let click = ce;
                ce *= 0.8;
                if abs(ce) < 1e-30 {
                    ce = 0.0;
                }
                let hl = v.f[0].lp(noise(&mut v.rng), &fc) * hiss;
                let hr = v.f[1].lp(noise(&mut v.rng2), &fc2) * hiss;
                tl[i] = (hl + click * 0.35) * e;
                tr[i] = (hr + click * 0.25) * e;
            }
            x[2] = ce;
            alive = v.env.stage != ENV_IDLE;
        }
        K_WIND => {
            let ctr = x[0];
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
                let f = ctr * exp2(0.9 * sin2pi(x[1]) + 0.4 * sin2pi(x[2]));
                let fc = SvfC::new(f * isr, 2.2);
                for j in 0..m {
                    let e = v.env.tick();
                    tl[i + j] = v.f[0].bp(noise(&mut v.rng), &fc) * e;
                    tr[i + j] = v.f[1].bp(noise(&mut v.rng2), &fc) * e;
                }
                i += m;
            }
            alive = v.env.stage != ENV_IDLE;
        }
        K_RIM => {
            let (aco, nco) = (x[0], x[2]);
            let (mut ae, mut ne) = (x[1], x[3]);
            let fc = v.fc;
            let mut ph = v.ph[0];
            for i in 0..n {
                ph += 1750.0 * isr;
                if ph >= 1.0 {
                    ph -= 1.0;
                }
                tl[i] = sin2pi(ph) * ae * 0.6 + v.f[0].bp(noise(&mut v.rng), &fc) * ne * 1.4;
                ae *= aco;
                ne *= nco;
            }
            v.ph[0] = ph;
            x[1] = ae;
            x[3] = ne;
            alive = ae > 0.0003;
        }
        _ => alive = false,
    }
    v.t += n as u32;
    if !alive {
        v.on = false;
    }
}
