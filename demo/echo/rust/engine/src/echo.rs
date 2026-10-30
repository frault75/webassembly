// Sound made visible. A sound is a burst of rays from a point; each ray
// bounces off the maze a couple of times and leaves glowing points where it
// lands, born when the sound reaches them (the wave sweeps outwards) and
// fading after a few seconds. The points live in a ring the GPU reads as is.

use crate::level::{mat, Level};
use crate::math::*;
use crate::trace::{cast_in, Buckets, Sphere, GROUP};

pub const POINTS: usize = 1 << 19; // 524 288
// Added to the kind of a point drawn on an edge (the shader draws those as lines).
pub const LINE: u8 = 64;
pub const PF: usize = 6; // floats per point: x y z birth life packed(kind + intensity)
pub const SPEED: f32 = 21.0; // metres per second: slow enough to see the wave travel

pub mod kind {
    pub const WALL: u8 = 0;
    pub const FLOOR: u8 = 1;
    pub const CEIL: u8 = 2;
    pub const PROP: u8 = 3;
    pub const WATER: u8 = 4;
    pub const CREATURE: u8 = 5;
    pub const SEAL: u8 = 6;
    pub const EXIT: u8 = 7;
    pub const PEBBLE: u8 = 8;
    pub const PAGE: u8 = 9;
}

// What colours a whole sound: the player's are white, a creature's red, the exit's green, a seal's gold.
pub mod tint {
    pub const WHITE: u8 = 0;
    pub const RED: u8 = 1;
    pub const GREEN: u8 = 2;
    pub const GOLD: u8 = 3;
}

#[derive(Clone, Copy)]
pub struct Sound {
    pub o: V3,
    pub rays: u32,
    pub done: u32,
    pub range: f32,
    pub bounces: u8,
    pub life: f32,
    pub tint: u8,
    pub t0: f32,
    pub gain: f32,
}

pub struct Points {
    pub data: Vec<f32>,
    pub head: usize,
    frame_start: usize,
    frame_count: usize,
    pub spans: Vec<u32>,
    pub total: u64,
}

impl Points {
    pub fn new() -> Points {
        Points { data: vec![0.0; POINTS * PF], head: 0, frame_start: 0, frame_count: 0, spans: Vec::with_capacity(4), total: 0 }
    }

    #[inline]
    pub fn push(&mut self, p: V3, birth: f32, life: f32, k: u8, tint: u8, intensity: f32) {
        let o = self.head * PF;
        self.data[o] = p.x;
        self.data[o + 1] = p.y;
        self.data[o + 2] = p.z;
        self.data[o + 3] = birth;
        self.data[o + 4] = life;
        self.data[o + 5] = (k as u32 + 16 * tint as u32) as f32 + clamp(intensity * 0.5, 0.0, 0.999);
        self.head = (self.head + 1) % POINTS;
        self.frame_count += 1;
        self.total += 1;
    }

    // The points written since the last call, as [start, count] spans of the ring.
    pub fn end_frame(&mut self) {
        self.spans.clear();
        let n = self.frame_count.min(POINTS);
        if n > 0 {
            let start = (self.frame_start + self.frame_count - n) % POINTS;
            if start + n <= POINTS {
                self.spans.extend_from_slice(&[start as u32, n as u32]);
            } else {
                self.spans.extend_from_slice(&[start as u32, (POINTS - start) as u32, 0, (n - (POINTS - start)) as u32]);
            }
        }
        self.frame_start = self.head;
        self.frame_count = 0;
    }
}

// How a material sends sound back: reflectivity, roughness (0 mirror, 1 diffuse), brightness of its points.
fn surface(m: u8) -> (f32, f32, f32) {
    match m {
        mat::WATER => (0.75, 0.08, 0.9),
        mat::METAL => (0.8, 0.15, 1.1),
        mat::WOOD => (0.4, 0.7, 0.8),
        mat::BONE => (0.45, 0.6, 1.0),
        mat::FLESH => (0.25, 0.85, 0.7),
        _ => (0.55, 0.5, 1.0),
    }
}

