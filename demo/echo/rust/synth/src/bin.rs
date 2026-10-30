//! Binaural rendering of a point source (an "emitter") for headphones.
//!
//! Every in-world sound is mono at its source; the emitter places it around the listener's
//! head from (azimuth, elevation, distance):
//! - interaural time difference: Woodworth's spherical head, (a/c)(θ + sin θ) with θ the
//!   lateral angle (0.66 ms at the side), read as two fractional (4-point Hermite) taps of one
//!   delay line;
//! - interaural level difference and head shadow: Brown and Duda's one-pole/one-zero head
//!   model for each ear (the far ear loses up to 15 dB above ~2 kHz, the near ear gains up to
//!   5 dB; a source straight ahead stays flat), plus a small broadband difference;
//! - front/back: a high shelf (sources behind lose 8 dB above 4 kHz, the pinna's shadow, and
//!   sources in front gain a little presence); elevation: a pinna-like notch that climbs from
//!   ~4.5 kHz (below) to ~10 kHz (above) and fades out overhead, brighter above, darker below
//!   (the torso);
//! - distance: inverse-distance gain (from 0.3 m), air absorption (a low-pass that closes
//!   with distance: 14 kHz at 1 m, 6 kHz at 8 m, 2 kHz at 30 m), proximity inside 1 m (bass
//!   boost, presence, a stronger interaural level difference), and a reverb send that falls
//!   slower than the dry sound (far = wetter).
//! The direction is smoothed as a vector and the distance in log once per block; gains and
//! delays then ramp per sample, so creatures can move at 60 updates a second without zipper
//! noise (the delay ramps are the Doppler shift of a moving head).

use crate::dsp::*;
use crate::m::*;
use crate::voice::BLK;

/// Delay line per emitter (power of two): the largest ITD is 127 samples at 192 kHz.
pub const EL: usize = 256;
const EM: usize = EL - 1;
/// Head radius over the speed of sound (s).
const A_C: f32 = 0.0875 / 343.0;
/// Twice the head's corner frequency, 2c/a (rad/s).
const W0X2: f32 = 2.0 * 343.0 / 0.0875;
/// Closest distance (m): the inverse-distance gain stops at +10.5 dB.
pub const D_MIN: f32 = 0.3;
/// Minimum delay of both taps (samples), so the Hermite interpolation always has its neighbours.
const BASE: f32 = 2.0;

#[derive(Clone, Copy)]
pub struct Pos {
    /// Unit direction: x to the right, y up, z to the front.
    pub x: f32,
    pub y: f32,
    pub z: f32,
    /// Distance (m).
    pub d: f32,
}

impl Pos {
    /// From azimuth (radians, 0 ahead, +π/2 right), elevation (radians, + up) and distance (m).
    pub fn new(az: f32, el: f32, d: f32) -> Pos {
        let az = if az.is_finite() { az } else { 0.0 };
        let el = if el.is_finite() { clamp(el, -1.5707, 1.5707) } else { 0.0 };
        let d = if d.is_finite() { clamp(d, 0.05, 500.0) } else { 1.0 };
        let (sa, ca) = sincos(az);
        let (se, ce) = sincos(el);
        Pos { x: ce * sa, y: se, z: ce * ca, d }
    }
}

/// Everything the emitter derives from a position.
#[derive(Clone, Copy)]
struct Par {
    dl: f32,
    dr: f32,
    gl: f32,
    gr: f32,
    wl: f32,
    wr: f32,
    air: f32,
    shelf: f32,
    notch_hz: f32,
    notch: f32,
    prox: f32,
    al: f32,
    ar: f32,
}

fn params(p: &Pos, d: f32, sr: f32) -> Par {
    let lat = clamp(p.x, -1.0, 1.0);
    let al_ = abs(lat);
    // Woodworth: θ = asin|lat|, sin θ = |lat|
    let itd = A_C * (asin(al_) + al_) * sr;
    let (dl, dr) = if lat > 0.0 { (BASE + itd, BASE) } else { (BASE, BASE + itd) };
    // head shadow, ears at ±90°: α(θ) = 1.09 + 0.91 cos θ, normalised by α(90°) (front flat)
    let ar = clamp(1.0 + 0.835 * lat, 0.165, 1.8);
    let alf = clamp(1.0 - 0.835 * lat, 0.165, 1.8);
    let dd = max(d, D_MIN);
    let g = 1.0 / dd;
    // proximity inside 1 m
    let nf = clamp((1.0 - d) / 0.7, 0.0, 1.0);
    let near = 1.0 + (0.06 + 0.15 * nf) * al_;
    let far = (1.0 - 0.2 * al_) * (1.0 - 0.4 * nf * al_);
    let (gl, gr) = if lat > 0.0 { (g * far, g * near) } else { (g * near, g * far) };
    // a source straight ahead stays at the same level as before the head model
    // reverb send: falls as 1/sqrt(d) beyond 1 m (the dry sound as 1/d): far sounds are wetter
    let ws = 0.55 / sqrt(max(d, 1.0));
    let wl = ws * (1.0 - 0.35 * lat);
    let wr = ws * (1.0 + 0.35 * lat);
    // air absorption
    let air = min(18000.0 / (1.0 + dd * 0.25), 0.45 * sr);
    // front/back and elevation
    let back = smoothstep(0.0, 0.9, -p.z);
    let front = smoothstep(0.0, 0.9, p.z);
    let up = max(0.0, p.y);
    let down = max(0.0, -p.y);
    let shelf = -8.0 * back + 1.0 * front + 2.5 * up - 3.5 * down + 2.5 * nf;
    let en = asin(clamp(p.y, -1.0, 1.0)) * (2.0 / PI);
    let notch_hz = 7000.0 * exp2(0.62 * en);
    let notch = -7.0 * (1.0 - smoothstep(0.3, 0.85, en));
    let prox = 6.0 * nf;
    Par { dl, dr, gl, gr, wl, wr, air, shelf, notch_hz, notch, prox, al: alf, ar }
}

