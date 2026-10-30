// A level of Écho: the maze, the player, the stones they throw, the seals, the
// pebbles and the page lying in the dark, the blind ones, the sounds and the
// points they leave, and the events the page turns into sound and screens.

use crate::creatures::{self, kind as ck, st, Creature};
use crate::echo::{self, tint, Points, Sound};
use crate::level::{self, mat, Level, CELL};
use crate::math::*;
use crate::trace::{cast, Buckets, Sphere, GROUP};

pub const FIXED: f32 = 1.0 / 60.0;

pub mod ev {
    pub const STEP: f32 = 1.0;
    pub const THROW: f32 = 2.0;
    pub const IMPACT: f32 = 3.0;
    pub const CLAP: f32 = 4.0;
    pub const PEBBLE: f32 = 5.0;
    pub const SEAL: f32 = 6.0;
    pub const PAGE: f32 = 7.0;
    pub const EXIT_OPEN: f32 = 8.0;
    pub const EXIT_LOCKED: f32 = 9.0;
    pub const LEVEL_DONE: f32 = 10.0;
    pub const CLICK: f32 = 11.0;
    pub const GROWL: f32 = 12.0;
    pub const SCREAM: f32 = 13.0;
    pub const CSTEP: f32 = 14.0;
    pub const GRAB: f32 = 15.0;
    pub const SURVIVE: f32 = 16.0;
    pub const DRIP: f32 = 17.0;
    pub const DEBRIS: f32 = 18.0;
    pub const CHIME: f32 = 19.0;
    pub const HUNT: f32 = 20.0;
    pub const HEARD: f32 = 21.0;
    pub const GLINT: f32 = 22.0;
    pub const SENSE: f32 = 23.0;
}

// The perks the page sends, index by index (1 = no change).
pub mod perk {
    pub const STEP_VOLUME: usize = 0;
    pub const ECHO_LIFE: usize = 1;
    pub const STONES: usize = 2;
    pub const CREATURE_ECHO: usize = 3;
    pub const DETECT: usize = 4;
    pub const RUN_VOLUME: usize = 5;
    pub const CLAP_RANGE: usize = 6;
    pub const SECOND_CHANCE: usize = 7;
    pub const CHIME: usize = 8;
    pub const STONE_ECHO: usize = 9;
    pub const RED_LIFE: usize = 10;
    pub const RUN_SPEED: usize = 11;
    pub const START_STONES: usize = 12;
    pub const N: usize = 16;
}

pub mod btn {
    pub const THROW: u32 = 1;
    pub const CLAP: u32 = 2;
    pub const RUN: u32 = 4;
    pub const SNEAK: u32 = 8;
}

pub struct Player {
    pub x: f32,
    pub z: f32,
    pub eye: f32,
    pub yaw: f32,
    pub pitch: f32,
    pub speed: f32,
    pub walked: f32,
    pub stones: u32,
    pub max_stones: u32,
    pub clap_cd: f32,
    pub seals: u32,
    pub alive: bool,
    pub chances: u32,
    pub noise: f32,
    pub bob: f32,
    pub running: bool,
    // Input.
    pub mx: f32,
    pub mz: f32,
    pub pressed: u32,
    pub held: u32,
}

#[derive(Clone, Copy)]
pub struct Stone {
    pub p: V3,
    pub v: V3,
    pub bounces: u32,
}

pub const HUD_LEN: usize = 48;

pub struct Game {
    pub rng: Rng,
    pub fx: Rng,
    pub depth: u32,
    pub level: Level,
    pub player: Player,
    pub creatures: Vec<Creature>,
    pub stones: Vec<Stone>,
    pub seals: Vec<(f32, f32, bool)>,
    pub pebbles: Vec<(f32, f32, bool)>,
    pub page: Option<(f32, f32, bool)>,
    pub sounds: Vec<Sound>,
    pub points: Points,
    pub spheres: Vec<Sphere>,
    pub events: Vec<f32>,
    pub hud: [f32; HUD_LEN],
    pub cout: Vec<f32>,
    pub perks: [f32; perk::N],
    pub time: f32,
    pub accum: f32,
    pub state: u8, // 0 playing, 1 caught, 2 level cleared, 3 title
    pub end_t: f32,
    pub exit_open: bool,
    pub chime_t: f32,
    pub drip_t: f32,
    pub debris_t: f32,
    pub glint_t: f32,
    pub room_t: f32,
    pub room: (f32, f32),
    pub budget: u32,
    pub danger: f32,
    pub flow: Vec<f32>,
    pub attract: bool,
    pub locked_t: f32,
    pub clap_auto: f32,
    pub grab_yaw: f32,
    pub ear: Vec<f32>,
    pub ear_t: f32,
    pub buckets: Buckets,
    pub last_noise: (f32, f32),
}

