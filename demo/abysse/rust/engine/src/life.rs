// The living ocean: 28 species, each with its depths, its size, how it moves
// and how it answers the lamp. Schools are flocks of up to a few thousand fish
// (boids on a grid); the others are individuals with their own small minds:
// drifters, crawlers, hunters that stalk the light, the anglerfish's lure, and
// the leviathan.

use crate::math::*;
use crate::sprites::S;
use crate::terrain::{UNITS_PER_M, W};
use crate::world::{ev, pf, Game};

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Kind {
    School,
    Solo,
    Drift,
    Chain,
    Floor,
    Fixed,
    Lure,
    Hunter,
    Apex,
}

#[derive(Clone, Copy)]
pub struct Species {
    pub sprite: S,
    pub seg: S,
    pub tail: S,
    pub segs: u8,
    pub kind: Kind,
    pub m0: f32,
    pub m1: f32,
    pub w: f32,
    pub h: f32,
    pub speed: f32,
    pub light: f32, // -1 flees the lamp, +1 is drawn to it
    pub bite: f32,  // hull damage of a bite or a sting
    pub scan: f32,  // seconds in the lamp to scan it
    pub weight: f32,
    pub glow: f32,
    pub lum: u32, // colour of its own light, 0 = none
    pub school: (u16, u16),
    pub hunts: bool,
}

const fn sp(sprite: S, kind: Kind, m0: f32, m1: f32, w: f32, h: f32, speed: f32, light: f32, bite: f32, scan: f32, weight: f32, glow: f32, lum: u32) -> Species {
    Species { sprite, seg: sprite, tail: sprite, segs: 0, kind, m0, m1, w, h, speed, light, bite, scan, weight, glow, lum, school: (0, 0), hunts: false }
}

const fn school(s: Species, a: u16, b: u16) -> Species {
    let mut s = s;
    s.school = (a, b);
    s
}

const fn chain(s: Species, seg: S, tail: S, n: u8) -> Species {
    let mut s = s;
    s.seg = seg;
    s.tail = tail;
    s.segs = n;
    s
}

const fn hunter(s: Species) -> Species {
    let mut s = s;
    s.hunts = true;
    s
}

