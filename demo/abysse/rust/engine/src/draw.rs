// What the renderer draws, written straight into flat arrays the page hands to
// the GPU. One instance is 16 floats:
//   [x, y, angle, w, h, frame, flash, glow, r, g, b, a, shade, depth, 0, 0]
// `shade` is how much of the lamp reaches the sprite (rock casts shadows);
// `depth` > 0 pushes it into the distance (parallax and haze).
// `lit` sprites take the lamp and the lights; `add` ones are light themselves.

use crate::life::{Kind, LEVIATHAN, SPECIES};
use crate::math::*;
use crate::sprites::{S, SUB_SPRITES};
use crate::terrain::{UNITS_PER_M, W};
use crate::world::{item, pf, Game};

const WHITE: Rgb = Rgb(1.0, 1.0, 1.0);

#[inline]
#[allow(clippy::too_many_arguments)]
fn put(buf: &mut Vec<f32>, x: f32, y: f32, angle: f32, w: f32, h: f32, frame: S, flash: f32, glow: f32, c: Rgb, a: f32, shade: f32, depth: f32) {
    buf.extend_from_slice(&[x, y, angle, w, h, frame as u16 as f32, flash, glow, c.0, c.1, c.2, a, shade, depth, 0.0, 0.0]);
}

// A side-view sprite pointing along (dx, dy): its angle and which way it faces.
#[inline]
fn orient(dx: f32, dy: f32, max_tilt: f32) -> (f32, f32) {
    let f = if dx >= 0.0 { 1.0 } else { -1.0 };
    let a = clamp(dy.atan2(dx * f), -max_tilt, max_tilt) * f;
    (a, f)
}

impl Game {
    // How much of the lamp reaches a point: rock in between casts a soft shadow.
    fn lamp_vis(&self, x: f32, y: f32) -> f32 {
        let lamp = self.lamp_state();
        if !lamp.on {
            return 0.0;
        }
        let (dx, dy) = (x - lamp.x, y - lamp.y);
        let l = len(dx, dy);
        if l > lamp.range * 1.2 {
            return 0.0;
        }
        if l < 8.0 {
            return 1.0;
        }
        let mut vis: f32 = 1.0;
        let mut t = 6.0;
        while t < l - 6.0 {
            let d = self.terrain.sdf(lamp.x + dx * t / l, lamp.y + dy * t / l);
            if d < 0.0 {
                return 0.0;
            }
            vis = vis.min(4.0 * d / t);
            t += d.max(4.0);
        }
        clamp(vis, 0.0, 1.0)
    }

