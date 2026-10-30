//! Building blocks: filters (state-variable, ladder, biquad shelves and peaks), envelopes, delay
//! lines, the music reverb, chorus, ping-pong delay, vowel formants, limiter, bubbles.

use crate::m::*;

/// Anti-denormal offset added to feedback paths (-240 dB, inaudible).
pub const DENORM: f32 = 1e-12;

// ---------------------------------------------------------------- state-variable filter (TPT)

#[derive(Clone, Copy)]
pub struct SvfC {
    pub k: f32,
    pub a1: f32,
    pub a2: f32,
    pub a3: f32,
}
impl SvfC {
    /// `f` is the cutoff divided by the sample rate.
    #[inline]
    pub fn new(f: f32, q: f32) -> SvfC {
        let g = tan_pi(clamp(f, 0.000_02, 0.46));
        let k = 1.0 / max(q, 0.1);
        let a1 = 1.0 / (1.0 + g * (g + k));
        let a2 = g * a1;
        SvfC { k, a1, a2, a3: g * a2 }
    }
}

#[derive(Clone, Copy)]
pub struct Svf {
    pub s1: f32,
    pub s2: f32,
}
impl Svf {
    #[inline(always)]
    pub fn run(&mut self, x: f32, c: &SvfC) -> (f32, f32) {
        let v3 = x - self.s2;
        let v1 = c.a1 * self.s1 + c.a2 * v3;
        let v2 = self.s2 + c.a2 * self.s1 + c.a3 * v3;
        self.s1 = 2.0 * v1 - self.s1;
        self.s2 = 2.0 * v2 - self.s2;
        (v2, v1)
    }
    /// Zeroes states that have decayed below audibility (denormals are very slow).
    #[inline(always)]
    pub fn flush(&mut self) {
        if abs(self.s1) < 1e-15 {
            self.s1 = 0.0;
        }
        if abs(self.s2) < 1e-15 {
            self.s2 = 0.0;
        }
    }
    #[inline(always)]
    pub fn lp(&mut self, x: f32, c: &SvfC) -> f32 {
        self.run(x, c).0
    }
    /// Band-pass with unity gain at the centre.
    #[inline(always)]
    pub fn bp(&mut self, x: f32, c: &SvfC) -> f32 {
        self.run(x, c).1 * c.k
    }
    #[inline(always)]
    pub fn hp(&mut self, x: f32, c: &SvfC) -> f32 {
        let (l, b) = self.run(x, c);
        x - c.k * b - l
    }
}

// ---------------------------------------------------------------- biquad (RBJ), transposed direct form II

#[derive(Clone, Copy)]
pub struct BqC {
    pub b0: f32,
    pub b1: f32,
    pub b2: f32,
    pub a1: f32,
    pub a2: f32,
}
impl BqC {
    pub const ID: BqC = BqC { b0: 1.0, b1: 0.0, b2: 0.0, a1: 0.0, a2: 0.0 };
    fn norm(b0: f32, b1: f32, b2: f32, a0: f32, a1: f32, a2: f32) -> BqC {
        let i = 1.0 / a0;
        BqC { b0: b0 * i, b1: b1 * i, b2: b2 * i, a1: a1 * i, a2: a2 * i }
    }
    /// Peaking EQ. `f` = centre / sample rate.
    pub fn peak(f: f32, q: f32, gain_db: f32) -> BqC {
        if abs(gain_db) < 0.05 {
            return BqC::ID;
        }
        let a = db(gain_db * 0.5);
        let f = clamp(f, 0.0001, 0.48);
        let (s, c) = (sin2pi(f), cos2pi(f));
        let al = s / (2.0 * max(q, 0.1));
        BqC::norm(1.0 + al * a, -2.0 * c, 1.0 - al * a, 1.0 + al / a, -2.0 * c, 1.0 - al / a)
    }
    /// High shelf (slope 1).
    pub fn hshelf(f: f32, gain_db: f32) -> BqC {
        if abs(gain_db) < 0.05 {
            return BqC::ID;
        }
        let a = db(gain_db * 0.5);
        let f = clamp(f, 0.0001, 0.48);
        let (s, c) = (sin2pi(f), cos2pi(f));
        let al = s * 0.707_106_8;
        let sa = 2.0 * sqrt(a) * al;
        BqC::norm(
            a * ((a + 1.0) + (a - 1.0) * c + sa),
            -2.0 * a * ((a - 1.0) + (a + 1.0) * c),
            a * ((a + 1.0) + (a - 1.0) * c - sa),
            (a + 1.0) - (a - 1.0) * c + sa,
            2.0 * ((a - 1.0) - (a + 1.0) * c),
            (a + 1.0) - (a - 1.0) * c - sa,
        )
    }
    /// Low shelf (slope 1).
    pub fn lshelf(f: f32, gain_db: f32) -> BqC {
        if abs(gain_db) < 0.05 {
            return BqC::ID;
        }
        let a = db(gain_db * 0.5);
        let f = clamp(f, 0.0001, 0.48);
        let (s, c) = (sin2pi(f), cos2pi(f));
        let al = s * 0.707_106_8;
        let sa = 2.0 * sqrt(a) * al;
        BqC::norm(
            a * ((a + 1.0) - (a - 1.0) * c + sa),
            2.0 * a * ((a - 1.0) - (a + 1.0) * c),
            a * ((a + 1.0) - (a - 1.0) * c - sa),
            (a + 1.0) + (a - 1.0) * c + sa,
            -2.0 * ((a - 1.0) + (a + 1.0) * c),
            (a + 1.0) + (a - 1.0) * c - sa,
        )
    }
}

