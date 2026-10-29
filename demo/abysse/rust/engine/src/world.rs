// The world of a dive: the cave, the water, the life, the sub, what lies on
// the rock (coral, crystals, wrecks, ruins, vents), particles and lights, and
// the events the page turns into sound and screens.

use crate::fluid::{Fluid, Splat};
use crate::life::{self, Creature, Fish, Lamp, School};
use crate::math::*;
use crate::sprites::S;
use crate::sub::Sub;
use crate::terrain::{zone_of, Terrain, CELL, CHUNK, CHUNKS, CW, UNITS_PER_M, W};

pub const FIXED: f32 = 1.0 / 60.0;

pub mod ev {
    pub const SONAR: f32 = 1.0;
    pub const SCAN_TICK: f32 = 2.0;
    pub const SCAN: f32 = 3.0;
    pub const PICKUP: f32 = 4.0;
    pub const TREASURE: f32 = 5.0;
    pub const IMPACT: f32 = 6.0;
    pub const DAMAGE: f32 = 7.0;
    pub const BREACH: f32 = 8.0;
    pub const FLARE: f32 = 9.0;
    pub const SPECIAL: f32 = 10.0;
    pub const BITE: f32 = 11.0;
    pub const STING: f32 = 12.0;
    pub const ROAR: f32 = 13.0;
    pub const SONG: f32 = 14.0;
    pub const ZONE: f32 = 15.0;
    pub const LOWPOWER: f32 = 16.0;
    pub const EMPTY: f32 = 17.0;
    pub const ASCENT: f32 = 18.0;
    pub const SURFACED: f32 = 19.0;
    pub const CARGO_FULL: f32 = 20.0;
    pub const BUBBLES: f32 = 21.0;
    pub const VENT: f32 = 22.0;
    pub const MINED: f32 = 23.0;
    pub const CREAK: f32 = 24.0;
    pub const HUNT: f32 = 25.0;
}

// Particle flags.
pub mod pf {
    pub const ADD: u8 = 1;
    pub const FLUID: u8 = 2;
    pub const BUOY: u8 = 4;
    pub const STRETCH: u8 = 8;
}

// What the sub can carry home, and what each is worth.
pub mod item {
    pub const COQUILLAGE: u8 = 0;
    pub const PERLE: u8 = 1;
    pub const CRISTAL_BLEU: u8 = 2;
    pub const CRISTAL_VERT: u8 = 3;
    pub const CRISTAL_ROUGE: u8 = 4;
    pub const CRISTAL_OR: u8 = 5;
    pub const MINERAI: u8 = 6;
    pub const AMPHORE: u8 = 7;
    pub const COFFRE: u8 = 8;
    pub const ARTEFACT: u8 = 9;
    pub const VALUE: [f32; 10] = [8.0, 60.0, 25.0, 55.0, 110.0, 240.0, 18.0, 80.0, 0.0, 0.0];
    pub const WEIGHT: [u32; 10] = [1, 1, 1, 1, 1, 1, 1, 2, 2, 1];
}

#[derive(Default)]
pub struct Particles {
    pub n: usize,
    pub x: Vec<f32>,
    pub y: Vec<f32>,
    pub vx: Vec<f32>,
    pub vy: Vec<f32>,
    pub life: Vec<f32>,
    pub max: Vec<f32>,
    pub s0: Vec<f32>,
    pub s1: Vec<f32>,
    pub col: Vec<Rgb>,
    pub alpha: Vec<f32>,
    pub drag: Vec<f32>,
    pub sprite: Vec<S>,
    pub flags: Vec<u8>,
    pub rot: Vec<f32>,
    pub spin: Vec<f32>,
}

pub const MAX_PART: usize = 12000;

impl Particles {
    #[allow(clippy::too_many_arguments)]
    pub fn push(&mut self, x: f32, y: f32, vx: f32, vy: f32, life: f32, s0: f32, s1: f32, col: Rgb, alpha: f32, drag: f32, sprite: S, flags: u8, rot: f32, spin: f32) {
        if self.n >= MAX_PART {
            return;
        }
        self.x.push(x);
        self.y.push(y);
        self.vx.push(vx);
        self.vy.push(vy);
        self.life.push(life);
        self.max.push(life);
        self.s0.push(s0);
        self.s1.push(s1);
        self.col.push(col);
        self.alpha.push(alpha);
        self.drag.push(drag);
        self.sprite.push(sprite);
        self.flags.push(flags);
        self.rot.push(rot);
        self.spin.push(spin);
        self.n += 1;
    }

    fn remove(&mut self, i: usize) {
        self.x.swap_remove(i);
        self.y.swap_remove(i);
        self.vx.swap_remove(i);
        self.vy.swap_remove(i);
        self.life.swap_remove(i);
        self.max.swap_remove(i);
        self.s0.swap_remove(i);
        self.s1.swap_remove(i);
        self.col.swap_remove(i);
        self.alpha.swap_remove(i);
        self.drag.swap_remove(i);
        self.sprite.swap_remove(i);
        self.flags.swap_remove(i);
        self.rot.swap_remove(i);
        self.spin.swap_remove(i);
        self.n -= 1;
    }

    pub fn update(&mut self, dt: f32, fluid: &Fluid, terrain: &Terrain) {
        for i in 0..self.n {
            self.life[i] -= dt;
            let k = (1.0 - self.drag[i] * dt).max(0.0);
            self.vx[i] *= k;
            self.vy[i] *= k;
            if self.flags[i] & pf::BUOY != 0 {
                self.vy[i] -= 60.0 * dt;
                self.vx[i] += (self.life[i] * 9.0 + i as f32).sin() * 30.0 * dt;
            }
            self.x[i] += self.vx[i] * dt;
            self.y[i] += self.vy[i] * dt;
            self.rot[i] += self.spin[i] * dt;
            if self.flags[i] & pf::FLUID != 0 {
                let (u, v) = fluid.velocity_at(self.x[i], self.y[i]);
                self.x[i] += u * dt;
                self.y[i] += v * dt;
            }
        }
        let mut i = 0;
        while i < self.n {
            // Bubbles burst on the rock and at the surface.
            let gone = self.life[i] <= 0.0 || (self.flags[i] & pf::BUOY != 0 && (self.y[i] < 0.0 || terrain.sdf(self.x[i], self.y[i]) < 0.0));
            if gone {
                self.remove(i);
            } else {
                i += 1;
            }
        }
    }
}

