//! The space around the listener: early reflections and a late reverb that follow
//! `room(size, damping)`.
//!
//! The listener stands off-centre in a box whose proportions follow its size: a narrow, long,
//! low corridor at 2 m, a room at 6 m, a vast and high hall at 25 m. The early reflections are
//! the image sources of that box up to the third order, each with its own delay, interaural
//! delay and level per ear: the flutter between the two walls of a corridor, the floor and the
//! near walls of a room, the late and distinct slaps of a hall. The late reverb is an 8-line
//! feedback delay network whose line lengths follow the mean free path of the box (short and
//! dense in a corridor, long and grainy in a hall) and whose decay follows the size and the
//! damping (0: bare stone rings, 1: soft, absorbing). There are two such spaces: a new size
//! feeds the new one while the tail of the old one dies on its own, so walking from a hall into
//! a corridor sounds like it does in a real place. A damping change alone applies in place.

use crate::dsp::*;
use crate::m::*;
use crate::voice::BLK;

pub const NT: usize = 24;
const C: f32 = 343.0;
/// Longest early reflection kept (s).
const ER_MAX: f32 = 0.24;
/// Largest scale of the late network (line lengths up to 74 ms x 2.5).
const K_MAX: f32 = 2.5;
const K_MIN: f32 = 0.2;
const A_C: f32 = 0.0875 / 343.0;

#[derive(Clone, Copy)]
pub struct Tap {
    pub dl: usize,
    pub dr: usize,
    /// Level per ear before the wall losses (1/path, interaural difference).
    pub bl: f32,
    pub br: f32,
    pub gl: f32,
    pub gr: f32,
    pub ord: u8,
}

pub struct Space {
    pub taps: [Tap; NT],
    pub nt: usize,
    pub lines: [Line; 8],
    pub len: [f32; 8],
    pub g: [f32; 8],
    pub lp: [f32; 8],
    pub damp: f32,
    pub ap: [Allpass; 4],
    pub pre: usize,
    pub lfo: f32,
    pub lfo_inc: f32,
    pub lfo_dep: f32,
    /// Output of the early reflections, input of the late network, output of the late
    /// network: current values, targets and per-sample steps.
    pub er: f32,
    pub er_t: f32,
    pub er_s: f32,
    pub inj: f32,
    pub inj_t: f32,
    pub inj_s: f32,
    pub out: f32,
    pub out_t: f32,
    pub out_s: f32,
    pub elp: [f32; 2],
    pub ea: f32,
    pub size: f32,
    pub dmp: f32,
    pub rt: f32,
    pub live: bool,
    /// Seconds of tail left once the input is closed.
    pub tail: f32,
    pub late: f32,
    pub mfp: f32,
}

pub struct Room {
    pub sr: f32,
    pub inm: Line,
    pub inl: Line,
    pub inr: Line,
    pub sp: [Space; 2],
    pub cur: usize,
    pub want_size: f32,
    pub want_damp: f32,
    pub since: f32,
    pub hp: [f32; 2],
    pub hpa: f32,
    /// Overall levels (early, late).
    pub ger: f32,
    pub glate: f32,
    pub switches: u32,
}

fn box_of(size: f32) -> (f32, f32, f32) {
    let w = size;
    let l = size * (1.2 + 3.0 * exp(-size / 4.0));
    let h = clamp(1.4 + 0.55 * size, 2.3, 16.0);
    (w, h, l)
}

/// Decay time (s, -60 dB) for a size (m) and a damping (0..1).
pub fn rt60(size: f32, damping: f32) -> f32 {
    clamp(0.35 * powf(max(size, 0.5), 0.8) * (1.0 - 0.62 * damping), 0.2, 9.0)
}

/// Wall reflection factor (pressure) for a damping.
fn refl(damping: f32) -> f32 {
    sqrt(1.0 - clamp(0.06 + 0.5 * damping, 0.0, 0.95))
}

impl Space {
    fn alloc(&mut self, a: &mut Arena, sr: f32) {
        let s48 = sr / 48000.0;
        for i in 0..8 {
            let n = (FDN_MS[i] * K_MAX * 0.001 * sr) as usize + 48;
            self.lines[i] = a.line(n);
        }
        for i in 0..4 {
            let n = (AP_MS[i] * 2.0 * 0.001 * sr) as usize + 4;
            self.ap[i] = Allpass { line: a.line(n), d: n - 2, g: if i < 2 { 0.7 } else { 0.62 } };
        }
        self.lfo_inc = 0.37 / sr;
        self.lfo_dep = 6.0 * s48;
    }