impl Game {
    pub fn new(seed: u64, depth: u32, perks: &[f32], attract: bool) -> Game {
        let level = level::generate(seed, depth);
        let mut p = [1.0f32; perk::N];
        for (i, v) in perks.iter().enumerate().take(perk::N) {
            if *v > 0.0 {
                p[i] = *v;
            }
        }
        let (sx, sz) = level.spawn;
        let max_stones = 4 + p[perk::STONES] as u32 - 1;
        let start = if perks.len() > perk::START_STONES && perks[perk::START_STONES] > 0.0 { perks[perk::START_STONES] as u32 } else { 3 };
        let mut g = Game {
            rng: Rng::new(seed ^ depth as u64),
            fx: Rng::new(seed ^ 0xEC40 ^ depth as u64),
            depth,
            player: Player { x: sx, z: sz, eye: 1.55, yaw: 0.0, pitch: 0.0, speed: 0.0, walked: 0.0, stones: start.min(max_stones), max_stones, clap_cd: 0.0, seals: 0, alive: true, chances: (p[perk::SECOND_CHANCE] - 1.0).max(0.0) as u32, noise: 0.0, bob: 0.0, running: false, mx: 0.0, mz: 0.0, pressed: 0, held: 0 },
            seals: level.seals.iter().map(|s| (s.0, s.1, true)).collect(),
            pebbles: level.pebbles.iter().map(|s| (s.0, s.1, true)).collect(),
            page: level.page.map(|s| (s.0, s.1, true)),
            level,
            creatures: Vec::new(),
            stones: Vec::new(),
            sounds: Vec::new(),
            points: Points::new(),
            spheres: Vec::new(),
            events: Vec::with_capacity(256),
            hud: [0.0; HUD_LEN],
            cout: Vec::new(),
            perks: p,
            time: 0.0,
            accum: 0.0,
            state: if attract { 3 } else { 0 },
            end_t: 0.0,
            exit_open: false,
            chime_t: 1.0,
            drip_t: 2.0,
            debris_t: 25.0,
            glint_t: 0.5,
            room_t: 0.0,
            room: (6.0, 0.5),
            budget: 3000,
            danger: 0.0,
            flow: Vec::new(),
            attract,
            locked_t: 0.0,
            clap_auto: 1.0,
            grab_yaw: 0.0,
            ear: Vec::new(),
            ear_t: 0.0,
            buckets: Buckets::new(),
            last_noise: (-1.0, -1.0),
        };
        // Face the way out of the first room.
        let (ex, ez) = g.level.exit;
        g.player.yaw = (ex - sx).atan2(ez - sz);
        // The blind ones, in the far rooms.
        let count = if attract { 2 } else { (1 + depth).min(8) };
        for n in 0..count {
            let lair = g.level.lairs[n as usize % g.level.lairs.len()];
            let roll = g.rng.f();
            let k = if depth >= 4 && roll < 0.2 {
                ck::MUET
            } else if depth >= 3 && roll < 0.38 {
                ck::COLOSSE
            } else if depth >= 1 && roll < 0.65 {
                ck::HURLEUR
            } else {
                ck::RODEUR
            };
            let (x, z) = (lair.0 + g.rng.range(-1.5, 1.5), lair.1 + g.rng.range(-1.5, 1.5));
            let mut c = Creature::new(k, x, z, &mut g.rng);
            if depth == 0 {
                // The first one is gentler: harder of hearing, slower, and no stalker.
                c.ears *= 0.75;
                c.pace *= 0.9;
                c.stalker = 0.0;
            }
            let (mut cx, mut cz) = (c.x, c.z);
            g.level.collide(&mut cx, &mut cz, 0.6, 0.0, 1.8);
            c.x = cx;
            c.z = cz;
            g.creatures.push(c);
        }
        // A first breath of sound to see the room you wake up in.
        let eye = v3(sx, 1.2, sz);
        g.sound(eye, 3000, 14.0, 1, 4.0, tint::WHITE, 0.8, 0.0, -2);
        g
    }

    pub fn event(&mut self, kind: f32, x: f32, y: f32, z: f32, a: f32, b: f32) {
        if self.events.len() < 1200 {
            self.events.extend_from_slice(&[kind, x, y, z, a, b]);
        }
    }

    // A sound: rays for the eyes, and a loudness (metres of corridor) for the ears of the blind.
    #[allow(clippy::too_many_arguments)]
    pub fn sound(&mut self, o: V3, rays: u32, range: f32, bounces: u8, life: f32, t: u8, gain: f32, loud: f32, source: i32) {
        let life = life * self.perks[perk::ECHO_LIFE] * if t == tint::RED { self.perks[perk::RED_LIFE] } else { 1.0 };
        let rays = (rays as f32 * if t == tint::RED { self.perks[perk::CREATURE_ECHO] } else { 1.0 }) as u32;
        if self.sounds.len() < 64 {
            self.sounds.push(Sound { o, rays, done: 0, range, bounces, life, tint: t, t0: self.time, gain });
        }
        if loud > 0.0 && !self.attract {
            self.hear(o, loud, source);
        }
    }