#[derive(Clone, Copy)]
pub struct Light {
    pub x: f32,
    pub y: f32,
    pub r: f32,
    pub col: Rgb,
    pub k: f32,
}

#[derive(Clone, Copy)]
pub struct Prop {
    pub sprite: S,
    pub x: f32,
    pub y: f32,
    pub angle: f32,
    pub w: f32,
    pub h: f32,
    pub kind: u8, // 0 decor, 1 pickup, 2 chest, 3 kelp, 4 vent, 5 clam
    pub item: u8,
    pub value: f32,
    pub tint: Rgb,
    pub glow: f32,
    pub segs: u8,
    pub phase: f32,
    pub alive: bool,
    pub chunk: u16,
    pub open: f32,
    pub relic: f32, // a chest's relic (-1: none)
}

#[derive(Clone, Copy)]
pub struct Flare {
    pub x: f32,
    pub y: f32,
    pub vx: f32,
    pub vy: f32,
    pub t: f32,
}

#[derive(Clone, Copy)]
pub struct Wave {
    pub x: f32,
    pub y: f32,
    pub t: f32,
    pub max: f32,
    pub range: f32,
}

#[derive(Clone, Copy)]
pub struct Blip {
    pub x: f32,
    pub y: f32,
    pub kind: u8, // 0 creature, 1 treasure, 2 crystal, 3 danger
    pub t: f32,
}

// Plankton that lights up when the water around it is stirred.
pub struct Plankton {
    pub x: Vec<f32>,
    pub y: Vec<f32>,
    pub glow: Vec<f32>,
}

pub const PLANKTON: usize = 1600;

pub const HUD_LEN: usize = 64;

pub struct Game {
    pub seed: u64,
    pub rng: Rng,
    pub fx_rng: Rng,
    pub terrain: Terrain,
    pub fluid: Fluid,
    pub sub: Sub,
    pub fish: Fish,
    pub fish_grid: Vec<[f32; 5]>,
    pub schools: Vec<School>,
    pub creatures: Vec<Creature>,
    pub parts: Particles,
    pub props: Vec<Prop>,
    pub props_done: Vec<bool>,
    pub flares: Vec<Flare>,
    pub lights: Vec<Light>,
    pub waves: Vec<Wave>,
    pub blips: Vec<Blip>,
    pub plankton: Plankton,
    pub events: Vec<f32>,
    pub hud: [f32; HUD_LEN],
    pub lit: Vec<f32>,
    pub add: Vec<f32>,
    pub back: Vec<f32>,
    pub light_out: Vec<f32>,
    pub wave_out: Vec<f32>,
    pub blip_out: Vec<f32>,
    pub cargo: Vec<f32>,
    pub cam_x: f32,
    pub cam_y: f32,
    pub time: f32,
    pub accum: f32,
    pub state: u8, // 0 diving, 1 ascending with the cargo, 2 hull breached, 3 battery empty, 4 surface (title)
    pub end_t: f32,
    pub attract: bool,
    pub zone: usize,
    pub spawn_t: f32,
    pub leviathan_t: f32,
    pub song_t: f32,
    pub shake: f32,
    pub flash: f32,
    pub scans: u32,
    pub low_said: bool,
}

impl Game {
    pub fn new(seed: u64, sub_stats: &[f32], attract: bool) -> Game {
        let mut g = Game {
            seed,
            rng: Rng::new(seed),
            fx_rng: Rng::new(seed ^ 0xF00D),
            terrain: Terrain::new((seed ^ (seed >> 32)) as u32),
            fluid: Fluid::new(),
            sub: Sub::new(sub_stats),
            fish: life::fish_new(),
            fish_grid: vec![[0.0; 5]; 48 * 64],
            schools: Vec::with_capacity(16),
            creatures: Vec::with_capacity(64),
            parts: Particles::default(),
            props: Vec::with_capacity(4096),
            props_done: vec![false; CHUNKS],
            flares: Vec::new(),
            lights: Vec::with_capacity(128),
            waves: Vec::new(),
            blips: Vec::new(),
            plankton: Plankton { x: Vec::new(), y: Vec::new(), glow: Vec::new() },
            events: Vec::with_capacity(512),
            hud: [0.0; HUD_LEN],
            lit: Vec::with_capacity(2048 * 16),
            add: Vec::with_capacity(8192 * 16),
            back: Vec::with_capacity(1024 * 16),
            light_out: Vec::with_capacity(24 * 8),
            wave_out: Vec::with_capacity(4 * 4),
            blip_out: Vec::with_capacity(64 * 4),
            cargo: Vec::new(),
            cam_x: W / 2.0,
            cam_y: 120.0,
            time: 0.0,
            accum: 0.0,
            state: if attract { 4 } else { 0 },
            end_t: 0.0,
            attract,
            zone: 0,
            spawn_t: 0.0,
            leviathan_t: 0.0,
            song_t: 20.0,
            shake: 0.0,
            flash: 0.0,
            scans: 0,
            low_said: false,
        };
        g.sub.x = W / 2.0 + if attract { -40.0 } else { 0.0 };
        g.sub.y = if attract { 70.0 } else { 26.0 };
        g.cam_x = g.sub.x;
        g.cam_y = if attract { 300.0 } else { g.sub.y + 120.0 };
        g.terrain.ensure(g.cam_y, 4);
        g.make_props();
        for _ in 0..PLANKTON {
            let x = g.fx_rng.range(g.cam_x - 400.0, g.cam_x + 400.0);
            let y = g.fx_rng.range(g.cam_y - 700.0, g.cam_y + 700.0);
            g.plankton.x.push(x);
            g.plankton.y.push(y);
            g.plankton.glow.push(0.0);
        }
        // A first school to greet the sub.
        let s = if attract { 0 } else { 0 };
        g.spawn_school(s, W / 2.0 + 120.0, g.cam_y + 40.0);
        g.spawn_school(s, W / 2.0 - 160.0, g.cam_y + 120.0);
        g.spawn_creature(3, W / 2.0 + 200.0, g.cam_y + 160.0);
        g.fluid.follow(g.cam_x, g.cam_y, &g.terrain);
        g
    }

