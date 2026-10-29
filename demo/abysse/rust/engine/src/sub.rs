// The submarine: thrusters, the lamp (which lights, scans, and gives the sub
// away), the sonar, flares and each model's own tool (boost, drill, stun
// pulse), the battery, the hull and its depth rating.

use crate::fluid::Splat;
use crate::life::{Kind, SPECIES};
use crate::math::*;
use crate::sprites::S;
use crate::terrain::{UNITS_PER_M, W};
use crate::world::{ev, pf, Blip, Flare, Game, Wave};

// The stats the page sends for the chosen sub and its upgrades.
pub mod stat {
    pub const SPEED: usize = 0;
    pub const ACCEL: usize = 1;
    pub const HULL: usize = 2;
    pub const RATING: usize = 3;
    pub const BATTERY: usize = 4;
    pub const LAMP_RANGE: usize = 5;
    pub const LAMP_HALF: usize = 6;
    pub const LAMP_POWER: usize = 7;
    pub const CARGO: usize = 8;
    pub const SONAR: usize = 9;
    pub const FLARES: usize = 10;
    pub const SPECIAL: usize = 11; // 0 none, 1 boost, 2 drill, 3 stun pulse
    pub const RADIUS: usize = 12;
    pub const NOISE: usize = 13;
    pub const SCAN: usize = 14;
    pub const SPRITE: usize = 15;
    pub const LAMP_X: usize = 16;
    pub const LAMP_Y: usize = 17;
    pub const PROP_X: usize = 18;
    pub const PROP_Y: usize = 19;
    pub const W: usize = 20;
    pub const H: usize = 21;
    pub const N: usize = 24;
}

pub mod btn {
    pub const SONAR: u32 = 1;
    pub const FLARE: u32 = 2;
    pub const SPECIAL: u32 = 4;
    pub const SPECIAL_HELD: u32 = 8;
    pub const LAMP: u32 = 16;
    pub const ASCEND: u32 = 32;
}

pub struct Sub {
    pub sprite: u8,
    pub x: f32,
    pub y: f32,
    pub vx: f32,
    pub vy: f32,
    pub facing: f32,
    pub pitch: f32,
    pub w: f32,
    pub h: f32,
    pub radius: f32,
    pub speed: f32,
    pub accel: f32,
    pub hull: f32,
    pub hull_max: f32,
    pub rating: f32,
    pub energy: f32,
    pub energy_max: f32,
    pub lamp_on: bool,
    pub lamp_angle: f32,
    pub lamp_half: f32,
    pub lamp_range: f32,
    pub lamp_power: f32,
    pub lamp_off: (f32, f32),
    pub prop_off: (f32, f32),
    pub sonar_range: f32,
    pub sonar_cd: f32,
    pub flares: u32,
    pub special: u8,
    pub special_cd: f32,
    pub special_cd_max: f32,
    pub boost: f32,
    pub drilling: bool,
    pub drill_t: f32,
    pub noise: f32,
    pub scan_speed: f32,
    pub cargo_cap: u32,
    pub cargo_used: u32,
    pub full_t: f32,
    pub invul: f32,
    pub alive: bool,
    pub max_depth: f32,
    pub stress: f32,
    pub creak_t: f32,
    pub heat: f32,
    pub motor: f32,
    pub danger: f32,
    pub leviathan: f32,
    // Input.
    pub ax: f32,
    pub ay: f32,
    pub aim_x: f32,
    pub aim_y: f32,
    pub buttons: u32,
    pub held: u32,
    // Scanning.
    pub scan_p: f32,
    pub scan_x: f32,
    pub scan_y: f32,
    pub scan_species: f32,
    pub scan_target: i64,
    pub scan_tick: f32,
    pub prop_spin: f32,
}