    pub fn prepare(&mut self) {
        let mut lit = std::mem::take(&mut self.lit);
        let mut add = std::mem::take(&mut self.add);
        let mut back = std::mem::take(&mut self.back);
        lit.clear();
        add.clear();
        back.clear();
        let t = self.time;
        let (cx, cy) = (self.cam_x, self.cam_y);
        let near = |x: f32, y: f32, r: f32| (x - cx).abs() < 360.0 + r && (y - cy).abs() < 620.0 + r;

        // The support ship at the surface.
        if cy < 900.0 {
            let bob = (t * 0.8).sin() * 1.5;
            put(&mut lit, W / 2.0 + 30.0, -3.5 + bob, (t * 0.5).sin() * 0.01, 180.0, 70.0, S::Navire, 0.0, 1.0, WHITE, 1.0, 0.0, 0.0);
        }

        // Things on the rock.
        for p in self.props.iter() {
            if !p.alive || !near(p.x, p.y, 120.0) {
                continue;
            }
            let shade = self.lamp_vis(p.x, p.y - p.h * 0.5);
            if p.kind == 3 {
                // Kelp: a swaying chain of segments, bent by the current.
                let (mut x, mut y) = (p.x, p.y);
                let mut a = p.angle;
                for k in 0..p.segs {
                    let (fu, _) = self.fluid.velocity_at(x, y);
                    let bend = (t * 0.9 + p.phase + k as f32 * 0.45).sin() * 0.09 * (1.0 + k as f32 * 0.12) + clamp(fu * 0.004, -0.15, 0.15);
                    a += bend;
                    let a = clamp(a, -1.2, 1.2);
                    // Segments grow a little wider toward the middle of the stalk and overlap.
                    let kk = k;
                    let k = 1.2 + 0.3 * ((kk as f32 / p.segs.max(1) as f32) * std::f32::consts::PI).sin();
                    // Every other segment is mirrored, as the art expects.
                    let mirror = if kk % 2 == 0 { 1.0 } else { -1.0 };
                    put(&mut lit, x, y, a, p.w * k * mirror, p.h * 1.12, S::AlgueSeg, 0.0, 0.4, p.tint, 1.0, shade, 0.0);
                    x += a.sin() * p.h;
                    y -= a.cos() * p.h;
                }
                continue;
            }
            let sway = if matches!(p.sprite, S::Anemone | S::Herbe | S::CorailEventail) { (t * 1.3 + p.phase).sin() * 0.05 } else { 0.0 };
            let mut glow = p.glow;
            let mut tint = p.tint;
            if p.kind == 2 && p.open >= 1.0 {
                glow = 0.2;
                tint = Rgb(0.7, 0.65, 0.6);
            }
            if p.kind == 5 && p.open >= 1.0 {
                glow = 0.0;
            }
            put(&mut lit, p.x, p.y, p.angle + sway, p.w, p.h, p.sprite, 0.0, glow, tint, 1.0, shade, 0.0);
            // Halos of the glowing ones.
            let halo = match p.sprite {
                S::CristalBleu => Some((Rgb(0.3, 0.7, 1.0), 0.35)),
                S::CristalVert => Some((Rgb(0.35, 1.0, 0.55), 0.35)),
                S::CristalRouge => Some((Rgb(1.0, 0.3, 0.35), 0.35)),
                S::CristalOr => Some((Rgb(1.0, 0.8, 0.35), 0.45)),
                S::Artefact => Some((Rgb(0.55, 0.85, 1.0), 0.55)),
                S::Cheminee => Some((Rgb(1.0, 0.45, 0.15), 0.45)),
                S::Huitre if p.open < 1.0 => Some((Rgb(1.0, 0.95, 0.85), 0.2)),
                S::Coffre if p.open < 1.0 => Some((Rgb(1.0, 0.85, 0.45), 0.12)),
                _ => None,
            };
            if let Some((col, a)) = halo {
                let pulse = 0.8 + 0.2 * (t * 2.0 + p.phase).sin();
                let (hx, hy) = if p.sprite == S::Cheminee { (p.x, p.y - p.h * 0.95) } else { (p.x - p.angle.sin() * p.h * 0.4, p.y - p.angle.cos() * p.h * 0.4) };
                put(&mut add, hx, hy, 0.0, p.w * 3.2, p.w * 3.2, S::Lueur, 0.0, 0.0, col, a * pulse, 1.0, 0.0);
            }
        }

        // Schools.
        for i in 0..self.fish.x.len() {
            let (x, y) = (self.fish.x[i], self.fish.y[i]);
            if !near(x, y, 20.0) {
                continue;
            }
            let s = &self.schools[self.fish.school[i] as usize];
            let sp = SPECIES[s.species as usize];
            let (a, f) = orient(self.fish.vx[i], self.fish.vy[i], 0.5);
            let wiggle = (self.fish.phase[i]).sin() * 0.08;
            let tint = if s.variant == 1 { Rgb(1.0, 0.98, 0.95) } else { s.tint };
            let glow = if s.variant == 2 { 2.5 } else { 1.0 };
            let shade = if (x - self.sub.x).abs() < 320.0 && (y - self.sub.y).abs() < 320.0 { self.lamp_vis(x, y) } else { 0.0 };
            // Drawn a little larger than life so a school reads on a phone.
            put(&mut lit, x, y, a + wiggle, sp.w * 1.3 * f, sp.h * 1.3, sp.sprite, 0.0, glow, tint, 1.0, shade, 0.0);
            if sp.lum != 0 && (i % 3 == 0) {
                put(&mut add, x, y, 0.0, sp.w * 2.0, sp.w * 2.0, S::Lueur, 0.0, 0.0, hex(sp.lum), 0.12 * glow, 1.0, 0.0);
            }
        }

        // Creatures, the small ones first.
        let mut order: Vec<(f32, usize)> = self.creatures.iter().enumerate().filter(|(_, c)| near(c.x, c.y, 200.0)).map(|(i, c)| (SPECIES[c.species as usize].w * c.size, i)).collect();
        order.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
        for &(_, i) in order.iter() {
            let c = &self.creatures[i];
            let sp = SPECIES[c.species as usize];
            let tint = match c.variant {
                1 => Rgb(1.25, 1.2, 1.2),
                _ => WHITE,
            };
            let glow = sp.glow.max(0.6) * if c.variant == 2 { 2.4 } else { 1.0 } * if c.stun > 0.0 { 0.3 } else { 1.0 };
            let flash = if c.stun > 0.0 { 0.25 + 0.25 * (t * 20.0).sin().abs() } else { 0.0 };
            let shade = self.lamp_vis(c.x, c.y);
            let (w, h) = (sp.w * c.size, sp.h * c.size);
            // Segments, tail first.
            if !c.segs.is_empty() {
                let n = c.segs.len();
                for k in (0..n).rev() {
                    let (sx, sy) = c.segs[k];
                    let (px, py) = if k == 0 { (c.x, c.y) } else { c.segs[k - 1] };
                    let (a, f) = orient(px - sx, py - sy, 1.3);
                    let last = k == n - 1;
                    let spr = if last { sp.tail } else { sp.seg };
                    let taper = if c.species == LEVIATHAN { 1.0 - 0.06 * k as f32 } else { 1.0 - 0.025 * k as f32 };
                    let (sw, sh) = if c.species == LEVIATHAN {
                        if last { (60.0, 34.0) } else { (64.0 * taper, 46.0 * taper) }
                    } else if c.species == 16 {
                        (8.0, 8.0)
                    } else {
                        (8.0, 6.0 * taper)
                    };
                    let k2 = c.size;
                    put(&mut lit, sx, sy, a + (t * 2.0 - k as f32 * 0.5).sin() * 0.06, sw * k2 * f, sh * k2, spr, flash, glow, tint, 1.0, self.lamp_vis(sx, sy), 0.0);
                }
            }
            let (a, f) = match sp.kind {
                Kind::Fixed => (0.0, 1.0),
                Kind::Floor => {
                    let (nx, ny) = self.terrain.normal(c.x, c.y);
                    ((nx).atan2(-ny), c.facing)
                }
                Kind::Drift => (((c.phase * 1.6).sin()) * 0.08, 1.0),
                _ => {
                    let (a, _) = orient(c.vx, c.vy, if c.species == LEVIATHAN { 0.7 } else { 0.55 });
                    (a, c.facing)
                }
            };
            // Drifters breathe: the bell squeezes and opens.
            let (bw, bh) = if sp.kind == Kind::Drift {
                let p = (c.phase * 1.6).sin();
                (w * (1.0 + 0.06 * p), h * (1.0 - 0.05 * p))
            } else {
                (w, h)
            };
            let sway = if sp.kind == Kind::Fixed { (t * 1.2 + c.phase).sin() * 0.06 } else { 0.0 };
            put(&mut lit, c.x, c.y, a + sway, bw * f, bh, sp.sprite, flash, glow, tint, 1.0, shade, 0.0);
            // The anglerfish's lure.
            if c.species == 19 {
                let (lx, ly) = (c.x + f * 11.4 * c.size, c.y - 7.6 * c.size);
                let pulse = 0.7 + 0.3 * (c.phase * 3.0).sin();
                put(&mut add, lx, ly, 0.0, 26.0, 26.0, S::Lueur, 0.0, 0.0, hex(0x8fffd0), 0.7 * pulse, 1.0, 0.0);
            }
            if sp.lum != 0 && sp.kind != Kind::School {
                put(&mut add, c.x, c.y, 0.0, w * 2.6, w * 2.6, S::Lueur, 0.0, 0.0, hex(sp.lum), 0.14 * glow, 1.0, 0.0);
            }
            if c.variant == 2 {
                put(&mut add, c.x, c.y, 0.0, w * 3.0, w * 3.0, S::Lueur, 0.0, 0.0, Rgb(0.6, 0.9, 1.0), 0.35, 1.0, 0.0);
            }
        }

        // Flares.
        for fl in self.flares.iter() {
            let flick = 0.85 + 0.15 * (t * 31.0 + fl.x).sin();
            put(&mut lit, fl.x, fl.y, t * 3.0, 6.0, 6.0, S::Fusee, 0.0, 3.0, WHITE, 1.0, 1.0, 0.0);
            put(&mut add, fl.x, fl.y, 0.0, 70.0, 70.0, S::Lueur, 0.0, 0.0, Rgb(1.0, 0.3, 0.22), 0.9 * flick, 1.0, 0.0);
            put(&mut add, fl.x, fl.y, 0.0, 16.0, 16.0, S::Lueur, 0.0, 0.0, Rgb(1.0, 0.85, 0.7), 1.0, 1.0, 0.0);
        }

        // The sub.
        let s = &self.sub;
        if s.alive || self.state != 2 || self.end_t < 6.0 {
            let f = if s.facing >= 0.0 { 1.0 } else { -1.0 };
            let face = s.facing.abs().max(0.25) * f;
            let spr = SUB_SPRITES[(s.sprite as usize).min(4)];
            let dark = if self.state == 2 { 0.4 } else { 1.0 };
            let (c, sn) = (s.pitch.cos(), s.pitch.sin());
            let (ox, oy) = (s.prop_off.0 * f, s.prop_off.1);
            let (px, py) = (s.x + ox * c - oy * sn * f, s.y + ox * sn + oy * c);
            let spin = (s.prop_spin).sin();
            put(&mut lit, px, py, s.pitch, 5.0 * spin.abs().max(0.2) * f, 12.0, S::Helice, 0.0, 0.6, Rgb(dark, dark, dark), 1.0, 1.0, 0.0);
            put(&mut lit, s.x, s.y, s.pitch, s.w * face, s.h, spr, (s.invul > 0.0 && self.state == 0) as u8 as f32 * 0.3 * (t * 25.0).sin().abs(), if self.state == 2 { 0.0 } else { 1.0 }, Rgb(dark, dark, dark), 1.0, 1.0, 0.0);
            if s.lamp_on && s.energy > 0.0 && s.alive {
                let (lx, ly) = s.lamp_origin();
                put(&mut add, lx, ly, 0.0, 14.0, 14.0, S::Lueur, 0.0, 0.0, Rgb(1.0, 0.95, 0.85), 0.8, 1.0, 0.0);
                put(&mut add, lx, ly, s.lamp_angle, 46.0, 5.0, S::Lueur, 0.0, 0.0, Rgb(1.0, 0.9, 0.75), 0.25, 1.0, 0.0);
            }
            if s.drilling {
                let (tx, ty) = (s.x + f * s.w * 0.55, s.y);
                put(&mut add, tx, ty, 0.0, 34.0, 34.0, S::Lueur, 0.0, 0.0, Rgb(1.0, 0.7, 0.35), 0.6, 1.0, 0.0);
            }
            if s.boost > 0.0 {
                put(&mut add, px - f * 10.0, py, 0.0, 40.0, 18.0, S::Lueur, 0.0, 0.0, Rgb(0.5, 0.8, 1.0), 0.6, 1.0, 0.0);
            }
        }

        // The scan in progress: a ring that closes on the creature.
        if s.scan_p > 0.02 && s.scan_species >= 0.0 {
            let sp = SPECIES[s.scan_species as usize];
            let size = sp.w.max(sp.h) * 1.6 + 26.0;
            let k = s.scan_p;
            put(&mut add, s.scan_x, s.scan_y, t * 1.5, size * (1.6 - 0.6 * k), size * (1.6 - 0.6 * k), S::Onde, 0.0, 0.0, Rgb(0.5, 1.0, 0.9), 0.35 + 0.4 * k, 1.0, 0.0);
        }

        // Sonar echoes.
        for b in self.blips.iter() {
            let col = match b.kind {
                1 => Rgb(1.0, 0.82, 0.35),
                2 => Rgb(0.4, 0.9, 1.0),
                3 => Rgb(1.0, 0.3, 0.25),
                _ => Rgb(0.75, 0.95, 1.0),
            };
            let a = (b.t / 3.5).min(1.0) * (0.6 + 0.4 * (t * 6.0).sin().abs());
            put(&mut add, b.x, b.y, 0.0, 22.0, 22.0, S::Onde, 0.0, 0.0, col, a * 0.8, 1.0, 0.0);
            put(&mut add, b.x, b.y, 0.0, 10.0, 10.0, S::Lueur, 0.0, 0.0, col, a, 1.0, 0.0);
        }

        // Plankton, glowing where the water moves.
        for i in 0..self.plankton.x.len() {
            let g = self.plankton.glow[i];
            if g < 0.03 {
                continue;
            }
            let (x, y) = (self.plankton.x[i], self.plankton.y[i]);
            put(&mut add, x, y, 0.0, 5.0, 5.0, S::Lueur, 0.0, 0.0, Rgb(0.35, 0.85, 1.0), g * 0.9, 1.0, 0.0);
        }

        // Particles.
        let pp = &self.parts;
        for i in 0..pp.n {
            if !near(pp.x[i], pp.y[i], 60.0) {
                continue;
            }
            let k = (pp.life[i] / pp.max[i]).max(0.0);
            let size = lerp(pp.s1[i], pp.s0[i], k);
            let alpha = pp.alpha[i] * (k * 3.0).min(1.0);
            if pp.flags[i] & pf::ADD != 0 {
                if pp.flags[i] & pf::STRETCH != 0 {
                    let sp = len(pp.vx[i], pp.vy[i]);
                    let a = pp.vy[i].atan2(pp.vx[i]) - std::f32::consts::FRAC_PI_2;
                    put(&mut add, pp.x[i], pp.y[i], a, size, size * (2.0 + sp * 0.03), pp.sprite[i], 0.0, 1.0, pp.col[i], alpha, 1.0, 0.0);
                } else {
                    put(&mut add, pp.x[i], pp.y[i], pp.rot[i], size, size, pp.sprite[i], 0.0, 1.0, pp.col[i], alpha, 1.0, 0.0);
                }
            } else {
                let shade = if pp.sprite[i] == S::Bulle { 1.0 } else { 0.6 };
                put(&mut lit, pp.x[i], pp.y[i], pp.rot[i], size, size, pp.sprite[i], 0.0, 0.5, pp.col[i], alpha, shade, 0.0);
            }
        }

        self.lit = lit;
        self.add = add;
        self.back = back;

        // Lights: the strongest near the camera.
        let mut ls: Vec<_> = self.lights.iter().filter(|l| (l.x - cx).abs() < 520.0 && (l.y - cy).abs() < 760.0).map(|l| (l.k * l.r, *l)).collect();
        ls.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
        self.light_out.clear();
        for (_, l) in ls.iter().take(24) {
            self.light_out.extend_from_slice(&[l.x, l.y, l.r, l.col.0, l.col.1, l.col.2, l.k, 0.0]);
        }
        self.wave_out.clear();
        for w in self.waves.iter().take(4) {
            let k = w.t / w.max;
            self.wave_out.extend_from_slice(&[w.x, w.y, w.range * (1.0 - (1.0 - k).powi(2)), 1.0 - k]);
        }
        let _ = (UNITS_PER_M, item::COFFRE);
    }
}
