// The ten bosses: bodies made of several parts, each with its own pattern
// of bullets, and three phases as they weaken (four for the last one).
// Nothing is learned by heart: which arm strikes, which way a laser sweeps,
// which way a spiral turns and where the body drifts are drawn from the
// run's dice every time.

use crate::enemies::k;
use crate::fluid::Splat;
use crate::math::*;
use crate::world::{ev, pf, Enemy, Game, Laser, Link, S, H, SECTORS, W};

const BODY_HP: [f32; SECTORS] = [4200.0, 7000.0, 10500.0, 14500.0, 20000.0, 25000.0, 30000.0, 36000.0, 43000.0, 56000.0];
const HALF_PI: f32 = std::f32::consts::FRAC_PI_2;

fn part(g: &Game, sprite: S, part: u8, x: f32, y: f32, hp: f32, r: f32, w: f32, h: f32) -> Enemy {
    let mut e = Enemy::new(k::BOSS, sprite, x, y, hp * (1.0 + 0.8 * g.loop_n as f32), r, w, h);
    e.part = part;
    e.size = 2;
    e.score = hp * 3.0;
    e.xp = (hp / 60.0).min(40.0);
    e.credits = 4.0;
    e.contact = false;
    e
}

// A laser from the boss (it follows the owner), sweeping `sweep` radians a second once charged.
#[allow(clippy::too_many_arguments)]
fn laser(g: &mut Game, owner: &Enemy, slot: i32, ox: f32, oy: f32, angle: f32, sweep: f32, width: f32, charge: f32, dur: f32, col: Rgb) {
    g.lasers.push(Laser { x: owner.x + ox, y: owner.y + oy, angle, sweep, len: 900.0, width, t: 0.0, charge, dur, owner: slot, owner_gen: owner.gen, col, ox, oy });
}

// A lightning strike from the top of the screen at x: a thin warning, then a short bolt.
fn strike(g: &mut Game, x: f32, col: Rgb, charge: f32) {
    g.lasers.push(Laser { x, y: -20.0, angle: HALF_PI, sweep: 0.0, len: 900.0, width: 10.0, t: 0.0, charge, dur: 0.35, owner: -1, owner_gen: 0, col, ox: 0.0, oy: 0.0 });
}

// A ring with a gap to slip through, at a random place.
fn ring_gap(g: &mut Game, x: f32, y: f32, n: i32, speed: f32, sprite: S, col: Rgb, delay: f32) {
    let gap = g.rng.range(0.0, TAU);
    for j in 0..n {
        let a = TAU * j as f32 / n as f32;
        if angle_diff(a, gap).abs() < 0.36 {
            continue;
        }
        let idx = g.bullet(x, y, a, speed, sprite, col);
        if idx != usize::MAX {
            g.eb.life[idx] = -delay;
        }
    }
}

// Rocks, stars or embers falling from the top at random places.
fn rain(g: &mut Game, n: i32, sprite: S, col: Rgb, speed: f32) {
    for _ in 0..n {
        let rx = g.rng.range(10.0, W - 10.0);
        let sp = g.rng.range(0.75, 1.15) * speed;
        let idx = g.bullet(rx, -10.0, HALF_PI, sp, sprite, col);
        if idx != usize::MAX {
            g.eb.ay[idx] = 60.0;
        }
    }
}

pub fn spawn(g: &mut Game, sector: usize) {
    let id = (sector % SECTORS) as u8;
    g.boss_id = id;
    g.boss_phase = 0;
    let hp = BODY_HP[id as usize];
    let mut body = match id {
        0 => part(g, S::Boss1Corps, 0, W / 2.0, -90.0, hp, 52.0, 180.0, 150.0),
        1 => part(g, S::Boss2Cloche, 0, W / 2.0, -90.0, hp, 55.0, 170.0, 140.0),
        2 => part(g, S::Boss3Noyau, 0, W / 2.0, -90.0, hp, 40.0, 120.0, 120.0),
        3 => part(g, S::Boss4Corps, 0, W / 2.0, -100.0, hp, 52.0, 160.0, 170.0),
        4 => part(g, S::Boss5Oeil, 0, W / 2.0, -90.0, hp, 42.0, 130.0, 130.0),
        5 => part(g, S::Boss6Noyau, 0, W / 2.0, -90.0, hp, 50.0, 150.0, 150.0),
        6 => part(g, S::Boss7Corps, 0, W / 2.0, -100.0, hp, 62.0, 200.0, 150.0),
        7 => part(g, S::Boss8Coque, 0, W / 2.0, -110.0, hp, 70.0, 210.0, 170.0),
        8 => part(g, S::Boss9Noyau, 0, W / 2.0, -90.0, hp, 45.0, 140.0, 140.0),
        _ => part(g, S::Boss10Masque, 0, W / 2.0, -110.0, hp, 55.0, 160.0, 180.0),
    };
    body.boss = true;
    body.size = 3;
    body.credits = 40.0 + 10.0 * (id as f32 - 4.0).max(0.0);
    body.xp = 60.0;
    body.contact = true;
    body.invul = 3.0; // its entrance
    body.armor = if id == 0 { 0.5 } else { 0.0 };
    body.z = -1.0;
    // Where it drifts next (vx), when it changes its mind (vy), which way its spirals turn (spin).
    body.vx = W / 2.0;
    body.vy = 4.0;
    body.spin = if g.rng.chance(0.5) { 1.0 } else { -1.0 };
    if id == 7 {
        body.c = 8.0; // the wreck stays a while before its first vanishing
    }
    let slot = g.spawn(body);
    if slot < 0 {
        return;
    }
    g.boss_slot = slot;
    let gen = g.enemies[slot as usize].gen;
    let child = |g: &mut Game, mut e: Enemy| {
        e.parent = slot;
        e.parent_gen = gen;
        g.spawn(e);
    };
    match id {
        0 => {
            for (pid, mirror) in [(1u8, false), (2u8, true)] {
                let mut arm = part(g, S::Boss1Bras, pid, W / 2.0, -90.0, 900.0, 22.0, 60.0, 120.0);
                arm.mirror = mirror;
                arm.size = 2;
                arm.z = -0.5;
                child(g, arm);
            }
        }
        1 => {
            let mut core = part(g, S::Boss2Noyau, 1, W / 2.0, -90.0, 1.0, 1.0, 40.0, 40.0);
            core.hits_bullets = false;
            core.z = 1.0;
            child(g, core);
            for tentacle in 0..4 {
                for seg in 0..9 {
                    let mut s = part(g, S::Boss2Tentacule, 2, W / 2.0, -90.0, 120.0, 9.0, 20.0 - seg as f32, 20.0 - seg as f32);
                    s.c = tentacle as f32;
                    s.d = seg as f32;
                    // Translucent teal, like the bell: body, not bullets.
                    s.tint = Rgb(0.45, 0.85, 1.0);
                    s.glow = 0.35;
                    s.size = 0;
                    s.credits = 0.0;
                    s.xp = 1.0;
                    s.z = -0.5;
                    child(g, s);
                }
            }
        }
        2 => {
            let mut ring = part(g, S::Boss3Anneau, 1, W / 2.0, -90.0, 1.0, 1.0, 260.0, 260.0);
            ring.hits_bullets = false;
            ring.z = -2.0;
            child(g, ring);
            // One turret on each of the ring's four segments.
            for i in 0..4 {
                let mut t = part(g, S::Boss3Tourelle, 2, W / 2.0, -90.0, 700.0, 13.0, 28.0, 28.0);
                t.c = i as f32;
                t.z = 1.0;
                child(g, t);
            }
        }
        3 => {
            for (pid, mirror) in [(1u8, false), (2u8, true)] {
                let mut wing = part(g, S::Boss4Aile, pid, W / 2.0, -100.0, 1100.0, 30.0, 90.0, 120.0);
                wing.mirror = mirror;
                wing.z = -1.5;
                child(g, wing);
            }
        }
        4 => {
            for i in 0..8 {
                let mut p = part(g, S::Boss5Petale, 1, W / 2.0, -90.0, 650.0, 16.0, 60.0, 110.0);
                p.c = i as f32;
                p.z = -1.0;
                child(g, p);
            }
        }
        5 => {
            // Six ice shards orbit the comet; it hurls them one by one.
            for i in 0..6 {
                child(g, shard(g, i as f32));
            }
        }
        6 => {
            // Two hammer arms on the shoulders.
            for (pid, mirror) in [(1u8, false), (2u8, true)] {
                let mut arm = part(g, S::Boss7Marteau, pid, W / 2.0, -100.0, 1500.0, 24.0, 70.0, 140.0);
                arm.mirror = mirror;
                arm.z = -0.5;
                arm.angle = HALF_PI;
                child(g, arm);
            }
        }
        7 => {
            // Three ghost turrets on the wreck.
            for i in 0..3 {
                let mut t = part(g, S::Boss8Tourelle, 1, W / 2.0, -110.0, 900.0, 14.0, 36.0, 36.0);
                t.c = i as f32;
                t.z = 1.0;
                t.timer = 1.0 + i as f32 * 0.4;
                child(g, t);
            }
        }
        8 => {
            let mut ring = part(g, S::Boss9Anneau, 1, W / 2.0, -90.0, 1.0, 1.0, 230.0, 230.0);
            ring.hits_bullets = false;
            ring.z = -2.0;
            child(g, ring);
            // Four pylons; lightning runs between neighbours.
            for i in 0..4 {
                let mut p = part(g, S::Boss9Pylone, 2, W / 2.0, -90.0, 1100.0, 14.0, 40.0, 90.0);
                p.c = i as f32;
                p.z = 1.0;
                p.timer = 1.5 + i as f32 * 0.5;
                child(g, p);
            }
        }
        _ => {
            // Four hands, each with a mind of its own.
            for i in 0..4 {
                let mut h = part(g, S::Boss10Main, 1, W / 2.0, -110.0, 1600.0, 18.0, 64.0, 100.0);
                h.c = i as f32;
                h.z = 1.0;
                h.timer = 2.0 + i as f32 * 0.6;
                h.a = W * (0.2 + 0.2 * i as f32);
                h.b = 230.0;
                h.mirror = i % 2 == 1; // a right hand for every left one
                child(g, h);
            }
        }
    }
    g.event(ev::BOSS, W / 2.0, 120.0, id as f32, 0.0);
}