impl Sub {
    pub fn new(s: &[f32]) -> Sub {
        let g = |i: usize, d: f32| if s.len() > i && s[i] > 0.0 { s[i] } else { d };
        Sub {
            sprite: g(stat::SPRITE, 0.0001) as u8,
            x: W / 2.0,
            y: 30.0,
            vx: 0.0,
            vy: 0.0,
            facing: 1.0,
            pitch: 0.0,
            w: g(stat::W, 40.0),
            h: g(stat::H, 26.0),
            radius: g(stat::RADIUS, 12.0),
            speed: g(stat::SPEED, 120.0),
            accel: g(stat::ACCEL, 260.0),
            hull: g(stat::HULL, 100.0),
            hull_max: g(stat::HULL, 100.0),
            rating: g(stat::RATING, 300.0),
            energy: g(stat::BATTERY, 240.0),
            energy_max: g(stat::BATTERY, 240.0),
            lamp_on: true,
            lamp_angle: 0.0,
            lamp_half: g(stat::LAMP_HALF, 0.42),
            lamp_range: g(stat::LAMP_RANGE, 260.0),
            lamp_power: g(stat::LAMP_POWER, 1.0),
            lamp_off: (if s.len() > stat::LAMP_X { s[stat::LAMP_X] } else { 16.0 }, if s.len() > stat::LAMP_Y { s[stat::LAMP_Y] } else { 2.0 }),
            prop_off: (if s.len() > stat::PROP_X { s[stat::PROP_X] } else { -20.0 }, if s.len() > stat::PROP_Y { s[stat::PROP_Y] } else { 2.0 }),
            sonar_range: g(stat::SONAR, 420.0),
            sonar_cd: 0.0,
            flares: g(stat::FLARES, 3.0) as u32,
            special: g(stat::SPECIAL, 0.0001) as u8,
            special_cd: 0.0,
            special_cd_max: 0.0,
            boost: 0.0,
            drilling: false,
            drill_t: 0.0,
            noise: g(stat::NOISE, 1.0),
            scan_speed: g(stat::SCAN, 1.0),
            cargo_cap: g(stat::CARGO, 10.0) as u32,
            cargo_used: 0,
            full_t: 0.0,
            invul: 0.0,
            alive: true,
            max_depth: 0.0,
            stress: 0.0,
            creak_t: 0.0,
            heat: 0.0,
            motor: 0.0,
            danger: 0.0,
            leviathan: 0.0,
            ax: 0.0,
            ay: 0.0,
            aim_x: 0.0,
            aim_y: 0.0,
            buttons: 0,
            held: 0,
            scan_p: 0.0,
            scan_x: 0.0,
            scan_y: 0.0,
            scan_species: -1.0,
            scan_target: -1,
            scan_tick: 0.0,
            prop_spin: 0.0,
        }
    }

    // Where the lamp sits on the hull, given the way the sub faces and leans.
    pub fn lamp_origin(&self) -> (f32, f32) {
        let (c, s) = (self.pitch.cos(), self.pitch.sin());
        let ox = self.lamp_off.0 * self.facing;
        let oy = self.lamp_off.1;
        (self.x + ox * c - oy * s * self.facing, self.y + ox * s + oy * c)
    }
}