#[inline(always)]
fn hermite(xm1: f32, x0: f32, x1: f32, x2: f32, t: f32) -> f32 {
    let c1 = 0.5 * (x1 - xm1);
    let c2 = xm1 - 2.5 * x0 + 2.0 * x1 - 0.5 * x2;
    let c3 = 0.5 * (x2 - xm1) + 1.5 * (x0 - x1);
    ((c3 * t + c2) * t + c1) * t + x0
}

/// The sample written `d` samples before the last one (d >= 1), interpolated.
#[inline(always)]
fn read(line: &[f32; EL], w: usize, d: f32) -> f32 {
    let di = d as usize;
    let t = d - di as f32;
    let i0 = (w + EL - 1 - di) & EM;
    hermite(line[(i0 + 1) & EM], line[i0], line[(i0 + EL - 1) & EM], line[(i0 + EL - 2) & EM], t)
}

#[derive(Clone, Copy)]
pub struct Emitter {
    pub on: bool,
    /// Something (a voice, a pending layer, a loop) still feeds this emitter.
    pub used: bool,
    /// Blocks since the emitter was last used.
    pub quiet: u8,
    /// First block: start at the target, no ramps.
    pub fresh: bool,
    /// Owner tag (loop slot + 1, or 0 for one-shots).
    pub owner: u8,
    /// An ambient event of the level (music volume, music bus).
    pub amb: bool,
    pub tgt: Pos,
    pub cur: Pos,
    pub ld: f32,
    /// Input gain and its target (loop fades); the step is per sample.
    pub gin: f32,
    pub gin_t: f32,
    pub gin_s: f32,
    /// Position smoothing time (s).
    pub tau: f32,
    pub inp: [f32; BLK],
    pub inr: [f32; BLK],
    st: [f32; 6],
    air: f32,
    bq: [Bq; 3],
    hz: [f32; 4],
    /// Coefficients of the last position (recomputed only when it moves).
    cpos: [f32; 4],
    cp: Par,
    cc: [BqC; 3],
    ch: [f32; 6],
    pub w: usize,
    pub line: [f32; EL],
    /// Peak of the dry output in the last block (diagnostics).
    pub peak: f32,
}

impl Emitter {
    pub fn start(&mut self, p: Pos, owner: u8, tau: f32) {
        self.on = true;
        self.used = true;
        self.quiet = 0;
        self.fresh = true;
        self.owner = owner;
        self.amb = false;
        self.tgt = p;
        self.cur = p;
        self.ld = log2(max(p.d, 0.05));
        self.gin = 1.0;
        self.gin_t = 1.0;
        self.gin_s = 0.0;
        self.tau = tau;
        self.st = [0.0; 6];
        self.air = 0.0;
        self.cpos = [f32::MAX; 4];
        self.bq = [Bq { z1: 0.0, z2: 0.0 }; 3];
        self.hz = [0.0; 4];
        self.w = 0;
        self.line = [0.0; EL];
        self.inp = [0.0; BLK];
        self.inr = [0.0; BLK];
        self.peak = 0.0;
    }

    /// Fade the input to `g` over `t` seconds.
    pub fn fade(&mut self, g: f32, t: f32, sr: f32) {
        self.gin_t = g;
        self.gin_s = abs(g - self.gin) / max(t * sr, 1.0);
    }

