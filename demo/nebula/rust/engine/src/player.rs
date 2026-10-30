// The player's ship: movement, the main gun of each ship, the weapons and
// systems the upgrades add, getting hit, picking things up.

use crate::fluid::Splat;
use crate::math::*;
use crate::world::{ev, pf, Game, Hole, Light, PBullet, Pickup, Wave, S, H, W};

pub mod up {
    pub const CADENCE: usize = 0;
    pub const DEGATS: usize = 1;
    pub const MULTITIR: usize = 2;
    pub const LASER: usize = 3;
    pub const MISSILES: usize = 4;
    pub const RAIL: usize = 5;
    pub const PLASMA: usize = 6;
    pub const ECLATS: usize = 7;
    pub const DRONES: usize = 8;
    pub const TROU_NOIR: usize = 9;
    pub const BOUCLIER: usize = 10;
    pub const REPARATION: usize = 11;
    pub const AIMANT: usize = 12;
    pub const CRITIQUE: usize = 13;
    pub const PERFORANT: usize = 14;
    pub const RICOCHET: usize = 15;
    pub const VITESSE: usize = 16;
    pub const OVERDRIVE: usize = 17;
    pub const BOMBE: usize = 18;
    pub const GRAZE: usize = 19;
    pub const CHAINE: usize = 20;
    pub const GEL: usize = 21;
    pub const RALENTI: usize = 22;
    pub const COEUR: usize = 23;
    pub const CRISTAL: usize = 24;
    pub const ORBITE: usize = 25;
    pub const N: usize = 26;
}

// The highest level of each upgrade (repairs can always be taken).
pub const MAX_LEVEL: [u8; up::N] = [6, 6, 4, 5, 5, 5, 5, 4, 3, 4, 3, 99, 4, 4, 3, 3, 4, 4, 3, 3, 4, 3, 3, 4, 4, 4];

pub struct Player {
    pub ship: u8,
    pub x: f32,
    pub y: f32,
    pub tx: f32,
    pub ty: f32,
    pub mode: u8,
    pub dx: f32,
    pub dy: f32,
    pub vx: f32,
    pub vy: f32,
    pub bank: f32,
    pub hull: i32,
    pub max_hull: i32,
    pub shield: i32,
    pub shield_t: f32,
    pub invul: f32,
    pub hitbox: f32,
    pub fire_t: f32,
    pub missile_t: f32,
    pub rail_t: f32,
    pub plasma_t: f32,
    pub hole_t: f32,
    pub drone_t: f32,
    pub bombs: i32,
    pub max_bombs: i32,
    pub od: f32,
    pub od_time: f32,
    pub xp: f32,
    pub level: i32,
    pub xp_next: f32,
    pub lv: [u8; up::N],
    pub laser_len: f32,
    pub laser_hit: bool,
    pub laser_sound: f32,
    pub slow_cd: f32,
    pub score: f64,
    pub mult: f32,
    pub combo_t: f32,
    pub kills: u32,
    pub grazes: u32,
    pub credits: f32,
    pub orbit: f32,
    pub pending_levels: i32,
    pub bomb_pressed: bool,
    pub od_pressed: bool,
    pub hidden: bool, // gone into hyperspace (the ending)
    pub alive: bool,
    pub engine_t: f32,
}

impl Player {
    pub fn new(ship: u8) -> Player {
        let (hull, bombs, hitbox) = match ship {
            1 => (7, 3, 4.0),
            2 => (4, 2, 2.6),
            _ => (5, 2, 3.4),
        };
        Player {
            ship,
            x: W / 2.0,
            y: H - 90.0,
            tx: W / 2.0,
            ty: H - 90.0,
            mode: 0,
            dx: 0.0,
            dy: 0.0,
            vx: 0.0,
            vy: 0.0,
            bank: 0.0,
            hull,
            max_hull: hull,
            shield: 0,
            shield_t: 0.0,
            invul: 2.0,
            hitbox,
            fire_t: 0.0,
            missile_t: 1.0,
            rail_t: 1.0,
            plasma_t: 1.0,
            hole_t: 4.0,
            drone_t: 0.0,
            bombs,
            max_bombs: bombs,
            od: 0.0,
            od_time: 0.0,
            xp: 0.0,
            level: 1,
            xp_next: 16.0,
            lv: [0; up::N],
            laser_len: 0.0,
            laser_hit: false,
            laser_sound: 0.0,
            slow_cd: 0.0,
            score: 0.0,
            mult: 1.0,
            combo_t: 0.0,
            kills: 0,
            grazes: 0,
            credits: 0.0,
            orbit: 0.0,
            pending_levels: 0,
            bomb_pressed: false,
            od_pressed: false,
            hidden: false,
            alive: true,
            engine_t: 0.0,
        }
    }