pub const SPECIES: [Species; 28] = [
    school(sp(S::PoissonCorail, Kind::School, 0.0, 120.0, 8.0, 5.0, 75.0, -0.3, 0.0, 0.9, 3.0, 0.0, 0), 25, 60),
    sp(S::PoissonAnge, Kind::Solo, 0.0, 110.0, 12.0, 13.0, 40.0, 0.0, 0.0, 1.2, 1.4, 0.0, 0),
    sp(S::Hippocampe, Kind::Solo, 5.0, 130.0, 7.0, 13.0, 12.0, 0.0, 0.0, 1.5, 0.8, 0.0, 0),
    sp(S::Tortue, Kind::Solo, 0.0, 260.0, 34.0, 22.0, 34.0, 0.0, 0.0, 2.0, 0.6, 0.0, 0),
    sp(S::Raie, Kind::Solo, 10.0, 320.0, 44.0, 18.0, 50.0, 0.0, 0.0, 2.0, 0.6, 0.0, 0),
    hunter(sp(S::Barracuda, Kind::Hunter, 20.0, 220.0, 32.0, 8.0, 150.0, 0.4, 8.0, 1.6, 0.5, 0.0, 0)),
    school(sp(S::Sardine, Kind::School, 120.0, 520.0, 7.0, 3.0, 95.0, -0.5, 0.0, 0.9, 3.0, 0.0, 0), 60, 160),
    sp(S::MeduseLune, Kind::Drift, 140.0, 650.0, 16.0, 22.0, 12.0, 0.0, 4.0, 1.4, 1.6, 0.6, 0x5fe8e0),
    sp(S::Nautile, Kind::Solo, 200.0, 800.0, 13.0, 12.0, 18.0, 0.0, 0.0, 1.6, 0.7, 0.0, 0),
    sp(S::Calmar, Kind::Solo, 160.0, 700.0, 26.0, 10.0, 80.0, -1.0, 0.0, 1.8, 0.8, 0.0, 0),
    hunter(sp(S::Requin, Kind::Hunter, 180.0, 950.0, 64.0, 22.0, 155.0, 0.3, 18.0, 2.4, 0.35, 0.0, 0)),
    sp(S::Merou, Kind::Solo, 150.0, 500.0, 28.0, 16.0, 30.0, 0.0, 0.0, 1.6, 0.6, 0.0, 0),
    school(sp(S::Lanterne, Kind::School, 500.0, 1300.0, 9.0, 4.0, 80.0, 0.8, 0.0, 1.0, 3.0, 1.0, 0x6fb8ff), 30, 90),
    school(sp(S::PoissonHache, Kind::School, 600.0, 1400.0, 10.0, 9.0, 60.0, -0.4, 0.0, 1.1, 2.0, 0.8, 0xb8e0ff), 12, 40),
    sp(S::CalmarVampire, Kind::Solo, 700.0, 2000.0, 24.0, 16.0, 45.0, -0.6, 0.0, 2.2, 0.8, 1.0, 0x4f8fff),
    sp(S::MeduseCouronne, Kind::Drift, 600.0, 1600.0, 18.0, 18.0, 10.0, 0.0, 6.0, 1.6, 1.3, 1.2, 0xff4a5a),
    chain(sp(S::SiphonoTete, Kind::Chain, 800.0, 2200.0, 10.0, 10.0, 14.0, 0.0, 6.0, 2.5, 0.7, 1.2, 0x5fffe0), S::SiphonoSeg, S::SiphonoSeg, 22),
    hunter(sp(S::RequinLutin, Kind::Hunter, 700.0, 1900.0, 54.0, 16.0, 135.0, 0.4, 20.0, 2.4, 0.35, 0.0, 0)),
    school(sp(S::Crevette, Kind::School, 1200.0, 2600.0, 6.0, 3.0, 70.0, 0.5, 0.0, 0.9, 2.5, 1.2, 0x5fe8ff), 30, 80),
    hunter(sp(S::Baudroie, Kind::Lure, 1300.0, 3700.0, 28.0, 22.0, 170.0, 0.0, 22.0, 2.0, 0.7, 1.0, 0x8fffd0)),
    hunter(chain(sp(S::DragonTete, Kind::Chain, 1200.0, 2900.0, 14.0, 8.0, 120.0, 0.3, 12.0, 2.0, 0.5, 1.0, 0xff3040), S::DragonSeg, S::DragonSeg, 8)),
    sp(S::Isopode, Kind::Floor, 1300.0, 4000.0, 18.0, 10.0, 12.0, 0.0, 0.0, 1.8, 1.0, 0.0, 0),
    sp(S::PoulpeDumbo, Kind::Solo, 1500.0, 4000.0, 20.0, 18.0, 25.0, 0.2, 0.0, 2.2, 0.8, 0.0, 0),
    sp(S::VerTube, Kind::Fixed, 1200.0, 3200.0, 6.0, 22.0, 0.0, 0.0, 0.0, 1.2, 0.0, 0.0, 0),
    sp(S::PoissonFantome, Kind::Solo, 2500.0, 4000.0, 22.0, 10.0, 40.0, 0.0, 0.0, 2.4, 1.0, 0.6, 0xc8d8ff),
    sp(S::Holothurie, Kind::Floor, 2500.0, 4000.0, 16.0, 7.0, 6.0, 0.0, 0.0, 1.6, 0.9, 0.0, 0),
    sp(S::MeduseGeante, Kind::Drift, 2500.0, 4000.0, 46.0, 64.0, 10.0, 0.0, 10.0, 3.5, 0.3, 1.0, 0xb08cff),
    hunter(chain(sp(S::LeviathanTete, Kind::Apex, 2000.0, 4000.0, 90.0, 56.0, 175.0, 0.3, 45.0, 5.0, 0.0, 1.0, 0x6fe0ff), S::LeviathanSeg, S::LeviathanQueue, 8)),
];

pub const LEVIATHAN: u8 = 27;
pub const VER_TUBE: u8 = 23;

pub mod st {
    pub const ROAM: u8 = 0;
    pub const STALK: u8 = 1;
    pub const ATTACK: u8 = 2;
    pub const RETREAT: u8 = 3;
}

#[derive(Clone)]
pub struct Creature {
    pub species: u8,
    pub variant: u8, // 0 common, 1 albino, 2 luminous, 3 giant
    pub x: f32,
    pub y: f32,
    pub vx: f32,
    pub vy: f32,
    pub heading: f32,
    pub facing: f32,
    pub size: f32,
    pub state: u8,
    pub t: f32,
    pub timer: f32,
    pub tx: f32,
    pub ty: f32,
    pub stun: f32,
    pub scanned: bool,
    pub segs: Vec<(f32, f32)>,
    pub phase: f32,
    pub alive: bool,
}

pub struct Fish {
    pub x: Vec<f32>,
    pub y: Vec<f32>,
    pub vx: Vec<f32>,
    pub vy: Vec<f32>,
    pub school: Vec<u16>,
    pub phase: Vec<f32>,
}

#[derive(Clone)]
pub struct School {
    pub species: u8,
    pub variant: u8,
    pub tint: Rgb,
    pub cx: f32,
    pub cy: f32,
    pub tx: f32,
    pub ty: f32,
    pub count: u32,
    pub scanned: bool,
    pub alive: bool,
    pub retarget: f32,
}

const TINTS: [u32; 8] = [0xffd25a, 0x5fd0ff, 0xff8a5a, 0xa0ff8a, 0xff6ab0, 0xfff0d0, 0x8a9cff, 0xffb347];

pub fn variant_size(v: u8) -> f32 {
    if v == 3 {
        1.7
    } else {
        1.0
    }
}

