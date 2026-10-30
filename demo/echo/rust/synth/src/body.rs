//! The player's own body, inside the head (centred, close, not spatialised): the heartbeat,
//! felt more than heard, and the breath, calm or in panic.
//!
//! Heartbeat: "lub-dub", two low thumps (52 and 62 Hz, a falling pitch, a little drive so that
//! the second and third harmonics reach phone speakers, then a low-pass). 58 to 150 beats a
//! minute and louder as x rises; the S1-S2 gap shortens with the rate. Each beat also gives an
//! envelope the engine uses to press the music down slightly (the pulse in the ears).
//!
//! Breath: noise through three formants: a hissy inhale ("hhi"), a lower exhale ("hhaa"),
//! pauses between. Faster, louder, shorter pauses as x rises; in panic the exhale trembles and
//! a little voice catches in it, and a sudden rise of x snatches a gasp.

use crate::dsp::*;
use crate::m::*;
use crate::voice::BLK;

#[derive(Clone, Copy)]
struct Thump {
    ph: f32,
    f: f32,
    pe: f32,
    pco: f32,
    a: f32,
    aco: f32,
    atk: f32,
    ainc: f32,
}

impl Thump {
    const ZERO: Thump = Thump { ph: 0.0, f: 0.0, pe: 0.0, pco: 0.0, a: 0.0, aco: 0.0, atk: 0.0, ainc: 0.0 };
    #[inline(always)]
    fn run(&mut self, isr: f32) -> f32 {
        if self.a < 1e-5 {
            return 0.0;
        }
        self.ph += self.f * (1.0 + 0.9 * self.pe) * isr;
        if self.ph >= 1.0 {
            self.ph -= 1.0;
        }
        self.pe *= self.pco;
        self.atk = min(self.atk + self.ainc, 1.0);
        let s = sin2pi(self.ph) * self.a * self.atk;
        self.a *= self.aco;
        s
    }
}

pub struct Heart {
    pub x_t: f32,
    pub x: f32,
    pub bpm: f32,
    next: f32,
    dub: f32,
    dub_a: f32,
    th: [Thump; 2],
    lp: [Svf; 2],
    click: f32,
    cco: f32,
    rng: Rng,
    nrng: u32,
    /// Envelope of the last beat (0..1), for the music pump.
    pub env: f32,
    eco: f32,
}

impl Heart {
    pub fn init(&mut self, sr: f32, seed: u32) {
        self.rng = Rng::new(seed ^ 0x4ea7_beef);
        self.nrng = hash(seed ^ 0x77) | 1;
        self.th = [Thump::ZERO; 2];
        self.next = 0.0;
        self.dub = -1.0;
        self.eco = decay_coef(0.5, sr);
        self.cco = decay_coef(0.02, sr);
    }

    fn beat(&mut self, which: usize, f: f32, a: f32, decay: f32, sr: f32) {
        let t = &mut self.th[which];
        t.f = f;
        t.pe = 1.0;
        t.pco = exp(-1.0 / (0.022 * sr));
        t.a = a;
        t.aco = decay_coef(decay, sr);
        t.atk = 0.0;
        t.ainc = 1.0 / (0.005 * sr);
    }