    pub fn event(&mut self, kind: f32, x: f32, y: f32, a: f32, b: f32) {
        if self.events.len() < 1000 {
            self.events.extend_from_slice(&[kind, x, y, a, b]);
        }
    }

    pub fn light(&mut self, x: f32, y: f32, r: f32, col: Rgb, k: f32) {
        if self.lights.len() < 128 {
            self.lights.push(Light { x, y, r, col, k });
        }
    }

    pub fn lamp_state(&self) -> Lamp {
        let s = &self.sub;
        let (lx, ly) = s.lamp_origin();
        Lamp { on: s.lamp_on && s.alive && s.energy > 0.0, x: lx, y: ly, angle: s.lamp_angle, half: s.lamp_half, range: s.lamp_range }
    }

    // ---------- what lies on the rock ----------

    fn make_props(&mut self) {
        for c in 0..CHUNKS {
            if self.terrain.dist_done[c] && !self.props_done[c] {
                self.props_done[c] = true;
                self.props_for(c);
            }
        }
    }

    fn floor_at(&self, x: f32, y0: f32, y1: f32) -> Option<f32> {
        let mut y = y0;
        let mut was_water = self.terrain.sdf(x, y) > 0.0;
        while y < y1 {
            y += CELL;
            let water = self.terrain.sdf(x, y) > 0.0;
            if was_water && !water {
                return Some(y - CELL * 0.5);
            }
            was_water = water;
        }
        None
    }

    #[allow(clippy::too_many_arguments)]
    fn prop(&mut self, sprite: S, x: f32, y: f32, angle: f32, w: f32, h: f32, kind: u8, item: u8, value: f32, chunk: usize) {
        self.props.push(Prop { sprite, x, y, angle, w, h, kind, item, value, tint: Rgb(1.0, 1.0, 1.0), glow: 1.0, segs: 0, phase: self.fx_rng.range(0.0, TAU), alive: true, chunk: chunk as u16, open: 0.0, relic: -1.0 });
    }