#[derive(Clone, Copy)]
pub struct Bq {
    pub z1: f32,
    pub z2: f32,
}
impl Bq {
    #[inline(always)]
    pub fn run(&mut self, x: f32, c: &BqC) -> f32 {
        let y = c.b0 * x + self.z1;
        self.z1 = c.b1 * x - c.a1 * y + self.z2;
        self.z2 = c.b2 * x - c.a2 * y;
        y
    }
}

// ---------------------------------------------------------------- 4-pole ladder (zero-delay feedback)

#[derive(Clone, Copy)]
pub struct Ladder {
    pub s: [f32; 4],
}
impl Ladder {
    /// `g` = tan(pi fc / sr), `k` = resonance 0..3.8. The input saturates (warm drive).
    #[inline(always)]
    pub fn run(&mut self, x: f32, gg: f32, k: f32) -> f32 {
        let inv = 1.0 - gg;
        let s = &mut self.s;
        let sigma = (gg * gg * gg * s[0] + gg * gg * s[1] + gg * s[2] + s[3]) * inv;
        let g4 = gg * gg * gg * gg;
        let y4 = (g4 * x + sigma) / (1.0 + k * g4);
        let mut u = tanh(x * (1.0 + 0.25 * k) - k * y4);
        for st in s.iter_mut() {
            let v = (u - *st) * gg;
            let y = v + *st;
            *st = y + v;
            u = y;
        }
        u
    }
}
/// G = g / (1 + g) for the ladder, from a normalized cutoff.
#[inline]
pub fn ladder_g(f: f32) -> f32 {
    let g = tan_pi(clamp(f, 0.000_02, 0.45));
    g / (1.0 + g)
}

// ---------------------------------------------------------------- ADSR

pub const ENV_IDLE: u8 = 0;
pub const ENV_ATK: u8 = 1;
pub const ENV_DEC: u8 = 2;
pub const ENV_REL: u8 = 4;

#[derive(Clone, Copy)]
pub struct Env {
    pub stage: u8,
    pub lvl: f32,
    pub ainc: f32,
    pub dco: f32,
    pub sus: f32,
    pub rco: f32,
}
impl Env {
    /// Attack is linear; decay and release are exponential, times are to -60 dB.
    pub fn set(&mut self, a: f32, d: f32, s: f32, r: f32, sr: f32) {
        self.ainc = 1.0 / (max(a, 0.0005) * sr);
        self.dco = decay_coef(d, sr);
        self.sus = s;
        self.rco = decay_coef(r, sr);
    }
    pub fn start(&mut self) {
        self.stage = ENV_ATK;
    }
    pub fn release(&mut self) {
        if self.stage != ENV_IDLE {
            self.stage = ENV_REL;
        }
    }
    #[inline(always)]
    pub fn tick(&mut self) -> f32 {
        match self.stage {
            ENV_ATK => {
                self.lvl += self.ainc;
                if self.lvl >= 1.0 {
                    self.lvl = 1.0;
                    self.stage = ENV_DEC;
                }
            }
            ENV_DEC => {
                self.lvl = self.sus + (self.lvl - self.sus) * self.dco;
                if self.sus <= 0.0 && self.lvl < 0.0002 {
                    self.lvl = 0.0;
                    self.stage = ENV_IDLE;
                }
            }
            ENV_REL => {
                self.lvl *= self.rco;
                if self.lvl < 0.0002 {
                    self.lvl = 0.0;
                    self.stage = ENV_IDLE;
                }
            }
            _ => {}
        }
        self.lvl
    }
}