    pub fn color(&self) -> Rgb {
        match self.ship {
            1 => hex(0xffb347),
            2 => hex(0xb98bff),
            3 => hex(0xff5fd2),
            _ => hex(0x4de1ff),
        }
    }

    pub fn sprite(&self) -> S {
        match self.ship {
            1 => S::JoueurRempart,
            2 => S::JoueurSpectre,
            3 => S::JoueurNova,
            _ => S::JoueurEclair,
        }
    }

    pub fn max_shield(&self) -> i32 {
        self.lv[up::BOUCLIER] as i32
    }

    pub fn magnet(&self) -> f32 {
        46.0 + 34.0 * self.lv[up::AIMANT] as f32
    }

    pub fn graze_r(&self) -> f32 {
        16.0 + 5.0 * self.lv[up::GRAZE] as f32
    }

    pub fn slow_field(&self) -> f32 {
        if self.lv[up::GEL] > 0 {
            40.0 + 18.0 * self.lv[up::GEL] as f32
        } else {
            0.0
        }
    }

    pub fn damage_mult(&self) -> f32 {
        (1.0 + 0.18 * self.lv[up::DEGATS] as f32) * if self.od_time > 0.0 { 1.35 } else { 1.0 }
    }

    pub fn graze(&mut self, n: i32) {
        let k = 1.0 + 0.6 * self.lv[up::GRAZE] as f32;
        self.grazes += n as u32;
        self.od = (self.od + 0.003 * n as f32 * k).min(1.0);
        self.xp += 0.15 * n as f32 * k;
        self.score += (5.0 * n as f32 * self.mult) as f64;
    }
}

// Applies an upgrade chosen in the menu.
pub fn apply(g: &mut Game, id: usize) {
    let p = &mut g.player;
    if id >= up::N || p.lv[id] >= MAX_LEVEL[id] {
        return;
    }
    p.lv[id] += 1;
    match id {
        up::BOUCLIER => p.shield = p.max_shield(),
        up::REPARATION => p.hull = (p.hull + 2).min(p.max_hull),
        up::COEUR => {
            p.max_hull += 1;
            p.hull += 1;
        }
        up::BOMBE => {
            p.max_bombs += 1;
            p.bombs = p.max_bombs;
        }
        _ => {}
    }
}