pub fn update(g: &mut Game, dt: f32) {
    let buttons = g.sub.buttons;
    g.sub.buttons = 0;
    if g.attract {
        // On the title: the sub floats under the ship, the lamp sweeps slowly.
        let t = g.time;
        let s = &mut g.sub;
        s.x = W / 2.0 - 40.0 + (t * 0.3).sin() * 30.0;
        s.y = 74.0 + (t * 0.9).sin() * 4.0;
        s.facing = 1.0;
        s.pitch = (t * 0.6).sin() * 0.04;
        s.lamp_angle = 0.35 + (t * 0.25).sin() * 0.25;
        s.lamp_on = true;
        s.prop_spin += dt * 6.0;
        return;
    }
    match g.state {
        1 => return ascend(g, dt),
        2 => {
            // The breach: the sub sinks, dark, among bubbles.
            g.end_t += dt;
            g.sub.vy += 30.0 * dt;
            g.sub.vx *= 1.0 - dt;
            g.sub.x += g.sub.vx * dt;
            g.sub.y += g.sub.vy * dt;
            g.sub.lamp_on = false;
            if g.fx_rng.chance(dt * 20.0) {
                g.parts.push(g.sub.x, g.sub.y, g.fx_rng.range(-20.0, 20.0), -20.0, 3.0, 2.0, 4.0, Rgb(1.0, 1.0, 1.0), 0.8, 0.5, S::Bulle, pf::BUOY, 0.0, 0.0);
            }
            return;
        }
        3 => {
            // Battery empty: the emergency buoy takes the sub up, slowly, in the dark.
            g.end_t += dt;
            g.sub.lamp_on = false;
            g.sub.vy = approach(g.sub.vy, -60.0, dt * 40.0);
            g.sub.vx *= 1.0 - dt;
            g.sub.y += g.sub.vy * dt;
            if g.fx_rng.chance(dt * 6.0) {
                g.parts.push(g.sub.x, g.sub.y - 8.0, 0.0, -20.0, 3.0, 1.5, 3.0, Rgb(1.0, 1.0, 1.0), 0.7, 0.5, S::Bulle, pf::BUOY, 0.0, 0.0);
            }
            g.light(g.sub.x, g.sub.y - 14.0, 60.0, Rgb(1.0, 0.3, 0.2), 0.5 * (0.5 + 0.5 * (g.time * 6.0).sin().abs()));
            return;
        }
        _ => {}
    }
    let s = &mut g.sub;
    s.invul = (s.invul - dt).max(0.0);
    s.full_t = (s.full_t - dt).max(0.0);
    s.sonar_cd = (s.sonar_cd - dt).max(0.0);
    s.special_cd = (s.special_cd - dt).max(0.0);
    s.boost = (s.boost - dt).max(0.0);
    if buttons & btn::LAMP != 0 {
        s.lamp_on = !s.lamp_on;
    }
    // Thrust.
    let (mut ax, mut ay) = (s.ax, s.ay);
    let l = len(ax, ay);
    if l > 1.0 {
        ax /= l;
        ay /= l;
    }
    let throttle = len(ax, ay);
    let speed = s.speed * if s.boost > 0.0 { 2.3 } else { 1.0 };
    let (tvx, tvy) = (ax * speed, ay * speed);
    let k = (s.accel / speed.max(1.0) * dt * if s.boost > 0.0 { 3.0 } else { 1.0 }).min(1.0);
    s.vx += (tvx - s.vx) * k * if throttle > 0.05 { 1.0 } else { 0.35 };
    s.vy += (tvy - s.vy) * k * if throttle > 0.05 { 1.0 } else { 0.35 };
    // Gentle neutral buoyancy: it drifts a little when idle.
    s.vy += (g.time * 0.7).sin() * 2.0 * dt;
    s.motor = approach(s.motor, throttle * if s.boost > 0.0 { 1.0 } else { 0.75 }, dt * 3.0);
    if s.vx.abs() > 8.0 {
        s.facing = approach(s.facing, s.vx.signum(), dt * 4.0);
    }
    let fsign = if s.facing >= 0.0 { 1.0 } else { -1.0 };
    s.pitch = approach(s.pitch, clamp(s.vy / s.speed.max(1.0), -1.0, 1.0) * 0.35 * fsign, dt * 2.0);
    // The lamp: where the player aims, or ahead.
    let want = if s.aim_x != 0.0 || s.aim_y != 0.0 {
        s.aim_y.atan2(s.aim_x)
    } else if throttle > 0.1 {
        ay.atan2(ax)
    } else if fsign > 0.0 {
        s.pitch
    } else {
        std::f32::consts::PI + s.pitch
    };
    s.lamp_angle += angle_diff(s.lamp_angle, want) * (6.0 * dt).min(1.0);
    s.prop_spin += dt * (4.0 + 30.0 * s.motor);
    // Battery.
    let drain = 0.45 + 0.7 * s.motor + if s.lamp_on { 0.4 * s.lamp_power } else { 0.0 } + if s.boost > 0.0 { 3.0 } else { 0.0 };
    s.energy -= drain * dt;
    // Depth and pressure.
    let m = s.y.max(0.0) / UNITS_PER_M;
    s.max_depth = s.max_depth.max(m);
    s.stress = ((m - s.rating) / 180.0).max(0.0);
    let stress = s.stress;
    // Move, and hit the rock.
    s.x += s.vx * dt;
    s.y += s.vy * dt;
    if s.y < 18.0 {
        s.y = 18.0;
        s.vy = s.vy.max(0.0);
    }
    let (x, y, r) = (s.x, s.y, s.radius);
    let d = g.terrain.sdf(x, y);
    if d < r {
        let (nx, ny) = g.terrain.normal(x, y);
        g.sub.x += nx * (r - d);
        g.sub.y += ny * (r - d);
        let vn = g.sub.vx * nx + g.sub.vy * ny;
        if vn < 0.0 {
            g.sub.vx -= 1.3 * vn * nx;
            g.sub.vy -= 1.3 * vn * ny;
            let hit = -vn;
            if hit > 30.0 {
                g.event(ev::IMPACT, x, y, hit, 0.0);
                g.shake = g.shake.max(hit * 0.03);
                for _ in 0..(hit * 0.08) as i32 {
                    let a = g.fx_rng.range(0.0, TAU);
                    g.parts.push(x - nx * r, y - ny * r, a.cos() * 40.0 + nx * 30.0, a.sin() * 40.0 + ny * 30.0, g.fx_rng.range(0.5, 1.0), 2.0, 1.5, Rgb(0.6, 0.55, 0.5), 1.0, 2.0, g.fx_rng.pick(&[S::Debris1, S::Debris2, S::Debris3]), 0, a, 4.0);
                }
                g.fluid.splat(Splat { x: x - nx * r, y: y - ny * r, r: 14.0, fx: nx * 40.0, fy: ny * 40.0, silt: hit * 0.02 });
                if hit > 70.0 {
                    g.hurt((hit - 70.0) * 0.12, 0, x, y);
                }
            }
        }
    }
    // Scraping the bottom stirs up silt.
    if d < r + 14.0 && g.sub.motor > 0.2 {
        let (nx, ny) = g.terrain.normal(x, y);
        g.fluid.splat(Splat { x: x - nx * r, y: y - ny * r, r: 12.0, fx: 0.0, fy: 0.0, silt: 0.08 * g.sub.motor });
    }
    // The propeller wash: water, bubbles, and the plankton it lights.
    let s = &g.sub;
    let (px, py) = (s.x + s.prop_off.0 * fsign, s.y + s.prop_off.1);
    if s.motor > 0.05 {
        let (fx, fy) = (-s.vx * 0.8 - fsign * 30.0 * s.motor, -s.vy * 0.8);
        g.fluid.splat(Splat { x: px, y: py, r: 9.0, fx, fy, silt: 0.0 });
        if g.fx_rng.chance(dt * 30.0 * s.motor) {
            let (bx, by) = (px - fsign * 4.0, py + g.fx_rng.range(-3.0, 3.0));
            g.parts.push(bx, by, -fsign * 40.0, g.fx_rng.range(-10.0, 10.0), g.fx_rng.range(1.0, 2.5), 1.2, 2.6, Rgb(1.0, 1.0, 1.0), 0.75, 2.5, S::Bulle, pf::BUOY | pf::FLUID, 0.0, 0.0);
        }
    }
    // Pressure beyond the rating: creaks, then damage.
    if stress > 0.0 {
        g.sub.creak_t -= dt;
        if g.sub.creak_t <= 0.0 {
            g.sub.creak_t = g.fx_rng.range(1.0, 3.0) / (1.0 + stress * 2.0);
            g.event(ev::CREAK, 0.0, 0.0, stress, 0.0);
        }
        let dmg = stress.powf(1.5) * 3.0 * dt;
        g.sub.hull -= dmg;
        if g.sub.hull <= 0.0 {
            g.sub.hull = 0.0;
            g.hurt(1.0, 3, x, y);
        }
    }
    // Battery low, then empty: the emergency buoy.
    if g.sub.energy < g.sub.energy_max * 0.2 && !g.low_said {
        g.low_said = true;
        g.event(ev::LOWPOWER, 0.0, 0.0, 0.0, 0.0);
    }
    if g.sub.energy <= 0.0 {
        g.sub.energy = 0.0;
        g.state = 3;
        g.end_t = 0.0;
        g.event(ev::EMPTY, x, y, 0.0, 0.0);
        return;
    }
    // Buttons.
    if buttons & btn::ASCEND != 0 {
        g.state = 1;
        g.end_t = 0.0;
        g.sub.invul = 99.0;
        g.event(ev::ASCENT, x, y, 0.0, 0.0);
        return;
    }
    if buttons & btn::SONAR != 0 && g.sub.sonar_cd <= 0.0 {
        sonar(g);
    }
    if buttons & btn::FLARE != 0 && g.sub.flares > 0 {
        g.sub.flares -= 1;
        let a = g.sub.lamp_angle;
        let (lx, ly) = g.sub.lamp_origin();
        g.flares.push(Flare { x: lx, y: ly, vx: a.cos() * 160.0 + g.sub.vx, vy: a.sin() * 160.0 + g.sub.vy, t: 12.0 });
        g.event(ev::FLARE, lx, ly, 0.0, 0.0);
    }
    special(g, buttons, dt);
    scan(g, dt);
    threat(g, dt);
    // Its own small lights: navigation lights and the lamp's glow on the hull.
    let (lx, ly) = g.sub.lamp_origin();
    let (on, power, sx, sy, sw, sh) = (g.sub.lamp_on, g.sub.lamp_power, g.sub.x, g.sub.y, g.sub.w, g.sub.h);
    if on {
        g.light(lx, ly, 46.0, Rgb(1.0, 0.92, 0.75), 0.35 * power);
    }
    let blink = ((g.time * 1.3).fract() < 0.12) as u8 as f32;
    g.light(sx - sw * 0.3 * fsign, sy - sh * 0.4, 24.0, Rgb(1.0, 0.25, 0.2), 0.4 * blink);
}