// ---------------------------------------------------------------- delay memory

pub const SPARE: usize = 256;

/// Hands out pieces of one static buffer (no allocator in this crate).
pub struct Arena {
    pub base: *mut f32,
    pub cap: usize,
    pub used: usize,
}
impl Arena {
    /// `cap` excludes a spare tail of SPARE samples, handed out (shared) if the arena runs out.
    pub fn line(&mut self, n: usize) -> Line {
        let n = n.max(4);
        if self.used + n > self.cap {
            return Line { p: unsafe { self.base.add(self.cap) }, len: SPARE, w: 0 };
        }
        let p = unsafe { self.base.add(self.used) };
        for i in 0..n {
            unsafe { *p.add(i) = 0.0 };
        }
        self.used += n;
        Line { p, len: n, w: 0 }
    }
}

#[derive(Clone, Copy)]
pub struct Line {
    pub p: *mut f32,
    pub len: usize,
    pub w: usize,
}
impl Line {
    #[inline(always)]
    pub fn write(&mut self, x: f32) {
        unsafe { *self.p.add(self.w) = x };
        self.w += 1;
        if self.w >= self.len {
            self.w = 0;
        }
    }
    /// The sample written `d` writes ago (1 = the last one), d <= len.
    #[inline(always)]
    pub fn tap(&self, d: usize) -> f32 {
        let d = if d > self.len { self.len } else { d };
        let mut i = self.w + self.len - d;
        if i >= self.len {
            i -= self.len;
        }
        unsafe { *self.p.add(i) }
    }
    #[inline(always)]
    pub fn tapf(&self, d: f32) -> f32 {
        let d = clamp(d, 1.0, (self.len - 2) as f32);
        let di = d as usize;
        let fr = d - di as f32;
        let a = self.tap(di);
        let b = self.tap(di + 1);
        a + (b - a) * fr
    }
}

#[derive(Clone, Copy)]
pub struct Allpass {
    pub line: Line,
    pub d: usize,
    pub g: f32,
}
impl Allpass {
    #[inline(always)]
    pub fn run(&mut self, x: f32) -> f32 {
        let vd = self.line.tap(self.d);
        let v = x + self.g * vd;
        self.line.write(v);
        vd - self.g * v
    }
}

// ---------------------------------------------------------------- FDN reverb (8 lines)

pub const FDN_MS: [f32; 8] = [31.3, 37.9, 41.7, 47.3, 53.9, 61.1, 67.3, 73.7];
pub const AP_MS: [f32; 4] = [4.77, 3.59, 12.73, 9.31];

pub struct Reverb {
    pub pre_l: Line,
    pub pre_r: Line,
    pub pre_d: usize,
    pub ap: [Allpass; 4],
    pub lines: [Line; 8],
    pub len: [f32; 8],
    pub g: [f32; 8],
    pub lp: [f32; 8],
    pub damp: f32,
    pub hp: [f32; 2],
    pub hpa: f32,
    pub lfo: f32,
    pub lfo_inc: f32,
    pub sr: f32,
    pub rt: f32,
    pub dhz: f32,
}