// Traces up to `budget` rays of the pending sounds; returns how many were traced.
pub fn trace(sounds: &mut Vec<Sound>, lv: &Level, spheres: &[Sphere], buckets: &Buckets, pts: &mut Points, rng: &mut Rng, budget: u32) -> u32 {
    let mut used = 0;
    let mut near: Vec<Sphere> = Vec::with_capacity(spheres.len());
    for s in sounds.iter_mut() {
        if used >= budget {
            break;
        }
        // The bodies in range, for the rays aimed at them.
        near.clear();
        let mut i = 0;
        while i < spheres.len() && spheres[i].who < 1000 {
            let q = spheres[i];
            let n = if q.who <= GROUP { (GROUP - q.who) as usize } else { 0 };
            if q.c.sub(s.o).len() < s.range + q.r {
                near.push(q);
            }
            i += 1 + n;
        }
        // A few rays of each sound go straight for the bodies in range, so a creature in
        // front of you comes out as a shape, not three red dots.
        let targets = near.len();
        while s.done < s.rays && used < budget {
            s.done += 1;
            used += 1;
            let mut o = s.o;
            let mut d = sphere(rng);
            let mut aimed = false;
            if targets > 0 && rng.f() < 0.09 {
                let q = near[rng.int(0, targets as i32 - 1) as usize];
                let aim = q.c.add(sphere(rng).mul(q.r * rng.f().sqrt())).sub(o);
                if aim.len() > 0.05 {
                    d = aim.norm();
                    aimed = true;
                }
            }
            let mut energy = 1.0f32;
            let mut path = 0.0f32;
            for b in 0..=s.bounces {
                let Some(h) = cast_in(lv, o, d, s.range - path, spheres, Some(buckets)) else { break };
                // An aimed ray that meets a wall first would pile its points on one spot of it.
                if aimed && b == 0 && !(0..1000).contains(&h.who) {
                    break;
                }
                path += h.t;
                let fall = (1.0 - path / s.range).max(0.0).sqrt();
                let (refl, rough, bright) = surface(h.mat);
                let k = if h.who >= 0 {
                    match h.mat {
                        mat::SEAL => kind::SEAL,
                        mat::PEBBLE => kind::PEBBLE,
                        mat::PAGE => kind::PAGE,
                        _ => kind::CREATURE,
                    }
                } else if h.mat == mat::EXIT {
                    kind::EXIT
                } else if h.n.y > 0.5 {
                    if h.mat == mat::WATER {
                        kind::WATER
                    } else {
                        kind::FLOOR
                    }
                } else if h.n.y < -0.5 {
                    kind::CEIL
                } else if h.edge > 0.0 || h.mat != mat::STONE {
                    if h.mat == mat::STONE {
                        kind::WALL
                    } else {
                        kind::PROP
                    }
                } else {
                    kind::WALL
                };
                let birth = s.t0 + path / SPEED + rng.range(0.0, 0.04);
                // Surfaces facing the wave shine more: it gives the walls their relief. Flat
                // floors and ceilings stay dim; the walls and their lines carry the shape.
                let facing = 0.35 + 0.65 * d.dot(h.n).abs();
                let flat = if k == kind::FLOOR || k == kind::CEIL { 0.55 } else { 1.0 };
                let base = energy * fall * bright * s.gain * facing * flat * if b == 0 { 0.62 } else { 0.34 };
                let life = s.life * rng.range(0.85, 1.15) * if k == kind::CREATURE { 0.7 } else { 1.0 };
                if h.edge > 0.35 && h.ed.dot(h.ed) > 0.5 {
                    // On an edge of the architecture: points on the line itself, so it is drawn.
                    let k = if k == kind::FLOOR || k == kind::CEIL { kind::WALL } else { k };
                    let l = 0.07 + path * 0.006;
                    let ib = base / flat * (0.5 + (0.75 + 1.5 * h.edge) * h.lw);
                    for _ in 0..4 {
                        let p = h.ep.add(h.n.mul(0.012)).add(h.ed.mul(rng.range(-l, l)));
                        pts.push(p, birth, life, k + LINE, s.tint, ib * rng.range(0.85, 1.0));
                    }
                } else {
                    // A few points around the hit, spread on the surface.
                    let t1 = if h.n.y.abs() > 0.9 { v3(1.0, 0.0, 0.0) } else { v3(0.0, 1.0, 0.0) }.cross(h.n).norm();
                    let t2 = h.n.cross(t1);
                    let spread = 0.04 + path * 0.006;
                    let ib = base * (1.0 + 1.4 * h.edge);
                    for _ in 0..if k == kind::CREATURE { 3 } else { 2 } {
                        let p = h.p.add(h.n.mul(0.01)).add(t1.mul(rng.range(-spread, spread))).add(t2.mul(rng.range(-spread, spread)));
                        pts.push(p, birth, life, k, s.tint, ib * rng.range(0.75, 1.0));
                    }
                }
                // Bounce: a mirror for water and metal, scattered for stone and flesh.
                energy *= refl;
                if energy < 0.08 {
                    break;
                }
                let spec = d.reflect(h.n);
                let mut diff = sphere(rng);
                if diff.dot(h.n) < 0.0 {
                    diff = diff.mul(-1.0);
                }
                d = spec.mul(1.0 - rough).add(diff.mul(rough)).norm();
                o = h.p.add(h.n.mul(0.02));
            }
        }
    }
    sounds.retain(|s| s.done < s.rays);
    used
}
