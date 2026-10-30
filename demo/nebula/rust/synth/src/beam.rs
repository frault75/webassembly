//! The beam ("Faisceau"): one continuous voice instead of a one-shot re-triggered four times a
//! second. The game sets it every frame (on, burning a target, pan) through `beam()`; a watchdog
//! turns it off when the calls stop, and scene changes, stop() and pauses turn it off too.
//!
//! The sound: a soft hum on the music's tonic (two detuned saws and a sub an octave down, low-passed, a slow
//! energy pulse), an airy sizzle above the harsh band (noise around 6.5 kHz), and, while it
//! burns something, a warmer filter, a slight warble and a soft low crackle. It fades in over
//! ~80 ms and out over ~250 ms, and follows the ship's pan.

use crate::dsp::*;
use crate::m::*;

/// Without a call for this long, the beam turns itself off.
const WATCHDOG_S: f32 = 0.5;

pub struct Beam {
    pub on: bool,
    pub hit: bool,
    pub pan_t: f32,
    pub alive: f32,
    lvl: f32,
    hitl: f32,
    pan: f32,
    f: f32,
    ph: [f32; 3],
    lfo: [f32; 3],
    hum: Svf,
    siz: [Svf; 2],
    crk: Svf,
    ce: f32,
    rng: u32,
    rng2: u32,
}

impl Beam {
    pub fn init(&mut self, seed: u32) {
        self.on = false;
        self.hit = false;
        self.lvl = 0.0;
        self.hitl = 0.0;
        self.rng = hash(seed ^ 0x6265_616d) | 1;
        self.rng2 = hash(seed ^ 0x7a61_7021) | 1;
    }

    pub fn set(&mut self, on: bool, hit: bool, pan: f32, sr: f32) {
        self.on = on;
        self.hit = on && hit;
        self.pan_t = if pan.is_finite() { clamp(pan, -1.0, 1.0) } else { 0.0 };
        self.alive = WATCHDOG_S * sr;
    }

    pub fn off(&mut self) {
        self.on = false;
        self.hit = false;
    }

    /// Adds the beam to the effects bus (and its reverb send). Renders nothing while silent.
    #[allow(clippy::too_many_arguments)]
    pub fn render(&mut self, sr: f32, tonic: i32, pitch: f32, ol: &mut [f32], or: &mut [f32], rl: &mut [f32], rr: &mut [f32], n: usize) {
        if self.on {
            self.alive -= n as f32;
            if self.alive <= 0.0 {
                self.off();
            }
        }
        if !self.on && self.lvl < 1e-4 {
            self.lvl = 0.0;
            self.hitl = 0.0;
            return;
        }
        let isr = 1.0 / sr;
        // the hum sits on the tonic, between E3 and D#4 (phone speakers still carry it)
        let note = 52 + (tonic - 4).rem_euclid(12);
        let ft = mtof(note as f32) * pitch;
        if self.f <= 0.0 {
            self.f = ft;
        }
        let kblk = 1.0 - exp(-(n as f32) / (0.12 * sr));
        self.f += (ft - self.f) * kblk;
        let target = if self.on { 1.0 } else { 0.0 };
        let k_lvl = if target > self.lvl { 1.0 - exp(-isr / 0.035) } else { 1.0 - exp(-isr / 0.09) };
        let htarget = if self.hit { 1.0 } else { 0.0 };
        let k_hit = if htarget > self.hitl { 1.0 - exp(-isr / 0.04) } else { 1.0 - exp(-isr / 0.08) };
        self.pan += (self.pan_t - self.pan) * (1.0 - exp(-(n as f32) / (0.04 * sr)));
        let (pl, pr) = pan_gains(self.pan * 0.8);
        // control rate: filters and modulation, from the block's start
        // energy pulse, slow drift of the filter, sizzle shimmer
        for (k, hz) in [5.3f32, 0.37, 11.0].iter().enumerate() {
            let x = self.lfo[k] + n as f32 * hz * isr;
            self.lfo[k] = x - floor(x);
        }
        let h = self.hitl;
        let cut = (1100.0 + 700.0 * h) * (1.0 + 0.15 * sin2pi(self.lfo[1]));
        let ch = SvfC::new(cut * isr, 0.9);
        let cs = SvfC::new(6500.0 * isr, 0.9);
        let cc = SvfC::new(1100.0 * isr, 1.2);
        let pulse = 0.92 + 0.08 * sin2pi(self.lfo[0]);
        let shimmer = 0.75 + 0.25 * sin2pi(self.lfo[2]);
        let warble = 1.0 + 0.006 * h * sin2pi(self.lfo[2] * 2.8);
        let d0 = min(self.f * warble * isr, 0.2);
        let d1 = d0 * 1.0045;
        let ds = d0 * 0.5;
        let siz_g = (0.45 + 0.35 * h) * shimmer;
        let crk_p = 38.0 * isr * h;
        let (mut a, mut b, mut c) = (self.ph[0], self.ph[1], self.ph[2]);
        for i in 0..n {
            self.lvl += (target - self.lvl) * k_lvl;
            self.hitl += (htarget - self.hitl) * k_hit;
            a += d0;
            if a >= 1.0 {
                a -= 1.0;
            }
            b += d1;
            if b >= 1.0 {
                b -= 1.0;
            }
            c += ds;
            if c >= 1.0 {
                c -= 1.0;
            }
            let saw1 = a + a - 1.0 - blep(a, d0);
            let saw2 = b + b - 1.0 - blep(b, d1);
            let hum = self.hum.lp((saw1 + saw2) * 0.5 + sin2pi(c) * 0.35, &ch) * pulse;
            let nl = noise(&mut self.rng);
            let nr = noise(&mut self.rng2);
            let sl = self.siz[0].bp(nl, &cs) * siz_g;
            let sr_ = self.siz[1].bp(nr, &cs) * siz_g;
            // the burn: sparse soft pops, low enough to stay out of the harsh band
            if (nl * 0.5 + 0.5) < crk_p {
                self.ce = nr;
            }
            let crk = self.crk.bp(self.ce, &cc) * 0.9 * h;
            self.ce *= 0.94;
            if abs(self.ce) < 1e-20 {
                self.ce = 0.0;
            }
            let g = self.lvl * 0.05;
            let m = (hum + crk) * g;
            let l = m * pl + sl * g * 0.7;
            let r = m * pr + sr_ * g * 0.7;
            ol[i] += l;
            or[i] += r;
            rl[i] += l * 0.18;
            rr[i] += r * 0.18;
        }
        self.ph = [a, b, c];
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