fn ascend(g: &mut Game, dt: f32) {
    g.end_t += dt;
    let s = &mut g.sub;
    s.vy = approach(s.vy, -260.0, dt * 260.0);
    s.vx *= 1.0 - 2.0 * dt;
    // Up through the open water, around the rock.
    let (x, y) = (s.x, s.y);
    let cx = g.terrain.cx_at(y - 80.0);
    s.vx += (cx - x) * 1.5 * dt;
    s.x += s.vx * dt;
    s.y += s.vy * dt;
    let d = g.terrain.sdf(s.x, s.y);
    if d < s.radius {
        let (nx, ny) = g.terrain.normal(s.x, s.y);
        s.x += nx * (s.radius - d);
        s.y += ny * (s.radius - d);
    }
    s.motor = 1.0;
    if g.fx_rng.chance(dt * 40.0) {
        let (bx, by) = (g.sub.x + g.fx_rng.range(-10.0, 10.0), g.sub.y + 10.0);
        g.parts.push(bx, by, 0.0, 20.0, 1.5, 1.5, 3.0, Rgb(1.0, 1.0, 1.0), 0.8, 0.5, S::Bulle, pf::BUOY, 0.0, 0.0);
    }
    if g.end_t > 3.2 || g.sub.y < 40.0 {
        if g.end_t < 99.0 {
            g.event(ev::SURFACED, g.sub.x, g.sub.y, 0.0, 0.0);
        }
        g.end_t = 100.0;
    }
}