fn shard(g: &Game, i: f32) -> Enemy {
    let mut s = part(g, S::Boss6Eclat, 1, W / 2.0, -90.0, 520.0, 13.0, 40.0, 80.0);
    s.c = i;
    s.z = 1.0;
    s.size = 1;
    s
}

fn body_of(g: &Game, e: &Enemy) -> Option<Enemy> {
    g.get(e.parent, e.parent_gen).cloned()
}

pub fn update_part(g: &mut Game, i: usize, e: &mut Enemy, dt: f32) {
    if e.boss {
        update_body(g, i, e, dt);
        return;
    }
    let Some(b) = body_of(g, e) else {
        // The body is gone: the part breaks off.
        e.y += 80.0 * dt;
        e.hp -= 200.0 * dt;
        if e.hp <= 0.0 || e.y > 700.0 {
            e.alive = false;
            g.free.push(i);
            let (x, y) = (e.x, e.y);
            g.explode(x, y, 1, g.pal.accent, e.r);
        }
        return;
    };
    let phase = g.boss_phase;
    let bs = g.bullet_speed();
    let col = g.pal.bullets[1];
    let col2 = g.pal.bullets[0];
    let col3 = g.pal.bullets[2];
    e.invul = b.invul;
    match (g.boss_id, e.part) {
        (0, _) => {
            // Drill arms swing and spray from their tips, each on its own rhythm.
            let s = if e.mirror { 1.0 } else { -1.0 };
            let swing = (b.t * 1.4 + if e.mirror { PI } else { 0.0 }).sin() * 0.35;
            e.angle = HALF_PI + s * (0.35 + swing);
            // The arm sockets of the body's art.
            e.x = b.x + s * 72.0;
            e.y = b.y - 22.0;
            let tip = (e.x + e.angle.cos() * 100.0, e.y + e.angle.sin() * 100.0);
            e.timer -= dt;
            if e.timer <= 0.0 && b.invul <= 0.0 {
                e.timer = if phase == 0 { g.rng.range(0.7, 1.2) } else { g.rng.range(0.45, 0.8) };
                let a = g.aim(tip.0, tip.1) + g.rng.range(-0.12, 0.12);
                g.fan(tip.0, tip.1, a, 3 + phase as i32, 0.35, 190.0 * bs, S::BalleAiguille, col2);
            }
            if g.fx_rng.chance(0.3) {
                g.parts.push(tip.0, tip.1, g.fx_rng.range(-60.0, 60.0), g.fx_rng.range(20.0, 90.0), 0.4, 3.0, 1.0, hex(0xffb347), 0.9, 2.0, S::Etincelle, pf::ADD | pf::STRETCH, 0.0, 0.0);
            }
        }
        (1, 1) => {
            e.x = b.x;
            e.y = b.y + 6.0;
            e.glow = 1.0 + 0.8 * (b.t * 3.0).sin().abs();
        }
        (1, _) => {
            // Tentacles: each segment trails the one above, swaying.
            let tentacle = e.c;
            let seg = e.d;
            let ax = b.x + (tentacle - 1.5) * 34.0;
            let ay = b.y + 50.0;
            let sway = (b.t * 1.7 + tentacle * 1.3 + seg * 0.45).sin() * (10.0 + seg * 4.0);
            let tx = ax + sway;
            let ty = ay + seg * 17.0 + (b.t * 2.0 + seg).cos() * 3.0;
            e.x += (tx - e.x) * (8.0 * dt).min(1.0);
            e.y += (ty - e.y) * (8.0 * dt).min(1.0);
            e.angle = HALF_PI + sway * 0.02;
            e.timer -= dt;
            if e.timer <= 0.0 && seg as i32 == 8 && b.invul <= 0.0 {
                e.timer = if phase >= 1 { g.rng.range(0.8, 1.4) } else { g.rng.range(1.4, 2.2) };
                let a = g.aim(e.x, e.y);
                g.fan(e.x, e.y, a, 3, 0.3, 160.0 * bs, S::BalleAiguille, col2);
            }
        }
        (2, 1) => {
            e.x = b.x;
            e.y = b.y;
            e.angle = b.b; // the ring turns with the body's angle accumulator
            if phase >= 2 {
                // The ring has broken.
                e.alive = false;
                g.free.push(i);
                let (x, y) = (e.x, e.y);
                for k in 0..10 {
                    let a = TAU * k as f32 / 10.0;
                    g.explode(x + a.cos() * 110.0, y + a.sin() * 110.0, 1, g.pal.accent, 20.0);
                }
            }
        }
        (2, _) => {
            // Turrets ride the ring and stream bullets outward.
            let a = b.b + TAU * e.c / 4.0;
            e.x = b.x + a.cos() * 116.0;
            e.y = b.y + a.sin() * 116.0;
            e.angle = a;
            e.timer -= dt;
            if e.timer <= 0.0 && b.invul <= 0.0 && phase < 2 {
                e.timer = if phase == 0 { 0.24 } else { 0.16 };
                g.bullet(e.x, e.y, a + 0.3 * b.spin, 150.0 * bs, S::BalleRonde, col);
            }
        }
        (3, _) => {
            // Wings beat; each beat pushes the gas and bullets down.
            let s = if e.mirror { 1.0 } else { -1.0 };
            let beat = (b.t * 6.0).sin();
            // The wing sockets of the body's art.
            e.x = b.x + s * 27.0;
            e.y = b.y - 4.0;
            e.angle = HALF_PI - s * (0.9 + beat * 0.25);
            if beat > 0.98 && g.fx_rng.chance(0.3) {
                let c = g.pal.gas[1];
                let (x, y) = (e.x, e.y + 40.0);
                g.fluid.splat(Splat { x, y, r: 26.0, fx: s * 60.0, fy: 260.0, rgb: [c.0 * 0.3, c.1 * 0.3, c.2 * 0.3], swirl: 0.0, inward: 0.0 });
            }
            e.timer -= dt;
            if e.timer <= 0.0 && b.invul <= 0.0 {
                e.timer = if phase == 0 { g.rng.range(1.1, 1.8) } else { g.rng.range(0.7, 1.1) };
                let tilt = g.rng.range(0.2, 0.6);
                g.fan(e.x + s * 20.0, e.y + 50.0, HALF_PI + s * tilt, 5, 0.9, 140.0 * bs, S::BalleLosange, col2);
            }
        }
        (4, _) => {
            // Petals around the eye; they open in the last phase.
            let open = if phase >= 2 { 1.0 } else { 0.0 };
            let a = b.b * 0.6 * b.spin + TAU * e.c / 8.0;
            let r = 70.0 + 30.0 * open + 6.0 * (b.t * 2.0 + e.c).sin();
            e.x = b.x + a.cos() * r;
            e.y = b.y + a.sin() * r;
            e.angle = a + HALF_PI;
            e.timer -= dt;
            if e.timer <= 0.0 && b.invul <= 0.0 {
                e.timer = if phase == 0 { g.rng.range(0.8, 1.3) } else { g.rng.range(0.55, 0.9) };
                let tip = (b.x + a.cos() * (r + 50.0), b.y + a.sin() * (r + 50.0));
                g.fan(tip.0, tip.1, a, 2 + phase as i32, 0.25, 130.0 * bs, S::BalleEtoile, col2);
            }
        }
        (5, _) => {
            // Ice shards: orbiting (state 0), then hurled at you (state 1), they burst near you.
            if e.state == 0 {
                let a = b.b * 0.9 * b.spin + TAU * e.c / 6.0;
                let r = 100.0 + 8.0 * (b.t * 2.0 + e.c).sin();
                e.x = b.x + a.cos() * r;
                e.y = b.y + a.sin() * r;
                e.angle = a;
            } else {
                e.x += e.vx * dt;
                e.y += e.vy * dt;
                e.angle = e.vy.atan2(e.vx);
                e.timer -= dt;
                if g.fx_rng.chance(0.7) {
                    g.parts.push(e.x, e.y, 0.0, 0.0, 0.3, 8.0, 1.0, g.pal.accent, 0.7, 0.0, S::Lueur, pf::ADD, 0.0, 0.0);
                }
                if e.timer <= 0.0 || e.y > g.player.y - 50.0 || e.y > H - 40.0 {
                    let n = 10 + 2 * phase as i32;
                    let off = g.rng.range(0.0, TAU);
                    g.ring(e.x, e.y, n, off, 150.0 * bs, S::BalleAiguille, col3);
                    let (x, y) = (e.x, e.y);
                    g.explode(x, y, 1, g.pal.accent, 14.0);
                    e.alive = false;
                    g.free.push(i);
                }
            }
        }
        (6, _) => hammer(g, e, &b, dt),
        (7, _) => {
            // Ghost turrets: on their mounts, aiming, fading with the wreck.
            const MOUNTS: [(f32, f32); 3] = [(0.0, 40.0), (-55.0, -10.0), (55.0, -10.0)];
            let (mx, my) = MOUNTS[e.c as usize % 3];
            e.x = b.x + mx;
            e.y = b.y + my;
            e.alpha = b.alpha;
            e.hits_bullets = b.alpha > 0.5;
            let want = g.aim(e.x, e.y);
            e.angle += clamp(angle_diff(e.angle, want), -2.5 * dt, 2.5 * dt);
            e.timer -= dt;
            if e.timer <= 0.0 && b.invul <= 0.0 && b.alpha > 0.6 {
                e.timer = g.rng.range(1.1, 1.9) - 0.25 * phase as f32;
                if phase == 2 && g.rng.chance(0.35) {
                    // A beam that sweeps one way or the other.
                    let sweep = 0.4 * g.rng.sign();
                    let slot = e.parent;
                    let owner = b.clone();
                    laser(g, &owner, slot, mx, my, e.angle - sweep * 1.0, sweep, 12.0, 1.0, 1.4, col);
                } else {
                    for k in 0..(3 + phase.min(1) as i32) {
                        let jitter = g.rng.range(-0.06, 0.06);
                        let idx = g.bullet(e.x + e.angle.cos() * 16.0, e.y + e.angle.sin() * 16.0, e.angle + jitter, 200.0 * bs, S::BalleRonde, col);
                        if idx != usize::MAX {
                            g.eb.life[idx] = -(k as f32) * 0.09;
                        }
                    }
                }
            }
        }
        (8, 1) => {
            e.x = b.x;
            e.y = b.y;
            e.angle = -b.b * 0.7;
        }
        (8, _) => {
            // Pylons around the storm core; the cage breathes in and out.
            let a = b.b + TAU * e.c / 4.0;
            let r = b.d;
            e.x = b.x + a.cos() * r;
            e.y = b.y + a.sin() * r;
            e.angle = a; // the glowing tip outward
            e.glow = 1.2 + 0.8 * (b.t * 9.0 + e.c).sin().abs();
            e.timer -= dt;
            if e.timer <= 0.0 && b.invul <= 0.0 {
                e.timer = g.rng.range(1.6, 2.6) - 0.3 * phase as f32;
                let off = g.rng.range(0.0, TAU);
                g.ring(e.x, e.y, 6 + phase as i32, off, 115.0 * bs, S::BalleRonde, col2);
            }
        }
        (_, _) => {
            // The Architect's hands: each drifts to its own place and strikes in its own way.
            e.vy -= dt;
            if e.vy <= 0.0 {
                e.vy = g.rng.range(1.8, 3.6);
                e.a = g.rng.range(40.0, W - 40.0);
                e.b = g.rng.range(70.0, 300.0 + 30.0 * phase as f32);
            }
            e.x += (e.a - e.x) * (1.8 * dt).min(1.0);
            e.y += (e.b - e.y) * (1.8 * dt).min(1.0);
            e.angle = HALF_PI + (b.t * 1.3 + e.c).sin() * 0.25;
            e.timer -= dt;
            if e.timer <= 0.0 && b.invul <= 0.0 {
                e.timer = g.rng.range(1.3, 2.2) - 0.2 * phase as f32;
                let a = g.aim(e.x, e.y);
                // A beam only while the screen is not already crossed by several.
                let mut pick = g.rng.int(0, 3);
                if pick == 2 && g.lasers.len() >= 3 {
                    pick = 0;
                }
                match pick {
                    0 => g.fan(e.x, e.y + 30.0, a, 5 + phase as i32, 0.7, 175.0 * bs, S::BalleLosange, col2),
                    1 => {
                        let off = g.rng.range(0.0, TAU);
                        g.ring(e.x, e.y, 12 + 2 * phase as i32, off, 120.0 * bs, S::BalleRonde, col);
                    }
                    2 => {
                        // A beam from the palm, sweeping either way; it follows the hand.
                        let sweep = g.rng.range(0.35, 0.55) * g.rng.sign();
                        let owner = e.clone();
                        laser(g, &owner, i as i32, 0.0, 30.0, a - sweep, sweep, 12.0, 1.0, 1.3, col3);
                    }
                    _ => {
                        for k in 0..3 {
                            let aa = a + (k as f32 - 1.0) * 0.5;
                            let idx = g.bullet(e.x, e.y + 20.0, aa, 120.0 * bs, S::BalleAnneau, col3);
                            if idx != usize::MAX {
                                g.eb.turn[idx] = clamp(angle_diff(aa, a), -0.5, 0.5);
                            }
                        }
                    }
                }
            }
        }
    }
}

