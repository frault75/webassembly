//! The continuous beds under a level, low and wide, each with its own slowly smoothed gain so
//! that a theme change crossfades: the air of the place (a dark, breathing room tone), running
//! water (gurgles, bubbles), wind in the galleries (a moving resonance), a hum in the pipes, and
//! the slow organic throb of the abyss. The composer sets the targets; this renders them.

use crate::dsp::*;
use crate::m::*;
use crate::voice::BLK;

pub const B_AIR: usize = 0;
pub const B_WATER: usize = 1;
pub const B_WIND: usize = 2;
pub const B_HUM: usize = 3;
pub const B_PULSE: usize = 4;
pub const NB: usize = 5;

pub struct Amb {
    pub sr: f32,
    pub t: [f32; NB],
    pub g: [f32; NB],
    /// Overall level (the composer's fade and the silence windows).
    pub lvl_t: f32,
    pub lvl: f32,
    /// Air colour: low-pass of the room tone (Hz).
    pub air_hz: f32,
    lfo: [f32; 6],
    brown: [f32; 2],
    air: [Svf; 2],
    wat: [Svf; 4],
    wind: [Svf; 4],
    hum_ph: [f32; 3],
    hum_lp: Svf,
    pul_ph: f32,
    pul_lp: [Svf; 2],
    bub: Bubbles,
    gurgle: f32,
    gurgle_t: f32,
    rng: u32,
    rng2: u32,
}

impl Amb {
    pub fn init(&mut self, sr: f32, seed: u32) {
        self.sr = sr;
        self.rng = hash(seed ^ 0x1357_9bdf) | 1;
        self.rng2 = hash(seed ^ 0x2468_ace0) | 1;
        self.bub = Bubbles::ZERO;
        self.air_hz = 500.0;
        for (k, p) in self.lfo.iter_mut().enumerate() {
            *p = (k as f32) * 0.17;
        }
    }

    pub fn active(&self) -> bool {
        self.lvl > 1e-4 && self.g.iter().any(|&g| g > 1e-4)
    }