pub fn update(g: &mut Game, dt: f32) {
    let attract = g.attract;
    let pull = g.pull;
    {
        let p = &mut g.player;
        if !p.alive {
            return;
        }
        p.invul = (p.invul - dt).max(0.0);
        p.combo_t -= dt;
        if p.combo_t <= 0.0 && p.mult > 1.0 {
            p.mult = (p.mult - dt * 1.5).max(1.0);
        }
        p.slow_cd = (p.slow_cd - dt).max(0.0);
        // Movement: toward the finger (with a little lag that feels like mass), or by direction.
        let speed = 1.0 + 0.08 * p.lv[up::VITESSE] as f32;
        let (nvx, nvy) = if p.mode == 0 {
            let k = 22.0;
            let mut vx = (p.tx - p.x) * k;
            let mut vy = (p.ty - p.y) * k;
            let l = len(vx, vy);
            let max = 1100.0 * speed;
            if l > max {
                vx *= max / l;
                vy *= max / l;
            }
            (vx, vy)
        } else {
            (p.dx * 290.0 * speed, p.dy * 290.0 * speed)
        };
        p.vx = nvx;
        p.vy = nvy;
        p.x = clamp(p.x + (p.vx + pull.0) * dt, 12.0, W - 12.0);
        p.y = clamp(p.y + (p.vy + pull.1) * dt, 40.0, H - 24.0);
        p.bank = approach(p.bank, clamp(p.vx / 500.0, -1.0, 1.0), dt * 6.0);
        // Shield points come back with time.
        if p.shield < p.max_shield() {
            p.shield_t += dt;
            if p.shield_t > 9.0 - 1.5 * p.lv[up::BOUCLIER] as f32 {
                p.shield_t = 0.0;
                p.shield += 1;
            }
        }
        if p.od_time > 0.0 {
            p.od_time -= dt;
            if p.od_time <= 0.0 {
                p.od_time = 0.0;
            }
        }
        // Level up when enough experience is gathered.
        while p.xp >= p.xp_next {
            p.xp -= p.xp_next;
            p.level += 1;
            p.xp_next = 16.0 + 12.0 * (p.level - 1) as f32 + 1.0 * ((p.level - 1) as f32).powi(2);
            p.pending_levels += 1;
        }
    }
    if g.player.pending_levels > 0 && !attract && g.state == 0 {
        g.player.pending_levels -= 1;
        let lvl = g.player.level as f32;
        g.event(ev::NIVEAU, g.player.x, g.player.y, lvl, 0.0);
    }
    if g.player.bomb_pressed {
        g.player.bomb_pressed = false;
        bomb(g);
    }
    if g.player.od_pressed {
        g.player.od_pressed = false;
        if g.player.od >= 1.0 && g.player.od_time <= 0.0 {
            g.player.od = 0.0;
            // Shorter and softer than it was: it was winning fights on its own.
            g.player.od_time = 4.5 + 0.75 * g.player.lv[up::OVERDRIVE] as f32;
            g.slowmo = 0.35;
            g.flash = 0.5;
            let (x, y) = (g.player.x, g.player.y);
            g.waves.push(Wave { x, y, t: 0.0, max: 0.6, size: 160.0, strength: 1.0 });
            g.event(ev::OVERDRIVE, x, y, 0.0, 0.0);
        }
    }
    if g.player.hidden {
        return; // in hyperspace: no engines, no guns
    }
    engine_trail(g, dt);
    fire(g, dt);
    if g.player.lv[up::LASER] > 0 {
        laser(g, dt);
    } else {
        g.player.laser_len = 0.0;
    }
    secondary(g, dt);
    orbit(g, dt);
    // Bullet time when a bullet is about to hit (upgrade).
    if g.player.lv[up::RALENTI] > 0 && g.player.slow_cd <= 0.0 && g.player.invul <= 0.0 {
        let (px, py) = (g.player.x, g.player.y);
        for i in 0..g.eb.n {
            let dx = g.eb.x[i] - px;
            let dy = g.eb.y[i] - py;
            if dx * dx + dy * dy < 26.0 * 26.0 && dx * g.eb.vx[i] + dy * g.eb.vy[i] < 0.0 {
                g.slowmo = 0.9;
                g.player.slow_cd = 22.0 - 5.0 * g.player.lv[up::RALENTI] as f32;
                g.chroma = 0.4;
                break;
            }
        }
    }
}

// Engines: flame particles, a light, and the ship's wake in the gas.
fn engine_trail(g: &mut Game, dt: f32) {
    let p = &g.player;
    let col = p.color();
    let (x, y) = (p.x, p.y + 16.0);
    let od = p.od_time > 0.0;
    g.player.engine_t -= dt;
    if g.player.engine_t <= 0.0 {
        g.player.engine_t = 1.0 / 60.0;
        for dx in [-5.0, 5.0] {
            let jitter = g.fx_rng.range(-8.0, 8.0);
            let c = if od { hex(0xffe9a8) } else { col };
            g.parts.push(x + dx, y, jitter, g.fx_rng.range(160.0, 260.0), 0.18, 5.0, 1.0, c, 0.9, 1.0, S::Lueur, pf::ADD, 0.0, 0.0);
        }
        let c = col.scale(0.02);
        g.fluid.splat(Splat { x, y: y + 6.0, r: 4.5, fx: 0.0, fy: 140.0, rgb: [c.0, c.1, c.2], swirl: 0.0, inward: 0.0 });
    }
    g.lights.push(Light { x, y, r: 70.0, col, k: if od { 1.4 } else { 0.8 }, life: dt * 1.5, max: dt * 1.5 });
}