    fn clear(&mut self) {
        for l in self.lines.iter_mut() {
            for i in 0..l.len {
                unsafe { *l.p.add(i) = 0.0 };
            }
        }
        for ap in self.ap.iter_mut() {
            for i in 0..ap.line.len {
                unsafe { *ap.line.p.add(i) = 0.0 };
            }
        }
        self.lp = [0.0; 8];
        self.elp = [0.0; 2];
    }

    /// Builds the reflections and the late network for a size; clears the lines.
    fn configure(&mut self, size: f32, damping: f32, sr: f32) {
        self.clear();
        let (w, h, l) = box_of(size);
        let (px, py, pz) = (0.42 * w, min(1.65, 0.7 * h), 0.38 * l);
        // image sources up to the third order (the source is at the listener: a clap, a step)
        let mut taps = [Tap { dl: 0, dr: 0, bl: 0.0, br: 0.0, gl: 0.0, gr: 0.0, ord: 0 }; NT];
        let mut time = [f32::MAX; NT];
        let mut nt = 0usize;
        let img = |m: i32, s: i32, len: f32, p: f32| -> (f32, i32) {
            let xi = 2.0 * m as f32 * len + s as f32 * p;
            let o = if s == 1 { 2 * m.abs() } else { (2 * m - 1).abs() };
            (xi - p, o)
        };
        for mx in -2..=2 {
            for sx in [1, -1] {
                let (vx, ox) = img(mx, sx, w, px);
                if ox > 3 {
                    continue;
                }
                for my in -2..=2 {
                    for sy in [1, -1] {
                        let (vy, oy) = img(my, sy, h, py);
                        if ox + oy > 3 {
                            continue;
                        }
                        for mz in -2..=2 {
                            for sz in [1, -1] {
                                let (vz, oz) = img(mz, sz, l, pz);
                                let ord = ox + oy + oz;
                                if ord == 0 || ord > 3 {
                                    continue;
                                }
                                let path = sqrt(vx * vx + vy * vy + vz * vz);
                                let t = path / C;
                                if t > ER_MAX {
                                    continue;
                                }
                                // keep the NT earliest
                                let mut k = nt;
                                if nt == NT {
                                    if t >= time[NT - 1] {
                                        continue;
                                    }
                                    k = NT - 1;
                                } else {
                                    nt += 1;
                                }
                                while k > 0 && time[k - 1] > t {
                                    time[k] = time[k - 1];
                                    taps[k] = taps[k - 1];
                                    k -= 1;
                                }
                                time[k] = t;
                                let lat = clamp(vx / max(path, 1e-3), -1.0, 1.0);
                                let al = abs(lat);
                                let itd = A_C * (asin(al) + al) * sr;
                                let base = t * sr;
                                let g = min(1.0 / max(path, 1.0), 0.55);
                                let far = 1.0 - 0.45 * al;
                                let (dl, dr) = if lat > 0.0 { (base + itd, base) } else { (base, base + itd) };
                                let (bl, br) = if lat > 0.0 { (g * far, g) } else { (g, g * far) };
                                taps[k] = Tap { dl: dl as usize + 1, dr: dr as usize + 1, bl, br, gl: 0.0, gr: 0.0, ord: ord as u8 };
                            }
                        }
                    }
                }
            }
        }
        self.taps = taps;
        self.nt = nt;
        // late network: line lengths follow the mean free path 4V/S
        let v = w * h * l;
        let s = 2.0 * (w * h + w * l + h * l);
        let mfp = 4.0 * v / s;
        self.mfp = mfp;
        let k = clamp(mfp / 4.3, K_MIN, K_MAX);
        for i in 0..8 {
            self.len[i] = min(FDN_MS[i] * k * 0.001 * sr, (self.lines[i].len - 24) as f32);
        }
        let ka = clamp(k, 0.5, 2.0);
        for i in 0..4 {
            let d = (AP_MS[i] * ka * 0.001 * sr) as usize + 1;
            self.ap[i].d = d.min(self.ap[i].line.len - 2);
        }
        self.pre = ((0.5 * mfp / C) * sr) as usize + 1;
        self.size = size;
        self.rt = 0.0;
        self.set_damping(damping, sr);
        // the tail is what tells a vast hall: it grows with the size (a corridor is told by its
        // flutter, the early reflections)
        self.late = if k < 1.0 { 1.0 + 0.36 * (1.0 - k) } else { min(1.0 + 0.5 * (k - 1.0), 2.0) };
    }