    fn props_for(&mut self, c: usize) {
        let mut rng = Rng::new(self.seed ^ (c as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15) ^ 0x5157);
        let y0 = (c * CHUNK) as f32 * CELL;
        let y1 = y0 + CHUNK as f32 * CELL;
        let m = (y0 + y1) * 0.5 / UNITS_PER_M;
        let z = zone_of(m);
        // Things that stand on the floor.
        let tries = [26, 18, 12, 12, 12][z];
        for _ in 0..tries {
            let x = rng.range(36.0, W - 36.0);
            let Some(fy) = self.floor_at(x, y0, y1) else { continue };
            let (nx, ny) = self.terrain.normal(x, fy);
            if ny > -0.55 {
                continue; // too steep: only floors
            }
            let angle = (nx).atan2(-ny) * 0.6;
            let roll = rng.f();
            match z {
                0 => {
                    if roll < 0.22 {
                        let s = rng.pick(&[S::CorailBranche, S::CorailEventail]);
                        let k = rng.range(0.8, 1.4);
                        self.prop(s, x, fy + 2.0, angle, 26.0 * k, 23.0 * k, 0, 0, 0.0, c);
                        let tint = hex(rng.pick(&[0xff8a7a, 0xffb36a, 0xd88aff, 0xff6aa0, 0xffd27a, 0x8affd0]));
                        self.props.last_mut().unwrap().tint = tint;
                    } else if roll < 0.36 {
                        self.kelp(x, fy, rng.int(5, 11) as u8, c, &mut rng);
                    } else if roll < 0.5 {
                        self.prop(S::Herbe, x, fy + 1.0, angle, 12.0, 9.0, 0, 0, 0.0, c);
                    } else if roll < 0.6 {
                        self.prop(S::Anemone, x, fy + 1.0, angle, 13.0, 12.0, 0, 0, 0.0, c);
                    } else if roll < 0.68 {
                        self.prop(S::Eponge, x, fy + 2.0, angle, 14.0, 18.0, 0, 0, 0.0, c);
                    } else if roll < 0.8 {
                        self.prop(S::Coquillage, x, fy, angle, 6.0, 5.0, 1, item::COQUILLAGE, item::VALUE[0], c);
                    } else if roll < 0.86 {
                        self.prop(S::Huitre, x, fy + 1.0, angle, 13.0, 8.0, 5, item::PERLE, item::VALUE[1], c);
                    } else if roll < 0.93 {
                        self.prop(rng.pick(&[S::RocherA, S::RocherB]), x, fy + 4.0, angle, 22.0, 16.0, 0, 0, 0.0, c);
                    }
                }
                1 => {
                    if roll < 0.3 {
                        self.kelp(x, fy, rng.int(8, 18) as u8, c, &mut rng);
                    } else if roll < 0.42 {
                        self.prop(S::Eponge, x, fy + 2.0, angle, 14.0, 18.0, 0, 0, 0.0, c);
                    } else if roll < 0.52 {
                        self.prop(S::Anemone, x, fy + 1.0, angle, 13.0, 12.0, 0, 0, 0.0, c);
                    } else if roll < 0.62 {
                        self.prop(S::Huitre, x, fy + 1.0, angle, 13.0, 8.0, 5, item::PERLE, item::VALUE[1], c);
                    } else if roll < 0.75 {
                        self.prop(rng.pick(&[S::RocherA, S::RocherB]), x, fy + 4.0, angle, 22.0, 16.0, 0, 0, 0.0, c);
                    } else if roll < 0.82 {
                        self.prop(S::Amphore, x, fy + 1.0, angle + rng.range(-0.6, 0.6), 8.0, 15.0, 1, item::AMPHORE, item::VALUE[7], c);
                    }
                }
                2 => {
                    if roll < 0.2 {
                        self.prop(S::Eponge, x, fy + 2.0, angle, 14.0, 18.0, 0, 0, 0.0, c);
                    } else if roll < 0.45 {
                        self.prop(rng.pick(&[S::RocherA, S::RocherB]), x, fy + 4.0, angle, 22.0, 16.0, 0, 0, 0.0, c);
                    } else if roll < 0.55 {
                        self.prop(S::Amphore, x, fy + 1.0, angle + rng.range(-0.6, 0.6), 8.0, 15.0, 1, item::AMPHORE, item::VALUE[7], c);
                    }
                }
                3 => {
                    if roll < 0.12 {
                        self.vent(x, fy, c, &mut rng);
                    } else if roll < 0.4 {
                        self.prop(rng.pick(&[S::RocherA, S::RocherB]), x, fy + 4.0, angle, 22.0, 16.0, 0, 0, 0.0, c);
                    } else if roll < 0.5 {
                        self.prop(S::Minerai, x, fy, angle, 11.0, 8.0, 1, item::MINERAI, item::VALUE[6] * 1.6, c);
                    }
                }
                _ => {
                    if roll < 0.1 {
                        self.prop(S::Colonne, x, fy + 3.0, angle * 0.3 + rng.range(-0.25, 0.25), 14.0, 54.0 * rng.range(0.5, 1.0), 0, 0, 0.0, c);
                    } else if roll < 0.35 {
                        self.prop(rng.pick(&[S::RocherA, S::RocherB]), x, fy + 4.0, angle, 22.0, 16.0, 0, 0, 0.0, c);
                    } else if roll < 0.45 {
                        self.prop(S::Minerai, x, fy, angle, 11.0, 8.0, 1, item::MINERAI, item::VALUE[6] * 2.2, c);
                    } else if roll < 0.52 {
                        self.vent(x, fy, c, &mut rng);
                    }
                }
            }
        }
        // Crystals grow on any face of the rock: walls, ceilings, floors.
        let n_cr = [2, 4, 5, 6, 7][z];
        for _ in 0..n_cr {
            for _ in 0..12 {
                let x = rng.range(36.0, W - 36.0);
                let y = rng.range(y0, y1);
                let d = self.terrain.sdf(x, y);
                if d > 0.0 && d < CELL * 1.5 {
                    let (nx, ny) = self.terrain.normal(x, y);
                    let (bx, by) = (x - nx * (d + 1.0), y - ny * (d + 1.0));
                    let kind = self.crystal_kind(&mut rng, z);
                    self.crystal(bx, by, nx, ny, kind, c, &mut rng);
                    break;
                }
            }
        }
        // Free crawlers.
        if z >= 3 && rng.chance(0.5) {
            let x = rng.range(60.0, W - 60.0);
            if let Some(fy) = self.floor_at(x, y0, y1) {
                let s = if z == 4 && rng.chance(0.5) { 25 } else { 21 };
                self.spawn_creature(s, x, fy - 6.0);
            }
        }
        // The chamber of this chunk, if there is one.
        let chambers: Vec<_> = self.terrain.chambers.iter().filter(|ch| ch.y >= y0 && ch.y < y1).copied().collect();
        for ch in chambers {
            self.chamber(ch, c, &mut rng);
        }
    }

    fn crystal_kind(&self, rng: &mut Rng, z: usize) -> u8 {
        let w = match z {
            0 => [1.0, 0.0, 0.0, 0.0],
            1 => [1.0, 0.35, 0.0, 0.0],
            2 => [0.8, 0.8, 0.25, 0.0],
            3 => [0.3, 0.8, 0.7, 0.15],
            _ => [0.1, 0.5, 0.8, 0.45],
        };
        item::CRISTAL_BLEU + rng.weighted(&w) as u8
    }

    fn crystal(&mut self, x: f32, y: f32, nx: f32, ny: f32, kind: u8, c: usize, rng: &mut Rng) {
        let sprite = match kind {
            item::CRISTAL_BLEU => S::CristalBleu,
            item::CRISTAL_VERT => S::CristalVert,
            item::CRISTAL_ROUGE => S::CristalRouge,
            _ => S::CristalOr,
        };
        let k = rng.range(0.85, 1.25);
        let zone_k = 1.0 + 0.15 * zone_of(y / UNITS_PER_M) as f32;
        self.prop(sprite, x, y, nx.atan2(-ny), 10.0 * k, 14.0 * k, 1, kind, item::VALUE[kind as usize] * zone_k, c);
        self.props.last_mut().unwrap().glow = 1.2;
    }

    fn kelp(&mut self, x: f32, fy: f32, segs: u8, c: usize, rng: &mut Rng) {
        self.prop(S::AlgueSeg, x, fy + 2.0, 0.0, 7.0, 18.0, 3, 0, 0.0, c);
        let p = self.props.last_mut().unwrap();
        p.segs = segs;
        p.tint = Rgb(rng.range(0.85, 1.05), rng.range(0.9, 1.1), rng.range(0.7, 0.95));
    }