// The Titan's hammers: idle (0), raised (1), the blow (2), back (3). The body picks which one.
fn hammer(g: &mut Game, e: &mut Enemy, b: &Enemy, dt: f32) {
    let s = if e.mirror { 1.0 } else { -1.0 };
    e.x = b.x + s * 78.0;
    e.y = b.y - 10.0;
    let phase = g.boss_phase;
    let bs = g.bullet_speed();
    e.timer -= dt;
    match e.state {
        0 => {
            // Hanging a little outward, swaying.
            let want = HALF_PI - s * (0.12 + 0.08 * (b.t * 1.5 + e.part as f32).sin());
            e.angle += (want - e.angle) * (4.0 * dt).min(1.0);
            e.glow = 1.0;
        }
        1 => {
            // Raised high and outward; the head glows white as it is about to fall.
            let up = HALF_PI - s * 1.35;
            e.angle += (up - e.angle) * (7.0 * dt).min(1.0);
            e.glow = 1.0 + 3.0 * (1.0 - e.timer / 0.75).clamp(0.0, 1.0);
            if e.timer <= 0.0 {
                e.state = 2;
                e.timer = 0.16;
                // Where it falls: toward you, but only so far across.
                let want = g.aim(e.x, e.y);
                e.d = clamp(want, HALF_PI - 0.75, HALF_PI + 0.75);
            }
        }
        2 => {
            e.angle += (e.d - e.angle) * (22.0 * dt).min(1.0);
            if e.timer <= 0.0 {
                e.state = 3;
                e.timer = 0.6;
                e.angle = e.d;
                let head = (e.x + e.angle.cos() * 125.0, e.y + e.angle.sin() * 125.0);
                g.shake = 10.0;
                g.waves.push(crate::world::Wave { x: head.0, y: head.1, t: 0.0, max: 0.5, size: 160.0, strength: 1.1 });
                let off = g.rng.range(0.0, TAU);
                g.ring(head.0, head.1, 18 + 2 * phase as i32, off, 150.0 * bs, S::BalleRonde, g.pal.bullets[0]);
                // A wall of sparks across the screen, with one way through (narrower later).
                let gap = g.rng.range(50.0, W - 50.0);
                let half = [40.0, 34.0, 30.0][phase as usize];
                let mut x = 10.0;
                while x < W - 5.0 {
                    if (x - gap).abs() > half {
                        g.bullet(x, head.1, HALF_PI, (110.0 + 15.0 * phase as f32) * bs, S::BalleEtoile, g.pal.bullets[2]);
                    }
                    x += 20.0;
                }
                for _ in 0..12 {
                    let a = g.fx_rng.range(0.0, TAU);
                    let sp = g.fx_rng.range(80.0, 260.0);
                    g.parts.push(head.0, head.1, a.cos() * sp, a.sin() * sp, 0.5, 4.0, 1.0, hex(0xffa040), 0.9, 2.0, S::Etincelle, pf::ADD | pf::STRETCH, 0.0, 0.0);
                }
                g.event(ev::BOMBE, head.0, head.1, 1.0, 0.0);
            }
        }
        _ => {
            if e.timer <= 0.0 {
                e.state = 0;
            }
        }
    }
}