fn fire(g: &mut Game, dt: f32) {
    let p = &mut g.player;
    let od = p.od_time > 0.0;
    p.fire_t -= dt * (1.0 + 0.16 * p.lv[up::CADENCE] as f32) * if od { 1.5 } else { 1.0 };
    if p.fire_t > 0.0 {
        return;
    }
    let (interval, dmg, speed, sprite, r, w, h) = match p.ship {
        1 => (0.15, 10.0, 720.0, S::TirLourd, 4.0, 7.0, 16.0),
        2 => (0.1, 5.5, 1150.0, S::TirRail, 2.5, 3.0, 22.0),
        3 => (0.2, 9.0, 560.0, S::Plasma, 5.5, 11.0, 11.0),
        _ => (0.08, 4.0, 900.0, S::TirBlaster, 2.5, 4.0, 14.0),
    };
    p.fire_t += interval;
    let base_streams = if p.ship == 0 { 2 } else { 1 };
    let streams = base_streams + p.lv[up::MULTITIR] as i32;
    let pierce = p.lv[up::PERFORANT] + if p.ship == 2 { 1 } else { 0 };
    let col = if od { hex(0xffe9a8) } else { p.color() };
    let crit_chance = 0.06 * p.lv[up::CRITIQUE] as f32;
    let dmg = dmg * p.damage_mult();
    let speed = speed * (1.0 + 0.1 * p.lv[up::VITESSE] as f32);
    let size = if od { 1.35 } else { 1.0 };
    let (px, py) = (p.x, p.y - 18.0);
    let kind = if p.ship == 3 { 2 } else { 0 };
    for i in 0..streams {
        let k = i as f32 - (streams - 1) as f32 / 2.0;
        // Twin guns side by side, extra streams fan out a little.
        let ox = if p.ship == 0 { k * 9.0 } else { k * 7.0 };
        let a = -std::f32::consts::FRAC_PI_2 + if streams > 2 || p.ship != 0 { k * 0.07 } else { 0.0 };
        let crit = g.fx_rng.chance(crit_chance);
        g.pb.push(PBullet {
            x: px + ox,
            y: py,
            vx: a.cos() * speed,
            vy: a.sin() * speed,
            dmg: if crit { dmg * 2.5 } else { dmg },
            life: 0.0,
            r: r * size,
            sprite,
            pierce: pierce + if od { 1 } else { 0 },
            bounce: 0,
            kind,
            target: -1,
            last: -1,
            crit,
            col,
            w: w * size,
            h: h * size,
        });
    }
    // Muzzle flashes.
    g.parts.push(px, py, 0.0, -40.0, 0.06, 10.0, 4.0, col, 0.9, 0.0, S::Lueur, pf::ADD, 0.0, 0.0);
    g.lights.push(Light { x: px, y: py, r: 50.0, col, k: 0.6, life: 0.05, max: 0.05 });
    g.event(ev::TIR, px, py, g.player.ship as f32, 0.0);
}

// A continuous beam that burns the first thing above the ship.
fn laser(g: &mut Game, dt: f32) {
    let lvl = g.player.lv[up::LASER] as f32;
    let width = 6.0 + 2.0 * lvl;
    let dps = (28.0 + 22.0 * lvl) * g.player.damage_mult();
    let (px, py) = (g.player.x, g.player.y - 22.0);
    let mut best = -1i32;
    let mut by = -100.0f32;
    for (i, e) in g.enemies.iter().enumerate() {
        if !e.alive || e.invul > 0.0 || !e.hits_bullets || e.y > py || e.y < -20.0 {
            continue;
        }
        if (e.x - px).abs() < e.r + width * 0.5 && e.y > by {
            by = e.y;
            best = i as i32;
        }
    }
    g.player.laser_len = if best >= 0 { py - by } else { py + 20.0 };
    g.player.laser_hit = best >= 0;
    if best >= 0 {
        let crit = g.fx_rng.chance(0.06 * g.player.lv[up::CRITIQUE] as f32);
        g.damage(best as usize, dps * dt * if crit { 2.5 } else { 1.0 }, px, by + 4.0, false);
        if g.fx_rng.chance(0.5) {
            let a = g.fx_rng.range(0.4, 2.7);
            let c = g.player.color().mix(Rgb(1.0, 1.0, 1.0), 0.5);
            g.parts.push(px, by + 6.0, a.cos() * 200.0, a.sin() * 200.0, 0.2, 2.0, 0.4, c, 1.0, 4.0, S::Etincelle, pf::ADD | pf::STRETCH, 0.0, 0.0);
        }
    }
    g.player.laser_sound -= dt;
    if g.player.laser_sound <= 0.0 {
        g.player.laser_sound = 0.25;
        g.event(ev::LASER, px, py, 0.0, 0.0);
    }
    let col = g.player.color();
    g.lights.push(Light { x: px, y: py - g.player.laser_len * 0.5, r: 90.0, col, k: 0.5, life: dt * 1.5, max: dt * 1.5 });
}