// Picks a species for a depth (weights, then the depth band).
pub fn pick_species(rng: &mut Rng, m: f32, kinds: &[Kind]) -> Option<u8> {
    let mut w = [0.0f32; 28];
    for (i, s) in SPECIES.iter().enumerate() {
        if m >= s.m0 && m <= s.m1 && kinds.contains(&s.kind) {
            // Fewer at the edges of their band.
            let edge = smoothstep(0.0, 40.0, m - s.m0) * smoothstep(0.0, 40.0, s.m1 - m);
            w[i] = s.weight * (0.25 + 0.75 * edge);
        }
    }
    let total: f32 = w.iter().sum();
    if total <= 0.0 {
        return None;
    }
    Some(rng.weighted(&w) as u8)
}

impl Game {
    // Keeps the ocean around the camera alive: new schools and creatures appear out of sight, far ones go.
    pub fn populate(&mut self, dt: f32) {
        self.spawn_t -= dt;
        let (cx, cy) = (self.cam_x, self.cam_y);
        for c in self.creatures.iter_mut() {
            if c.alive && c.species != LEVIATHAN && len(c.x - cx, c.y - cy) > 1150.0 {
                c.alive = false;
            }
        }
        for s in self.schools.iter_mut() {
            if s.alive && len(s.cx - cx, s.cy - cy) > 1250.0 {
                s.alive = false;
            }
        }
        self.creatures.retain(|c| c.alive);
        if self.spawn_t > 0.0 {
            return;
        }
        self.spawn_t = 0.2;
        let m = cy / UNITS_PER_M;
        let zone = crate::terrain::zone_of(m);
        let schools = self.schools.iter().filter(|s| s.alive).count();
        let others = self.creatures.iter().filter(|c| SPECIES[c.species as usize].kind != Kind::Fixed && SPECIES[c.species as usize].kind != Kind::Floor).count();
        let want_schools = [5, 4, 4, 3, 2][zone];
        let want_others = [9, 9, 10, 10, 9][zone] + if self.attract { 0 } else { 0 };
        // A point out of sight, in open water.
        let a = self.rng.range(0.0, TAU);
        let r = self.rng.range(260.0, 640.0);
        let x = clamp(cx + a.cos() * r, 60.0, W - 60.0);
        let y = (cy + a.sin() * r * 1.1).max(20.0);
        if self.terrain.sdf(x, y) < 40.0 {
            return;
        }
        // Never right in front of the player: out of the beam, away from the sub.
        let lamp = self.lamp_state();
        if (lamp.on && lamp.hits(x, y)) || len(x - self.sub.x, y - self.sub.y) < 220.0 {
            return;
        }
        let sm = y / UNITS_PER_M;
        if schools < want_schools && self.rng.chance(0.5) {
            if let Some(s) = pick_species(&mut self.rng, sm, &[Kind::School]) {
                self.spawn_school(s, x, y);
            }
        } else if others < want_others {
            if let Some(s) = pick_species(&mut self.rng, sm, &[Kind::Solo, Kind::Drift, Kind::Chain, Kind::Hunter, Kind::Lure]) {
                self.spawn_creature(s, x, y);
            }
        }
        // The leviathan lives in the trench, and sometimes rises a little higher.
        if !self.attract && m > 2400.0 && !self.creatures.iter().any(|c| c.species == LEVIATHAN) {
            if self.leviathan_t <= 0.0 {
                self.leviathan_t = 40.0;
                let ly = cy + self.rng.sign() * 700.0;
                let lx = self.terrain.cx_at(ly);
                if self.terrain.sdf(lx, ly) > 40.0 {
                    self.spawn_creature(LEVIATHAN, lx, ly);
                }
            }
        }
    }

    pub fn spawn_school(&mut self, species: u8, x: f32, y: f32) {
        let s = SPECIES[species as usize];
        let n = self.rng.int(s.school.0 as i32, s.school.1 as i32) as u32;
        if self.fish.x.len() + n as usize > 3200 {
            return;
        }
        let variant = if self.rng.chance(0.04) { self.rng.int(1, 2) as u8 } else { 0 };
        let tint = if species == 0 { hex(self.rng.pick(&TINTS)) } else { Rgb(1.0, 1.0, 1.0) };
        let id = match self.schools.iter().position(|q| !q.alive) {
            Some(i) => i,
            None => {
                self.schools.push(School { species, variant, tint, cx: x, cy: y, tx: x, ty: y, count: 0, scanned: false, alive: false, retarget: 0.0 });
                self.schools.len() - 1
            }
        };
        // Free any fish of a school that used this slot before.
        self.remove_fish_of(id as u16);
        self.schools[id] = School { species, variant, tint, cx: x, cy: y, tx: x, ty: y, count: n, scanned: false, alive: true, retarget: 0.0 };
        let heading = self.rng.range(0.0, TAU);
        for _ in 0..n {
            let a = self.rng.range(0.0, TAU);
            let r = self.rng.range(0.0, 10.0 + (n as f32).sqrt() * 6.0);
            self.fish.x.push(x + a.cos() * r);
            self.fish.y.push(y + a.sin() * r * 0.6);
            self.fish.vx.push(heading.cos() * s.speed * 0.5);
            self.fish.vy.push(heading.sin() * s.speed * 0.2);
            self.fish.school.push(id as u16);
            self.fish.phase.push(self.rng.range(0.0, TAU));
        }
    }