fn sonar(g: &mut Game) {
    let (x, y, range) = (g.sub.x, g.sub.y, g.sub.sonar_range);
    g.sub.sonar_cd = 4.0;
    g.sub.energy -= 2.0;
    g.waves.push(Wave { x, y, t: 0.0, max: 2.2, range });
    g.event(ev::SONAR, x, y, range, 0.0);
    // What the echo finds, for the screen.
    for c in g.creatures.iter() {
        if len(c.x - x, c.y - y) < range {
            let sp = SPECIES[c.species as usize];
            let kind = if sp.hunts { 3 } else { 0 };
            g.blips.push(Blip { x: c.x, y: c.y, kind, t: 3.5 });
        }
    }
    for p in g.props.iter() {
        if p.alive && len(p.x - x, p.y - y) < range * 1.2 {
            let kind = match p.kind {
                2 if p.open < 1.0 => 1,
                1 if p.item == crate::world::item::ARTEFACT => 1,
                1 if p.item >= crate::world::item::CRISTAL_BLEU && p.item <= crate::world::item::CRISTAL_OR => 2,
                _ => continue,
            };
            g.blips.push(Blip { x: p.x, y: p.y - p.h * 0.4, kind, t: 3.5 });
        }
    }
    // The ping is heard.
    for c in g.creatures.iter_mut() {
        if SPECIES[c.species as usize].hunts && len(c.x - x, c.y - y) < range * 0.8 && c.state == crate::life::st::ROAM {
            c.tx = x;
            c.ty = y;
        }
    }
}