    /// Adds into the music bus (ml, mr).
    pub fn process(&mut self, ml: &mut [f32; BLK], mr: &mut [f32; BLK], n: usize) {
        let sr = self.sr;
        let isr = 1.0 / sr;
        let kn = n as f32;
        let k = 1.0 - exp(-kn / (3.0 * sr));
        for b in 0..NB {
            self.g[b] += (self.t[b] - self.g[b]) * k;
            if self.g[b] < 1e-5 && self.t[b] == 0.0 {
                self.g[b] = 0.0;
            }
        }
        let kl = 1.0 - exp(-kn / (2.0 * sr));
        self.lvl += (self.lvl_t - self.lvl) * kl;
        if !self.active() {
            return;
        }
        let lv = self.lvl;
        for p in 0..6 {
            const R: [f32; 6] = [0.053, 0.081, 0.031, 0.13, 0.021, 0.41];
            self.lfo[p] += kn * R[p] * isr;
            if self.lfo[p] >= 1.0 {
                self.lfo[p] -= 1.0;
            }
        }
        let la = 0.7 + 0.3 * sin2pi(self.lfo[0]);
        let lb = 0.7 + 0.3 * sin2pi(self.lfo[1]);
        // ---- air: dark, breathing room tone
        let ga = self.g[B_AIR] * lv * 0.02;
        if ga > 1e-6 {
            let fc = SvfC::new(min(self.air_hz * (0.8 + 0.25 * sin2pi(self.lfo[2])), 0.4 * sr) * isr, 0.6);
            for i in 0..n {
                let a = noise(&mut self.rng);
                let b = noise(&mut self.rng2);
                self.brown[0] = self.brown[0] * 0.995 + a * 0.1;
                self.brown[1] = self.brown[1] * 0.995 + b * 0.1;
                ml[i] += self.air[0].lp(a * 0.5 + self.brown[0], &fc) * ga * la;
                mr[i] += self.air[1].lp(b * 0.5 + self.brown[1], &fc) * ga * lb;
            }
        }
        // ---- running water: a low wash, a gurgling band, bubbles
        let gw = self.g[B_WATER] * lv * 0.05;
        if gw > 1e-6 {
            self.gurgle_t -= kn;
            if self.gurgle_t <= 0.0 {
                self.gurgle_t = (0.03 + 0.1 * (noise(&mut self.rng) * 0.5 + 0.5)) * sr;
                self.gurgle = 0.3 + 0.7 * (noise(&mut self.rng2) * 0.5 + 0.5);
            }
            let f1 = SvfC::new(520.0 * isr, 0.6);
            let f2 = SvfC::new((1500.0 + 700.0 * self.gurgle) * isr, 2.5);
            let dco = decay_coef(0.02, sr);
            let chirp = chirp_coef(0.8, 0.01, sr);
            for i in 0..n {
                let a = noise(&mut self.rng);
                let b = noise(&mut self.rng2);
                let wl = self.wat[0].lp(a, &f1) + self.wat[2].bp(a, &f2) * 0.25 * self.gurgle;
                let wr = self.wat[1].lp(b, &f1) + self.wat[3].bp(b, &f2) * 0.25 * (1.2 - self.gurgle);
                let (bl, br) = self.bub.run(&mut self.rng, 9.0, 900.0, 0.8, dco, chirp, isr, sr);
                ml[i] += (wl + bl * 0.12) * gw;
                mr[i] += (wr + br * 0.12) * gw;
            }
        }
        // ---- wind in the galleries: two moving resonances
        let gd = self.g[B_WIND] * lv * 0.035;
        if gd > 1e-6 {
            let w = sin2pi(self.lfo[3]) * 0.6 + sin2pi(self.lfo[4]) * 0.4;
            let gust = 0.55 + 0.45 * sin2pi(self.lfo[4] + 0.3);
            let fa = SvfC::new((420.0 * exp2(0.8 * w)) * isr, 3.0);
            let fb = SvfC::new((1100.0 * exp2(-0.6 * w)) * isr, 3.2);
            for i in 0..n {
                let a = noise(&mut self.rng);
                let b = noise(&mut self.rng2);
                let l = self.wind[0].bp(a, &fa) + self.wind[2].bp(b, &fb) * 0.35;
                let r = self.wind[1].bp(b, &fa) + self.wind[3].bp(a, &fb) * 0.35;
                ml[i] += l * gd * gust;
                mr[i] += r * gd * gust;
            }
        }
        // ---- hum in the pipes: a low, beating resonance with its harmonics
        let gh = self.g[B_HUM] * lv * 0.03;
        if gh > 1e-6 {
            let fc = SvfC::new(400.0 * isr, 0.7);
            let beat = 0.75 + 0.25 * sin2pi(self.lfo[2] * 3.0);
            for i in 0..n {
                let p = &mut self.hum_ph;
                p[0] += 58.0 * isr;
                p[1] += 58.4 * isr;
                p[2] += 116.9 * isr;
                for q in p.iter_mut() {
                    if *q >= 1.0 {
                        *q -= 1.0;
                    }
                }
                let s = sin2pi(p[0]) + 0.8 * sin2pi(p[1]) + 0.35 * sin2pi(p[2]);
                let y = self.hum_lp.lp(tanh(s * 1.5), &fc) * gh * beat;
                ml[i] += y;
                mr[i] += y * 0.92;
            }
        }
        // ---- the abyss: a slow throb far below, like a heart the size of a hall
        let gp = self.g[B_PULSE] * lv * 0.09;
        if gp > 1e-6 {
            let fc = SvfC::new(90.0 * isr, 0.8);
            for i in 0..n {
                self.pul_ph += 0.42 * isr;
                if self.pul_ph >= 1.0 {
                    self.pul_ph -= 1.0;
                }
                let ph = self.pul_ph;
                // two swells per cycle (a lub and a dub), each a raised cosine
                let e1 = if ph < 0.18 { 0.5 - 0.5 * cos2pi(ph / 0.18) } else { 0.0 };
                let e2 = if ph > 0.24 && ph < 0.38 { (0.5 - 0.5 * cos2pi((ph - 0.24) / 0.14)) * 0.6 } else { 0.0 };
                let e = e1 + e2;
                let a = noise(&mut self.rng);
                let b = noise(&mut self.rng2);
                self.brown[0] = self.brown[0] * 0.995 + a * 0.1;
                let l = self.pul_lp[0].lp(self.brown[0] + a * 0.2, &fc);
                let r = self.pul_lp[1].lp(self.brown[0] + b * 0.2, &fc);
                ml[i] += l * gp * (0.15 + e);
                mr[i] += r * gp * (0.15 + e);
            }
        }
    }
}