    /// Adds the heartbeat into (hl, hr).
    pub fn process(&mut self, sr: f32, hl: &mut [f32; BLK], hr: &mut [f32; BLK], n: usize) {
        let isr = 1.0 / sr;
        let kn = n as f32;
        self.x += (self.x_t - self.x) * (1.0 - exp(-kn / (0.6 * sr)));
        let x = self.x;
        self.bpm = 58.0 + 92.0 * x;
        let live = self.x_t > 0.01 || x > 0.02;
        if !live && self.th[0].a < 1e-5 && self.th[1].a < 1e-5 && self.dub < 0.0 {
            self.next = 0.0;
            self.env *= powf(self.eco, kn);
            return;
        }
        let amp = 0.025 + 0.21 * powf(x, 1.3);
        let fc = SvfC::new(420.0 * isr, 0.7);
        for i in 0..n {
            if live {
                self.next -= 1.0;
                if self.next <= 0.0 {
                    let period = 60.0 / self.bpm * (1.0 + 0.025 * self.rng.bi());
                    self.next = period * sr;
                    let a = amp * (0.9 + 0.1 * self.rng.f());
                    let f = 51.0 + 2.0 * self.rng.f();
                    self.beat(0, f, a, 0.42 - 0.12 * x, sr);
                    self.dub = (0.31 - 0.1 * x) * sr;
                    self.dub_a = a * (0.62 + 0.1 * self.rng.f());
                    self.click = a * 0.25;
                    self.env = 1.0;
                }
            }
            if self.dub >= 0.0 {
                self.dub -= 1.0;
                if self.dub < 0.0 {
                    let a = self.dub_a;
                    let f = 61.0 + 2.0 * self.rng.f();
                    self.beat(1, f, a, 0.3 - 0.08 * x, sr);
                    self.click = a * 0.2;
                }
            }
            let s = self.th[0].run(isr) + self.th[1].run(isr);
            // a valve's soft knock, then drive for upper harmonics, then dark
            let c = noise(&mut self.nrng) * self.click;
            self.click *= self.cco;
            let y = tanh((s + c) * 2.2) * 0.62;
            let y = self.lp[0].lp(y, &fc);
            let y = self.lp[1].lp(y, &fc);
            hl[i] += y;
            hr[i] += y;
            self.env *= self.eco;
        }
        self.lp[0].flush();
        self.lp[1].flush();
    }
}

const PH_PAUSE: u8 = 0;
const PH_IN: u8 = 1;
const PH_OUT: u8 = 2;

pub struct Breath {
    pub x_t: f32,
    pub x: f32,
    ph: u8,
    t: f32,
    dur: f32,
    lvl: f32,
    env: f32,
    gasp: bool,
    f: [Svf; 6],
    fv: [Svf; 3],
    rng: Rng,
    n1: u32,
    n2: u32,
    vph: f32,
    tph: f32,
    prev_t: f32,
}

/// (F1, F2, F3) for the inhale and the exhale.
const F_IN: [f32; 3] = [1350.0, 2350.0, 3600.0];
const F_OUT: [f32; 3] = [680.0, 1250.0, 2650.0];
const F_Q: [f32; 3] = [2.5, 3.5, 4.5];
const F_G: [f32; 3] = [1.0, 0.7, 0.45];

impl Breath {
    pub fn init(&mut self, seed: u32) {
        self.rng = Rng::new(seed ^ 0x0b8e_a7e5);
        self.n1 = hash(seed ^ 0x1111) | 1;
        self.n2 = hash(seed ^ 0x2222) | 1;
        self.ph = PH_PAUSE;
        self.t = 0.0;
        self.dur = 0.0;
    }

    fn next_phase(&mut self, sr: f32) {
        let x = self.x;
        let k = 0.85 + 0.3 * self.rng.f();
        match self.ph {
            PH_IN => {
                self.ph = PH_OUT;
                self.dur = (1.5 - 0.9 * x) * k * sr;
            }
            PH_OUT => {
                self.ph = PH_PAUSE;
                self.dur = max(1.4 - 1.35 * x, 0.06) * k * sr;
            }
            _ => {
                self.ph = PH_IN;
                self.dur = (0.95 - 0.5 * x) * k * sr;
                self.gasp = false;
            }
        }
        self.t = 0.0;
    }