    fn remove_fish_of(&mut self, id: u16) {
        let mut i = 0;
        while i < self.fish.x.len() {
            if self.fish.school[i] == id {
                self.fish.x.swap_remove(i);
                self.fish.y.swap_remove(i);
                self.fish.vx.swap_remove(i);
                self.fish.vy.swap_remove(i);
                self.fish.school.swap_remove(i);
                self.fish.phase.swap_remove(i);
            } else {
                i += 1;
            }
        }
    }

    pub fn spawn_creature(&mut self, species: u8, x: f32, y: f32) {
        let s = SPECIES[species as usize];
        let variant = if species != LEVIATHAN && species != crate::life::VER_TUBE && self.rng.chance(0.04) { self.rng.int(1, 3) as u8 } else { 0 };
        let heading = self.rng.range(0.0, TAU);
        let mut c = Creature {
            species,
            variant,
            x,
            y,
            vx: 0.0,
            vy: 0.0,
            heading,
            facing: if heading.cos() >= 0.0 { 1.0 } else { -1.0 },
            size: variant_size(variant),
            state: st::ROAM,
            t: 0.0,
            timer: self.rng.range(0.5, 3.0),
            tx: x,
            ty: y,
            stun: 0.0,
            scanned: false,
            segs: Vec::new(),
            phase: self.rng.range(0.0, TAU),
            alive: true,
        };
        for k in 0..s.segs {
            c.segs.push((x - (k as f32 + 1.0) * s.w * 0.5, y));
        }
        self.creatures.push(c);
    }

    // ---------- schools: boids on a grid ----------