fn update_body(g: &mut Game, slot: usize, e: &mut Enemy, dt: f32) {
    let id = g.boss_id;
    let bs = g.bullet_speed();
    let cols = g.pal.bullets;
    let slot = slot as i32;
    // Entrance, then it drifts where it pleases (a new place every few seconds), bobbing.
    let target_y = match id {
        2 => 190.0,
        8 => 175.0,
        _ => 150.0,
    };
    if e.t < 3.0 {
        e.y += (target_y - e.y) * 1.6 * dt;
    } else {
        e.vy -= dt;
        if e.vy <= 0.0 {
            let (lo, hi) = match id {
                2 => (2.5, 4.0),
                5 if g.boss_phase >= 2 => (1.4, 2.4),
                _ => (3.0, 5.5),
            };
            e.vy = g.rng.range(lo, hi);
            let reach = match id {
                2 | 8 => 45.0,
                6 | 7 => 70.0,
                5 if g.boss_phase >= 2 => 130.0,
                _ => 95.0,
            };
            e.vx = W / 2.0 + g.rng.range(-reach, reach);
        }
        let ty = target_y + ((e.t - 3.0) * 0.7).sin() * 22.0;
        let follow = if id == 5 && g.boss_phase >= 2 { 2.4 } else { 1.1 };
        e.x += (e.vx - e.x) * follow * dt;
        e.y += (ty - e.y) * 1.5 * dt;
    }
    // Phases by life left (four for the last boss).
    let frac = e.hp / e.max_hp;
    let phase = if id == 9 {
        if frac < 0.25 { 3 } else if frac < 0.5 { 2 } else if frac < 0.75 { 1 } else { 0 }
    } else if frac < 0.33 {
        2
    } else if frac < 0.66 {
        1
    } else {
        0
    };
    if phase != g.boss_phase {
        g.boss_phase = phase;
        e.invul = 1.2;
        g.flash = 0.6;
        g.shake = 8.0;
        let (x, y) = (e.x, e.y);
        g.waves.push(crate::world::Wave { x, y, t: 0.0, max: 0.8, size: 300.0, strength: 1.2 });
        g.event(ev::PHASE, x, y, phase as f32, id as f32);
        // Bullets on screen turn to experience: a breath before the next phase.
        for j in 0..g.eb.n {
            if j % 4 == 0 && g.pickups.len() < 480 {
                g.pickups.push(crate::world::Pickup { x: g.eb.x[j], y: g.eb.y[j], vx: 0.0, vy: 0.0, kind: 0, value: 0.3, t: 0.3, drawn: false });
            }
        }
        g.eb.clear();
        g.lasers.clear();
    }
    // Armour while its arms live: the Crusher and the Titan.
    if id == 0 || id == 6 {
        let arms = g.enemies.iter().filter(|o| o.alive && o.kind == k::BOSS && !o.boss && o.part > 0).count();
        e.armor = if arms > 0 { if id == 0 { 0.55 } else { 0.45 } } else { 0.0 };
    }
    let turn = match id {
        2 => 0.5 + 0.25 * phase as f32,
        8 => 0.6 + 0.25 * phase as f32,
        _ => 0.8,
    };
    e.b += dt * turn * if id == 2 || id == 8 { e.spin } else { 1.0 };
    if e.invul > 0.0 || e.t < 3.0 {
        return;
    }
    e.timer -= dt;
    e.a -= dt;
    // Now and then the spirals and the rings change their mind.
    e.d -= dt;
    if id != 8 && e.d <= 0.0 {
        e.d = g.rng.range(2.0, 4.5);
        if g.rng.chance(0.5) {
            e.spin = -e.spin;
        }
    }
    let (x, y) = (e.x, e.y);
    match id {
        0 => {
            // Fans from the body, then spirals that turn either way, then everything.
            if e.timer <= 0.0 {
                e.timer = [1.5, 0.12, 0.09][phase as usize];
                match phase {
                    0 => {
                        let a = g.aim(x, y) + g.rng.range(-0.15, 0.15);
                        let n = g.rng.int(7, 11);
                        g.fan(x, y + 40.0, a, n, 1.4, 150.0 * bs, S::BalleRonde, cols[0]);
                    }
                    _ => {
                        e.c += 0.37 * e.spin;
                        for s in [-1.0, 1.0] {
                            g.bullet(x, y + 30.0, e.c * s + HALF_PI, 140.0 * bs, S::BalleRonde, cols[(phase as usize) % 3]);
                        }
                    }
                }
            }
            if phase >= 1 && e.a <= 0.0 {
                e.a = if phase == 2 { g.rng.range(1.2, 2.0) } else { g.rng.range(2.0, 3.2) };
                // Falling rocks from the top of the screen.
                rain(g, 4 + 2 * phase as i32, S::BalleEtoile, cols[2], 140.0 * bs);
            }
        }
        1 => {
            // Blooms: rings that turn a little each time, one way or the other.
            if e.timer <= 0.0 {
                e.timer = [0.55, 0.42, 0.3][phase as usize];
                e.c += 0.21 * e.spin;
                let n = 14 + 4 * phase as i32;
                g.ring(x, y + 30.0, n, e.c, 120.0 * bs, S::BalleRonde, cols[(e.c.abs() * 3.0) as usize % 3]);
                // The bell pulses the gas, gently (it used to drown the screen in mist).
                let c = g.pal.gas[2];
                g.fluid.splat(Splat { x, y: y + 40.0, r: 26.0, fx: 0.0, fy: 120.0, rgb: [c.0 * 0.1, c.1 * 0.1, c.2 * 0.1], swirl: 0.0, inward: -80.0 });
            }
            if phase >= 1 && e.a <= 0.0 {
                e.a = if phase == 2 { g.rng.range(1.1, 1.7) } else { g.rng.range(1.8, 2.6) };
                // Spores that curve toward the player.
                let spread = g.rng.range(0.3, 0.5);
                for k in 0..6 {
                    let a = HALF_PI + (k as f32 - 2.5) * spread;
                    let idx = g.bullet(x, y + 40.0, a, 110.0 * bs, S::BalleAnneau, cols[1]);
                    if idx != usize::MAX {
                        let want = g.aim(x, y);
                        g.eb.turn[idx] = clamp(angle_diff(a, want), -0.6, 0.6);
                    }
                }
            }
        }
        2 => {
            // The core: aimed bursts; lasers from the second phase; spirals at the end.
            if e.timer <= 0.0 {
                e.timer = [1.3, 1.1, 0.07][phase as usize];
                if phase < 2 {
                    let a = g.aim(x, y) + g.rng.range(-0.2, 0.2);
                    g.fan(x, y, a, 7, 0.7, 190.0 * bs, S::BalleLosange, cols[0]);
                } else {
                    e.c += 0.29 * e.spin;
                    for k in 0..3 {
                        g.bullet(x, y, e.c + TAU * k as f32 / 3.0, 150.0 * bs, S::BalleRonde, cols[k % 3]);
                    }
                }
            }
            if phase >= 1 && e.a <= 0.0 {
                e.a = if phase == 2 { g.rng.range(2.5, 3.5) } else { g.rng.range(3.6, 4.8) };
                // Lasers from anywhere on the circle, sweeping left or right: no telling which.
                let n = if phase == 2 { 4 } else { 2 };
                let base = g.rng.range(0.0, TAU);
                let sweep = g.rng.range(0.35, 0.55) * g.rng.sign();
                for k in 0..n {
                    let a = base + TAU * k as f32 / n as f32;
                    let owner = e.clone();
                    laser(g, &owner, slot, 0.0, 0.0, a, sweep, 14.0, 1.2, 2.0, cols[1]);
                }
            }
        }
        3 => {
            // The queen: acid sprays, swarms and eggs.
            if e.timer <= 0.0 {
                e.timer = [1.1, 0.8, 0.6][phase as usize];
                let a = g.aim(x, y) + g.rng.range(-0.25, 0.25);
                g.fan(x, y + 60.0, a, 5 + phase as i32 * 2, 0.9, 165.0 * bs, S::BalleRonde, cols[0]);
            }
            if e.a <= 0.0 {
                e.a = [5.0, 4.0, 3.0][phase as usize] * g.rng.range(0.8, 1.2);
                let n = 25 + 15 * phase as i32;
                for _ in 0..n {
                    let ang = g.rng.range(0.0, TAU);
                    let mut s = Enemy::new(k::ESSAIM, S::Essaim, x + ang.cos() * 30.0, y + 50.0 + ang.sin() * 20.0, 3.0, 5.0, 10.0, 10.0);
                    s.vx = ang.cos() * 80.0;
                    s.vy = 60.0 + ang.sin() * 40.0;
                    s.score = 15.0;
                    s.xp = 0.4;
                    g.spawn(s);
                }
                if phase >= 1 {
                    for s in [-1.0, 1.0] {
                        let mut m = Enemy::new(k::MINE, S::Mine, x + s * 40.0, y + 60.0, 6.0, 7.0, 14.0, 14.0);
                        m.vy = 50.0;
                        m.vx = s * g.rng.range(20.0, 70.0);
                        m.timer = 2.4;
                        m.spin = 2.0;
                        g.spawn(m);
                    }
                }
            }
        }
        4 => {
            // The heart: spirals that change direction, crossing lasers that sweep either way,
            // and a supernova at the end.
            if e.timer <= 0.0 {
                e.timer = [0.1, 0.08, 0.06][phase as usize];
                e.c += [0.23, 0.31, 0.17][phase as usize] * e.spin;
                let arms = [3, 4, 6][phase as usize];
                for k in 0..arms {
                    let a = e.c + TAU * k as f32 / arms as f32;
                    g.bullet(x, y, a, 120.0 * bs, S::BalleEtoile, cols[k % 3]);
                }
            }
            if e.a <= 0.0 {
                e.a = [4.5, 3.5, 2.6][phase as usize] * g.rng.range(0.85, 1.15);
                if phase >= 1 {
                    let n = g.rng.int(3, 5);
                    let base = g.rng.range(0.0, TAU);
                    let sweep = g.rng.range(0.28, 0.45) * g.rng.sign();
                    for k in 0..n {
                        let a = base + TAU * k as f32 / n as f32;
                        let owner = e.clone();
                        laser(g, &owner, slot, 0.0, 0.0, a, sweep, 12.0, 1.1, 2.2, cols[2]);
                    }
                }
                if phase == 2 {
                    // Rings of rings with gaps to slip through.
                    for r in 0..3 {
                        ring_gap(g, x, y, 36, (90.0 + r as f32 * 25.0) * bs, S::BalleRonde, cols[r % 3], r as f32 * 0.3);
                    }
                }
            }
        }
        5 => comet(g, slot, e, phase, dt),
        6 => titan(g, slot, e, phase, dt),
        7 => argo(g, e, phase, dt),
        8 => storm(g, slot, e, phase, dt),
        _ => architect(g, slot, e, phase, dt),
    }
}

