// The blind ones. They hear: a sound reaches them along the corridors (its
// path distance, not a straight line), and they follow that path to where it
// came from. Each kind has its own ears, pace and voice:
//   Rôdeur: clicks to find its way, charges when it is sure;
//   Hurleur: screams when it hunts, which wakes the others;
//   Colosse: slow, huge, hears from very far, every step shakes the walls;
//   Muet: makes no sound at all; only your own echoes show it.

use crate::level::{mat, Level, CELL};
use crate::math::*;
use crate::trace::Sphere;

pub mod kind {
    pub const RODEUR: u8 = 0;
    pub const HURLEUR: u8 = 1;
    pub const COLOSSE: u8 = 2;
    pub const MUET: u8 = 3;
}

pub mod st {
    pub const WANDER: u8 = 0;
    pub const LISTEN: u8 = 1;
    pub const INVESTIGATE: u8 = 2;
    pub const HUNT: u8 = 3;
    pub const STUNNED: u8 = 4;
}

pub struct Creature {
    pub kind: u8,
    pub x: f32,
    pub z: f32,
    pub heading: f32,
    pub speed: f32,
    pub state: u8,
    pub tx: f32,
    pub tz: f32,
    pub timer: f32,
    pub click_t: f32,
    pub step_t: f32,
    pub phase: f32,
    pub flow: Vec<f32>,
    pub scale: f32,
    pub breath: f32,
    pub alert: f32,
    // Its temper, drawn when it is born: no two hunt the same way.
    pub ears: f32,     // how far it hears, times its kind's
    pub pace: f32,     // how fast it moves, times its kind's
    pub patience: f32, // how long it stands and listens
    pub stalker: f32,  // 0..1: how often it prowls toward your last noise, and how little it clicks
    pub sensed: bool,  // it felt someone close and stands still, listening, before going to look
    pub sense_t: f32,
}

pub struct Stats {
    pub hearing: f32,
    pub wander: f32,
    pub search: f32,
    pub hunt: f32,
    pub radius: f32,
}

pub fn stats(k: u8) -> Stats {
    match k {
        // A running player (4.1 m/s) stays just ahead of the fastest; walking, they catch you.
        kind::HURLEUR => Stats { hearing: 0.85, wander: 1.0, search: 1.9, hunt: 3.5, radius: 0.35 },
        kind::COLOSSE => Stats { hearing: 1.7, wander: 0.7, search: 1.4, hunt: 2.7, radius: 0.6 },
        kind::MUET => Stats { hearing: 1.0, wander: 1.1, search: 2.0, hunt: 3.6, radius: 0.32 },
        _ => Stats { hearing: 1.0, wander: 1.1, search: 2.1, hunt: 3.9, radius: 0.32 },
    }
}

impl Creature {
    pub fn new(kind: u8, x: f32, z: f32, rng: &mut Rng) -> Creature {
        Creature {
            kind,
            x,
            z,
            heading: rng.range(0.0, TAU),
            speed: 0.0,
            state: st::WANDER,
            tx: x,
            tz: z,
            timer: rng.range(1.0, 4.0),
            click_t: rng.range(0.5, 3.0),
            step_t: 0.0,
            phase: rng.range(0.0, TAU),
            flow: Vec::new(),
            scale: if kind == kind::COLOSSE { 1.55 } else { rng.range(0.92, 1.08) },
            breath: 0.0,
            alert: 0.0,
            ears: rng.range(0.8, 1.3),
            pace: rng.range(0.9, 1.12),
            patience: rng.range(0.6, 1.8),
            stalker: rng.f() * rng.f(),
            sensed: false,
            sense_t: 0.0,
        }
    }

    // A rough body for the rays to land on: head, chest, belly, long arms, legs; it moves as it walks.
    pub fn body(&self, id: i32, out: &mut Vec<Sphere>) {
        let s = self.scale;
        let (fx, fz) = (self.heading.sin(), self.heading.cos());
        let (rx, rz) = (fz, -fx);
        let gait = self.phase;
        let stride = clamp(self.speed / 3.0, 0.0, 1.0);
        let hunch = if self.state == st::HUNT { 0.25 } else { 0.1 };
        let at = |f: f32, r: f32, y: f32| v3(self.x + fx * f + rx * r, y, self.z + fz * f + rz * r);
        let m = mat::FLESH;
        let mut push = |c: V3, r: f32| out.push(Sphere { c, r: r * s, mat: m, who: id });
        push(at((0.22 + hunch) * s, 0.0, 1.62 * s - hunch * 0.6), 0.17);
        push(at((0.1 + hunch * 0.6) * s, 0.0, 1.32 * s), 0.24);
        push(at(0.02 * s, 0.0, 1.0 * s), 0.22);
        for side in [-1.0f32, 1.0] {
            let swing = (gait + if side > 0.0 { PI } else { 0.0 }).sin() * stride;
            // Arms hang long, reaching forward when it hunts.
            push(at((0.2 + hunch + swing * 0.15) * s, side * 0.32 * s, 1.2 * s), 0.09);
            push(at((0.35 + hunch * 1.4 + swing * 0.25) * s, side * 0.36 * s, 0.82 * s), 0.08);
            push(at((0.45 + hunch * 1.8 + swing * 0.3) * s, side * 0.34 * s, 0.5 * s), 0.07);
            // Legs.
            push(at(-swing * 0.2 * s, side * 0.14 * s, 0.62 * s), 0.11);
            push(at(-swing * 0.35 * s, side * 0.15 * s, 0.25 * s), 0.09);
        }
    }

    // Walks toward its target along the flow field (or straight when in the same cell).
    pub fn walk(&mut self, lv: &Level, dt: f32, pace: f32) -> f32 {
        let (ci, cj) = lv.cell_of(self.x, self.z);
        let (ti, tj) = lv.cell_of(self.tx, self.tz);
        let (mut gx, mut gz) = (self.tx, self.tz);
        if (ci, cj) != (ti, tj) && !self.flow.is_empty() {
            let mut best = (f32::INFINITY, gx, gz);
            for dj in -1..=1 {
                for di in -1..=1 {
                    if di == 0 && dj == 0 {
                        continue;
                    }
                    if let Some(k) = lv.idx(ci + di, cj + dj) {
                        if di != 0 && dj != 0 && (!lv.open(ci + di, cj) || !lv.open(ci, cj + dj)) {
                            continue;
                        }
                        let d = self.flow[k];
                        if d < best.0 {
                            best = (d, (ci + di) as f32 * CELL + CELL * 0.5, (cj + dj) as f32 * CELL + CELL * 0.5);
                        }
                    }
                }
            }
            if best.0.is_finite() {
                gx = best.1;
                gz = best.2;
            }
        }
        let (dx, dz) = (gx - self.x, gz - self.z);
        let d = (dx * dx + dz * dz).sqrt();
        let want = dx.atan2(dz);
        if d > 0.05 {
            self.heading += clamp(angle_diff(self.heading, want), -4.0 * dt, 4.0 * dt);
        }
        self.speed = approach(self.speed, if d > 0.3 { pace } else { 0.0 }, dt * 6.0);
        self.x += self.heading.sin() * self.speed * dt;
        self.z += self.heading.cos() * self.speed * dt;
        let r = stats(self.kind).radius * self.scale;
        let (mut x, mut z) = (self.x, self.z);
        lv.collide(&mut x, &mut z, r, 0.0, 1.8 * self.scale);
        self.x = x;
        self.z = z;
        self.phase += self.speed * dt * 3.2;
        ((self.tx - self.x).powi(2) + (self.tz - self.z).powi(2)).sqrt()
    }
}