    pub fn update_fish(&mut self, dt: f32) {
        let n = self.fish.x.len();
        if n == 0 {
            return;
        }
        // Each school's centre, and a wandering goal inside its depth band.
        for s in self.schools.iter_mut() {
            s.count = 0;
            s.cx = 0.0;
            s.cy = 0.0;
        }
        for i in 0..n {
            let s = &mut self.schools[self.fish.school[i] as usize];
            s.cx += self.fish.x[i];
            s.cy += self.fish.y[i];
            s.count += 1;
        }
        for k in 0..self.schools.len() {
            let s = &mut self.schools[k];
            if s.count == 0 {
                s.alive = false;
                continue;
            }
            s.cx /= s.count as f32;
            s.cy /= s.count as f32;
            s.retarget -= dt;
            if s.retarget <= 0.0 || len(s.tx - s.cx, s.ty - s.cy) < 40.0 {
                s.retarget = self.fx_rng.range(4.0, 9.0);
                let sp = SPECIES[s.species as usize];
                for _ in 0..6 {
                    let tx = clamp(s.cx + self.fx_rng.range(-260.0, 260.0), 60.0, W - 60.0);
                    let ty = clamp(s.cy + self.fx_rng.range(-160.0, 160.0), (sp.m0 * UNITS_PER_M).max(30.0), sp.m1 * UNITS_PER_M);
                    if self.terrain.sdf(tx, ty) > 50.0 {
                        s.tx = tx;
                        s.ty = ty;
                        break;
                    }
                }
            }
        }
        // A coarse grid of the neighbourhood: summed positions and velocities.
        const G: f32 = 24.0;
        const GX: usize = 48;
        const GY: usize = 64;
        let gx0 = self.cam_x - G * GX as f32 / 2.0;
        let gy0 = self.cam_y - G * GY as f32 / 2.0;
        let mut grid = std::mem::take(&mut self.fish_grid);
        grid.iter_mut().for_each(|c| *c = [0.0; 5]);
        let cell = |x: f32, y: f32| -> Option<usize> {
            let i = ((x - gx0) / G) as i32;
            let j = ((y - gy0) / G) as i32;
            if i >= 0 && j >= 0 && (i as usize) < GX && (j as usize) < GY {
                Some(j as usize * GX + i as usize)
            } else {
                None
            }
        };
        for i in 0..n {
            if let Some(c) = cell(self.fish.x[i], self.fish.y[i]) {
                let g = &mut grid[c];
                g[0] += self.fish.x[i];
                g[1] += self.fish.y[i];
                g[2] += self.fish.vx[i];
                g[3] += self.fish.vy[i];
                g[4] += 1.0;
            }
        }
        let (px, py) = (self.sub.x, self.sub.y);
        let lamp = self.lamp_state();
        let hunters: Vec<(f32, f32)> = self.creatures.iter().filter(|c| SPECIES[c.species as usize].hunts).map(|c| (c.x, c.y)).collect();
        for i in 0..n {
            let s = &self.schools[self.fish.school[i] as usize];
            let sp = SPECIES[s.species as usize];
            let (x, y) = (self.fish.x[i], self.fish.y[i]);
            let (mut ax, mut ay) = (0.0, 0.0);
            // Toward the goal and the school.
            let (gx, gy) = (s.tx - x, s.ty - y);
            let gl = len(gx, gy).max(1.0);
            ax += gx / gl * sp.speed * 0.8;
            ay += gy / gl * sp.speed * 0.8;
            ax += (s.cx - x) * 0.9;
            ay += (s.cy - y) * 0.9;
            // Neighbours: match their heading, keep a little room.
            if let Some(c) = cell(x, y) {
                let g = grid[c];
                if g[4] > 1.0 {
                    let mx = g[0] / g[4];
                    let my = g[1] / g[4];
                    ax += (g[2] / g[4] - self.fish.vx[i]) * 1.6;
                    ay += (g[3] / g[4] - self.fish.vy[i]) * 1.6;
                    let (dx, dy) = (x - mx, y - my);
                    let d = len(dx, dy).max(0.5);
                    let crowd = (g[4] - 3.0).max(0.0);
                    ax += dx / d * crowd * 22.0;
                    ay += dy / d * crowd * 22.0;
                }
            }
            // Rock.
            let d = self.terrain.sdf(x, y);
            if d < 30.0 {
                let (nx, ny) = self.terrain.normal(x, y);
                let k = (30.0 - d) * 14.0;
                ax += nx * k;
                ay += ny * k;
            }
            // The sub and the hunters scatter them; the lamp draws or repels them.
            let (dx, dy) = (x - px, y - py);
            let dsub = len(dx, dy).max(1.0);
            if dsub < 70.0 {
                ax += dx / dsub * (70.0 - dsub) * 18.0;
                ay += dy / dsub * (70.0 - dsub) * 18.0;
            }
            if lamp.on && sp.light != 0.0 {
                let (lx, ly) = (x - lamp.x, y - lamp.y);
                let ld = len(lx, ly).max(1.0);
                if ld < lamp.range && angle_diff(lamp.angle, ly.atan2(lx)).abs() < lamp.half {
                    let k = (1.0 - ld / lamp.range) * 160.0 * sp.light;
                    ax -= lx / ld * k;
                    ay -= ly / ld * k;
                }
            }
            for (hx, hy) in hunters.iter() {
                let (dx, dy) = (x - hx, y - hy);
                let dh = len(dx, dy).max(1.0);
                if dh < 90.0 {
                    ax += dx / dh * (90.0 - dh) * 20.0;
                    ay += dy / dh * (90.0 - dh) * 20.0;
                }
            }
            let (fu, fv) = self.fluid.velocity_at(x, y);
            let mut vx = self.fish.vx[i] + ax * dt;
            let mut vy = self.fish.vy[i] + ay * dt;
            vx += (fu - vx) * 0.3 * dt;
            vy += (fv - vy) * 0.3 * dt;
            let v = len(vx, vy);
            let max = sp.speed * if dsub < 90.0 { 1.8 } else { 1.0 };
            if v > max {
                vx *= max / v;
                vy *= max / v;
            } else if v < sp.speed * 0.35 {
                let k = sp.speed * 0.35 / v.max(0.01);
                vx *= k;
                vy *= k;
            }
            // Fish swim mostly level.
            vy *= 1.0 - 0.8 * dt;
            self.fish.vx[i] = vx;
            self.fish.vy[i] = vy;
            self.fish.x[i] = x + vx * dt;
            self.fish.y[i] = (y + vy * dt).max(8.0);
            self.fish.phase[i] += dt * (6.0 + v * 0.08);
        }
        self.fish_grid = grid;
        // Fish that ended up in the rock die quietly (rare).
        let mut i = 0;
        while i < self.fish.x.len() {
            if self.terrain.sdf(self.fish.x[i], self.fish.y[i]) < -6.0 {
                self.fish.x.swap_remove(i);
                self.fish.y.swap_remove(i);
                self.fish.vx.swap_remove(i);
                self.fish.vy.swap_remove(i);
                self.fish.school.swap_remove(i);
                self.fish.phase.swap_remove(i);
            } else {
                i += 1;
            }
        }
        // Schools whose fish are all gone free their slot.
        for s in self.schools.iter_mut() {
            if !s.alive {
                s.count = 0;
            }
        }
        let alive: Vec<bool> = self.schools.iter().map(|s| s.alive).collect();
        let mut i = 0;
        while i < self.fish.x.len() {
            if !alive[self.fish.school[i] as usize] {
                self.fish.x.swap_remove(i);
                self.fish.y.swap_remove(i);
                self.fish.vx.swap_remove(i);
                self.fish.vy.swap_remove(i);
                self.fish.school.swap_remove(i);
                self.fish.phase.swap_remove(i);
            } else {
                i += 1;
            }
        }
    }

    // ---------- individuals ----------