    fn vent(&mut self, x: f32, fy: f32, c: usize, rng: &mut Rng) {
        let k = rng.range(0.8, 1.3);
        self.prop(S::Cheminee, x, fy + 4.0, 0.0, 26.0 * k, 44.0 * k, 4, 0, 0.0, c);
        // Tube worms around the vent.
        for _ in 0..rng.int(2, 5) {
            let wx = x + rng.range(-40.0, 40.0);
            if let Some(wy) = self.floor_at(wx, fy - 60.0, fy + 60.0) {
                self.spawn_creature(life::VER_TUBE, wx, wy - 10.0);
            }
        }
    }

    fn chamber(&mut self, ch: crate::terrain::Chamber, c: usize, rng: &mut Rng) {
        let z = zone_of(ch.y / UNITS_PER_M);
        let floor = self.floor_at(ch.x, ch.y - ch.r * 0.5, ch.y + ch.r * 1.2);
        match ch.kind {
            1 => {
                // A wreck on the floor, its mast, and what it carried.
                if let Some(fy) = floor {
                    self.prop(S::Epave, ch.x, fy + 10.0, rng.range(-0.12, 0.12), 140.0, 56.0, 0, 0, 0.0, c);
                    self.prop(S::EpaveMat, ch.x + rng.range(-50.0, 50.0), fy + 6.0, rng.range(-0.7, 0.7), 10.0, 70.0, 0, 0, 0.0, c);
                    self.chest(ch.x + rng.range(-40.0, 40.0), fy, z, c, rng);
                    for _ in 0..rng.int(1, 3) {
                        let ax = ch.x + rng.range(-70.0, 70.0);
                        if let Some(ay) = self.floor_at(ax, fy - 40.0, fy + 40.0) {
                            self.prop(S::Amphore, ax, ay + 1.0, rng.range(-1.2, 1.2), 8.0, 15.0, 1, item::AMPHORE, item::VALUE[7], c);
                        }
                    }
                }
            }
            2 => {
                for _ in 0..rng.int(5, 10) {
                    let kx = ch.x + rng.range(-ch.r, ch.r);
                    if let Some(fy) = self.floor_at(kx, ch.y - ch.r, ch.y + ch.r * 1.2) {
                        self.kelp(kx, fy, rng.int(10, 22) as u8, c, rng);
                    }
                }
            }
            3 => {
                for _ in 0..rng.int(2, 4) {
                    let vx = ch.x + rng.range(-ch.r * 0.7, ch.r * 0.7);
                    if let Some(fy) = self.floor_at(vx, ch.y - ch.r, ch.y + ch.r * 1.2) {
                        self.vent(vx, fy, c, rng);
                    }
                }
            }
            4 => {
                // Ruins of a forgotten city: columns, a statue, a relic.
                if let Some(fy) = floor {
                    self.prop(S::Statue, ch.x, fy + 3.0, rng.range(-0.08, 0.08), 22.0, 34.0, 0, 0, 0.0, c);
                    self.props.last_mut().unwrap().glow = 1.4;
                    for _ in 0..rng.int(2, 4) {
                        let cx = ch.x + rng.range(-ch.r * 0.8, ch.r * 0.8);
                        if let Some(cy) = self.floor_at(cx, fy - 60.0, fy + 60.0) {
                            self.prop(S::Colonne, cx, cy + 3.0, rng.range(-0.3, 0.3), 14.0, 54.0 * rng.range(0.5, 1.0), 0, 0, 0.0, c);
                        }
                    }
                    let ax = ch.x + rng.range(-30.0, 30.0);
                    if let Some(ay) = self.floor_at(ax, fy - 40.0, fy + 40.0) {
                        let id = rng.int(0, 19) as f32;
                        self.prop(S::Artefact, ax, ay - 8.0, 0.0, 11.0, 11.0, 1, item::ARTEFACT, id, c);
                        self.props.last_mut().unwrap().glow = 1.6;
                    }
                    self.chest(ch.x + rng.range(-50.0, 50.0), fy, z, c, rng);
                }
            }
            5 => {
                for _ in 0..rng.int(6, 12) {
                    for _ in 0..20 {
                        let x = ch.x + rng.range(-ch.r, ch.r);
                        let y = ch.y + rng.range(-ch.r, ch.r);
                        let d = self.terrain.sdf(x, y);
                        if d > 0.0 && d < CELL * 1.5 {
                            let (nx, ny) = self.terrain.normal(x, y);
                            let kind = self.crystal_kind(rng, (z + 1).min(4));
                            self.crystal(x - nx * (d + 1.0), y - ny * (d + 1.0), nx, ny, kind, c, rng);
                            break;
                        }
                    }
                }
            }
            _ => {
                if let Some(fy) = floor {
                    if rng.chance(0.5) {
                        self.chest(ch.x, fy, z, c, rng);
                    }
                    for _ in 0..3 {
                        let rx = ch.x + rng.range(-ch.r, ch.r);
                        if let Some(ry) = self.floor_at(rx, fy - 60.0, fy + 60.0) {
                            self.prop(rng.pick(&[S::RocherA, S::RocherB]), rx, ry + 4.0, 0.0, 30.0, 22.0, 0, 0, 0.0, c);
                        }
                    }
                }
            }
        }
    }

    fn chest(&mut self, x: f32, fy: f32, z: usize, c: usize, rng: &mut Rng) {
        if let Some(y) = self.floor_at(x, fy - 50.0, fy + 50.0) {
            let value = [150.0, 300.0, 550.0, 900.0, 1400.0][z] * rng.range(0.8, 1.3);
            // Some chests hold a relic.
            let relic = if rng.chance(0.25 + 0.05 * z as f32) { rng.int(0, 19) as f32 } else { -1.0 };
            self.prop(S::Coffre, x, y + 1.0, rng.range(-0.15, 0.15), 18.0, 13.0, 2, item::COFFRE, value, c);
            self.props.last_mut().unwrap().relic = relic;
        }
    }