// La Comète: icicle fans from either flank, shards hurled one by one, an ice laser, then a tail of frost.
fn comet(g: &mut Game, slot: i32, e: &mut Enemy, phase: u8, dt: f32) {
    let bs = g.bullet_speed();
    let cols = g.pal.bullets;
    let (x, y) = (e.x, e.y);
    if e.timer <= 0.0 {
        e.timer = [0.95, 0.75, 0.6][phase as usize];
        let side = g.rng.sign();
        let a = g.aim(x + side * 50.0, y + 30.0) + g.rng.range(-0.2, 0.2);
        g.fan(x + side * 50.0, y + 30.0, a, 5 + phase as i32, 0.55, 185.0 * bs, S::BalleAiguille, cols[0]);
    }
    if e.a <= 0.0 {
        e.a = [2.6, 1.9, 1.3][phase as usize];
        // Hurl one orbiting shard, chosen at random.
        let mut idle: Vec<usize> = Vec::new();
        for (j, o) in g.enemies.iter().enumerate() {
            if o.alive && o.kind == k::BOSS && !o.boss && o.part == 1 && o.state == 0 && o.parent == slot {
                idle.push(j);
            }
        }
        if !idle.is_empty() {
            let j = idle[g.rng.int(0, idle.len() as i32 - 1) as usize];
            let (sx, sy) = (g.enemies[j].x, g.enemies[j].y);
            let a = g.aim(sx, sy);
            let sh = &mut g.enemies[j];
            sh.state = 1;
            sh.vx = a.cos() * 250.0 * bs;
            sh.vy = a.sin() * 250.0 * bs;
            sh.timer = 1.3;
            sh.contact = true;
        }
        // The comet grows shards back while it is whole.
        let count = g.enemies.iter().filter(|o| o.alive && o.kind == k::BOSS && !o.boss && o.part == 1 && o.parent == slot).count();
        if count < 6 && phase < 2 && g.rng.chance(0.5) {
            let which = g.rng.int(0, 5);
            let mut s = shard(g, which as f32);
            s.parent = slot;
            s.parent_gen = e.gen;
            s.x = x;
            s.y = y;
            g.spawn(s);
        }
    }
    // The ice laser: from the second phase, toward you give or take, sweeping either way.
    e.c -= dt;
    if phase >= 1 && e.c <= 0.0 {
        e.c = if phase == 2 { g.rng.range(3.0, 4.0) } else { g.rng.range(4.2, 5.2) };
        let n = if phase == 2 { 2 } else { 1 };
        for _ in 0..n {
            let sweep = g.rng.range(0.4, 0.6) * g.rng.sign();
            let a = g.aim(x, y) + g.rng.range(-0.5, 0.5) - sweep * 0.9;
            let owner = e.clone();
            laser(g, &owner, slot, 0.0, 20.0, a, sweep, 16.0, 1.1, 1.8, cols[2]);
        }
    }
    // The tail: in the last phase it streaks across the screen leaving slow frost behind.
    if phase >= 2 {
        if g.fx_rng.chance(dt * 9.0) {
            let dx = g.rng.range(-30.0, 30.0);
            let idx = g.bullet(x + dx, y + 30.0, HALF_PI, 45.0 * bs, S::BalleEtoile, cols[1]);
            if idx != usize::MAX {
                g.eb.ay[idx] = 30.0;
            }
        }
    }
    if g.fx_rng.chance(dt * 6.0) {
        let c = g.pal.gas[1];
        g.fluid.splat(Splat { x, y: y + 30.0, r: 20.0, fx: 0.0, fy: 80.0, rgb: [c.0 * 0.12, c.1 * 0.12, c.2 * 0.12], swirl: 30.0, inward: 0.0 });
    }
}