    pub fn update_creatures(&mut self, dt: f32) {
        let lamp = self.lamp_state();
        let mut creatures = std::mem::take(&mut self.creatures);
        for c in creatures.iter_mut() {
            self.creature(c, dt, &lamp);
        }
        // New ones spawned meanwhile (none today) are kept.
        creatures.append(&mut self.creatures);
        self.creatures = creatures;
    }

    fn steer_to(&self, c: &mut Creature, tx: f32, ty: f32, speed: f32, turn: f32, dt: f32) {
        let want = (ty - c.y).atan2(tx - c.x);
        let d = angle_diff(c.heading, want);
        c.heading += clamp(d, -turn * dt, turn * dt);
        let vx = c.heading.cos() * speed;
        let vy = c.heading.sin() * speed;
        c.vx += (vx - c.vx) * (3.0 * dt).min(1.0);
        c.vy += (vy - c.vy) * (3.0 * dt).min(1.0);
    }

    fn wander_target(&mut self, c: &mut Creature, reach: f32) {
        let sp = SPECIES[c.species as usize];
        for _ in 0..6 {
            let tx = clamp(c.x + self.fx_rng.range(-reach, reach), 60.0, W - 60.0);
            let ty = clamp(c.y + self.fx_rng.range(-reach * 0.6, reach * 0.6), (sp.m0 * UNITS_PER_M).max(30.0), sp.m1 * UNITS_PER_M);
            if self.terrain.sdf(tx, ty) > sp.w * 0.6 + 10.0 && self.terrain.clear(c.x, c.y, tx, ty, sp.h * 0.3) {
                c.tx = tx;
                c.ty = ty;
                return;
            }
        }
    }