// Missiles, rail, plasma bursts, drones, black holes: weapons on timers.
fn secondary(g: &mut Game, dt: f32) {
    let lv = g.player.lv;
    let dm = g.player.damage_mult();
    let (px, py) = (g.player.x, g.player.y);
    let col = g.player.color();
    if lv[up::MISSILES] > 0 {
        g.player.missile_t -= dt;
        if g.player.missile_t <= 0.0 {
            g.player.missile_t = 1.7 - 0.18 * lv[up::MISSILES] as f32;
            let n = 1 + lv[up::MISSILES] as i32;
            for i in 0..n {
                let side = if i % 2 == 0 { -1.0 } else { 1.0 };
                let a = -std::f32::consts::FRAC_PI_2 + side * (0.9 + 0.15 * (i / 2) as f32);
                let target = g.nearest_enemy(px, py - 200.0, 600.0);
                g.pb.push(PBullet { x: px + side * 10.0, y: py, vx: a.cos() * 220.0, vy: a.sin() * 220.0, dmg: 9.0 * dm, life: 0.0, r: 4.0, sprite: S::Missile, pierce: 0, bounce: 0, kind: 1, target, last: -1, crit: false, col, w: 6.0, h: 14.0 });
            }
            g.event(ev::MISSILE, px, py, n as f32, 0.0);
        }
    }
    if lv[up::RAIL] > 0 {
        g.player.rail_t -= dt;
        if g.player.rail_t <= 0.0 {
            g.player.rail_t = 1.5 - 0.15 * lv[up::RAIL] as f32;
            // An instant line through everything above the ship.
            let dmg = (26.0 + 18.0 * lv[up::RAIL] as f32) * dm;
            for i in 0..g.enemies.len() {
                let e = &g.enemies[i];
                if e.alive && e.hits_bullets && e.invul <= 0.0 && e.y < py && (e.x - px).abs() < e.r + 5.0 {
                    let (x, y) = (e.x, e.y);
                    g.damage(i, dmg, x, y, false);
                }
            }
            for k in 0..14 {
                let y = py - k as f32 * 46.0;
                g.parts.push(px, y, 0.0, 0.0, 0.35, 6.0, 2.0, Rgb(0.9, 0.95, 1.0), 1.0, 0.0, S::Lueur, pf::ADD, 0.0, 0.0);
            }
            g.parts.push(px, py * 0.5, 0.0, 0.0, 0.28, 4.0, 1.0, col.mix(Rgb(1.0, 1.0, 1.0), 0.6), 1.0, 0.0, S::TirRail, pf::ADD | pf::STRETCH, 0.0, 0.0);
            g.rails_push(px, py);
            g.event(ev::RAIL, px, py, 0.0, 0.0);
        }
    }
    if lv[up::PLASMA] > 0 && g.player.ship != 3 {
        g.player.plasma_t -= dt;
        if g.player.plasma_t <= 0.0 {
            g.player.plasma_t = 1.4 - 0.15 * lv[up::PLASMA] as f32;
            for side in [-1.0, 1.0] {
                g.pb.push(PBullet { x: px + side * 12.0, y: py - 10.0, vx: side * 40.0, vy: -420.0, dmg: 10.0 * dm, life: 0.0, r: 6.0, sprite: S::Plasma, pierce: 0, bounce: 0, kind: 2, target: -1, last: -1, crit: false, col: hex(0xff5fd2), w: 12.0, h: 12.0 });
            }
        }
    }
    if lv[up::DRONES] > 0 {
        g.player.drone_t -= dt;
        if g.player.drone_t <= 0.0 {
            g.player.drone_t = 0.35;
            let n = lv[up::DRONES] as usize;
            for i in 0..n {
                let (dx, dy) = drone_pos(&g.player, i, n);
                let t = g.nearest_enemy(px + dx, py + dy, 380.0);
                let a = if t >= 0 {
                    let e = &g.enemies[t as usize];
                    (e.y - (py + dy)).atan2(e.x - (px + dx))
                } else {
                    -std::f32::consts::FRAC_PI_2
                };
                g.pb.push(PBullet { x: px + dx, y: py + dy, vx: a.cos() * 760.0, vy: a.sin() * 760.0, dmg: 4.0 * dm, life: 0.0, r: 2.5, sprite: S::TirBlaster, pierce: 0, bounce: 0, kind: 4, target: -1, last: -1, crit: false, col: col.mix(Rgb(1.0, 1.0, 1.0), 0.4), w: 3.0, h: 10.0 });
            }
        }
    }
    if lv[up::TROU_NOIR] > 0 {
        g.player.hole_t -= dt;
        if g.player.hole_t <= 0.0 && g.holes.is_empty() {
            g.player.hole_t = 13.0 - 1.8 * lv[up::TROU_NOIR] as f32;
            let y = (py - 220.0).max(110.0);
            g.holes.push(Hole { x: px, y, t: 0.0, dur: 3.2 + 0.4 * lv[up::TROU_NOIR] as f32, r: 46.0 + 9.0 * lv[up::TROU_NOIR] as f32, dps: 40.0 + 25.0 * lv[up::TROU_NOIR] as f32 });
            g.event(ev::TROU_NOIR, px, y, 0.0, 0.0);
        }
    }
}