// Le Titan: a hammer falls (left or right, you cannot know which), the furnace lobs molten
// blobs, then breathes fire, then embers rain.
fn titan(g: &mut Game, slot: i32, e: &mut Enemy, phase: u8, dt: f32) {
    let bs = g.bullet_speed();
    let cols = g.pal.bullets;
    let (x, y) = (e.x, e.y);
    if e.timer <= 0.0 {
        e.timer = [1.9, 1.45, 1.0][phase as usize] * g.rng.range(0.85, 1.15);
        let mut idle: Vec<usize> = Vec::new();
        for (j, o) in g.enemies.iter().enumerate() {
            if o.alive && o.kind == k::BOSS && !o.boss && o.parent == slot && o.state == 0 {
                idle.push(j);
            }
        }
        if !idle.is_empty() {
            let both = phase == 2 && idle.len() == 2 && g.rng.chance(0.35);
            let first = g.rng.int(0, idle.len() as i32 - 1) as usize;
            for (n, &j) in idle.iter().enumerate() {
                if both || n == first {
                    g.enemies[j].state = 1;
                    g.enemies[j].timer = 0.75 + if both && n == 1 { 0.35 } else { 0.0 };
                }
            }
        }
    }
    if e.a <= 0.0 {
        e.a = [1.3, 1.0, 0.75][phase as usize];
        // Molten blobs lobbed up from the furnace, falling around you: each one aimed at a spot
        // near the ship, on a ballistic arc.
        let n = g.rng.int(3, 5) + phase as i32;
        let grav = 170.0 * bs;
        for _ in 0..n {
            let tx = clamp(g.player.x + g.rng.range(-90.0, 90.0), 10.0, W - 10.0);
            let ty = g.player.y + g.rng.range(-40.0, 20.0);
            let (ox, oy) = (x, y + 40.0);
            let flight = g.rng.range(1.5, 2.2);
            let vx = (tx - ox) / flight;
            let vy = (ty - oy - 0.5 * grav * flight * flight) / flight;
            let idx = g.bullet(ox, oy, vy.atan2(vx), len(vx, vy), S::BalleAnneau, cols[0]);
            if idx != usize::MAX {
                g.eb.ay[idx] = grav;
            }
        }
    }
    e.c -= dt;
    if e.c <= 0.0 {
        e.c = [6.5, 4.8, 3.6][phase as usize] * g.rng.range(0.85, 1.15);
        // Fire breath: a wide beam down from the furnace that sweeps one way or the other.
        let sweep = g.rng.range(0.3, 0.45) * g.rng.sign();
        let a = HALF_PI + g.rng.range(-0.3, 0.3) - sweep * 0.8;
        let owner = e.clone();
        laser(g, &owner, slot, 0.0, 50.0, a, sweep, 26.0, 1.2, 1.6, cols[2]);
    }
    if phase == 2 && g.rng.chance(dt * 1.6) {
        rain(g, 3, S::BalleEtoile, cols[0], 150.0 * bs);
    }
}