    fn creature(&mut self, c: &mut Creature, dt: f32, lamp: &Lamp) {
        let sp = SPECIES[c.species as usize];
        c.t += dt;
        c.phase += dt;
        c.timer -= dt;
        let (px, py) = (self.sub.x, self.sub.y);
        let (dx, dy) = (px - c.x, py - c.y);
        let dsub = len(dx, dy);
        let radius = sp.w * 0.32 * c.size;
        let alive_sub = self.sub.alive && !self.attract && self.state == 0;
        if c.stun > 0.0 {
            c.stun -= dt;
            c.vx *= 1.0 - 2.0 * dt;
            c.vy *= 1.0 - 2.0 * dt;
            c.vy += 6.0 * dt;
            if c.stun <= 0.0 && sp.hunts {
                c.state = st::RETREAT;
                c.timer = 3.0;
            }
        } else {
            match sp.kind {
                Kind::School => {}
                Kind::Fixed => {
                    c.vx = 0.0;
                    c.vy = 0.0;
                }
                Kind::Floor => {
                    // Crawl along the rock: hold onto it, walk sideways.
                    let d = self.terrain.sdf(c.x, c.y);
                    let (nx, ny) = self.terrain.normal(c.x, c.y);
                    let hold = sp.h * 0.45 * c.size;
                    let dir = c.facing;
                    let (txx, tyy) = (-ny * dir, nx * dir);
                    c.vx = txx * sp.speed - nx * (d - hold) * 4.0;
                    c.vy = tyy * sp.speed - ny * (d - hold) * 4.0;
                    c.heading = tyy.atan2(txx);
                    if c.timer <= 0.0 {
                        c.timer = self.fx_rng.range(3.0, 9.0);
                        if self.fx_rng.chance(0.4) {
                            c.facing = -c.facing;
                        }
                    }
                }
                Kind::Drift => {
                    // Pulses: a push, then a glide.
                    let pulse = (c.phase * 1.6).sin().max(0.0);
                    if c.timer <= 0.0 {
                        c.timer = self.fx_rng.range(3.0, 7.0);
                        c.heading = -std::f32::consts::FRAC_PI_2 + self.fx_rng.range(-1.2, 1.2);
                    }
                    c.vx += c.heading.cos() * pulse * sp.speed * 2.0 * dt;
                    c.vy += c.heading.sin() * pulse * sp.speed * 2.0 * dt + 3.0 * dt;
                    c.vx *= 1.0 - 0.8 * dt;
                    c.vy *= 1.0 - 0.8 * dt;
                }
                Kind::Lure => {
                    // Waits in the dark with its light; lunges when prey comes close.
                    match c.state {
                        st::ATTACK => {
                            self.steer_to(c, px, py, sp.speed * 1.2, 5.0, dt);
                            if c.timer <= 0.0 {
                                c.state = st::RETREAT;
                                c.timer = 4.0;
                            }
                        }
                        st::RETREAT => {
                            self.steer_to(c, c.x - dx, c.y - dy, sp.speed * 0.3, 2.0, dt);
                            if c.timer <= 0.0 {
                                c.state = st::ROAM;
                            }
                        }
                        _ => {
                            c.vx *= 1.0 - 1.5 * dt;
                            c.vy *= 1.0 - 1.5 * dt;
                            c.vx += (c.phase * 0.4).sin() * 6.0 * dt;
                            if alive_sub && dsub < 120.0 * c.size {
                                c.state = st::ATTACK;
                                c.timer = 0.9;
                                self.event(ev::HUNT, c.x, c.y, c.species as f32, 0.0);
                            }
                        }
                    }
                }
                Kind::Solo | Kind::Chain | Kind::Hunter | Kind::Apex => {
                    if sp.hunts {
                        self.hunt(c, dt, lamp, dsub);
                    } else {
                        // Wander; timid ones flee the sub and the light.
                        if c.timer <= 0.0 || len(c.tx - c.x, c.ty - c.y) < 30.0 {
                            c.timer = self.fx_rng.range(3.0, 8.0);
                            self.wander_target(c, 240.0);
                        }
                        let mut speed = sp.speed * 0.6;
                        let (mut tx, mut ty) = (c.tx, c.ty);
                        let lit = lamp.on && lamp.hits(c.x, c.y);
                        if (dsub < 90.0 && alive_sub) || (lit && sp.light < 0.0) {
                            tx = c.x - dx * 3.0;
                            ty = c.y - dy * 3.0;
                            speed = sp.speed * if sp.light < -0.5 { 1.6 } else { 1.1 };
                            // Squids ink when caught in the light.
                            if lit && c.species == 9 && c.timer > 2.0 && self.fx_rng.chance(dt * 1.5) {
                                c.timer = 0.0;
                                for _ in 0..6 {
                                    let a = self.fx_rng.range(0.0, TAU);
                                    self.parts.push(c.x, c.y, a.cos() * 20.0, a.sin() * 20.0, 2.5, 8.0, 34.0, Rgb(0.02, 0.02, 0.03), 0.85, 1.5, S::Encre, pf::FLUID, a, 0.3);
                                }
                            }
                        } else if lit && sp.light > 0.0 {
                            tx = lamp.x + lamp.angle.cos() * 60.0;
                            ty = lamp.y + lamp.angle.sin() * 60.0;
                        }
                        self.steer_to(c, tx, ty, speed, 2.2, dt);
                    }
                }
            }
        }
        // Avoid the rock (except crawlers and fixed ones), drift with the water.
        if sp.kind != Kind::Floor && sp.kind != Kind::Fixed {
            let d = self.terrain.sdf(c.x, c.y);
            let keep = radius + 8.0;
            if d < keep + 30.0 {
                let (nx, ny) = self.terrain.normal(c.x, c.y);
                let k = (keep + 30.0 - d) * 6.0;
                c.vx += nx * k * dt;
                c.vy += ny * k * dt;
                if d < keep {
                    c.x += nx * (keep - d) * 0.5;
                    c.y += ny * (keep - d) * 0.5;
                }
            }
            let (fu, fv) = self.fluid.velocity_at(c.x, c.y);
            c.x += fu * dt * 0.5;
            c.y += fv * dt * 0.5;
        }
        c.x = clamp(c.x + c.vx * dt, 40.0, W - 40.0);
        c.y = (c.y + c.vy * dt).max(10.0);
        if c.vx.abs() > 4.0 && sp.kind != Kind::Floor {
            c.facing = if c.vx > 0.0 { 1.0 } else { -1.0 };
        }
        // Chains follow their head, at the spacing their art was drawn for.
        let n = c.segs.len();
        let (first, spacing, last) = match c.species {
            LEVIATHAN => (66.0, 42.0, 40.0),
            16 => (8.0, 7.8, 7.8),
            _ => (9.5, 5.8, 5.8),
        };
        let (mut hx, mut hy) = (c.x, c.y);
        for (k, s) in c.segs.iter_mut().enumerate() {
            let gap = if k == 0 { first } else if k == n - 1 { last } else { spacing } * c.size;
            let (ddx, ddy) = (s.0 - hx, s.1 - hy);
            let d = len(ddx, ddy).max(0.01);
            let sway = (c.phase * 2.0 - k as f32 * 0.6).sin() * 0.6;
            s.0 = hx + ddx / d * gap;
            s.1 = hy + ddy / d * gap + sway * dt * 10.0;
            hx = s.0;
            hy = s.1;
        }
        // Contact: bites and stings.
        if alive_sub && sp.bite > 0.0 && self.sub.invul <= 0.0 && c.stun <= 0.0 {
            let mut touch = dsub < radius + self.sub.radius;
            if !touch && (sp.kind == Kind::Chain || sp.kind == Kind::Apex) && sp.kind != Kind::Apex {
                touch = c.segs.iter().any(|s| len(s.0 - px, s.1 - py) < sp.w * 0.3 + self.sub.radius);
            }
            let biting = sp.hunts && (c.state == st::ATTACK || sp.kind == Kind::Lure && c.state == st::ATTACK);
            if touch && (biting || !sp.hunts) {
                let cause = if sp.hunts { 1 } else { 2 };
                self.hurt(sp.bite, cause, c.x, c.y);
                self.event(if sp.hunts { ev::BITE } else { ev::STING }, c.x, c.y, c.species as f32, 0.0);
                if sp.hunts {
                    c.state = st::RETREAT;
                    c.timer = if c.species == LEVIATHAN { 6.0 } else { 3.5 };
                    let l = dsub.max(1.0);
                    self.sub.vx += dx / l * 220.0;
                    self.sub.vy += dy / l * 220.0;
                }
            }
        }
        // Their own light.
        if sp.lum != 0 || c.variant == 2 {
            let col = if sp.lum != 0 { hex(sp.lum) } else { Rgb(0.6, 0.9, 1.0) };
            let k = sp.glow.max(0.5) * if c.variant == 2 { 1.6 } else { 1.0 };
            let (lx, ly) = if c.species == 19 { (c.x + c.facing * 11.4 * c.size, c.y - 7.6 * c.size) } else { (c.x, c.y) };
            if len(lx - self.cam_x, ly - self.cam_y) < 700.0 {
                self.light(lx, ly, 40.0 + sp.w * 1.6 * c.size, col, 0.35 * k * (0.75 + 0.25 * (c.phase * 2.0).sin()));
            }
        }
    }