    /// Renders this block: adds the two ears into (ol, or) and the reverb send into (wl, wr).
    #[allow(clippy::too_many_arguments)]
    pub fn process(&mut self, sr: f32, n: usize, ol: &mut [f32; BLK], or: &mut [f32; BLK], sl: &mut [f32; BLK], sr_: &mut [f32; BLK]) {
        // ---- the position, smoothed once per block
        let k = if self.fresh { 1.0 } else { 1.0 - exp(-(n as f32) / (max(self.tau, 0.001) * sr)) };
        let (tx, ty, tz) = (self.tgt.x, self.tgt.y, self.tgt.z);
        let mut x = self.cur.x + (tx - self.cur.x) * k;
        let mut y = self.cur.y + (ty - self.cur.y) * k;
        let mut z = self.cur.z + (tz - self.cur.z) * k;
        let len = sqrt(x * x + y * y + z * z);
        if len > 1e-3 {
            x /= len;
            y /= len;
            z /= len;
        } else {
            // straight through the head: keep the last direction for this block
            x = self.cur.x;
            y = self.cur.y;
            z = self.cur.z;
        }
        self.ld += (log2(max(self.tgt.d, 0.05)) - self.ld) * k;
        let d = exp2(self.ld);
        self.cur = Pos { x, y, z, d };
        // ---- parameters and filters (only when the source moved)
        let q = [x, y, z, self.ld];
        let moved = abs(q[0] - self.cpos[0]) + abs(q[1] - self.cpos[1]) + abs(q[2] - self.cpos[2]) + abs(q[3] - self.cpos[3]) > 2e-5;
        if moved {
            self.cpos = q;
            let p = params(&self.cur, d, sr);
            self.cp = p;
            self.cc[0] = BqC::hshelf(3800.0 / sr, p.shelf);
            self.cc[1] = BqC::peak(p.notch_hz / sr, 2.4, p.notch);
            self.cc[2] = if p.prox > 0.05 { BqC::lshelf(220.0 / sr, p.prox) } else { BqC::ID };
            let kk = 2.0 * sr;
            let den = 1.0 / (W0X2 + kk);
            self.ch = [(W0X2 + p.al * kk) * den, (W0X2 - p.al * kk) * den, (W0X2 + p.ar * kk) * den, (W0X2 - p.ar * kk) * den, (W0X2 - kk) * den, 1.0 - exp(-2.0 * PI * p.air / sr)];
        }
        let p = self.cp;
        let end = [p.dl, p.dr, p.gl, p.gr, p.wl, p.wr];
        if self.fresh {
            self.st = end;
            self.fresh = false;
        }
        let (c0, c1, c2) = (self.cc[0], self.cc[1], self.cc[2]);
        let prox = p.prox > 0.05;
        let [bl0, bl1, br0, br1, a1, aa] = self.ch;
        // ---- per sample
        let inv = 1.0 / n as f32;
        let s = self.st;
        let dd = [(end[0] - s[0]) * inv, (end[1] - s[1]) * inv, (end[2] - s[2]) * inv, (end[3] - s[3]) * inv, (end[4] - s[4]) * inv, (end[5] - s[5]) * inv];
        let (mut dl, mut dr, mut gl, mut gr, mut wl, mut wr) = (s[0], s[1], s[2], s[3], s[4], s[5]);
        let mut gin = self.gin;
        let (gt, gs) = (self.gin_t, self.gin_s);
        let mut w = self.w;
        let mut hz = self.hz;
        let mut peak = 0.0f32;
        for i in 0..n {
            if gin != gt {
                if gin < gt {
                    gin = min(gin + gs, gt);
                } else {
                    gin = max(gin - gs, gt);
                }
            }
            self.air += aa * (self.inp[i] * gin + DENORM - self.air);
            let mut v = self.air;
            v = self.bq[0].run(v, &c0);
            v = self.bq[1].run(v, &c1);
            if prox {
                v = self.bq[2].run(v, &c2);
            }
            self.line[w] = v;
            w = (w + 1) & EM;
            dl += dd[0];
            dr += dd[1];
            gl += dd[2];
            gr += dd[3];
            wl += dd[4];
            wr += dd[5];
            let xl = read(&self.line, w, dl);
            let xr = read(&self.line, w, dr);
            // head shadow (one pole, one zero per ear)
            let yl = bl0 * xl + bl1 * hz[0] - a1 * hz[1];
            hz[0] = xl;
            hz[1] = yl;
            let yr = br0 * xr + br1 * hz[2] - a1 * hz[3];
            hz[2] = xr;
            hz[3] = yr;
            let (l, r) = (yl * gl, yr * gr);
            ol[i] += l;
            or[i] += r;
            if i & 7 == 0 {
                let a = abs(l) + abs(r);
                if a > peak {
                    peak = a;
                }
            }
            let x = self.inr[i] * gin;
            sl[i] += x * wl;
            sr_[i] += x * wr;
        }
        self.gin = gin;
        self.w = w;
        for h in hz.iter_mut() {
            if abs(*h) < 1e-20 {
                *h = 0.0;
            }
        }
        self.hz = hz;
        self.st = end;
        self.peak = peak;
        for i in 0..n {
            self.inp[i] = 0.0;
            self.inr[i] = 0.0;
        }
    }
}