    // Who hears it, and what they do.
    fn hear(&mut self, o: V3, loud: f32, source: i32) {
        let mut flow = std::mem::take(&mut self.flow);
        self.level.flow(o.x, o.z, &mut flow);
        let detect = self.perks[perk::DETECT];
        if source < 0 && loud > 4.0 {
            self.last_noise = (o.x, o.z);
        }
        let mut screams: Vec<usize> = Vec::new();
        for (id, c) in self.creatures.iter_mut().enumerate() {
            if id as i32 == source || c.state == st::STUNNED {
                continue;
            }
            let (i, j) = self.level.cell_of(c.x, c.z);
            let Some(k) = self.level.idx(i, j) else { continue };
            let d = flow[k];
            // Standing still and listening, they hear better.
            let still = if c.state == st::LISTEN { 1.3 } else { 1.0 };
            let ears = creatures::stats(c.kind).hearing * c.ears * still * if source >= 0 { 1.0 } else { detect };
            if !d.is_finite() || d > loud * ears {
                continue;
            }
            let sure = d < loud * ears * 0.55 || c.state == st::HUNT;
            let was = c.state;
            c.tx = o.x;
            c.tz = o.z;
            c.flow.clone_from(&flow);
            c.timer = 0.0;
            c.alert = 1.0;
            if source < 0 && sure {
                c.state = st::HUNT;
                if was != st::HUNT {
                    self.events.extend_from_slice(&[ev::HUNT, c.x, 1.5, c.z, id as f32, c.kind as f32]);
                    if c.kind == ck::HURLEUR {
                        screams.push(id);
                    }
                }
            } else if was != st::HUNT {
                c.state = st::INVESTIGATE;
                self.events.extend_from_slice(&[ev::HEARD, c.x, 1.5, c.z, id as f32, c.kind as f32]);
            }
        }
        self.flow = flow;
        for id in screams {
            let c = &self.creatures[id];
            let o = v3(c.x, 1.6, c.z);
            self.event(ev::SCREAM, o.x, o.y, o.z, id as f32, 0.0);
            self.sound(o, 1500, 22.0, 1, 3.0, tint::RED, 1.0, 26.0, id as i32);
        }
    }

    // ---------- the loop ----------

    pub fn step(&mut self, dt: f32) {
        self.events.clear();
        let dt = dt.min(0.1);
        self.accum += dt;
        let mut n = 0;
        while self.accum >= FIXED && n < 6 {
            self.accum -= FIXED;
            n += 1;
            self.tick(FIXED);
        }
        if n == 6 {
            self.accum = 0.0;
        }
        // Bodies for the rays, then the rays themselves.
        self.spheres.clear();
        let mut parts = Vec::with_capacity(16);
        for (id, c) in self.creatures.iter().enumerate() {
            // Each body behind its bound, so most rays only test one sphere for it.
            parts.clear();
            c.body(id as i32, &mut parts);
            let n = parts.len() as f32;
            let mid = parts.iter().fold(v3(0.0, 0.0, 0.0), |a, q| a.add(q.c)).mul(1.0 / n.max(1.0));
            let r = parts.iter().fold(0.0f32, |a, q| a.max(q.c.sub(mid).len() + q.r));
            self.spheres.push(Sphere { c: mid, r, mat: mat::FLESH, who: GROUP - parts.len() as i32 });
            self.spheres.extend_from_slice(&parts);
        }
        for s in self.seals.iter().filter(|s| s.2) {
            self.spheres.push(Sphere { c: v3(s.0, 1.0 + (self.time * 1.3 + s.0).sin() * 0.05, s.1), r: 0.17, mat: mat::SEAL, who: 1000 });
        }
        for s in self.pebbles.iter().filter(|s| s.2) {
            self.spheres.push(Sphere { c: v3(s.0, 0.09, s.1), r: 0.09, mat: mat::PEBBLE, who: 2000 });
        }
        if let Some(pg) = self.page.filter(|p| p.2) {
            self.spheres.push(Sphere { c: v3(pg.0, 0.85, pg.1), r: 0.15, mat: mat::PAGE, who: 3000 });
        }
        let budget = self.budget;
        self.buckets.fill(&self.level, &self.spheres);
        echo::trace(&mut self.sounds, &self.level, &self.spheres, &self.buckets, &mut self.points, &mut self.fx, budget);
        self.points.end_frame();
        self.fill_out();
    }

    fn tick(&mut self, dt: f32) {
        self.time += dt;
        self.ear_t -= dt;
        if self.ear_t <= 0.0 {
            self.ear_t = 0.25;
            let mut ear = std::mem::take(&mut self.ear);
            self.level.flow(self.player.x, self.player.z, &mut ear);
            self.ear = ear;
        }
        match self.state {
            0 => {
                self.player_update(dt);
                self.creatures_update(dt);
                self.stones_update(dt);
                self.world_update(dt);
            }
            1 | 2 => {
                self.end_t += dt;
                if self.state == 1 {
                    // Caught: the head is turned to face it.
                    let p = &mut self.player;
                    p.yaw += angle_diff(p.yaw, self.grab_yaw) * (dt * 14.0).min(1.0);
                    p.pitch = approach(p.pitch, -0.12, dt * 4.0);
                }
                self.creatures_update(dt);
            }
            _ => {
                self.attract_update(dt);
                self.creatures_update(dt);
                self.world_update(dt);
            }
        }
    }