impl Reverb {
    pub fn init(&mut self, a: &mut Arena, sr: f32, size: f32, pre_ms: f32) {
        self.sr = sr;
        self.pre_d = (pre_ms * 0.001 * sr) as usize + 1;
        self.pre_l = a.line(self.pre_d + 2);
        self.pre_r = a.line(self.pre_d + 2);
        for i in 0..4 {
            let d = (AP_MS[i] * 0.001 * sr) as usize + 1;
            self.ap[i] = Allpass { line: a.line(d + 2), d, g: if i < 2 { 0.68 } else { 0.6 } };
        }
        for i in 0..8 {
            let d = (FDN_MS[i] * size * 0.001 * sr) as usize;
            self.len[i] = d as f32;
            self.lines[i] = a.line(d + 24);
            self.lp[i] = 0.0;
        }
        self.hpa = 1.0 - exp(-2.0 * PI * 160.0 / sr);
        self.lfo_inc = 0.43 / sr;
        self.rt = 0.0;
        self.set(2.5, 6000.0);
    }
    /// Decay time (s, to -60 dB) and damping cutoff (Hz).
    pub fn set(&mut self, rt60: f32, damp_hz: f32) {
        if abs(rt60 - self.rt) < 0.005 && abs(damp_hz - self.dhz) < 1.0 {
            return;
        }
        self.rt = rt60;
        self.dhz = damp_hz;
        for i in 0..8 {
            self.g[i] = exp2(-9.965_784 * self.len[i] / (self.sr * max(rt60, 0.1)));
        }
        self.damp = 1.0 - exp(-2.0 * PI * damp_hz / self.sr);
    }

    pub fn process(&mut self, il: &[f32], ir: &[f32], ol: &mut [f32], or: &mut [f32], n: usize) {
        let mut d = [0.0f32; 8];
        let mut y = [0.0f32; 8];
        for i in 0..n {
            // pre-delay, low cut, diffusion
            self.pre_l.write(il[i] + DENORM);
            self.pre_r.write(ir[i] + DENORM);
            let mut xl = self.pre_l.tap(self.pre_d);
            let mut xr = self.pre_r.tap(self.pre_d);
            self.hp[0] += self.hpa * (xl - self.hp[0]);
            self.hp[1] += self.hpa * (xr - self.hp[1]);
            xl -= self.hp[0] - DENORM;
            xr -= self.hp[1] - DENORM;
            xl = self.ap[0].run(xl);
            xl = self.ap[1].run(xl);
            xr = self.ap[2].run(xr);
            xr = self.ap[3].run(xr);
            // read the eight lines (two of them slowly modulated against metallic ringing)
            self.lfo += self.lfo_inc;
            if self.lfo >= 1.0 {
                self.lfo -= 1.0;
            }
            let m = sin2pi(self.lfo) * 7.0;
            for k in 0..8 {
                d[k] = match k {
                    0 => self.lines[0].tapf(self.len[0] + m),
                    5 => self.lines[5].tapf(self.len[5] - m),
                    _ => self.lines[k].tap(self.len[k] as usize),
                };
            }
            mix8(&mut d, &mut self.lp, &mut y, self.damp, &self.g);
            for k in 0..4 {
                self.lines[k].write(y[k] + xl);
                self.lines[k + 4].write(y[k + 4] + if k & 1 == 0 { xr } else { -xr });
            }
            ol[i] = (d[0] + d[2] - d[4] + d[6]) * 0.35;
            or[i] = (d[1] + d[3] + d[5] - d[7]) * 0.35;
        }
    }
}

