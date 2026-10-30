// What the renderer draws, written straight into flat arrays the page hands
// to the GPU: one instance = 12 floats [x, y, angle, w, h, frame, flash, glow, r, g, b, a].
// `lit` sprites are lit by the scene's lights; `add` ones glow (added light).

use crate::math::*;
use crate::player::{drone_pos, up};
use crate::world::{pf, Game, S, H, W};

const HALF_PI: f32 = std::f32::consts::FRAC_PI_2;

#[inline]
#[allow(clippy::too_many_arguments)]
fn put(buf: &mut Vec<f32>, x: f32, y: f32, angle: f32, w: f32, h: f32, frame: S, flash: f32, glow: f32, c: Rgb, a: f32) {
    buf.extend_from_slice(&[x, y, angle, w, h, frame as u16 as f32, flash, glow, c.0, c.1, c.2, a]);
}

const WHITE: Rgb = Rgb(1.0, 1.0, 1.0);

impl Game {
    pub fn prepare(&mut self) {
        let mut lit = std::mem::take(&mut self.lit);
        let mut add = std::mem::take(&mut self.add);
        lit.clear();
        add.clear();
        let t = self.time;
        // Photosensitive mode: every blink below becomes steady or slow (under 3 flashes a second).
        let safe = crate::SAFE.load(std::sync::atomic::Ordering::Relaxed);

        // Dust motes, under everything: dim specks that light up inside the gas.
        let mut under = std::mem::take(&mut self.under);
        under.clear();
        let base = self.pal.accent.mix(WHITE, 0.55);
        let m = &self.motes;
        for i in 0..m.x.len() {
            let (x, y, z) = (m.x[i], m.y[i], m.z[i]);
            let (r, g, b) = self.fluid.dye_at(x, y);
            let gas = (r + g + b).min(2.0);
            let tw = 0.65 + 0.35 * (t * m.tw[i] + i as f32).sin();
            let a = (0.07 + 0.32 * gas) * z * tw;
            if a < 0.02 {
                continue;
            }
            let c = Rgb(base.0 * 0.5 + r * 1.6, base.1 * 0.5 + g * 1.6, base.2 * 0.5 + b * 1.6);
            let size = 1.6 + 2.2 * z;
            put(&mut under, x, y, 0.0, size, size, S::Lueur, 0.0, 1.0, c, a);
        }
        self.under = under;

        // Enemies, back to front.
        let mut order: Vec<(f32, usize)> = self.enemies.iter().enumerate().filter(|(_, e)| e.alive).map(|(i, e)| (e.z, i)).collect();
        order.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
        for &(_, i) in &order {
            let e = &self.enemies[i];
            let blink = if e.boss && e.invul > 0.0 && e.t > 3.0 { if safe { 0.75 } else { 0.5 + 0.5 * (t * 30.0).sin().abs() } } else { 1.0 };
            // Hit flash: a sharp pop on small ships, a brief blink on the big ones (rationed in damage()).
            let fl = (e.flash.max(0.0) / 0.08).min(1.0) * (if e.boss || e.kind == crate::enemies::k::BOSS { 0.3 } else if e.size >= 2 { 0.5 } else { 1.0 })
                * if safe { 0.4 } else { 1.0 };
            let w = if e.mirror { -e.w } else { e.w };
            let angle = match e.kind {
                crate::enemies::k::ASTEROIDE | crate::enemies::k::MINE => e.angle,
                _ => e.angle - HALF_PI,
            };
            if e.sprite == S::TourelleCanon || e.sprite == S::Tourelle {
                put(&mut lit, e.x, e.y, 0.0, e.w, e.h, S::Tourelle, fl, e.glow, WHITE, 1.0);
                put(&mut lit, e.x, e.y, e.angle - HALF_PI, 10.0, 22.0, S::TourelleCanon, fl, e.glow, WHITE, 1.0);
                continue;
            }
            put(&mut lit, e.x, e.y, angle, w, e.h, e.sprite, fl, e.glow * blink, e.tint, e.alpha);
            // The shield frigate's shield, in front of it while it is up.
            if e.kind == crate::enemies::k::GARDIEN && e.armor > 0.5 {
                let c = self.pal.accent;
                put(&mut add, e.x, e.y + 22.0, 0.0, 86.0, 44.0, S::Bouclier, 0.0, 0.0, c, 0.42 + 0.08 * (t * 5.0 + e.x).sin());
            }
            // A soft glow under the big ones.
            if e.boss {
                let c = self.pal.accent;
                put(&mut add, e.x, e.y, 0.0, e.w * 1.8, e.h * 1.8, S::Lueur, 0.0, 0.0, c, 0.18 + 0.06 * (t * 2.0).sin());
            }
        }

        // Pickups: each inside a thin ring that breathes. No enemy bullet ever wears one, so what is
        // to be picked up never looks like what is to be dodged, whatever the colours.
        for p in &self.pickups {
            let bob = (t * 4.0 + p.x).sin() * 1.5;
            let breathe = 1.0 + 0.16 * (t * 5.0 + p.x * 0.7).sin();
            match p.kind {
                0 => {
                    put(&mut add, p.x, p.y + bob, 0.0, 15.0 * breathe, 15.0 * breathe, S::Onde, 0.0, 0.0, hex(0x9effd0), 0.75);
                    put(&mut add, p.x, p.y + bob, 0.0, 9.0, 9.0, S::Lueur, 0.0, 0.0, hex(0x6effb8), 0.25);
                    put(&mut add, p.x, p.y + bob, 0.0, 7.0, 7.0, S::OrbeXp, 0.0, 1.0, WHITE, 1.0);
                }
                1 => {
                    put(&mut add, p.x, p.y + bob, 0.0, 21.0 * breathe, 21.0 * breathe, S::Onde, 0.0, 0.0, hex(0xb0f2ff), 0.7);
                    put(&mut add, p.x, p.y, 0.0, 14.0, 14.0, S::Lueur, 0.0, 0.0, hex(0x7fe8ff), 0.22);
                    put(&mut lit, p.x, p.y + bob, t * 2.0 + p.x, 10.0, 12.0, S::Cristal, 0.0, 1.5, WHITE, 1.0);
                }
                2 => {
                    put(&mut add, p.x, p.y + bob, 0.0, 30.0 * breathe, 30.0 * breathe, S::Onde, 0.0, 0.0, hex(0x7fff9f), 0.8);
                    put(&mut add, p.x, p.y, 0.0, 26.0, 26.0, S::Lueur, 0.0, 0.0, hex(0x5fff8f), 0.35);
                    put(&mut lit, p.x, p.y + bob, 0.0, 16.0, 16.0, S::Reparation, 0.0, 1.5, WHITE, 1.0);
                }
                _ => {
                    put(&mut add, p.x, p.y + bob, 0.0, 30.0 * breathe, 30.0 * breathe, S::Onde, 0.0, 0.0, hex(0xffc070), 0.8);
                    put(&mut add, p.x, p.y, 0.0, 26.0, 26.0, S::Lueur, 0.0, 0.0, hex(0xffa040), 0.35);
                    put(&mut lit, p.x, p.y + bob, 0.0, 16.0, 16.0, S::BombeBonus, 0.0, 1.5, WHITE, 1.0);
                }
            }
        }

        // The player.
        let p = &self.player;
        if p.alive && !p.hidden {
            let blink = if p.invul > 0.0 && !self.attract { if safe { 0.6 + 0.25 * (t * 5.0).sin() } else if (t * 24.0).sin() > 0.0 { 1.0 } else { 0.35 } } else { 1.0 };
            let col = p.color();
            let od = p.od_time > 0.0;
            if od {
                put(&mut add, p.x, p.y, 0.0, 90.0, 90.0, S::Lueur, 0.0, 0.0, hex(0xffd27a), 0.35 + 0.1 * (t * 10.0).sin());
            }
            let sq = 1.0 - 0.16 * p.bank.abs();
            put(&mut lit, p.x, p.y, p.bank * 0.12, 36.0 * sq, 42.0, p.sprite(), 0.0, if od { 2.0 } else { 1.2 }, WHITE, blink);
            // The hitbox, small and bright, so the player knows what counts.
            put(&mut add, p.x, p.y, 0.0, p.hitbox * 3.2, p.hitbox * 3.2, S::Lueur, 0.0, 0.0, WHITE, 0.9 * blink);
            if p.shield > 0 {
                put(&mut add, p.x, p.y, t, 58.0, 58.0, S::Bouclier, 0.0, 0.0, hex(0x7fb8ff), 0.35 + 0.08 * p.shield as f32);
            }
            let n = p.lv[up::DRONES] as usize;
            for i in 0..n {
                let (dx, dy) = drone_pos(p, i, n);
                put(&mut lit, p.x + dx, p.y + dy, 0.0, 12.0, 12.0, S::DroneAllie, 0.0, 1.5, WHITE, 1.0);
                put(&mut add, p.x + dx, p.y + dy + 6.0, 0.0, 10.0, 10.0, S::Lueur, 0.0, 0.0, col, 0.6);
            }
            let blades = p.lv[up::ORBITE] as usize;
            if blades > 0 {
                for k in 0..(blades + 1) {
                    let a = p.orbit + TAU * k as f32 / (blades + 1) as f32;
                    let (bx, by) = (p.x + a.cos() * 44.0, p.y + a.sin() * 44.0);
                    put(&mut add, bx, by, a, 16.0, 16.0, S::EclatLumiere, 0.0, 0.0, col, 0.6);
                    put(&mut add, bx, by, 0.0, 10.0, 10.0, S::Plasma, 0.0, 1.0, col.mix(WHITE, 0.5), 1.0);
                }
            }
            // The laser beam.
            if p.laser_len > 0.0 {
                let lvl = p.lv[up::LASER] as f32;
                let wdt = 6.0 + 2.0 * lvl;
                let y = p.y - 22.0 - p.laser_len / 2.0;
                let flick = if safe { 0.9 } else { 0.85 + 0.15 * (t * 50.0).sin() };
                // A thinner, dimmer halo: at full level the beam's glow used to wash the screen out.
                put(&mut add, p.x, y, 0.0, wdt * 2.6, p.laser_len + 30.0, S::Lueur, 0.0, 0.0, col, 0.3 * flick);
                put(&mut add, p.x, y, 0.0, wdt * 0.8, p.laser_len, S::TirRail, 0.0, 1.0, col.mix(WHITE, 0.7), flick);
                if p.laser_hit {
                    put(&mut add, p.x, p.y - 22.0 - p.laser_len, t * 9.0, 26.0, 26.0, S::EclatLumiere, 0.0, 0.0, col.mix(WHITE, 0.5), 0.9);
                }
            }
        }

        // Player bullets. A stacked ship fires hundreds: the more there are, the softer each glows,
        // so they never add up to a white sheet over the enemy bullets.
        let dim = (70.0 / (self.pb.len() as f32).max(70.0)).sqrt();
        for b in &self.pb {
            let a = b.vy.atan2(b.vx) + HALF_PI;
            put(&mut add, b.x, b.y, a, b.w * 2.6, b.h * 1.6, S::Lueur, 0.0, 0.0, b.col, 0.35 * dim);
            let c = if b.crit { Rgb(1.0, 0.95, 0.6) } else { b.col.mix(WHITE, 0.35) };
            put(&mut add, b.x, b.y, a, b.w, b.h, b.sprite, 0.0, 1.0, c, 0.45 + 0.55 * dim);
        }

        // Enemy bullets: a dark backing, a coloured halo and a bright core. When the screen is full,
        // the halos soften (hundreds of them added up to a white haze); the cores stay as bright.
        let n = self.eb.n;
        let halo = (160.0 / (n as f32).max(160.0)).sqrt();
        for i in 0..n {
            let (x, y) = (self.eb.x[i], self.eb.y[i]);
            let c = self.eb.col[i];
            let s = self.eb.size[i];
            let a = self.eb.vy[i].atan2(self.eb.vx[i]) - HALF_PI;
            let spr = self.eb.sprite[i];
            let rot = if spr == S::BalleEtoile { self.eb.life[i] * 6.0 } else { a };
            let fade = clamp(self.eb.life[i] * 8.0, 0.0, 1.0);
            // A soft dark backing keeps them readable over the bright gas.
            put(&mut lit, x, y, 0.0, s * 2.2, s * 2.2, S::Lueur, 0.0, 0.0, Rgb(0.0, 0.0, 0.0), 0.75 * fade);
            put(&mut add, x, y, 0.0, s * 2.3, s * 2.3, S::Lueur, 0.0, 0.0, c, 0.5 * fade * halo);
            put(&mut add, x, y, rot, s, if spr == S::BalleAiguille { s * 1.4 } else { s }, spr, 0.0, 1.0, c.mix(WHITE, 0.55), fade);
        }

        // Enemy lasers: a thin warning line, then the beam.
        for l in &self.lasers {
            let (s, c) = l.angle.sin_cos();
            let mid = (l.x + c * l.len / 2.0, l.y + s * l.len / 2.0);
            let rot = l.angle - HALF_PI;
            if l.t < l.charge {
                let k = l.t / l.charge;
                let blinkl = if safe { 0.4 + 0.6 * k } else { 0.4 + 0.6 * (t * 30.0).sin().abs() * k };
                put(&mut add, mid.0, mid.1, rot, 2.0 + 2.0 * k, l.len, S::TirRail, 0.0, 1.0, l.col, 0.5 * blinkl);
                put(&mut add, l.x, l.y, t * 4.0, 24.0 * k, 24.0 * k, S::EclatLumiere, 0.0, 0.0, l.col, k);
            } else {
                let fade = clamp((l.charge + l.dur - l.t) * 6.0, 0.0, 1.0);
                put(&mut add, mid.0, mid.1, rot, l.width * 3.0, l.len, S::Lueur, 0.0, 0.0, l.col, 0.45 * fade);
                put(&mut add, mid.0, mid.1, rot, l.width, l.len, S::TirRail, 0.0, 1.0, l.col.mix(WHITE, 0.7), fade);
                put(&mut add, l.x, l.y, t * 6.0, 40.0, 40.0, S::EclatLumiere, 0.0, 0.0, l.col.mix(WHITE, 0.4), fade);
            }
        }

        // Black holes: a ring of light around the dark (the darkness is drawn in post).
        for h in &self.holes {
            let k = (h.t / 0.4).min(1.0) * (1.0 - ((h.t - h.dur + 0.5) / 0.5).max(0.0));
            let r = h.r * k;
            put(&mut add, h.x, h.y, t * 3.0, r * 2.6, r * 2.6, S::Onde, 0.0, 0.0, hex(0xb07aff), 0.8);
            put(&mut add, h.x, h.y, -t * 2.0, r * 3.6, r * 3.6, S::Lueur, 0.0, 0.0, hex(0x6a2aff), 0.35);
        }

        // Chain lightning: jagged lines.
        // Live wires between enemies: thick, jittering lightning.
        for l in &self.links {
            let steps = 8;
            let (mut px, mut py) = (l.x0, l.y0);
            let mut r = Rng::new((l.x0 * 7.0 + l.y1 * 11.0 + (t * 24.0).floor()) as u64);
            for s in 1..=steps {
                let k = s as f32 / steps as f32;
                let (mut nx, mut ny) = (lerp(l.x0, l.x1, k), lerp(l.y0, l.y1, k));
                if s < steps {
                    nx += r.range(-5.0, 5.0);
                    ny += r.range(-5.0, 5.0);
                }
                let (mx, my) = ((px + nx) / 2.0, (py + ny) / 2.0);
                let seg = len(nx - px, ny - py);
                let ang = (ny - py).atan2(nx - px) - HALF_PI;
                put(&mut add, mx, my, ang, l.width * 3.0, seg + 8.0, S::Lueur, 0.0, 0.0, l.col, 0.55);
                put(&mut add, mx, my, ang, l.width * 0.6, seg + 2.0, S::TirRail, 0.0, 1.0, l.col.mix(WHITE, 0.6), 1.0);
                px = nx;
                py = ny;
            }
        }
        for a in &self.arcs {
            let steps = 6;
            let mut px = a.x0;
            let mut py = a.y0;
            let mut r = Rng::new((a.x0 * 13.0 + a.y1 * 7.0 + (t * 30.0).floor()) as u64);
            for s in 1..=steps {
                let k = s as f32 / steps as f32;
                let (mut nx, mut ny) = (lerp(a.x0, a.x1, k), lerp(a.y0, a.y1, k));
                if s < steps {
                    nx += r.range(-9.0, 9.0);
                    ny += r.range(-9.0, 9.0);
                }
                let (mx, my) = ((px + nx) / 2.0, (py + ny) / 2.0);
                let l = len(nx - px, ny - py);
                let ang = (ny - py).atan2(nx - px) - HALF_PI;
                put(&mut add, mx, my, ang, 3.0, l, S::TirRail, 0.0, 1.0, a.col.mix(WHITE, 0.5), a.t * 5.0);
                put(&mut add, mx, my, ang, 10.0, l + 6.0, S::Lueur, 0.0, 0.0, a.col, a.t * 2.0);
                px = nx;
                py = ny;
            }
        }

        // Particles.
        let pp = &self.parts;
        for i in 0..pp.n {
            let k = (pp.life[i] / pp.max[i]).max(0.0);
            let size = lerp(pp.s1[i], pp.s0[i], k);
            let mut alpha = pp.alpha[i] * k.min(1.0);
            if pp.flags[i] & pf::FADE_IN != 0 {
                alpha *= ((1.0 - k) * 5.0).min(1.0);
            }
            if pp.flags[i] & pf::ADD != 0 {
                if pp.flags[i] & pf::STRETCH != 0 {
                    let sp = len(pp.vx[i], pp.vy[i]);
                    let a = pp.vy[i].atan2(pp.vx[i]) - HALF_PI;
                    put(&mut add, pp.x[i], pp.y[i], a, size, size * (2.0 + sp * 0.03), pp.sprite[i], 0.0, 1.0, pp.col[i], alpha);
                } else {
                    put(&mut add, pp.x[i], pp.y[i], pp.rot[i], size, size, pp.sprite[i], 0.0, 1.0, pp.col[i], alpha);
                }
            } else {
                put(&mut lit, pp.x[i], pp.y[i], pp.rot[i], size, size, pp.sprite[i], 0.0, 0.6, pp.col[i], (k * 3.0).min(1.0));
            }
        }

        self.lit = lit;
        self.add = add;

        // Lights: the strongest ones.
        let mut ls: Vec<_> = self.lights.iter().map(|l| (l.k * (l.life / l.max).max(0.0), *l)).collect();
        ls.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
        self.light_out.clear();
        for (k, l) in ls.iter().take(16) {
            self.light_out.extend_from_slice(&[l.x, l.y, l.r, l.col.0, l.col.1, l.col.2, *k, 0.0]);
        }
        self.wave_out.clear();
        for w in self.waves.iter().take(8) {
            let k = w.t / w.max;
            self.wave_out.extend_from_slice(&[w.x, w.y, w.size * (1.0 - (1.0 - k).powi(3)), w.strength * (1.0 - k)]);
        }
        let _ = (W, H);
    }
}