    fn player_update(&mut self, dt: f32) {
        let pressed = self.player.pressed;
        self.player.pressed = 0;
        let held = self.player.held;
        let p = &mut self.player;
        p.clap_cd = (p.clap_cd - dt).max(0.0);
        let m = (p.mx * p.mx + p.mz * p.mz).sqrt().min(1.0);
        let run = (held & btn::RUN != 0 || m > 0.93) && held & btn::SNEAK == 0;
        let sneak = held & btn::SNEAK != 0 || m < 0.45;
        let pace = if m < 0.05 { 0.0 } else if run { 4.1 * self.perks[perk::RUN_SPEED] } else if sneak { 1.15 } else { 2.3 };
        p.running = run && m > 0.05;
        let (fx, fz) = (p.yaw.sin(), p.yaw.cos());
        let (rx, rz) = (fz, -fx);
        let (mut dx, mut dz) = (rx * p.mx + fx * p.mz, rz * p.mx + fz * p.mz);
        let l = (dx * dx + dz * dz).sqrt();
        if l > 1e-4 {
            dx /= l;
            dz /= l;
        }
        p.speed = approach(p.speed, pace, dt * 10.0);
        let (ox, oz) = (p.x, p.z);
        p.x += dx * p.speed * dt;
        p.z += dz * p.speed * dt;
        let (mut x, mut z) = (p.x, p.z);
        self.level.collide(&mut x, &mut z, 0.28, 0.0, 1.7);
        let p = &mut self.player;
        p.x = x;
        p.z = z;
        let moved = ((p.x - ox).powi(2) + (p.z - oz).powi(2)).sqrt();
        p.walked += moved;
        p.eye = approach(p.eye, if sneak && pace > 0.0 { 1.25 } else { 1.55 }, dt * 2.0);
        p.bob += moved * if run { 3.2 } else { 4.0 };
        // Footsteps: each one is a small sound.
        let stride = if run { 1.15 } else if sneak { 0.62 } else { 0.78 };
        if p.walked >= stride {
            p.walked = 0.0;
            let floor = self.level.floor_at(p.x, p.z);
            let wet = if floor == mat::WATER { 1.6 } else { 1.0 };
            let (rays, range, life, loud, gain) = if run {
                (900, 17.0, 3.2, 15.0 * self.perks[perk::RUN_VOLUME], 0.95)
            } else if sneak {
                (200, 5.5, 2.0, 1.5, 0.55)
            } else {
                (600, 12.0, 3.0, 7.0, 0.9)
            };
            let v = self.perks[perk::STEP_VOLUME];
            let o = v3(p.x, 0.35, p.z);
            let noise = if run { 1.0 } else if sneak { 0.2 } else { 0.5 };
            p.noise = p.noise.max(noise);
            self.event(ev::STEP, o.x, o.y, o.z, floor as f32, noise * v * wet);
            self.sound(o, (rays as f32 * wet.sqrt()) as u32, range, 1, life, tint::WHITE, gain, loud * v * wet, -1);
        }
        let p = &mut self.player;
        p.noise = (p.noise - dt * 0.6).max(0.0);
        // Throw a stone.
        if pressed & btn::THROW != 0 && p.stones > 0 {
            p.stones -= 1;
            let (cp, sp) = (p.pitch.cos(), p.pitch.sin());
            let dir = v3(p.yaw.sin() * cp, -sp, p.yaw.cos() * cp);
            let o = v3(p.x, p.eye - 0.1, p.z).add(dir.mul(0.35));
            self.stones.push(Stone { p: o, v: dir.mul(10.0).add(v3(0.0, 2.2, 0.0)), bounces: 0 });
            self.event(ev::THROW, o.x, o.y, o.z, 0.0, 0.0);
        }
        // Clap.
        let p = &mut self.player;
        if pressed & btn::CLAP != 0 && p.clap_cd <= 0.0 {
            p.clap_cd = 2.4;
            p.noise = 1.0;
            let o = v3(p.x, p.eye - 0.2, p.z);
            self.event(ev::CLAP, o.x, o.y, o.z, 0.0, 0.0);
            let range = 42.0 * self.perks[perk::CLAP_RANGE];
            self.sound(o, 8000, range, 2, 6.5, tint::WHITE, 1.0, 26.0, -1);
        }
        // Picking things up.
        let (px, pz) = (self.player.x, self.player.z);
        for i in 0..self.pebbles.len() {
            let s = self.pebbles[i];
            if s.2 && (s.0 - px).powi(2) + (s.1 - pz).powi(2) < 0.75 * 0.75 && self.player.stones < self.player.max_stones {
                self.pebbles[i].2 = false;
                self.player.stones += 1;
                self.event(ev::PEBBLE, s.0, 0.1, s.1, self.player.stones as f32, 0.0);
            }
        }
        for i in 0..self.seals.len() {
            let s = self.seals[i];
            if s.2 && (s.0 - px).powi(2) + (s.1 - pz).powi(2) < 0.85 * 0.85 {
                self.seals[i].2 = false;
                self.player.seals += 1;
                let need = self.seals.len() as f32;
                self.event(ev::SEAL, s.0, 1.0, s.1, self.player.seals as f32, need);
                self.sound(v3(s.0, 1.0, s.1), 700, 9.0, 1, 3.0, tint::GOLD, 1.0, 0.0, -2);
                if self.player.seals as usize >= self.seals.len() && !self.exit_open {
                    self.exit_open = true;
                    let (ex, ez) = self.level.exit;
                    self.event(ev::EXIT_OPEN, ex, 1.2, ez, 0.0, 0.0);
                    // The door grinds open: everyone hears it.
                    self.sound(v3(ex, 1.2, ez), 1800, 20.0, 1, 4.0, tint::GREEN, 1.0, 22.0, -2);
                }
            }
        }
        if let Some(pg) = self.page {
            if pg.2 && (pg.0 - px).powi(2) + (pg.1 - pz).powi(2) < 0.85 * 0.85 {
                self.page = Some((pg.0, pg.1, false));
                self.event(ev::PAGE, pg.0, 0.85, pg.1, 0.0, 0.0);
            }
        }
        // The way out.
        let (ex, ez) = self.level.exit;
        let de = ((ex - px).powi(2) + (ez - pz).powi(2)).sqrt();
        self.locked_t = (self.locked_t - dt).max(0.0);
        if de < 1.1 {
            if self.exit_open {
                self.state = 2;
                self.end_t = 0.0;
                self.event(ev::LEVEL_DONE, ex, 1.2, ez, 0.0, 0.0);
            } else if self.locked_t <= 0.0 {
                self.locked_t = 3.0;
                let missing = self.seals.len() as f32 - self.player.seals as f32;
                self.event(ev::EXIT_LOCKED, ex, 1.2, ez, missing, 0.0);
            }
        }
    }