    /// Decay, damping and wall losses for the current size.
    fn set_damping(&mut self, damping: f32, sr: f32) {
        self.dmp = damping;
        let rt = rt60(self.size, damping);
        self.rt = rt;
        for i in 0..8 {
            self.g[i] = exp2(-9.965_784 * self.len[i] / (sr * rt));
        }
        let dhz = 10500.0 * (1.0 - 0.78 * damping);
        self.damp = 1.0 - exp(-2.0 * PI * dhz / sr);
        let ehz = 14000.0 * (1.0 - 0.7 * damping);
        self.ea = 1.0 - exp(-2.0 * PI * ehz / sr);
        let r = refl(damping);
        for t in self.taps.iter_mut().take(self.nt) {
            let f = powf(r, t.ord as f32);
            t.gl = t.bl * f;
            t.gr = t.br * f;
        }
    }
}

#[inline(always)]
fn ramp(x: &mut f32, t: f32, s: f32) {
    if *x != t {
        if *x < t {
            *x = min(*x + s, t);
        } else {
            *x = max(*x - s, t);
        }
    }
}

impl Room {
    pub fn init(&mut self, a: &mut Arena, sr: f32) {
        self.sr = sr;
        let n = ((ER_MAX + 0.08) * sr) as usize + 512;
        self.inm = a.line(n);
        self.inl = a.line(((0.08 * sr) as usize) + 64);
        self.inr = a.line(((0.08 * sr) as usize) + 64);
        for s in self.sp.iter_mut() {
            s.alloc(a, sr);
            s.live = false;
            s.er = 0.0;
            s.inj = 0.0;
            s.out = 0.0;
        }
        self.hpa = 1.0 - exp(-2.0 * PI * 85.0 / sr);
        self.ger = 1.0;
        self.glate = 0.55;
        self.want_size = 6.0;
        self.want_damp = 0.3;
        self.cur = 0;
        let s = &mut self.sp[0];
        s.configure(6.0, 0.3, sr);
        s.live = true;
        s.er = 1.0;
        s.er_t = 1.0;
        s.inj = 1.0;
        s.inj_t = 1.0;
        s.out = 1.0;
        s.out_t = 1.0;
        self.since = 10.0;
    }

    pub fn request(&mut self, size: f32, damping: f32) {
        if size.is_finite() {
            self.want_size = clamp(size, 1.0, 60.0);
        }
        if damping.is_finite() {
            self.want_damp = clamp(damping, 0.0, 1.0);
        }
    }

    pub fn rt(&self) -> f32 {
        self.sp[self.cur].rt
    }
    pub fn size(&self) -> f32 {
        self.sp[self.cur].size
    }

    /// Once per block: switch spaces when the size changed enough, follow the damping.
    pub fn control(&mut self, n: usize) {
        let sr = self.sr;
        let dt = n as f32 / sr;
        self.since += dt;
        let cur = self.cur;
        let o = 1 - cur;
        let csize = self.sp[cur].size;
        let ratio = self.want_size / max(csize, 0.1);
        if (ratio > 1.12 || ratio < 1.0 / 1.12) && self.since > 0.3 {
            let other = &mut self.sp[o];
            if other.live && other.out > 0.0 {
                // still ringing from an earlier switch: cut it quickly, switch next blocks
                other.out_t = 0.0;
                other.out_s = 1.0 / (0.1 * sr);
                other.er_t = 0.0;
                other.er_s = 1.0 / (0.05 * sr);
                other.inj_t = 0.0;
                other.inj_s = 1.0 / (0.05 * sr);
            } else {
                other.configure(self.want_size, self.want_damp, sr);
                other.live = true;
                other.er = 0.0;
                other.er_t = 1.0;
                other.er_s = 1.0 / (0.25 * sr);
                other.inj = 0.0;
                other.inj_t = 1.0;
                other.inj_s = 1.0 / (0.25 * sr);
                other.out = 1.0;
                other.out_t = 1.0;
                let c = &mut self.sp[cur];
                c.er_t = 0.0;
                c.er_s = 1.0 / (0.25 * sr);
                c.inj_t = 0.0;
                c.inj_s = 1.0 / (0.25 * sr);
                c.tail = c.rt * 1.05 + 0.3;
                self.cur = o;
                self.since = 0.0;
                self.switches += 1;
            }
        } else if abs(self.want_damp - self.sp[cur].dmp) > 0.004 {
            // in place, a little at a time (no clicks)
            let c = &mut self.sp[cur];
            let step = 1.5 * dt;
            let d = clamp(self.want_damp - c.dmp, -step, step);
            let nd = c.dmp + d;
            c.set_damping(nd, sr);
        }
        // the old space: retire it once its tail has died (or once its output is cut)
        let c = &mut self.sp[1 - self.cur];
        if c.live {
            if c.inj == 0.0 && c.er == 0.0 {
                c.tail -= dt;
                if c.tail <= 0.0 || c.out == 0.0 {
                    c.live = false;
                    c.out = 0.0;
                }
            }
        }
    }

