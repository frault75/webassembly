//! Small, fast math for the audio thread (no libm: everything here is a few multiply-adds),
//! and a seeded random generator.

pub const PI: f32 = core::f32::consts::PI;

#[inline(always)]
pub fn floor(x: f32) -> f32 {
    let t = x as i32 as f32;
    if t > x {
        t - 1.0
    } else {
        t
    }
}
#[inline(always)]
pub fn nearest(x: f32) -> f32 {
    floor(x + 0.5)
}
#[inline(always)]
pub fn abs(x: f32) -> f32 {
    f32::from_bits(x.to_bits() & 0x7fff_ffff)
}
#[inline(always)]
pub fn min(a: f32, b: f32) -> f32 {
    if a < b {
        a
    } else {
        b
    }
}
#[inline(always)]
pub fn max(a: f32, b: f32) -> f32 {
    if a > b {
        a
    } else {
        b
    }
}
#[inline(always)]
pub fn clamp(x: f32, lo: f32, hi: f32) -> f32 {
    if x < lo {
        lo
    } else if x > hi {
        hi
    } else {
        x
    }
}
#[inline(always)]
pub fn lerp(a: f32, b: f32, t: f32) -> f32 {
    a + (b - a) * t
}

/// 2^x, relative error ~3e-6 (0.005 cent).
#[inline(always)]
pub fn exp2(x: f32) -> f32 {
    let x = clamp(x, -125.0, 125.0);
    let xi = nearest(x);
    let f = x - xi;
    let p = 1.0
        + f * (core::f32::consts::LN_2
            + f * (0.240_226_5 + f * (0.055_504_11 + f * (0.009_618_129 + f * 0.001_333_355_8))));
    f32::from_bits(((xi as i32 + 127) as u32) << 23) * p
}
#[inline(always)]
pub fn exp(x: f32) -> f32 {
    exp2(x * core::f32::consts::LOG2_E)
}
pub fn log2(x: f32) -> f32 {
    if !(x > 1e-30) {
        return -100.0;
    }
    let b = x.to_bits();
    let e = ((b >> 23) & 0xff) as i32 - 127;
    let m = f32::from_bits((b & 0x007f_ffff) | 0x3f80_0000);
    let t = (m - 1.0) / (m + 1.0);
    let t2 = t * t;
    let ln = 2.0 * t * (1.0 + t2 * (0.333_333_34 + t2 * (0.2 + t2 * (0.142_857_15 + t2 * 0.111_111_11))));
    e as f32 + ln * core::f32::consts::LOG2_E
}
pub fn powf(a: f32, b: f32) -> f32 {
    exp2(b * log2(a))
}
pub fn sqrt(x: f32) -> f32 {
    if !(x > 0.0) {
        return 0.0;
    }
    let mut y = f32::from_bits((x.to_bits() >> 1) + 0x1fbd_1df5);
    y = 0.5 * (y + x / y);
    y = 0.5 * (y + x / y);
    0.5 * (y + x / y)
}

/// asin(x) for x in [-1, 1], error < 7e-5 rad (Abramowitz and Stegun 4.4.45).
pub fn asin(x: f32) -> f32 {
    let a = abs(clamp(x, -1.0, 1.0));
    let r = core::f32::consts::FRAC_PI_2 - sqrt(1.0 - a) * (1.570_728_8 + a * (-0.212_114_4 + a * (0.074_261_0 - a * 0.018_729_3)));
    if x < 0.0 {
        -r
    } else {
        r
    }
}
/// sin and cos of an angle in radians.
#[inline(always)]
pub fn sincos(a: f32) -> (f32, f32) {
    let p = a * (0.5 / PI);
    (sin2pi(p), cos2pi(p))
}
pub fn smoothstep(a: f32, b: f32, x: f32) -> f32 {
    let t = clamp((x - a) / (b - a), 0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

/// sin(2πp) for any p; error < 4e-6.
#[inline(always)]
pub fn sin2pi(p: f32) -> f32 {
    let mut x = p - nearest(p);
    if x > 0.25 {
        x = 0.5 - x
    } else if x < -0.25 {
        x = -0.5 - x
    }
    let y = x * core::f32::consts::TAU;
    let y2 = y * y;
    y * (1.0 + y2 * (-0.166_666_67 + y2 * (0.008_333_334 + y2 * (-0.000_198_412_7 + y2 * 0.000_002_755_732))))
}
#[inline(always)]
pub fn cos2pi(p: f32) -> f32 {
    sin2pi(p + 0.25)
}
/// tan(πx) for x in [0, 0.49].
#[inline(always)]
pub fn tan_pi(x: f32) -> f32 {
    sin2pi(x * 0.5) / cos2pi(x * 0.5)
}
/// Padé tanh: exact at ±3, smooth saturation, monotonic.
#[inline(always)]
pub fn tanh(x: f32) -> f32 {
    let x = clamp(x, -3.0, 3.0);
    let x2 = x * x;
    x * (27.0 + x2) / (27.0 + 9.0 * x2)
}
pub fn mtof(m: f32) -> f32 {
    440.0 * exp2((m - 69.0) * (1.0 / 12.0))
}
/// Decibels to gain.
pub fn db(d: f32) -> f32 {
    exp2(d * 0.166_096_4)
}
/// Per-sample multiplier that decays by 60 dB in `t` seconds.
pub fn decay_coef(t: f32, sr: f32) -> f32 {
    exp(-6.907_755 / (max(t, 0.0005) * sr))
}
/// One-pole smoothing coefficient for a time constant `t` seconds.
pub fn smooth_coef(t: f32, sr: f32) -> f32 {
    1.0 - exp(-1.0 / (max(t, 0.00002) * sr))
}
/// Equal-power pan: p in [-1, 1] -> (left, right).
pub fn pan_gains(p: f32) -> (f32, f32) {
    let a = (clamp(p, -1.0, 1.0) + 1.0) * 0.125; // quarter turn
    (cos2pi(a), sin2pi(a))
}

pub fn hash(mut x: u32) -> u32 {
    x ^= x >> 16;
    x = x.wrapping_mul(0x7feb_352d);
    x ^= x >> 15;
    x = x.wrapping_mul(0x846c_a68b);
    x ^= x >> 16;
    x
}

#[derive(Clone, Copy)]
pub struct Rng(pub u32);
impl Rng {
    pub fn new(seed: u32) -> Rng {
        let mut s = hash(seed ^ 0x9e37_79b9);
        if s == 0 {
            s = 0x1234_5678
        }
        Rng(s)
    }
    #[inline(always)]
    pub fn next(&mut self) -> u32 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 17;
        x ^= x << 5;
        self.0 = x;
        x
    }
    /// [0, 1)
    #[inline(always)]
    pub fn f(&mut self) -> f32 {
        (self.next() >> 8) as f32 * (1.0 / 16_777_216.0)
    }
    /// [-1, 1)
    #[inline(always)]
    pub fn bi(&mut self) -> f32 {
        self.f() * 2.0 - 1.0
    }
    pub fn int(&mut self, n: u32) -> u32 {
        if n == 0 {
            return 0;
        }
        ((self.next() as u64 * n as u64) >> 32) as u32
    }
    pub fn chance(&mut self, p: f32) -> bool {
        self.f() < p
    }
}

/// White noise from a 32-bit state, [-1, 1).
#[inline(always)]
pub fn noise(s: &mut u32) -> f32 {
    let mut x = *s;
    x ^= x << 13;
    x ^= x >> 17;
    x ^= x << 5;
    *s = x;
    (x as i32) as f32 * (1.0 / 2_147_483_648.0)
}