    fn stones_update(&mut self, dt: f32) {
        let mut stones = std::mem::take(&mut self.stones);
        let mut keep = Vec::with_capacity(stones.len());
        for mut s in stones.drain(..) {
            s.v.y -= 9.8 * dt;
            let step = s.v.mul(dt);
            let l = step.len();
            let dir = step.mul(1.0 / l.max(1e-6));
            let bodies: Vec<Sphere> = self.creatures.iter().enumerate().flat_map(|(id, c)| {
                let mut v = Vec::new();
                c.body(id as i32, &mut v);
                v
            }).collect();
            match cast(&self.level, s.p, dir, l + 0.05, &bodies) {
                Some(h) => {
                    let speed = s.v.len();
                    s.p = h.p.add(h.n.mul(0.03));
                    s.v = s.v.reflect(h.n).mul(0.35);
                    s.bounces += 1;
                    if speed > 2.0 {
                        let k = (speed / 10.0).min(1.0);
                        let water = h.mat == mat::WATER;
                        self.event(ev::IMPACT, h.p.x, h.p.y, h.p.z, h.mat as f32, k);
                        let (rays, range) = if s.bounces == 1 { (2400, 24.0) } else { (600, 10.0) };
                        let e = self.perks[perk::STONE_ECHO];
                        self.sound(h.p.add(h.n.mul(0.05)), (rays as f32 * e * k.max(0.4)) as u32, range * e.sqrt(), 1, 4.5, tint::WHITE, 0.9 * k.max(0.5), 18.0 * k * if water { 0.8 } else { 1.0 }, -3);
                        // A creature hit by a stone knows something is there.
                        if h.who >= 0 && (h.who as usize) < self.creatures.len() {
                            let c = &mut self.creatures[h.who as usize];
                            c.state = st::INVESTIGATE;
                            c.alert = 1.0;
                        }
                    }
                    if s.bounces >= 3 || speed < 1.2 {
                        // It comes to rest and can be picked up again.
                        if self.level.open(self.level.cell_of(s.p.x, s.p.z).0, self.level.cell_of(s.p.x, s.p.z).1) {
                            self.pebbles.push((s.p.x, s.p.z, true));
                        }
                        continue;
                    }
                }
                None => s.p = s.p.add(step),
            }
            if s.p.y < -1.0 {
                continue;
            }
            keep.push(s);
        }
        self.stones = keep;
    }