    // ---------- the loop ----------

    pub fn step(&mut self, real_dt: f32) {
        self.events.clear();
        let dt = real_dt.min(0.1);
        self.accum += dt;
        let mut steps = 0;
        while self.accum >= FIXED && steps < 4 {
            self.accum -= FIXED;
            steps += 1;
            self.tick(FIXED);
        }
        if steps == 4 {
            self.accum = 0.0;
        }
        // Once per frame: the water, the particles, the plankton.
        self.fluid.follow(self.cam_x, self.cam_y, &self.terrain);
        self.ambient_currents(dt);
        self.fluid.step(dt.max(0.0001));
        self.parts.update(dt, &self.fluid, &self.terrain);
        self.update_plankton(dt);
        self.shake = (self.shake - dt * 25.0).max(0.0);
        self.flash = (self.flash - dt * 2.5).max(0.0);
        self.terrain.update_ring(self.cam_y);
        self.make_props();
        self.fill_hud();
    }

    fn tick(&mut self, dt: f32) {
        self.time += dt;
        self.lights.clear();
        self.terrain.ensure(self.sub.y.max(self.cam_y), 3);
        crate::sub::update(self, dt);
        self.camera(dt);
        self.populate(dt);
        self.update_fish(dt);
        self.update_creatures(dt);
        self.update_props(dt);
        self.update_flares(dt);
        for w in self.waves.iter_mut() {
            w.t += dt;
        }
        self.waves.retain(|w| w.t < w.max);
        for b in self.blips.iter_mut() {
            b.t -= dt;
        }
        self.blips.retain(|b| b.t > 0.0);
        let m = self.cam_y / UNITS_PER_M;
        let z = zone_of(m);
        if z != self.zone && !self.attract {
            if z > self.zone {
                self.event(ev::ZONE, 0.0, 0.0, z as f32, 0.0);
            }
            self.zone = z;
        }
        self.leviathan_t -= dt;
        // A whale sings far away, now and then.
        self.song_t -= dt;
        if self.song_t <= 0.0 {
            self.song_t = self.fx_rng.range(40.0, 90.0);
            if m > 80.0 && m < 2600.0 {
                let pan = self.fx_rng.range(-1.0, 1.0);
                self.event(ev::SONG, pan, 0.0, 0.0, 0.0);
            }
        }
    }

    fn camera(&mut self, dt: f32) {
        let s = &self.sub;
        let (tx, ty) = if self.attract { (W / 2.0, 300.0) } else { (s.x + s.vx * 0.45, s.y + s.vy * 0.5 + 20.0) };
        let k = (if self.state == 0 || self.attract { 3.0 } else { 1.5 } * dt).min(1.0);
        self.cam_x += (tx - self.cam_x) * k;
        self.cam_y += (ty - self.cam_y) * k;
        self.cam_x = clamp(self.cam_x, 160.0, W - 160.0);
    }

    // The ocean is never still: slow currents, stronger deeper in the narrow passages.
    fn ambient_currents(&mut self, dt: f32) {
        if self.fx_rng.chance(dt * 6.0) {
            let x = self.cam_x + self.fx_rng.range(-280.0, 280.0);
            let y = self.cam_y + self.fx_rng.range(-480.0, 480.0);
            let a = self.time * 0.05 + self.fx_rng.range(-0.5, 0.5);
            let f = self.fx_rng.range(8.0, 22.0);
            self.fluid.splat(Splat { x, y, r: 70.0, fx: a.cos() * f, fy: a.sin() * f * 0.4, silt: 0.0 });
        }
    }

    fn update_plankton(&mut self, dt: f32) {
        let (cx, cy) = (self.cam_x, self.cam_y);
        let deep = smoothstep(80.0, 400.0, cy / UNITS_PER_M);
        for i in 0..self.plankton.x.len() {
            let (u, v) = self.fluid.velocity_at(self.plankton.x[i], self.plankton.y[i]);
            self.plankton.x[i] += u * dt;
            self.plankton.y[i] += (v + 4.0) * dt;
            // Stirred water makes it glow.
            let speed = len(u, v);
            let target = smoothstep(18.0, 70.0, speed) * deep;
            let g = self.plankton.glow[i];
            self.plankton.glow[i] = if target > g { g + (target - g) * (8.0 * dt).min(1.0) } else { g - dt * 0.6 };
            // Wrap around the camera.
            let (dx, dy) = (self.plankton.x[i] - cx, self.plankton.y[i] - cy);
            if dx < -420.0 {
                self.plankton.x[i] += 840.0;
            } else if dx > 420.0 {
                self.plankton.x[i] -= 840.0;
            }
            if dy < -720.0 {
                self.plankton.y[i] += 1440.0;
            } else if dy > 720.0 {
                self.plankton.y[i] -= 1440.0;
            }
        }
    }