fn special(g: &mut Game, buttons: u32, dt: f32) {
    let held = g.sub.held & btn::SPECIAL_HELD != 0;
    match g.sub.special {
        1 => {
            // Marlin: a burst of speed.
            if buttons & btn::SPECIAL != 0 && g.sub.special_cd <= 0.0 {
                g.sub.boost = 1.3;
                g.sub.special_cd = 6.0;
                g.sub.special_cd_max = 6.0;
                g.event(ev::SPECIAL, g.sub.x, g.sub.y, 1.0, 0.0);
            }
        }
        2 => {
            // Foreuse: the drill cuts the rock ahead and keeps what it finds.
            g.sub.drilling = held && g.sub.energy > 0.0;
            if g.sub.drilling {
                g.sub.energy -= 1.8 * dt;
                g.sub.drill_t -= dt;
                let f = if g.sub.facing >= 0.0 { 1.0 } else { -1.0 };
                let (tx, ty) = (g.sub.x + f * (g.sub.w * 0.55) + g.sub.vx * 0.05, g.sub.y + g.sub.vy * 0.05);
                if g.sub.drill_t <= 0.0 {
                    g.sub.drill_t = 0.07;
                    let removed = g.terrain.carve(tx, ty, g.sub.radius + 5.0);
                    if removed > 0 {
                        g.shake = g.shake.max(1.2);
                        for _ in 0..4 {
                            let a = g.fx_rng.range(0.0, TAU);
                            g.parts.push(tx, ty, a.cos() * 70.0, a.sin() * 70.0, 0.5, 2.0, 1.0, Rgb(0.7, 0.6, 0.5), 1.0, 2.0, g.fx_rng.pick(&[S::Debris1, S::Debris2, S::Debris3]), 0, a, 6.0);
                            g.parts.push(tx, ty, a.cos() * 120.0, a.sin() * 120.0, 0.25, 1.5, 0.4, Rgb(1.0, 0.8, 0.4), 1.0, 3.0, S::Etincelle, pf::ADD | pf::STRETCH, 0.0, 0.0);
                        }
                        g.fluid.splat(Splat { x: tx, y: ty, r: 10.0, fx: 0.0, fy: 0.0, silt: 0.12 });
                        // Ore in the rock, more of it deeper.
                        let m = ty / UNITS_PER_M;
                        if g.fx_rng.chance(0.03 + 0.01 * crate::terrain::zone_of(m) as f32) && g.sub.cargo_used < g.sub.cargo_cap {
                            g.sub.cargo_used += 1;
                            let v = 18.0 * (1.0 + 0.4 * crate::terrain::zone_of(m) as f32);
                            g.cargo.extend_from_slice(&[crate::world::item::MINERAI as f32, v, -1.0]);
                            g.event(ev::MINED, tx, ty, crate::world::item::MINERAI as f32, v);
                        }
                    }
                }
                // The drill hurts what it touches.
                for c in g.creatures.iter_mut() {
                    if len(c.x - tx, c.y - ty) < 22.0 + SPECIES[c.species as usize].w * 0.3 {
                        c.stun = c.stun.max(2.0);
                    }
                }
            }
        }
        3 => {
            // Sonde and Abysse: an electric pulse that stuns everything around.
            if buttons & btn::SPECIAL != 0 && g.sub.special_cd <= 0.0 && g.sub.energy > 8.0 {
                g.sub.special_cd = 10.0;
                g.sub.special_cd_max = 10.0;
                g.sub.energy -= 8.0;
                let (x, y) = (g.sub.x, g.sub.y);
                for c in g.creatures.iter_mut() {
                    if len(c.x - x, c.y - y) < 170.0 {
                        c.stun = 4.0;
                    }
                }
                g.parts.push(x, y, 0.0, 0.0, 0.5, 20.0, 340.0, Rgb(0.5, 0.85, 1.0), 0.9, 0.0, S::Onde, pf::ADD, 0.0, 0.0);
                g.light(x, y, 260.0, Rgb(0.5, 0.85, 1.0), 2.0);
                g.event(ev::SPECIAL, x, y, 3.0, 0.0);
            }
        }
        _ => {}
    }
}