    fn creatures_update(&mut self, dt: f32) {
        let (px, pz) = (self.player.x, self.player.z);
        let mut danger: f32 = 0.0;
        let mut out: Vec<(f32, V3, i32, u32, f32, f32)> = Vec::new(); // event kind, pos, id, rays, range, gain
        let n = self.creatures.len();
        for id in 0..n {
            let mut c = std::mem::replace(&mut self.creatures[id], Creature::new(0, 0.0, 0.0, &mut Rng::new(1)));
            let s = creatures::stats(c.kind);
            let was = c.state;
            c.timer -= dt;
            c.click_t -= dt;
            c.sense_t -= dt;
            c.alert = (c.alert - dt * 0.2).max(0.0);
            let pace = match c.state {
                st::HUNT => (s.hunt * c.pace).min(4.0),
                st::INVESTIGATE => s.search * c.pace,
                st::WANDER => s.wander * c.pace,
                _ => 0.0,
            };
            match c.state {
                st::STUNNED | st::LISTEN => {
                    c.speed = approach(c.speed, 0.0, dt * 4.0);
                    if c.timer <= 0.0 {
                        if c.sensed {
                            // Nothing more to hear: it goes to feel where the air moved.
                            c.sensed = false;
                            c.state = st::INVESTIGATE;
                            self.level.flow(c.tx, c.tz, &mut c.flow);
                        } else {
                            c.state = st::WANDER;
                        }
                        c.timer = 0.0;
                    }
                }
                _ => {
                    if c.state == st::WANDER && (c.timer <= 0.0 || c.flow.is_empty()) {
                        // Somewhere else to prowl: a room at random, or, for the stalkers, the
                        // one nearest to where you last made a noise.
                        let rooms = &self.level.rooms;
                        let r = if self.last_noise.0 >= 0.0 && self.rng.f() < c.stalker {
                            let (nx, nz) = self.last_noise;
                            *rooms.iter().min_by(|a, b| {
                                let (ax, az) = a.center();
                                let (bx, bz) = b.center();
                                ((ax - nx).powi(2) + (az - nz).powi(2)).partial_cmp(&((bx - nx).powi(2) + (bz - nz).powi(2))).unwrap_or(std::cmp::Ordering::Equal)
                            }).unwrap()
                        } else {
                            rooms[self.rng.int(0, rooms.len() as i32 - 1) as usize]
                        };
                        let (tx, tz) = r.center();
                        c.tx = tx + self.rng.range(-1.0, 1.0);
                        c.tz = tz + self.rng.range(-1.0, 1.0);
                        self.level.flow(c.tx, c.tz, &mut c.flow);
                        c.timer = self.rng.range(12.0, 25.0);
                    } else if c.state == st::WANDER && self.rng.f() < dt * 0.05 {
                        // Now and then it stops dead, and listens.
                        c.state = st::LISTEN;
                        c.timer = self.rng.range(1.5, 3.5) * c.patience;
                    }
                    let left = c.walk(&self.level, dt, pace);
                    if left < 0.6 {
                        if c.state == st::HUNT {
                            out.push((ev::GROWL, v3(c.x, 1.4 * c.scale, c.z), id as i32, 0, 0.0, 0.0));
                        }
                        c.state = st::LISTEN;
                        c.timer = self.rng.range(2.0, 4.5) * c.patience;
                    }
                }
            }
            // Its voice: clicks to see, steps when it runs.
            let head = v3(c.x + c.heading.sin() * 0.25, 1.55 * c.scale, c.z + c.heading.cos() * 0.25);
            if c.kind != ck::MUET && c.click_t <= 0.0 {
                c.click_t = (1.0 + c.stalker)
                    * match c.state {
                        st::HUNT => self.fx.range(0.7, 1.1),
                        st::INVESTIGATE | st::LISTEN => self.fx.range(1.1, 1.9),
                        _ => self.fx.range(2.4, 4.6),
                    };
                if c.kind == ck::COLOSSE {
                    if self.fx.chance(0.35) {
                        out.push((ev::GROWL, head, id as i32, 900, 16.0, 0.9));
                    }
                } else {
                    out.push((ev::CLICK, head, id as i32, 240, 9.0, 0.8));
                }
            }
            c.step_t -= dt * c.speed;
            let stride = if c.kind == ck::COLOSSE { 1.4 } else { 1.0 };
            if c.step_t <= 0.0 && c.speed > 0.4 {
                c.step_t = stride;
                if c.kind == ck::COLOSSE || (c.speed > 2.4 && c.kind != ck::MUET) {
                    let (rays, range) = if c.kind == ck::COLOSSE { (380, 13.0) } else { (90, 5.0) };
                    out.push((ev::CSTEP, v3(c.x, 0.1, c.z), id as i32, rays, range, 0.7));
                }
            }
            // Breath, for the ears.
            let d = ((c.x - px).powi(2) + (c.z - pz).powi(2)).sqrt();
            c.breath = approach(c.breath, if c.state == st::HUNT { 1.0 } else { 0.4 }, dt);
            if c.state == st::HUNT {
                danger = danger.max(1.0 - d / 16.0);
            } else if c.state == st::INVESTIGATE {
                danger = danger.max((1.0 - d / 12.0) * 0.6);
            } else {
                danger = danger.max((1.0 - d / 7.0) * 0.4);
            }
            // The grab: only when it knows something is there. One that was only wandering
            // feels the air first, freezes and sniffs: a second or two to slip away in silence.
            let reach = s.radius * c.scale + 0.45;
            let aware = [c.state, was].iter().any(|&q| q == st::HUNT || q == st::INVESTIGATE);
            if self.state == 0 && !aware && c.state != st::STUNNED && !c.sensed && c.sense_t <= 0.0 && d < reach + 1.7 {
                let (ci, cj) = self.level.cell_of(c.x, c.z);
                let near = self.level.idx(ci, cj).and_then(|k| self.ear.get(k).copied()).map_or(false, |p| p < 4.5);
                if near {
                    c.state = st::LISTEN;
                    c.sensed = true;
                    c.sense_t = 6.0;
                    c.timer = self.rng.range(1.1, 1.8);
                    c.tx = px;
                    c.tz = pz;
                    out.push((ev::SENSE, head, id as i32, 320, 5.0, 0.8));
                }
            }
            if self.state == 0 && aware && d < reach {
                if self.player.chances > 0 {
                    self.player.chances -= 1;
                    c.state = st::STUNNED;
                    c.timer = 3.5;
                    let (ax, az) = ((px - c.x) / d.max(0.01), (pz - c.z) / d.max(0.01));
                    self.player.x += ax * 1.2;
                    self.player.z += az * 1.2;
                    c.x -= ax * 0.6;
                    c.z -= az * 0.6;
                    out.push((ev::SURVIVE, head, id as i32, 1200, 6.0, 1.0));
                } else {
                    self.state = 1;
                    self.end_t = 0.0;
                    self.player.alive = false;
                    self.grab_yaw = (c.x - px).atan2(c.z - pz);
                    out.push((ev::GRAB, head, id as i32, 2600, 4.0, 1.4));
                }
            }
            self.creatures[id] = c;
        }
        for (k, o, id, rays, range, gain) in out {
            self.event(k, o.x, o.y, o.z, id as f32, self.creatures[id as usize].kind as f32);
            if rays > 0 {
                let loud = if k == ev::GROWL { 14.0 } else { 0.0 };
                self.sound(o, rays, range, 1, 2.4, tint::RED, gain, loud, id);
            }
        }
        self.danger = approach(self.danger, danger.max(0.0), dt * 0.9);
    }