    fn hunt(&mut self, c: &mut Creature, dt: f32, lamp: &Lamp, dsub: f32) {
        let sp = SPECIES[c.species as usize];
        let (px, py) = (self.sub.x, self.sub.y);
        let apex = c.species == LEVIATHAN;
        // How far it notices the sub: the lamp and the engine noise give it away.
        let noise = self.sub.motor * self.sub.noise;
        let detect = (if apex { 380.0 } else { 150.0 }) + if lamp.on { if apex { 320.0 } else { 160.0 } } else { 0.0 } + noise * 140.0;
        // A burning flare draws it away.
        let flare = self.flares.iter().filter(|f| f.t > 0.0).map(|f| (f.x, f.y, len(f.x - c.x, f.y - c.y))).filter(|f| f.2 < 450.0).min_by(|a, b| a.2.partial_cmp(&b.2).unwrap_or(std::cmp::Ordering::Equal));
        let alive_sub = self.sub.alive && !self.attract && self.state == 0;
        match c.state {
            st::ROAM => {
                if c.timer <= 0.0 || len(c.tx - c.x, c.ty - c.y) < 40.0 {
                    c.timer = self.fx_rng.range(4.0, 9.0);
                    self.wander_target(c, if apex { 500.0 } else { 300.0 });
                }
                let (tx, ty) = if let Some(f) = flare { (f.0, f.1) } else { (c.tx, c.ty) };
                self.steer_to(c, tx, ty, sp.speed * if flare.is_some() { 0.7 } else { 0.35 }, 1.8, dt);
                if alive_sub && flare.is_none() && dsub < detect && self.terrain.clear(c.x, c.y, px, py, 4.0) {
                    c.state = st::STALK;
                    c.timer = if apex { 2.5 } else { 1.5 };
                    self.event(if apex { ev::ROAR } else { ev::HUNT }, c.x, c.y, c.species as f32, 0.0);
                }
            }
            st::STALK => {
                self.steer_to(c, px, py, sp.speed * 0.55, 2.5, dt);
                if flare.is_some() || !alive_sub || dsub > detect * 1.6 {
                    c.state = st::ROAM;
                } else if c.timer <= 0.0 {
                    c.state = st::ATTACK;
                    c.timer = if apex { 4.0 } else { 1.6 };
                }
            }
            st::ATTACK => {
                // The leviathan cannot follow into narrow passages.
                let room = self.terrain.sdf(c.x + c.heading.cos() * sp.w * 0.6, c.y + c.heading.sin() * sp.w * 0.6);
                let speed = if apex && room < 34.0 { sp.speed * 0.15 } else { sp.speed };
                self.steer_to(c, px, py, speed, if apex { 1.4 } else { 3.5 }, dt);
                if c.timer <= 0.0 || flare.is_some() || !alive_sub {
                    c.state = st::RETREAT;
                    c.timer = 2.5;
                }
            }
            _ => {
                let (ax, ay) = (c.x - (px - c.x), c.y - (py - c.y));
                self.steer_to(c, ax, ay, sp.speed * 0.5, 2.0, dt);
                if c.timer <= 0.0 {
                    c.state = st::ROAM;
                    c.timer = 2.0;
                }
            }
        }
    }
}

// What the lamp lights, for the creatures.
#[derive(Clone, Copy)]
pub struct Lamp {
    pub on: bool,
    pub x: f32,
    pub y: f32,
    pub angle: f32,
    pub half: f32,
    pub range: f32,
}

impl Lamp {
    pub fn hits(&self, x: f32, y: f32) -> bool {
        let (dx, dy) = (x - self.x, y - self.y);
        let d = len(dx, dy);
        d < self.range && angle_diff(self.angle, dy.atan2(dx)).abs() < self.half
    }
}

pub fn fish_new() -> Fish {
    Fish { x: Vec::with_capacity(3200), y: Vec::with_capacity(3200), vx: Vec::with_capacity(3200), vy: Vec::with_capacity(3200), school: Vec::with_capacity(3200), phase: Vec::with_capacity(3200) }
}