// L'Argo: broadsides from either side, ghost turrets, then it vanishes and comes back elsewhere.
fn argo(g: &mut Game, e: &mut Enemy, phase: u8, dt: f32) {
    let bs = g.bullet_speed();
    let cols = g.pal.bullets;
    let (x, y) = (e.x, e.y);
    // The ghost cycle in e.state: 0 there, 1 fading, 2 gone, 3 coming back; its clock in e.c.
    e.c -= dt;
    match e.state {
        0 => {
            e.alpha = 1.0;
            if e.c <= 0.0 {
                e.state = 1;
                e.c = 0.8;
            }
        }
        1 => {
            e.alpha = (e.c / 0.8).max(0.0);
            if e.c <= 0.0 {
                e.state = 2;
                e.c = 2.0;
                // It reappears somewhere else.
                e.vx = W / 2.0 + g.rng.range(-80.0, 80.0);
                e.vy = 3.0;
                // Its crew of ghosts.
                for _ in 0..(2 + phase as i32) {
                    let mut f = Enemy::new(k::FANTOME, S::Fantome, g.rng.range(40.0, W - 40.0), g.rng.range(80.0, H * 0.5), 18.0 * crate::enemies::hp_scale(g), 12.0, 44.0, 44.0);
                    f.alpha = 0.0;
                    f.timer = 0.6;
                    f.hits_bullets = false;
                    f.contact = false;
                    f.d = 1.0;
                    g.spawn(f);
                }
            }
        }
        2 => {
            e.alpha = 0.0;
            // Spectral rain while it is gone.
            if g.rng.chance(dt * 5.0) {
                rain(g, 3, S::BalleAnneau, cols[0], 130.0 * bs);
            }
            if e.c <= 0.0 {
                e.state = 3;
                e.c = 0.8;
            }
        }
        _ => {
            e.alpha = 1.0 - (e.c / 0.8).max(0.0);
            if e.c <= 0.0 {
                e.state = 0;
                e.c = [8.0, 6.5, 5.0][phase as usize] * g.rng.range(0.8, 1.2);
            }
        }
    }
    e.hits_bullets = e.alpha > 0.5;
    e.contact = e.alpha > 0.5;
    if e.alpha < 0.6 {
        if g.fx_rng.chance(dt * 8.0) {
            let c = g.pal.gas[0];
            g.fluid.splat(Splat { x: x + g.fx_rng.range(-80.0, 80.0), y: y + g.fx_rng.range(-50.0, 50.0), r: 18.0, fx: 0.0, fy: 40.0, rgb: [c.0 * 0.15, c.1 * 0.15, c.2 * 0.15], swirl: 60.0, inward: 0.0 });
        }
        return;
    }
    if e.timer <= 0.0 {
        e.timer = [1.6, 1.2, 0.9][phase as usize] * g.rng.range(0.85, 1.15);
        // A broadside: a row of shots from one side of the hull chosen at random (both, later).
        let first = g.rng.sign();
        let sides = if phase == 2 && g.rng.chance(0.5) { 2 } else { 1 };
        for n in 0..sides {
            let side = if n == 0 { first } else { -first };
            for k in 0..9 {
                let ox = side * (30.0 + k as f32 * 9.0);
                let a = HALF_PI + side * g.rng.range(0.25, 0.75);
                let idx = g.bullet(x + ox, y + 10.0 + k as f32 * 6.0, a, 165.0 * bs, S::BalleLosange, cols[1]);
                if idx != usize::MAX {
                    g.eb.life[idx] = -(k as f32) * 0.05;
                }
            }
        }
    }
    if e.a <= 0.0 {
        e.a = [4.0, 3.0, 2.3][phase as usize] * g.rng.range(0.85, 1.15);
        // Slow torpedoes that bend toward you.
        for s in [-1.0, 1.0] {
            let a = HALF_PI + s * 0.5;
            let idx = g.bullet(x + s * 60.0, y + 50.0, a, 95.0 * bs, S::BalleAnneau, cols[2]);
            if idx != usize::MAX {
                let want = g.aim(x + s * 60.0, y + 50.0);
                g.eb.turn[idx] = clamp(angle_diff(a, want), -0.7, 0.7);
            }
        }
    }
}

// L'Orage: a cage of lightning that turns (and reverses), breathes out toward you, bolts from the sky.
fn storm(g: &mut Game, slot: i32, e: &mut Enemy, phase: u8, dt: f32) {
    let bs = g.bullet_speed();
    let cols = g.pal.bullets;
    let (x, y) = (e.x, e.y);
    // The cage's radius in e.d: it breathes, wider in the later phases.
    let breathe = ((e.t - 3.0) * [0.6, 0.8, 1.0][phase as usize]).sin().max(0.0);
    e.d = 125.0 + breathe * [30.0, 80.0, 120.0][phase as usize];
    // It reverses its turn at random moments.
    if g.rng.chance(dt * 0.35) {
        e.spin = -e.spin;
    }
    // Wires between neighbouring pylons.
    let mut pylons: Vec<(f32, f32, f32)> = Vec::new();
    for o in g.enemies.iter() {
        if o.alive && o.kind == k::BOSS && !o.boss && o.part == 2 && o.parent == slot {
            pylons.push((o.c, o.x, o.y));
        }
    }
    pylons.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
    let n = pylons.len();
    if n >= 2 {
        for k in 0..n {
            if n == 2 && k == 1 {
                break;
            }
            let (_, x0, y0) = pylons[k];
            let (_, x1, y1) = pylons[(k + 1) % n];
            g.links.push(Link { x0, y0, x1, y1, width: 8.0, col: cols[0] });
        }
    }
    if e.timer <= 0.0 {
        e.timer = [1.8, 1.3, 0.9][phase as usize] * g.rng.range(0.8, 1.2);
        // Bolts from the sky: one near you, the others anywhere.
        let bolts = 1 + phase as i32;
        for b in 0..bolts {
            let bx = if b == 0 { clamp(g.player.x + g.rng.range(-40.0, 40.0), 15.0, W - 15.0) } else { g.rng.range(15.0, W - 15.0) };
            strike(g, bx, cols[0], 0.9);
        }
    }
    if e.a <= 0.0 {
        e.a = [1.4, 1.1, 0.8][phase as usize];
        // Forked lightning: needles that bend one way then the other.
        let a = g.aim(x, y);
        for k in 0..3 {
            let aa = a + (k as f32 - 1.0) * 0.35;
            let idx = g.bullet(x, y + 20.0, aa, 175.0 * bs, S::BalleAiguille, cols[1]);
            if idx != usize::MAX {
                g.eb.turn[idx] = g.rng.range(-0.9, 0.9);
            }
        }
    }
    if phase == 2 {
        e.c += 0.27 * e.spin;
        if g.rng.chance(dt * 12.0) {
            for k in 0..3 {
                g.bullet(x, y, e.c + TAU * k as f32 / 3.0, 125.0 * bs, S::BalleEtoile, cols[2]);
            }
        }
    }
}