    fn world_update(&mut self, dt: f32) {
        let (px, pz) = (self.player.x, self.player.z);
        // The exit calls softly.
        self.chime_t -= dt;
        if self.chime_t <= 0.0 {
            self.chime_t = if self.exit_open { 1.8 } else { 2.8 };
            let (ex, ez) = self.level.exit;
            let o = v3(ex, 1.6, ez);
            self.event(ev::CHIME, o.x, o.y, o.z, self.exit_open as u8 as f32, 0.0);
            let k = self.perks[perk::CHIME];
            self.sound(o, (if self.exit_open { 260.0 } else { 110.0 } * k) as u32, 6.0 + 2.0 * k, 0, 2.2, tint::GREEN, 0.9, 0.0, -2);
        }
        // Seals glint when you are near.
        self.glint_t -= dt;
        if self.glint_t <= 0.0 {
            self.glint_t = 1.6;
            let near: Vec<(f32, f32)> = self.seals.iter().filter(|s| s.2 && (s.0 - px).powi(2) + (s.1 - pz).powi(2) < 13.0 * 13.0).map(|s| (s.0, s.1)).collect();
            for (x, z) in near {
                self.event(ev::GLINT, x, 1.0, z, 0.0, 0.0);
                self.sound(v3(x, 1.0, z), 36, 2.6, 0, 1.6, tint::GOLD, 0.9, 0.0, -2);
            }
        }
        // Drops of water, near you, now and then.
        self.drip_t -= dt;
        if self.drip_t <= 0.0 {
            self.drip_t = self.fx.range(1.5, 5.0) * if self.level.theme == 1 { 0.5 } else { 1.0 };
            for _ in 0..8 {
                let (x, z) = (px + self.fx.range(-9.0, 9.0), pz + self.fx.range(-9.0, 9.0));
                let (i, j) = self.level.cell_of(x, z);
                if self.level.open(i, j) {
                    self.event(ev::DRIP, x, 0.05, z, 0.0, 0.0);
                    self.sound(v3(x, 0.05, z), 50, 3.2, 0, 1.6, tint::WHITE, 0.5, 0.0, -2);
                    break;
                }
            }
        }
        // Far away, something falls: cover for you, a lure for them.
        self.debris_t -= dt;
        if self.debris_t <= 0.0 {
            self.debris_t = self.fx.range(25.0, 60.0);
            let r = self.level.rooms[self.fx.int(0, self.level.rooms.len() as i32 - 1) as usize];
            let (x, z) = r.center();
            if (x - px).powi(2) + (z - pz).powi(2) > 12.0 * 12.0 {
                let y = self.level.ceil_at(x, z) * 0.5;
                self.event(ev::DEBRIS, x, y, z, 0.0, 0.0);
                self.sound(v3(x, y, z), 600, 12.0, 1, 3.0, tint::WHITE, 0.6, 12.0, -3);
            }
        }
        // How big the space around you sounds (for the reverb).
        self.room_t -= dt;
        if self.room_t <= 0.0 {
            self.room_t = 0.4;
            let o = v3(px, 1.4, pz);
            let mut sum = 0.0;
            for k in 0..12 {
                let a = TAU * k as f32 / 12.0;
                let d = v3(a.sin(), 0.08, a.cos()).norm();
                sum += cast(&self.level, o, d, 40.0, &[]).map_or(40.0, |h| h.t);
            }
            let ceil = self.level.ceil_at(px, pz);
            let size = (sum / 12.0 * 0.7 + ceil * 0.6).min(30.0);
            let damp = match self.level.floor_at(px, pz) {
                mat::WATER => 0.25,
                _ => match self.level.theme {
                    2 => 0.65,
                    4 => 0.85,
                    3 => 0.3,
                    _ => 0.5,
                },
            };
            self.room = (lerp(self.room.0, size, 0.5), damp);
        }
    }