    pub fn process(&mut self, sr: f32, hl: &mut [f32; BLK], hr: &mut [f32; BLK], n: usize) {
        let isr = 1.0 / sr;
        let kn = n as f32;
        // a sudden fright: a gasp now
        if self.x_t - self.prev_t > 0.3 && self.x_t > 0.4 && self.ph != PH_IN {
            self.ph = PH_IN;
            self.t = 0.0;
            self.dur = 0.32 * sr;
            self.gasp = true;
        }
        self.prev_t = self.x_t;
        self.x += (self.x_t - self.x) * (1.0 - exp(-kn / (0.8 * sr)));
        let x = self.x;
        let on = self.x_t > 0.005 || x > 0.01;
        let target = if on { 0.025 + 0.2 * x } else { 0.0 };
        self.lvl += (target - self.lvl) * (1.0 - exp(-kn / (0.4 * sr)));
        if !on && self.lvl < 1e-4 && self.env < 1e-4 {
            self.lvl = 0.0;
            return;
        }
        let mut i = 0;
        while i < n {
            let m = (n - i).min(16);
            if self.t >= self.dur {
                if on || self.ph != PH_PAUSE {
                    self.next_phase(sr);
                } else {
                    self.dur = self.t + 0.05 * sr;
                }
            }
            let u = clamp(self.t / max(self.dur, 1.0), 0.0, 1.0);
            // envelope per phase
            let (e, fr, voiced) = match self.ph {
                PH_IN => {
                    let rise = if self.gasp { 0.12 } else { 0.35 };
                    let a = if u < rise { smoothstep(0.0, rise, u) } else if u > 0.85 { 1.0 - smoothstep(0.85, 1.0, u) } else { 1.0 };
                    (a * if self.gasp { 1.6 } else { 0.62 }, F_IN, 0.0)
                }
                PH_OUT => {
                    let a = if u < 0.08 { smoothstep(0.0, 0.08, u) } else { let w = 1.0 - (u - 0.08) / 0.92; w * w * (0.6 + 0.4 * w) };
                    // in panic the exhale trembles and a voice catches in it
                    self.tph += m as f32 * (6.5 + 2.0 * x) * isr;
                    if self.tph >= 1.0 {
                        self.tph -= 1.0;
                    }
                    let trem = 1.0 - 0.45 * smoothstep(0.45, 1.0, x) * (0.5 + 0.5 * sin2pi(self.tph));
                    (a * trem, F_OUT, 0.5 * smoothstep(0.55, 1.0, x))
                }
                _ => (0.0, F_OUT, 0.0),
            };
            let e_t = e * self.lvl;
            let e0 = self.env;
            let mut fcs = [SvfC { k: 0.0, a1: 0.0, a2: 0.0, a3: 0.0 }; 3];
            for k in 0..3 {
                fcs[k] = SvfC::new(min(fr[k], 0.45 * sr) * isr, F_Q[k]);
            }
            let fv = SvfC::new(min(F_OUT[0] * 1.1, 0.45 * sr) * isr, 4.0);
            let vf = (150.0 + 40.0 * x) * isr;
            for j in 0..m {
                let e = e0 + (e_t - e0) * ((j + 1) as f32 / m as f32);
                let a = noise(&mut self.n1);
                let b = noise(&mut self.n2);
                let nl = a * 0.8 + b * 0.2;
                let nr = b * 0.8 + a * 0.2;
                let mut l = 0.0;
                let mut r = 0.0;
                for k in 0..3 {
                    l += self.f[k].bp(nl, &fcs[k]) * F_G[k];
                    r += self.f[k + 3].bp(nr, &fcs[k]) * F_G[k];
                }
                let mut vo = 0.0;
                if voiced > 0.0 {
                    self.vph += vf;
                    if self.vph >= 1.0 {
                        self.vph -= 1.0;
                    }
                    let saw = self.vph + self.vph - 1.0;
                    vo = self.fv[0].bp(saw, &fv) * voiced;
                }
                hl[i + j] += (l * 1.6 + vo) * e;
                hr[i + j] += (r * 1.6 + vo) * e;
            }
            self.env = e_t;
            self.t += m as f32;
            i += m;
        }
    }
}