    /// Wet input (il, ir) to reverberated output added to (ol, or).
    pub fn process(&mut self, il: &[f32; BLK], ir: &[f32; BLK], ol: &mut [f32; BLK], or: &mut [f32; BLK], n: usize) {
        let (ger, glate) = (self.ger, self.glate);
        for i in 0..n {
            // low cut on the send (no booming)
            self.hp[0] += self.hpa * (il[i] - self.hp[0]);
            self.hp[1] += self.hpa * (ir[i] - self.hp[1]);
            let xl = il[i] - self.hp[0] + DENORM;
            let xr = ir[i] - self.hp[1] + DENORM;
            self.inm.write(0.5 * (xl + xr));
            self.inl.write(xl);
            self.inr.write(xr);
            let mut l = 0.0;
            let mut r = 0.0;
            for s in self.sp.iter_mut() {
                if !s.live {
                    continue;
                }
                ramp(&mut s.er, s.er_t, s.er_s);
                ramp(&mut s.inj, s.inj_t, s.inj_s);
                ramp(&mut s.out, s.out_t, s.out_s);
                // early reflections
                let mut el = 0.0;
                let mut er = 0.0;
                if s.er > 0.0 {
                    for t in s.taps.iter().take(s.nt) {
                        el += self.inm.tap(t.dl) * t.gl;
                        er += self.inm.tap(t.dr) * t.gr;
                    }
                }
                s.elp[0] += s.ea * (el - s.elp[0]);
                s.elp[1] += s.ea * (er - s.elp[1]);
                let (el, er) = (s.elp[0] * s.er, s.elp[1] * s.er);
                l += el * ger;
                r += er * ger;
                // late network, fed by the pre-delayed input and by the reflections themselves
                let mut fl = self.inl.tap(s.pre) * s.inj + el * 0.35 + DENORM;
                let mut fr = self.inr.tap(s.pre) * s.inj + er * 0.35 + DENORM;
                fl = s.ap[0].run(fl);
                fl = s.ap[1].run(fl);
                fr = s.ap[2].run(fr);
                fr = s.ap[3].run(fr);
                s.lfo += s.lfo_inc;
                if s.lfo >= 1.0 {
                    s.lfo -= 1.0;
                }
                let m = sin2pi(s.lfo) * s.lfo_dep;
                let mut d = [0.0f32; 8];
                let mut y = [0.0f32; 8];
                for k in 0..8 {
                    d[k] = match k {
                        0 => s.lines[0].tapf(s.len[0] + m),
                        5 => s.lines[5].tapf(s.len[5] - m),
                        _ => s.lines[k].tap(s.len[k] as usize),
                    };
                }
                mix8(&mut d, &mut s.lp, &mut y, s.damp, &s.g);
                for k in 0..4 {
                    s.lines[k].write(y[k] + fl);
                    s.lines[k + 4].write(y[k + 4] + if k & 1 == 0 { fr } else { -fr });
                }
                let o = s.out * s.late * glate;
                l += (d[0] + d[2] - d[4] + d[6]) * 0.35 * o;
                r += (d[1] + d[3] + d[5] - d[7]) * 0.35 * o;
            }
            ol[i] += l;
            or[i] += r;
        }
        for s in self.sp.iter_mut() {
            for v in s.lp.iter_mut() {
                if abs(*v) < 1e-20 {
                    *v = 0.0;
                }
            }
        }
    }
}