/// Damping, orthogonal mixing (normalised Hadamard) and decay gains for the 8 FDN lines.
/// `d` holds the taps and receives the damped taps (used for the output).
#[cfg(target_feature = "simd128")]
#[inline(always)]
pub fn mix8(d: &mut [f32; 8], lp: &mut [f32; 8], y: &mut [f32; 8], damp: f32, g: &[f32; 8]) {
    use core::arch::wasm32::*;
    unsafe {
        let a = f32x4_splat(damp);
        let mut x0 = v128_load(d.as_ptr() as *const v128);
        let mut x1 = v128_load(d.as_ptr().add(4) as *const v128);
        let l0 = v128_load(lp.as_ptr() as *const v128);
        let l1 = v128_load(lp.as_ptr().add(4) as *const v128);
        x0 = f32x4_add(l0, f32x4_mul(a, f32x4_sub(x0, l0)));
        x1 = f32x4_add(l1, f32x4_mul(a, f32x4_sub(x1, l1)));
        v128_store(lp.as_mut_ptr() as *mut v128, x0);
        v128_store(lp.as_mut_ptr().add(4) as *mut v128, x1);
        v128_store(d.as_mut_ptr() as *mut v128, x0);
        v128_store(d.as_mut_ptr().add(4) as *mut v128, x1);
        // stage 1: distance 4
        let s0 = f32x4_add(x0, x1);
        let s1 = f32x4_sub(x0, x1);
        // stage 2: distance 2 inside each vector
        let pm = f32x4(1.0, 1.0, -1.0, -1.0);
        let t0 = f32x4_add(i32x4_shuffle::<0, 1, 0, 1>(s0, s0), f32x4_mul(i32x4_shuffle::<2, 3, 2, 3>(s0, s0), pm));
        let t1 = f32x4_add(i32x4_shuffle::<0, 1, 0, 1>(s1, s1), f32x4_mul(i32x4_shuffle::<2, 3, 2, 3>(s1, s1), pm));
        // stage 3: distance 1
        let pa = f32x4(1.0, -1.0, 1.0, -1.0);
        let u0 = f32x4_add(i32x4_shuffle::<0, 0, 2, 2>(t0, t0), f32x4_mul(i32x4_shuffle::<1, 1, 3, 3>(t0, t0), pa));
        let u1 = f32x4_add(i32x4_shuffle::<0, 0, 2, 2>(t1, t1), f32x4_mul(i32x4_shuffle::<1, 1, 3, 3>(t1, t1), pa));
        let norm = f32x4_splat(0.353_553_4);
        let g0 = v128_load(g.as_ptr() as *const v128);
        let g1 = v128_load(g.as_ptr().add(4) as *const v128);
        v128_store(y.as_mut_ptr() as *mut v128, f32x4_mul(f32x4_mul(u0, norm), g0));
        v128_store(y.as_mut_ptr().add(4) as *mut v128, f32x4_mul(f32x4_mul(u1, norm), g1));
    }
}

#[cfg(not(target_feature = "simd128"))]
#[inline(always)]
pub fn mix8(d: &mut [f32; 8], lp: &mut [f32; 8], y: &mut [f32; 8], damp: f32, g: &[f32; 8]) {
    for k in 0..8 {
        lp[k] += damp * (d[k] - lp[k]);
        d[k] = lp[k];
    }
    let s = [
        d[0] + d[4], d[1] + d[5], d[2] + d[6], d[3] + d[7],
        d[0] - d[4], d[1] - d[5], d[2] - d[6], d[3] - d[7],
    ];
    let t = [
        s[0] + s[2], s[1] + s[3], s[0] - s[2], s[1] - s[3],
        s[4] + s[6], s[5] + s[7], s[4] - s[6], s[5] - s[7],
    ];
    let u = [
        t[0] + t[1], t[0] - t[1], t[2] + t[3], t[2] - t[3],
        t[4] + t[5], t[4] - t[5], t[6] + t[7], t[6] - t[7],
    ];
    for k in 0..8 {
        y[k] = u[k] * 0.353_553_4 * g[k];
    }
}

// ---------------------------------------------------------------- stereo chorus

pub struct Chorus {
    pub l: Line,
    pub r: Line,
    pub ph1: f32,
    pub ph2: f32,
    pub i1: f32,
    pub i2: f32,
    pub base: f32,
    pub dep: f32,
}
impl Chorus {
    pub fn init(&mut self, a: &mut Arena, sr: f32) {
        let n = (0.03 * sr) as usize + 8;
        self.l = a.line(n);
        self.r = a.line(n);
        self.i1 = 0.31 / sr;
        self.i2 = 0.19 / sr;
        self.base = 0.011 * sr;
        self.dep = 0.0026 * sr;
        self.ph2 = 0.37;
    }
    pub fn process(&mut self, bl: &mut [f32], br: &mut [f32], n: usize) {
        for i in 0..n {
            let (xl, xr) = (bl[i], br[i]);
            self.l.write(xl);
            self.r.write(xr);
            self.ph1 += self.i1;
            if self.ph1 >= 1.0 {
                self.ph1 -= 1.0;
            }
            self.ph2 += self.i2;
            if self.ph2 >= 1.0 {
                self.ph2 -= 1.0;
            }
            let m1 = sin2pi(self.ph1);
            let m2 = sin2pi(self.ph2);
            let wl = self.l.tapf(self.base + self.dep * m1) * 0.7 + self.r.tapf(self.base * 1.41 + self.dep * m2) * 0.3;
            let wr = self.r.tapf(self.base - self.dep * m1) * 0.7 + self.l.tapf(self.base * 1.41 - self.dep * m2) * 0.3;
            bl[i] = xl * 0.75 + wl * 0.65;
            br[i] = xr * 0.75 + wr * 0.65;
        }
    }
}