// The scanner: hold a creature in the lamp's beam long enough.
fn scan(g: &mut Game, dt: f32) {
    let lamp = g.lamp_state();
    let mut best: Option<(i64, f32, f32, f32, u8, f32)> = None; // target, x, y, distance, species, scan time
    if lamp.on {
        for (i, c) in g.creatures.iter().enumerate() {
            if c.scanned {
                continue;
            }
            let sp = SPECIES[c.species as usize];
            let reach = lamp.range * 0.85 + sp.w * 0.5 * c.size;
            let (dx, dy) = (c.x - lamp.x, c.y - lamp.y);
            let d = len(dx, dy);
            if d < reach && angle_diff(lamp.angle, dy.atan2(dx)).abs() < lamp.half + 0.15 && g.terrain.clear(lamp.x, lamp.y, c.x, c.y, 2.0) {
                if best.map_or(true, |b| d < b.3) {
                    best = Some((i as i64, c.x, c.y, d, c.species, sp.scan * c.size.sqrt()));
                }
            }
        }
        for (k, s) in g.schools.iter().enumerate() {
            if !s.alive || s.scanned {
                continue;
            }
            let (dx, dy) = (s.cx - lamp.x, s.cy - lamp.y);
            let d = len(dx, dy);
            if d < lamp.range * 0.85 && angle_diff(lamp.angle, dy.atan2(dx)).abs() < lamp.half + 0.2 && best.map_or(true, |b| d < b.3) {
                best = Some((100_000 + k as i64, s.cx, s.cy, d, s.species, SPECIES[s.species as usize].scan));
            }
        }
    }
    let s = &mut g.sub;
    match best {
        Some((target, x, y, _, species, time)) => {
            if target != s.scan_target {
                s.scan_target = target;
                s.scan_p = 0.0;
            }
            s.scan_p += dt * s.scan_speed / time.max(0.3);
            s.scan_x = x;
            s.scan_y = y;
            s.scan_species = species as f32;
            s.scan_tick -= dt;
            if s.scan_tick <= 0.0 {
                s.scan_tick = 0.22;
                let p = s.scan_p;
                g.event(ev::SCAN_TICK, x, y, species as f32, p);
            }
            if g.sub.scan_p >= 1.0 {
                let variant = if target >= 100_000 {
                    let sc = &mut g.schools[(target - 100_000) as usize];
                    sc.scanned = true;
                    sc.variant
                } else {
                    let c = &mut g.creatures[target as usize];
                    c.scanned = true;
                    c.variant
                };
                g.scans += 1;
                g.event(ev::SCAN, x, y, species as f32, variant as f32);
                g.sub.scan_p = 0.0;
                g.sub.scan_target = -1;
            }
        }
        None => {
            s.scan_p = (s.scan_p - dt * 0.8).max(0.0);
            if s.scan_p <= 0.0 {
                s.scan_target = -1;
                s.scan_species = -1.0;
            }
        }
    }
}

// How much danger is near (for the music and the screen).
fn threat(g: &mut Game, dt: f32) {
    let (x, y) = (g.sub.x, g.sub.y);
    let mut danger: f32 = 0.0;
    let mut lev: f32 = 0.0;
    for c in g.creatures.iter() {
        let sp = SPECIES[c.species as usize];
        if !sp.hunts {
            continue;
        }
        let d = len(c.x - x, c.y - y);
        let hunting = c.state == crate::life::st::STALK || c.state == crate::life::st::ATTACK;
        if hunting {
            danger = danger.max(1.0 - d / 600.0);
        }
        if c.species == crate::life::LEVIATHAN {
            lev = lev.max(1.0 - d / 900.0);
            if hunting {
                danger = 1.0;
            }
        }
        let _ = Kind::Apex;
    }
    g.sub.danger = approach(g.sub.danger, danger.max(0.0), dt * 0.8);
    g.sub.leviathan = approach(g.sub.leviathan, lev.max(0.0), dt * 0.5);
}
