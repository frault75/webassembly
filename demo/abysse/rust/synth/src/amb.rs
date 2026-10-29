//! The sub and the sea around it, as continuous sounds rendered straight into the world bus:
//! the water bed and the pressure rumble (depth), the thruster (motor), the drill. Every
//! control is smoothed here, so the game can set them every frame.

use crate::dsp::*;
use crate::m::*;

/// 0 at the surface, 1 at 4000 m, logarithmic (the first hundred metres change the most).
pub fn depth01(m: f32) -> f32 {
    clamp(log2(1.0 + max(m, 0.0) / 40.0) * (1.0 / 6.658), 0.0, 1.0)
}

fn smoothstep(a: f32, b: f32, x: f32) -> f32 {
    let t = clamp((x - a) / (b - a), 0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

pub struct Amb {
    pub sr: f32,
    pub isr: f32,
    pub depth_t: f32,
    pub depth: f32,
    pub motor_t: f32,
    pub motor: f32,
    pub drill_on: bool,
    pub drill: f32,
    spin: f32,
    // sea
    brown: [f32; 2],
    rum_lp: [Svf; 2],
    bed_lp: [Svf; 2],
    lfo: [f32; 2],
    // thruster
    m_ph: [f32; 3],
    m_bp: [Svf; 2],
    m_bub: Bubbles,
    // drill
    d_ph: f32,
    d_lp: Svf,
    d_bp: [Svf; 2],
    d_cr: Svf,
    d_rum: Svf,
    d_jit: f32,
    d_jt: f32,
    d_ce: f32,
    d_pan: f32,
    d_lfo: [f32; 2],
    rng: u32,
    rng2: u32,
}

impl Amb {
    pub fn init(&mut self, sr: f32, seed: u32) {
        self.sr = sr;
        self.isr = 1.0 / sr;
        self.rng = hash(seed ^ 0x1357_9bdf) | 1;
        self.rng2 = hash(seed ^ 0x2468_ace0) | 1;
        self.m_bub = Bubbles::ZERO;
    }

    pub fn stop(&mut self) {
        self.motor_t = 0.0;
        self.drill_on = false;
        self.depth_t = 0.0;
    }

    /// Adds into the world bus (wl, wr) and its reverb send (rl, rr).
    pub fn process(&mut self, wl: &mut [f32], wr: &mut [f32], rl: &mut [f32], rr: &mut [f32], n: usize) {
        let sr = self.sr;
        let isr = self.isr;
        let kn = n as f32;
        self.depth += (self.depth_t - self.depth) * (1.0 - exp(-kn / (1.2 * sr)));
        let tm = if self.motor_t > self.motor { 0.35 } else { 0.8 };
        self.motor += (self.motor_t - self.motor) * (1.0 - exp(-kn / (tm * sr)));
        let dt = if self.drill_on { 1.0 } else { 0.0 };
        let (te, ts) = if self.drill_on { (0.12, 0.35) } else { (0.3, 0.6) };
        self.drill += (dt - self.drill) * (1.0 - exp(-kn / (te * sr)));
        self.spin += (dt - self.spin) * (1.0 - exp(-kn / (ts * sr)));
        if self.motor < 1e-5 && self.motor_t == 0.0 {
            self.motor = 0.0;
        }
        if self.drill < 1e-5 && !self.drill_on {
            self.drill = 0.0;
        }

        // ---- the sea: a soft bed of water (darker with depth), and the pressure rumble
        let d01 = depth01(self.depth);
        let bed = if self.depth > 0.5 { (0.012 + 0.016 * d01) * min(self.depth / 6.0, 1.0) } else { 0.0 };
        let rum = smoothstep(0.3, 1.0, d01) * 0.2;
        if bed > 1e-6 || rum > 1e-6 {
            let fb = SvfC::new((420.0 - 260.0 * d01) * isr, 0.6);
            let fr = SvfC::new(58.0 * isr, 0.8);
            let mut i = 0;
            while i < n {
                let m = (n - i).min(16);
                self.lfo[0] += m as f32 * 0.071 * isr;
                self.lfo[1] += m as f32 * 0.113 * isr;
                for p in self.lfo.iter_mut() {
                    if *p >= 1.0 {
                        *p -= 1.0;
                    }
                }
                let a = 0.65 + 0.35 * sin2pi(self.lfo[0]);
                let b = 0.7 + 0.3 * sin2pi(self.lfo[1]);
                for j in 0..m {
                    let nl = noise(&mut self.rng);
                    let nr = noise(&mut self.rng2);
                    self.brown[0] = self.brown[0] * 0.996 + nl * 0.08;
                    self.brown[1] = self.brown[1] * 0.996 + nr * 0.08;
                    let l = self.bed_lp[0].lp(nl, &fb) * bed * b + self.rum_lp[0].lp(self.brown[0], &fr) * rum * a;
                    let r = self.bed_lp[1].lp(nr, &fb) * bed * a + self.rum_lp[1].lp(self.brown[1], &fr) * rum * b;
                    wl[i + j] += l;
                    wr[i + j] += r;
                }
                i += m;
            }
        }

        // ---- the thruster: an electric hum, a whine, a propeller wash, bubbles
        if self.motor > 1e-5 {
            let x = self.motor;
            let g = 0.17 * powf(x, 0.6);
            let f_hum = 40.0 + 36.0 * x;
            let f_whir = 170.0 + 480.0 * x;
            let f_blade = 2.5 + 15.0 * x;
            let fbp = SvfC::new((260.0 + 460.0 * x) * isr, 0.8);
            let rate = 2.0 + 30.0 * x;
            let fb = 500.0 + 650.0 * x;
            let dco = decay_coef(0.028, sr);
            let chirp = chirp_coef(0.7, 0.014, sr);
            let whir = 0.05 * x;
            for i in 0..n {
                let p = &mut self.m_ph;
                p[0] += f_hum * isr;
                p[1] += f_whir * isr;
                p[2] += f_blade * isr;
                for q in p.iter_mut() {
                    if *q >= 1.0 {
                        *q -= 1.0;
                    }
                }
                let h = sin2pi(p[0]) + 0.45 * sin2pi(p[0] * 2.0) + 0.2 * sin2pi(p[0] * 3.0);
                let w = 1.0 - 4.0 * abs(p[1] - 0.5);
                let s = sin2pi(p[2]);
                let am = 0.4 + 0.6 * s * s;
                let wa = self.m_bp[0].bp(noise(&mut self.rng), &fbp) * am;
                let wb = self.m_bp[1].bp(noise(&mut self.rng2), &fbp) * am;
                let (bl, br) = self.m_bub.run(&mut self.rng, rate, fb, 0.9, dco, chirp, isr, sr);
                let l = (h * 0.3 + w * whir + wa * 0.9 + bl * 0.35) * g;
                let r = (h * 0.3 + w * whir + wb * 0.9 + br * 0.35) * g;
                wl[i] += l;
                wr[i] += r;
                rl[i] += l * 0.25;
                rr[i] += r * 0.25;
            }
        }

        // ---- the drill: a motor that spins up, a grinding band, rock crunching, a rumble
        if self.drill > 1e-5 {
            let e = self.drill;
            let g = 0.24 * e;
            let sp = self.spin;
            let fl = SvfC::new(1200.0 * isr, 0.7);
            let fg = SvfC::new((1500.0 + 500.0 * sp) * isr, 1.1);
            let fc = SvfC::new(2400.0 * isr, 0.7);
            let fr = SvfC::new(150.0 * isr, 0.8);
            let cdec = decay_coef(0.014, sr);
            let crunch = 16.0 * e * isr;
            let mut i = 0;
            while i < n {
                let m = (n - i).min(16);
                // the motor wanders a little under load
                self.d_jt -= m as f32;
                if self.d_jt <= 0.0 {
                    self.d_jt = 0.05 * sr;
                    self.d_jit = noise(&mut self.rng) * 0.04;
                }
                let f = (70.0 + 75.0 * sp) * (1.0 + self.d_jit);
                let dtp = min(f * isr, 0.45);
                self.d_lfo[0] += m as f32 * 27.0 * isr;
                self.d_lfo[1] += m as f32 * 41.0 * isr;
                for q in self.d_lfo.iter_mut() {
                    if *q >= 1.0 {
                        *q -= 1.0;
                    }
                }
                let rough = 0.6 * sin2pi(self.d_lfo[0]) + 0.4 * sin2pi(self.d_lfo[1]);
                let am = 0.35 + 0.65 * rough * rough;
                for j in 0..m {
                    let mut ph = self.d_ph + dtp;
                    if ph >= 1.0 {
                        ph -= 1.0;
                    }
                    self.d_ph = ph;
                    let mut saw = ph + ph - 1.0;
                    if ph < dtp {
                        let t = ph / dtp;
                        saw -= t + t - t * t - 1.0;
                    } else if ph > 1.0 - dtp {
                        let t = (ph - 1.0) / dtp;
                        saw -= t * t + t + t + 1.0;
                    }
                    let mot = self.d_lp.lp(saw, &fl);
                    let ga = self.d_bp[0].bp(noise(&mut self.rng), &fg) * am;
                    let gb = self.d_bp[1].bp(noise(&mut self.rng2), &fg) * am;
                    if noise(&mut self.rng) * 0.5 + 0.5 < crunch {
                        self.d_ce = 0.5 + 0.5 * (noise(&mut self.rng2) * 0.5 + 0.5);
                        self.d_pan = noise(&mut self.rng) * 0.7;
                    }
                    self.d_ce *= cdec;
                    let cn = noise(&mut self.rng2) * self.d_ce;
                    let ca = self.d_cr.lp(cn, &fc);
                    let rum = self.d_rum.lp(noise(&mut self.rng), &fr) * (0.6 + 0.4 * rough);
                    let l = (mot * 0.22 * sp + ga * 0.5 + ca * (1.0 - self.d_pan) * 0.8 + rum * 0.9) * g;
                    let r = (mot * 0.22 * sp + gb * 0.5 + ca * (1.0 + self.d_pan) * 0.8 + rum * 0.9) * g;
                    wl[i + j] += l;
                    wr[i + j] += r;
                    rl[i + j] += l * 0.2;
                    rr[i + j] += r * 0.2;
                }
                i += m;
            }
        }
    }
}