// ---------------------------------------------------------------- ping-pong delay

pub struct PingPong {
    pub l: Line,
    pub r: Line,
    pub d: f32,
    pub dt: f32,
    pub fb: f32,
    pub lp: [f32; 2],
    pub hp: [f32; 2],
    pub alp: f32,
    pub ahp: f32,
    pub maxd: f32,
}
impl PingPong {
    pub fn init(&mut self, a: &mut Arena, sr: f32, max_s: f32) {
        let n = (max_s * sr) as usize + 8;
        self.l = a.line(n);
        self.r = a.line(n);
        self.maxd = (n - 4) as f32;
        self.d = 0.375 * sr;
        self.dt = self.d;
        self.fb = 0.4;
        self.alp = 1.0 - exp(-2.0 * PI * 4500.0 / sr);
        self.ahp = 1.0 - exp(-2.0 * PI * 220.0 / sr);
    }
    pub fn process(&mut self, inp: &[f32], ol: &mut [f32], or: &mut [f32], n: usize) {
        let dt = min(self.dt, self.maxd);
        for i in 0..n {
            self.d += (dt - self.d) * 0.000_4;
            let a = self.l.tapf(self.d);
            let b = self.r.tapf(self.d);
            self.lp[0] += self.alp * (a - self.lp[0]);
            self.lp[1] += self.alp * (b - self.lp[1]);
            self.hp[0] += self.ahp * (self.lp[0] - self.hp[0]);
            self.hp[1] += self.ahp * (self.lp[1] - self.hp[1]);
            let fa = self.lp[0] - self.hp[0];
            let fb = self.lp[1] - self.hp[1];
            self.l.write(inp[i] + self.fb * fb + DENORM);
            self.r.write(self.fb * fa + DENORM);
            ol[i] += a;
            or[i] += b;
        }
    }
}

// ---------------------------------------------------------------- vowel formants (choir bus)

pub struct Formant {
    pub f: [[Svf; 3]; 2],
    pub c: [SvfC; 3],
    pub ph: f32,
}
const VOWEL_A: [f32; 3] = [730.0, 1090.0, 2440.0];
const VOWEL_O: [f32; 3] = [520.0, 900.0, 2400.0];
impl Formant {
    pub fn update(&mut self, sr: f32, n: usize) {
        self.ph += n as f32 * 0.06 / sr;
        if self.ph >= 1.0 {
            self.ph -= 1.0;
        }
        let m = 0.5 + 0.5 * sin2pi(self.ph);
        let q = [6.0, 8.0, 9.0];
        for k in 0..3 {
            self.c[k] = SvfC::new(lerp(VOWEL_A[k], VOWEL_O[k], m) / sr, q[k]);
        }
    }
    pub fn process(&mut self, bl: &mut [f32], br: &mut [f32], n: usize) {
        let c = self.c;
        for i in 0..n {
            let x = [bl[i], br[i]];
            let mut o = [0.0f32; 2];
            for ch in 0..2 {
                let f = &mut self.f[ch];
                o[ch] = x[ch] * 0.3 + f[0].bp(x[ch], &c[0]) * 1.6 + f[1].bp(x[ch], &c[1]) * 1.1 + f[2].bp(x[ch], &c[2]) * 0.6;
            }
            bl[i] = o[0];
            br[i] = o[1];
        }
    }
}

// ---------------------------------------------------------------- master limiter