    fn update_props(&mut self, dt: f32) {
        let (cx, cy) = (self.cam_x, self.cam_y);
        let (px, py) = (self.sub.x, self.sub.y);
        let reach = self.sub.radius + 10.0;
        let can_take = self.sub.alive && self.state == 0 && !self.attract;
        let mut props = std::mem::take(&mut self.props);
        for p in props.iter_mut() {
            if !p.alive || (p.y - cy).abs() > 900.0 {
                continue;
            }
            p.phase += dt;
            match p.kind {
                1 | 5 if can_take => {
                    if p.kind == 5 && p.open >= 1.0 {
                        continue;
                    }
                    let d = len(p.x - px, p.y - p.h * 0.4 - py);
                    if d < reach + p.w * 0.4 {
                        let w = item::WEIGHT[p.item as usize];
                        if self.sub.cargo_used + w > self.sub.cargo_cap {
                            if self.sub.full_t <= 0.0 {
                                self.sub.full_t = 3.0;
                                self.event(ev::CARGO_FULL, p.x, p.y, 0.0, 0.0);
                            }
                            continue;
                        }
                        self.sub.cargo_used += w;
                        let value = if p.item == item::ARTEFACT { 0.0 } else { p.value };
                        self.cargo.extend_from_slice(&[p.item as f32, value, if p.item == item::ARTEFACT { p.value } else { -1.0 }]);
                        if p.kind == 5 {
                            p.open = 1.0; // the clam keeps its shell, the pearl is taken
                        } else {
                            p.alive = false;
                        }
                        let k = if p.item == item::ARTEFACT { ev::TREASURE } else { ev::PICKUP };
                        self.event(k, p.x, p.y, p.item as f32, if p.item == item::ARTEFACT { p.value } else { value });
                        for _ in 0..8 {
                            let a = self.fx_rng.range(0.0, TAU);
                            self.parts.push(p.x, p.y - 4.0, a.cos() * 40.0, a.sin() * 40.0, 0.5, 2.0, 0.5, Rgb(0.8, 0.95, 1.0), 0.9, 3.0, S::Lueur, pf::ADD, 0.0, 0.0);
                        }
                    }
                }
                2 if can_take && p.open < 1.0 => {
                    // A chest opens when the sub comes close.
                    if len(p.x - px, p.y - 6.0 - py) < reach + 16.0 {
                        if self.sub.cargo_used + 2 > self.sub.cargo_cap {
                            if self.sub.full_t <= 0.0 {
                                self.sub.full_t = 3.0;
                                self.event(ev::CARGO_FULL, p.x, p.y, 0.0, 0.0);
                            }
                            continue;
                        }
                        p.open = 1.0;
                        self.sub.cargo_used += 2;
                        self.cargo.extend_from_slice(&[item::COFFRE as f32, p.value, p.relic]);
                        self.event(ev::TREASURE, p.x, p.y, item::COFFRE as f32, p.value);
                        if p.relic >= 0.0 {
                            self.event(ev::TREASURE, p.x, p.y, item::ARTEFACT as f32, p.relic);
                        }
                        for _ in 0..24 {
                            let a = self.fx_rng.range(-2.6, -0.5);
                            let sp = self.fx_rng.range(30.0, 120.0);
                            self.parts.push(p.x, p.y - 8.0, a.cos() * sp, a.sin() * sp, self.fx_rng.range(0.6, 1.4), 2.4, 0.6, Rgb(1.0, 0.85, 0.4), 1.0, 2.0, S::Lueur, pf::ADD | pf::FLUID, 0.0, 0.0);
                        }
                    }
                }
                4 => {
                    // A vent breathes hot water, minerals and bubbles.
                    let top = p.y - p.h * 0.95;
                    if len(p.x - cx, top - cy) < 700.0 {
                        self.fluid.splat(Splat { x: p.x, y: top - 8.0, r: 10.0, fx: 0.0, fy: -55.0, silt: 0.05 });
                        if self.fx_rng.chance(dt * 10.0) {
                            self.parts.push(p.x + self.fx_rng.range(-3.0, 3.0), top, self.fx_rng.range(-6.0, 6.0), -30.0, self.fx_rng.range(2.0, 4.0), 10.0, 34.0, Rgb(0.08, 0.07, 0.07), 0.6, 0.4, S::Limon, pf::FLUID, self.fx_rng.range(0.0, TAU), 0.2);
                        }
                        if self.fx_rng.chance(dt * 6.0) {
                            self.parts.push(p.x, top, 0.0, -20.0, 3.0, 2.0, 3.5, Rgb(1.0, 1.0, 1.0), 0.8, 0.5, S::Bulle, pf::BUOY, 0.0, 0.0);
                        }
                        let flick = 0.8 + 0.2 * (p.phase * 13.0).sin();
                        self.light(p.x, top + 4.0, 90.0, Rgb(1.0, 0.45, 0.15), 0.6 * flick);
                        // Too close to the hot plume.
                        if can_take && (px - p.x).abs() < 24.0 && py < top + 6.0 && py > top - 110.0 {
                            self.sub.heat += dt;
                            if self.sub.heat > 0.4 {
                                self.sub.heat = 0.0;
                                self.hurt(3.0, 4, px, py);
                                self.event(ev::VENT, p.x, top, 0.0, 0.0);
                            }
                        }
                    }
                }
                _ => {}
            }
            // Glowing things light their surroundings.
            if p.kind == 1 && p.item >= item::CRISTAL_BLEU && p.item <= item::CRISTAL_OR && len(p.x - cx, p.y - cy) < 600.0 {
                let col = match p.item {
                    item::CRISTAL_BLEU => Rgb(0.3, 0.7, 1.0),
                    item::CRISTAL_VERT => Rgb(0.35, 1.0, 0.55),
                    item::CRISTAL_ROUGE => Rgb(1.0, 0.3, 0.3),
                    _ => Rgb(1.0, 0.8, 0.3),
                };
                self.light(p.x, p.y - 6.0, 70.0, col, 0.3 * (0.8 + 0.2 * (p.phase * 2.0).sin()));
            } else if (p.sprite == S::Artefact || p.sprite == S::Statue) && len(p.x - cx, p.y - cy) < 600.0 {
                self.light(p.x, p.y - p.h * 0.5, 110.0, Rgb(0.55, 0.8, 1.0), 0.45);
            }
        }
        props.append(&mut self.props);
        self.props = props;
        // Props far above are forgotten (they cannot be reached again in a dive anyway).
        if self.props.len() > 6000 {
            let cy = self.cam_y;
            self.props.retain(|p| p.y > cy - 3000.0);
        }
    }