pub fn drone_pos(p: &Player, i: usize, n: usize) -> (f32, f32) {
    let a = p.orbit * 0.6 + TAU * i as f32 / n as f32;
    (a.cos() * 30.0, a.sin() * 12.0 + 8.0)
}

// Blades that circle the ship, cutting enemies and bullets.
fn orbit(g: &mut Game, dt: f32) {
    g.player.orbit += dt * 3.2;
    let n = g.player.lv[up::ORBITE] as usize;
    if n == 0 {
        return;
    }
    let (px, py) = (g.player.x, g.player.y);
    let r = 44.0;
    let dps = (30.0 + 10.0 * n as f32) * g.player.damage_mult();
    for k in 0..(n + 1) {
        let a = g.player.orbit + TAU * k as f32 / (n + 1) as f32;
        let (bx, by) = (px + a.cos() * r, py + a.sin() * r);
        let mut j = 0;
        while j < g.eb.n {
            if (g.eb.x[j] - bx).powi(2) + (g.eb.y[j] - by).powi(2) < 100.0 {
                g.eb.remove(j);
                continue;
            }
            j += 1;
        }
        for i in 0..g.enemies.len() {
            let e = &g.enemies[i];
            if e.alive && e.hits_bullets && (e.x - bx).powi(2) + (e.y - by).powi(2) < (e.r + 8.0).powi(2) {
                let (x, y) = (e.x, e.y);
                g.damage(i, dps * dt, x, y, false);
            }
        }
    }
}