pub const LA: usize = 64;
pub struct Limiter {
    pub bl: [f32; LA],
    pub br: [f32; LA],
    pub w: usize,
    pub env: f32,
    pub g: f32,
    pub rel: f32,
    pub att: f32,
    pub grel: f32,
    pub thr: f32,
    pub gr_min: f32,
}
impl Limiter {
    pub fn init(&mut self, sr: f32) {
        self.g = 1.0;
        self.rel = decay_coef(0.25, sr);
        self.att = 1.0 - exp(-5.5 / LA as f32);
        self.grel = smooth_coef(0.06, sr);
        self.thr = 0.89;
        self.gr_min = 1.0;
    }
    #[inline(always)]
    pub fn run(&mut self, l: f32, r: f32) -> (f32, f32) {
        let p = max(abs(l), abs(r));
        self.env = max(p, self.env * self.rel);
        if self.env < 1e-9 {
            self.env = 0.0;
        }
        let target = if self.env > self.thr { self.thr / self.env } else { 1.0 };
        if target < self.g {
            self.g += (target - self.g) * self.att;
        } else {
            self.g += (target - self.g) * self.grel;
        }
        if self.g < self.gr_min {
            self.gr_min = self.g;
        }
        let dl = self.bl[self.w];
        let dr = self.br[self.w];
        self.bl[self.w] = l;
        self.br[self.w] = r;
        self.w += 1;
        if self.w >= LA {
            self.w = 0;
        }
        (soft(dl * self.g), soft(dr * self.g))
    }
}
/// Transparent below 0.93, then a smooth knee that never exceeds 0.995.
#[inline(always)]
pub fn soft(x: f32) -> f32 {
    let a = abs(x);
    if a <= 0.93 {
        return x;
    }
    let y = 0.93 + 0.065 * tanh((a - 0.93) / 0.065);
    if x < 0.0 {
        -y
    } else {
        y
    }
}

// ---------------------------------------------------------------- bubble cloud

/// Up to four overlapping bubbles. Each is a damped sine whose pitch rises as it decays (the
/// "bloop" of a real bubble); new ones arrive at random (Poisson-like) around `rate` per second.
#[derive(Clone, Copy)]
pub struct Bubbles {
    pub ph: [f32; 4],
    pub inc: [f32; 4],
    pub amp: [f32; 4],
    pub pan: [f32; 4],
    pub next: f32,
}
impl Bubbles {
    pub const ZERO: Bubbles = Bubbles { ph: [0.0; 4], inc: [0.0; 4], amp: [0.0; 4], pan: [0.0; 4], next: 0.0 };
    /// One stereo sample. `f`: centre frequency (Hz), `spread`: octaves either side,
    /// `dco`: per-sample amplitude decay, `chirp`: per-sample pitch multiplier (> 1 rises).
    #[inline(always)]
    #[allow(clippy::too_many_arguments)]
    pub fn run(&mut self, rng: &mut u32, rate: f32, f: f32, spread: f32, dco: f32, chirp: f32, isr: f32, sr: f32) -> (f32, f32) {
        self.next -= 1.0;
        if self.next <= 0.0 {
            let u = noise(rng) * 0.5 + 0.5;
            // with no rate (an envelope still opening), look again soon rather than in seconds
            self.next = if rate > 0.05 { (0.1 + 1.8 * u * u) * sr / rate } else { 0.01 * sr };
            if rate > 0.05 {
                // reuse the quietest slot: no bubble is ever cut while loud
                let mut k = 0;
                for j in 1..4 {
                    if self.amp[j] < self.amp[k] {
                        k = j;
                    }
                }
                let fr = f * exp2(spread * noise(rng));
                self.inc[k] = min(fr * isr, 0.45);
                self.ph[k] = 0.0;
                // smaller bubbles ring higher and softer
                self.amp[k] = (0.45 + 0.55 * (noise(rng) * 0.5 + 0.5)) * clamp(sqrt(f / max(fr, 1.0)), 0.45, 1.5);
                self.pan[k] = noise(rng) * 0.85;
            }
        }
        let mut l = 0.0;
        let mut r = 0.0;
        for k in 0..4 {
            let a = self.amp[k];
            if a < 1e-4 {
                continue;
            }
            let mut p = self.ph[k] + self.inc[k];
            if p >= 1.0 {
                p -= 1.0;
            }
            self.ph[k] = p;
            self.inc[k] = min(self.inc[k] * chirp, 0.45);
            let s = sin2pi(p) * a;
            self.amp[k] = a * dco;
            l += s * (1.0 - self.pan[k]);
            r += s * (1.0 + self.pan[k]);
        }
        (l * 0.5, r * 0.5)
    }
}

/// Per-sample multiplier that raises a pitch by `oct` octaves over `t` seconds.
pub fn chirp_coef(oct: f32, t: f32, sr: f32) -> f32 {
    exp2(oct / (max(t, 0.001) * sr))
}