    // The title: wander the maze by itself, clapping now and then.
    fn attract_update(&mut self, dt: f32) {
        let p = &self.player;
        if self.flow.is_empty() || ((self.hud[18] - p.x).powi(2) + (self.hud[19] - p.z).powi(2)) < 1.0 || self.clap_auto > 30.0 {
            let r = self.level.rooms[self.rng.int(0, self.level.rooms.len() as i32 - 1) as usize];
            let (tx, tz) = r.center();
            self.hud[18] = tx;
            self.hud[19] = tz;
            self.level.flow(tx, tz, &mut self.flow);
            self.clap_auto = 0.0;
        }
        let (tx, tz) = (self.hud[18], self.hud[19]);
        let mut walker = Creature::new(0, self.player.x, self.player.z, &mut Rng::new(3));
        walker.heading = self.player.yaw;
        walker.speed = self.player.speed;
        walker.tx = tx;
        walker.tz = tz;
        walker.flow = std::mem::take(&mut self.flow);
        walker.walk(&self.level, dt, 1.4);
        self.flow = std::mem::take(&mut walker.flow);
        let p = &mut self.player;
        let moved = ((walker.x - p.x).powi(2) + (walker.z - p.z).powi(2)).sqrt();
        p.x = walker.x;
        p.z = walker.z;
        p.speed = walker.speed;
        p.yaw += angle_diff(p.yaw, walker.heading) * (2.0 * dt).min(1.0);
        p.pitch = (self.time * 0.2).sin() * 0.08;
        p.walked += moved;
        p.bob += moved * 4.0;
        self.clap_auto += dt;
        if p.walked > 0.8 {
            p.walked = 0.0;
            let o = v3(p.x, 0.15, p.z);
            self.sound(o, 380, 10.0, 1, 2.6, tint::WHITE, 0.7, 0.0, -2);
        }
        if (self.clap_auto % 6.0) < dt {
            let o = v3(self.player.x, 1.4, self.player.z);
            self.sound(o, 6000, 30.0, 2, 6.0, tint::WHITE, 0.9, 0.0, -2);
        }
    }

    // How far a sound at (x, y, z) seems to the player: straight through the air when nothing is
    // in between, around the corners (longer, so muffled and wetter) when the maze is in the way.
    pub fn hear_dist(&self, x: f32, y: f32, z: f32) -> f32 {
        let o = v3(self.player.x, self.player.eye, self.player.z);
        let d = v3(x, y, z).sub(o);
        let l = d.len();
        if l < 0.4 {
            return l;
        }
        if cast(&self.level, o, d.mul(1.0 / l), l - 0.2, &[]).is_none() {
            return l;
        }
        let (i, j) = self.level.cell_of(x, z);
        let path = self.level.idx(i, j).and_then(|k| self.ear.get(k).copied()).unwrap_or(f32::INFINITY);
        if path.is_finite() {
            path.max(l) * 1.15 + 1.5
        } else {
            l * 2.0 + 4.0
        }
    }

    fn fill_out(&mut self) {
        let p = &self.player;
        let h = &mut self.hud;
        let bob = if self.state == 0 || self.state == 3 { (p.bob).sin() * 0.025 * (p.speed / 2.0).min(1.5) } else { 0.0 };
        h[0] = p.x;
        h[1] = p.eye + bob;
        h[2] = p.z;
        h[3] = p.yaw;
        h[4] = p.pitch;
        h[5] = p.stones as f32;
        h[6] = p.max_stones as f32;
        h[7] = p.seals as f32;
        h[8] = self.seals.len() as f32;
        h[9] = (p.clap_cd / 2.4).max(0.0);
        h[10] = self.state as f32;
        h[11] = self.time;
        h[12] = self.danger;
        h[13] = p.noise;
        h[14] = self.exit_open as u8 as f32;
        h[15] = self.depth as f32;
        h[16] = self.creatures.len() as f32;
        h[17] = (self.points.total % 1_000_000) as f32;
        if !self.attract {
            h[18] = self.level.exit.0;
            h[19] = self.level.exit.1;
        }
        h[20] = p.running as u8 as f32;
        h[21] = p.speed;
        h[22] = self.room.0;
        h[23] = self.room.1;
        h[24] = self.danger;
        h[25] = ((p.noise * 0.6) + self.danger * 0.6).min(1.0);
        h[26] = self.end_t;
        h[27] = self.creatures.iter().map(|c| ((c.x - p.x).powi(2) + (c.z - p.z).powi(2)).sqrt()).fold(99.0, f32::min);
        h[28] = self.chime_t;
        h[29] = self.level.theme as f32;
        h[30] = self.level.floor_at(p.x, p.z) as f32;
        h[31] = self.creatures.iter().filter(|c| c.state == st::HUNT).count() as f32;
        h[32] = p.chances as f32;
        h[33] = self.level.w as f32 * CELL;
        h[34] = self.page.map_or(0.0, |pg| if pg.2 { 1.0 } else { 2.0 });
        // The blind ones, for the 3D sound: x, y, z, kind, state, breath.
        self.cout.clear();
        for c in self.creatures.iter() {
            self.cout.extend_from_slice(&[c.x, 1.5 * c.scale, c.z, c.kind as f32, c.state as f32, c.breath]);
        }
    }
}