pub fn bomb(g: &mut Game) {
    if g.player.bombs <= 0 || !g.player.alive {
        return;
    }
    g.player.bombs -= 1;
    g.player.invul = g.player.invul.max(2.2);
    let (x, y) = (g.player.x, g.player.y);
    // Every enemy bullet turns into a crystal of experience.
    for i in 0..g.eb.n {
        if i % 3 == 0 && g.pickups.len() < 480 {
            g.pickups.push(Pickup { x: g.eb.x[i], y: g.eb.y[i], vx: 0.0, vy: 0.0, kind: 0, value: 0.3, t: 0.3, drawn: false });
        }
        g.parts.push(g.eb.x[i], g.eb.y[i], 0.0, 0.0, 0.3, 8.0, 0.0, g.eb.col[i], 0.9, 0.0, S::Lueur, pf::ADD, 0.0, 0.0);
    }
    g.eb.clear();
    g.lasers.clear();
    for i in 0..g.enemies.len() {
        let e = &g.enemies[i];
        if e.alive && e.hits_bullets && e.y > -20.0 {
            let (ex, ey) = (e.x, e.y);
            g.damage(i, 70.0 + 25.0 * g.sector as f32, ex, ey, false);
        }
    }
    g.waves.push(Wave { x, y, t: 0.0, max: 0.9, size: 520.0, strength: 1.6 });
    g.lights.push(Light { x, y, r: 600.0, col: Rgb(1.0, 0.95, 0.85), k: 2.5, life: 0.5, max: 0.5 });
    g.fluid.splat(Splat { x, y, r: 60.0, fx: 0.0, fy: 0.0, rgb: [0.8, 0.62, 0.45], swirl: 0.0, inward: -900.0 });
    g.flash = 1.0;
    g.shake = 14.0;
    g.slowmo = 0.4;
    g.event(ev::BOMBE, x, y, 0.0, 0.0);
}

pub fn hurt(g: &mut Game) {
    let p = &mut g.player;
    if p.invul > 0.0 || !p.alive {
        return;
    }
    let (x, y) = (p.x, p.y);
    if p.shield > 0 {
        p.shield -= 1;
        p.shield_t = 0.0;
        p.invul = 1.0;
        g.event(ev::BOUCLIER, x, y, 0.0, 0.0);
        g.waves.push(Wave { x, y, t: 0.0, max: 0.4, size: 70.0, strength: 0.8 });
        clear_around(g, x, y, 90.0);
        return;
    }
    p.hull -= 1;
    p.invul = 2.0;
    p.mult = 1.0;
    p.combo_t = 0.0;
    let hull = p.hull;
    g.chroma = 1.0;
    g.shake = 10.0;
    g.slowmo = 0.3;
    g.flash = 0.35;
    clear_around(g, x, y, 120.0);
    g.explode(x, y, 1, Rgb(1.0, 0.3, 0.3), 10.0);
    g.event(ev::TOUCHE, x, y, hull as f32, 0.0);
    if hull <= 0 {
        g.player.alive = false;
        g.state = 1;
        g.dead_t = 0.0;
        g.explode(x, y, 3, g.player.color(), 20.0);
        g.slowmo = 1.4;
        g.event(ev::FIN, x, y, 0.0, 0.0);
    }
}

fn clear_around(g: &mut Game, x: f32, y: f32, r: f32) {
    let mut i = 0;
    while i < g.eb.n {
        if (g.eb.x[i] - x).powi(2) + (g.eb.y[i] - y).powi(2) < r * r {
            let (bx, by, c) = (g.eb.x[i], g.eb.y[i], g.eb.col[i]);
            g.parts.push(bx, by, 0.0, 0.0, 0.25, 7.0, 0.0, c, 0.9, 0.0, S::Lueur, pf::ADD, 0.0, 0.0);
            g.eb.remove(i);
        } else {
            i += 1;
        }
    }
}

pub fn pickup(g: &mut Game, p: &Pickup) {
    let pl = &mut g.player;
    match p.kind {
        0 => pl.xp += p.value,
        1 => pl.credits += p.value,
        2 => pl.hull = (pl.hull + 1).min(pl.max_hull),
        _ => pl.bombs = (pl.bombs + 1).min(pl.max_bombs),
    }
    pl.score += 10.0;
    let (x, y) = (pl.x, pl.y);
    g.event(ev::RAMASSE, x, y, p.kind as f32, 0.0);
}

impl Game {
    // The trail a rail shot leaves in the gas.
    pub fn rails_push(&mut self, x: f32, y: f32) {
        let c = self.player.color();
        for k in 0..8 {
            self.fluid.splat(Splat { x, y: y - k as f32 * 70.0, r: 8.0, fx: 0.0, fy: -300.0, rgb: [c.0 * 0.12, c.1 * 0.12, c.2 * 0.12], swirl: 0.0, inward: -60.0 });
        }
    }
}