// L'Architecte: four hands with their own minds, and from the mask everything the others did,
// phase after phase, ending in a singularity that pulls you in.
fn architect(g: &mut Game, slot: i32, e: &mut Enemy, phase: u8, dt: f32) {
    let bs = g.bullet_speed();
    let cols = g.pal.bullets;
    let (x, y) = (e.x, e.y);
    // The gaze: a beam from the eye-slit, sweeping either way.
    if e.timer <= 0.0 {
        e.timer = [4.0, 3.6, 3.2, 2.8][phase as usize] * g.rng.range(0.85, 1.15);
        let sweep = g.rng.range(0.35, 0.5) * g.rng.sign();
        let a = g.aim(x, y) - sweep * 1.1 + g.rng.range(-0.2, 0.2);
        let owner = e.clone();
        laser(g, &owner, slot, 0.0, -16.5, a, sweep, 14.0, 1.0, 1.8, cols[1]);
    }
    // Spirals from the mask, turning either way.
    e.c += [0.21, 0.25, 0.29, 0.33][phase as usize] * e.spin;
    if g.rng.chance(dt * [6.0, 7.5, 8.5, 9.0][phase as usize]) {
        let arms = 3 + phase as i32;
        for k in 0..arms {
            g.bullet(x, y, e.c + TAU * k as f32 / arms as f32, 115.0 * bs, S::BalleEtoile, cols[k as usize % 3]);
        }
    }
    if e.a <= 0.0 {
        e.a = [3.0, 2.6, 2.2, 2.0][phase as usize] * g.rng.range(0.85, 1.15);
        if phase >= 1 {
            rain(g, 5, S::BalleEtoile, cols[0], 150.0 * bs);
            ring_gap(g, x, y, 30, 100.0 * bs, S::BalleRonde, cols[2], 0.0);
        }
        if phase >= 2 {
            for b in 0..2 {
                let bx = if b == 0 { clamp(g.player.x + g.rng.range(-30.0, 30.0), 15.0, W - 15.0) } else { g.rng.range(15.0, W - 15.0) };
                strike(g, bx, cols[1], 0.85);
            }
        }
    }
    // The end: a singularity at its heart that drags the ship toward it.
    if phase == 3 {
        let (dx, dy) = (x - g.player.x, y - g.player.y);
        let d = len(dx, dy).max(40.0);
        let k = (160.0 * (260.0 / d).min(1.6)).min(230.0);
        g.pull = (dx / d * k, dy / d * k);
        let c = g.pal.gas[2];
        if g.fx_rng.chance(dt * 10.0) {
            g.fluid.splat(Splat { x, y, r: 60.0, fx: 0.0, fy: 0.0, rgb: [c.0 * 0.05, c.1 * 0.05, c.2 * 0.05], swirl: 220.0 * e.spin, inward: 160.0 });
        }
        if g.fx_rng.chance(dt * 30.0) {
            let a = g.fx_rng.range(0.0, TAU);
            let r = g.fx_rng.range(120.0, 220.0);
            g.parts.push(x + a.cos() * r, y + a.sin() * r, -a.cos() * r * 1.5, -a.sin() * r * 1.5, 0.6, 3.0, 1.0, cols[0], 0.8, 2.0, S::Etincelle, pf::ADD | pf::STRETCH, 0.0, 0.0);
        }
    }
}

// A part dies: the body's death starts the end of the fight.
pub fn on_part_death(g: &mut Game, e: &Enemy) {
    if !e.boss {
        return;
    }
    let (x, y) = (e.x, e.y);
    g.boss_slot = -1;
    // Every other part of the boss goes with it, and so does its escort (ghosts, swarm, mines).
    for s in 0..g.enemies.len() {
        let o = &g.enemies[s];
        if o.alive {
            let (ox, oy, r, part) = (o.x, o.y, o.r, o.kind == k::BOSS);
            g.kill_slot(s);
            g.explode(ox, oy, if part { 2 } else { 1 }, g.pal.accent, r);
        }
    }
    // Bullets become crystals.
    for j in 0..g.eb.n {
        if j % 3 == 0 && g.pickups.len() < 480 {
            g.pickups.push(crate::world::Pickup { x: g.eb.x[j], y: g.eb.y[j], vx: 0.0, vy: 0.0, kind: 1, value: 1.0, t: 0.3, drawn: false });
        }
    }
    g.eb.clear();
    g.lasers.clear();
    g.links.clear();
    g.dir.phase = 3;
    g.dir.warn_t = 2.8;
    g.dir.t = 0.0;
    g.boss_death = (x, y);
    g.slowmo = 1.6;
    g.flash = 1.0;
    g.shake = 16.0;
    let id = g.boss_id as f32;
    g.event(ev::BOSS_MORT, x, y, id, 0.0);
}

// The fireworks after a boss: explosions for a few seconds, then the sector is over.
pub fn death_sequence(g: &mut Game, dt: f32) {
    let (x, y) = g.boss_death;
    // Nothing can hurt the ship once the boss is dead, until the next sector starts.
    g.eb.clear();
    g.lasers.clear();
    g.dir.warn_t -= dt;
    g.dir.t += dt;
    if g.dir.t > 0.12 {
        g.dir.t = 0.0;
        let a = g.fx_rng.range(0.0, TAU);
        let d = g.fx_rng.range(0.0, 80.0);
        let c = g.pal.bullets[g.fx_rng.int(0, 2) as usize];
        let size = 1 + g.fx_rng.int(0, 1) as u8;
        g.explode(x + a.cos() * d, y + a.sin() * d, size, c, 20.0);
    }
    if g.dir.warn_t <= 0.0 && g.state == 0 {
        g.explode(x, y, 3, Rgb(1.0, 0.95, 0.85), 60.0);
        g.waves.push(crate::world::Wave { x, y, t: 0.0, max: 1.2, size: 700.0, strength: 2.0 });
        g.state = 2;
        let s = g.sector as f32;
        g.event(ev::SECTEUR_FINI, x, y, s, 0.0);
    }
}