    fn update_flares(&mut self, dt: f32) {
        let mut flares = std::mem::take(&mut self.flares);
        for f in flares.iter_mut() {
            f.t -= dt;
            f.vx *= 1.0 - 1.2 * dt;
            f.vy = f.vy * (1.0 - 1.2 * dt) + 12.0 * dt;
            let (nx, ny) = (f.x + f.vx * dt, f.y + f.vy * dt);
            if self.terrain.sdf(nx, ny) > 3.0 {
                f.x = nx;
                f.y = ny;
            } else {
                f.vx = 0.0;
                f.vy = 0.0;
            }
            let flick = 0.85 + 0.15 * (self.time * 31.0 + f.x).sin();
            self.light(f.x, f.y, 220.0, Rgb(1.0, 0.25, 0.18), 1.3 * flick * (f.t / 3.0).min(1.0));
            if self.fx_rng.chance(dt * 20.0) {
                self.parts.push(f.x, f.y, self.fx_rng.range(-8.0, 8.0), -15.0, 1.2, 4.0, 14.0, Rgb(1.0, 0.4, 0.3), 0.25, 0.5, S::Limon, pf::ADD | pf::FLUID, self.fx_rng.range(0.0, TAU), 0.0);
            }
        }
        flares.retain(|f| f.t > 0.0);
        self.flares = flares;
    }

    // The hull takes a blow.
    pub fn hurt(&mut self, amount: f32, cause: u8, x: f32, y: f32) {
        if !self.sub.alive || self.state != 0 || self.attract {
            return;
        }
        if cause != 3 && cause != 4 {
            if self.sub.invul > 0.0 {
                return;
            }
            self.sub.invul = 0.7;
        }
        self.sub.hull -= amount;
        self.flash = (self.flash + amount * 0.05).min(1.0);
        self.shake = self.shake.max(amount * 0.5);
        self.event(ev::DAMAGE, x, y, amount, cause as f32);
        for _ in 0..(amount as i32).min(14) {
            let a = self.fx_rng.range(0.0, TAU);
            self.parts.push(self.sub.x, self.sub.y, a.cos() * 60.0, a.sin() * 60.0, 1.6, 2.0, 4.0, Rgb(1.0, 1.0, 1.0), 0.9, 1.0, S::Bulle, pf::BUOY, 0.0, 0.0);
        }
        if self.sub.hull <= 0.0 {
            self.sub.hull = 0.0;
            self.sub.alive = false;
            self.state = 2;
            self.end_t = 0.0;
            self.event(ev::BREACH, self.sub.x, self.sub.y, 0.0, 0.0);
            for _ in 0..80 {
                let a = self.fx_rng.range(0.0, TAU);
                let sp = self.fx_rng.range(20.0, 160.0);
                self.parts.push(self.sub.x, self.sub.y, a.cos() * sp, a.sin() * sp, self.fx_rng.range(1.0, 3.0), 2.0, 5.0, Rgb(1.0, 1.0, 1.0), 0.9, 1.5, S::Bulle, pf::BUOY, 0.0, 0.0);
            }
        }
    }

    fn fill_hud(&mut self) {
        let s = &self.sub;
        let (lx, ly) = s.lamp_origin();
        let h = &mut self.hud;
        h[0] = s.y.max(0.0) / UNITS_PER_M;
        h[1] = s.max_depth;
        h[2] = s.hull;
        h[3] = s.hull_max;
        h[4] = s.rating;
        h[5] = s.energy;
        h[6] = s.energy_max;
        h[7] = s.cargo_used as f32;
        h[8] = s.cargo_cap as f32;
        h[9] = self.cargo.chunks(3).map(|c| c[1]).sum();
        h[10] = s.flares as f32;
        h[11] = if s.special_cd_max > 0.0 { (s.special_cd / s.special_cd_max).max(0.0) } else { 0.0 };
        h[12] = (s.sonar_cd / 4.0).max(0.0);
        h[13] = (s.lamp_on && s.energy > 0.0 && s.alive) as u8 as f32;
        h[14] = lx;
        h[15] = ly;
        h[16] = s.lamp_angle;
        h[17] = s.lamp_half;
        h[18] = s.lamp_range;
        h[19] = s.lamp_power * if self.state == 3 { 0.0 } else { 1.0 };
        h[20] = self.cam_x;
        h[21] = self.cam_y;
        h[22] = self.zone as f32;
        h[23] = self.state as f32;
        h[24] = self.time;
        h[25] = s.danger;
        h[26] = s.leviathan;
        h[27] = s.scan_p;
        h[28] = s.scan_x;
        h[29] = s.scan_y;
        h[30] = s.scan_species;
        h[31] = s.stress;
        h[32] = len(s.vx, s.vy);
        h[33] = s.motor;
        h[34] = (self.fluid.ox as f32) * crate::fluid::CELL;
        h[35] = (self.fluid.oy as f32) * crate::fluid::CELL;
        h[36] = s.x;
        h[37] = s.y;
        h[38] = s.facing;
        h[39] = self.shake;
        h[40] = self.flash;
        h[41] = (-(self.cam_y.max(0.0) / UNITS_PER_M) / 60.0).exp();
        h[42] = s.drilling as u8 as f32;
        h[43] = self.creatures.len() as f32;
        h[44] = self.fish.x.len() as f32;
        h[45] = self.parts.n as f32;
        h[46] = self.scans as f32;
        h[47] = (s.boost > 0.0) as u8 as f32;
        h[48] = self.fluid.silt_at(s.x, s.y);
        h[49] = self.end_t;
        h[50] = s.special as f32;
        h[51] = self.cam_y.max(0.0) / UNITS_PER_M;
        h[52] = (s.energy < s.energy_max * 0.2) as u8 as f32;
        h[53] = self.cargo.len() as f32 / 3.0;
        h[54] = s.radius;
        h[55] = s.pitch;
        let _ = CW;
    }
}
