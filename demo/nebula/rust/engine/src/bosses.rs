// The five bosses: bodies made of several parts, each with its own pattern
// of bullets, and three phases as they weaken.

use crate::fluid::Splat;
use crate::math::*;
use crate::world::{ev, pf, Enemy, Game, Laser, S, W};
use crate::enemies::k;

const BODY_HP: [f32; 5] = [4200.0, 7000.0, 10500.0, 14500.0, 20000.0];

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

pub fn spawn(g: &mut Game, sector: usize) {
    let id = (sector % 5) as u8;
    g.boss_id = id;
    g.boss_phase = 0;
    let mut body = match id {
        0 => part(g, S::Boss1Corps, 0, W / 2.0, -90.0, BODY_HP[0], 52.0, 180.0, 150.0),
        1 => part(g, S::Boss2Cloche, 0, W / 2.0, -90.0, BODY_HP[1], 55.0, 170.0, 140.0),
        2 => part(g, S::Boss3Noyau, 0, W / 2.0, -90.0, BODY_HP[2], 40.0, 120.0, 120.0),
        3 => part(g, S::Boss4Corps, 0, W / 2.0, -100.0, BODY_HP[3], 52.0, 160.0, 170.0),
        _ => part(g, S::Boss5Oeil, 0, W / 2.0, -90.0, BODY_HP[4], 42.0, 130.0, 130.0),
    };
    body.boss = true;
    body.size = 3;
    body.credits = 40.0;
    body.xp = 60.0;
    body.contact = true;
    body.invul = 3.0; // its entrance
    body.armor = if id == 0 { 0.5 } else { 0.0 };
    body.z = -1.0;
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
        _ => {
            for i in 0..8 {
                let mut p = part(g, S::Boss5Petale, 1, W / 2.0, -90.0, 650.0, 16.0, 60.0, 110.0);
                p.c = i as f32;
                p.z = -1.0;
                child(g, p);
            }
        }
    }
    g.event(ev::BOSS, W / 2.0, 120.0, id as f32, 0.0);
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
    e.invul = b.invul;
    match (g.boss_id, e.part) {
        (0, _) => {
            // Drill arms swing and spray from their tips.
            let s = if e.mirror { 1.0 } else { -1.0 };
            let swing = (b.t * 1.4 + if e.mirror { PI } else { 0.0 }).sin() * 0.35;
            e.angle = std::f32::consts::FRAC_PI_2 + s * (0.35 + swing) - s * 0.0;
            // The arm sockets of the body's art.
            e.x = b.x + s * 72.0;
            e.y = b.y - 22.0;
            let tip = (e.x + e.angle.cos() * 100.0, e.y + e.angle.sin() * 100.0);
            e.timer -= dt;
            if e.timer <= 0.0 && b.invul <= 0.0 {
                e.timer = if phase == 0 { 0.9 } else { 0.6 };
                let a = g.aim(tip.0, tip.1);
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
            e.angle = std::f32::consts::FRAC_PI_2 + sway * 0.02;
            e.timer -= dt;
            if e.timer <= 0.0 && seg as i32 == 8 && b.invul <= 0.0 {
                e.timer = if phase >= 1 { 1.1 } else { 1.8 };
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
                g.bullet(e.x, e.y, a + 0.3, 150.0 * bs, S::BalleRonde, col);
            }
        }
        (3, _) => {
            // Wings beat; each beat pushes the gas and bullets down.
            let s = if e.mirror { 1.0 } else { -1.0 };
            let beat = (b.t * 6.0).sin();
            // The wing sockets of the body's art.
            e.x = b.x + s * 27.0;
            e.y = b.y - 4.0;
            e.angle = std::f32::consts::FRAC_PI_2 - s * (0.9 + beat * 0.25);
            if beat > 0.98 && g.fx_rng.chance(0.3) {
                let c = g.pal.gas[1];
                let (x, y) = (e.x, e.y + 40.0);
                g.fluid.splat(Splat { x, y, r: 26.0, fx: s * 60.0, fy: 260.0, rgb: [c.0 * 0.3, c.1 * 0.3, c.2 * 0.3], swirl: 0.0, inward: 0.0 });
            }
            e.timer -= dt;
            if e.timer <= 0.0 && b.invul <= 0.0 {
                e.timer = if phase == 0 { 1.4 } else { 0.9 };
                g.fan(e.x + s * 20.0, e.y + 50.0, std::f32::consts::FRAC_PI_2 + s * 0.4, 5, 0.9, 140.0 * bs, S::BalleLosange, col2);
            }
        }
        (_, _) => {
            // Petals around the eye; they open in the last phase.
            let open = if phase >= 2 { 1.0 } else { 0.0 };
            let a = b.b * 0.6 + TAU * e.c / 8.0;
            let r = 70.0 + 30.0 * open + 6.0 * (b.t * 2.0 + e.c).sin();
            e.x = b.x + a.cos() * r;
            e.y = b.y + a.sin() * r;
            e.angle = a + std::f32::consts::FRAC_PI_2;
            e.timer -= dt;
            if e.timer <= 0.0 && b.invul <= 0.0 {
                e.timer = if phase == 0 { 1.0 } else { 0.7 };
                let tip = (b.x + a.cos() * (r + 50.0), b.y + a.sin() * (r + 50.0));
                g.fan(tip.0, tip.1, a, 2 + phase as i32, 0.25, 130.0 * bs, S::BalleEtoile, col2);
            }
        }
    }
}

fn update_body(g: &mut Game, _i: usize, e: &mut Enemy, dt: f32) {
    let id = g.boss_id;
    let bs = g.bullet_speed();
    let cols = g.pal.bullets;
    // Entrance, then a slow figure of eight.
    let target_y = if id == 2 { 190.0 } else { 150.0 };
    if e.t < 3.0 {
        e.y += (target_y - e.y) * 1.6 * dt;
    } else {
        let t = e.t - 3.0;
        let tx = W / 2.0 + (t * 0.35).sin() * if id == 2 { 40.0 } else { 80.0 };
        let ty = target_y + (t * 0.7).sin() * 22.0;
        e.x += (tx - e.x) * 1.5 * dt;
        e.y += (ty - e.y) * 1.5 * dt;
    }
    // Phases by life left.
    let frac = e.hp / e.max_hp;
    let phase = if frac < 0.33 { 2 } else if frac < 0.66 { 1 } else { 0 };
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
    // Some armour on the first boss while its arms live.
    if id == 0 {
        let arms = g.enemies.iter().filter(|o| o.alive && o.kind == k::BOSS && !o.boss && o.part > 0).count();
        e.armor = if arms > 0 { 0.55 } else { 0.0 };
    }
    e.b += dt * if id == 2 { 0.5 + 0.25 * phase as f32 } else { 0.8 };
    if e.invul > 0.0 || e.t < 3.0 {
        return;
    }
    e.timer -= dt;
    e.a -= dt;
    let (x, y) = (e.x, e.y);
    match id {
        0 => {
            // Fans from the body, then rotating spirals, then everything.
            if e.timer <= 0.0 {
                e.timer = [1.5, 0.12, 0.09][phase as usize];
                match phase {
                    0 => {
                        let a = g.aim(x, y);
                        g.fan(x, y + 40.0, a, 9, 1.4, 150.0 * bs, S::BalleRonde, cols[0]);
                    }
                    _ => {
                        e.c += 0.37;
                        for s in [-1.0, 1.0] {
                            g.bullet(x, y + 30.0, e.c * s + std::f32::consts::FRAC_PI_2, 140.0 * bs, S::BalleRonde, cols[(phase as usize) % 3]);
                        }
                    }
                }
            }
            if phase >= 1 && e.a <= 0.0 {
                e.a = if phase == 2 { 1.6 } else { 2.6 };
                // Falling rocks from the top of the screen.
                for _ in 0..(4 + 2 * phase as i32) {
                    let rx = g.rng.range(10.0, W - 10.0);
                    let sp = g.rng.range(110.0, 170.0) * bs;
                    let idx = g.bullet(rx, -10.0, std::f32::consts::FRAC_PI_2, sp, S::BalleEtoile, cols[2]);
                    if idx != usize::MAX {
                        g.eb.ay[idx] = 60.0;
                    }
                }
            }
        }
        1 => {
            // Blooms: rings that turn a little each time.
            if e.timer <= 0.0 {
                e.timer = [0.55, 0.42, 0.3][phase as usize];
                e.c += 0.21;
                let n = 14 + 4 * phase as i32;
                g.ring(x, y + 30.0, n, e.c, 120.0 * bs, S::BalleRonde, cols[(e.c * 3.0) as usize % 3]);
                // The bell pulses the gas.
                let c = g.pal.gas[0];
                g.fluid.splat(Splat { x, y: y + 40.0, r: 30.0, fx: 0.0, fy: 120.0, rgb: [c.0 * 0.25, c.1 * 0.25, c.2 * 0.25], swirl: 0.0, inward: -80.0 });
            }
            if phase >= 1 && e.a <= 0.0 {
                e.a = if phase == 2 { 1.4 } else { 2.2 };
                // Spores that curve toward the player.
                for k in 0..6 {
                    let a = std::f32::consts::FRAC_PI_2 + (k as f32 - 2.5) * 0.4;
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
                    let a = g.aim(x, y);
                    g.fan(x, y, a, 7, 0.7, 190.0 * bs, S::BalleLosange, cols[0]);
                } else {
                    e.c += 0.29;
                    for k in 0..3 {
                        g.bullet(x, y, e.c + TAU * k as f32 / 3.0, 150.0 * bs, S::BalleRonde, cols[k % 3]);
                    }
                }
            }
            if phase >= 1 && e.a <= 0.0 {
                e.a = if phase == 2 { 3.0 } else { 4.2 };
                let n = if phase == 2 { 4 } else { 2 };
                for k in 0..n {
                    let a = e.b + TAU * k as f32 / n as f32;
                    g.lasers.push(Laser { x, y, angle: a, sweep: 0.45, len: 900.0, width: 14.0, t: 0.0, charge: 1.2, dur: 2.0, owner: g.boss_slot, owner_gen: e.gen, col: cols[1], ox: 0.0, oy: 0.0 });
                }
            }
        }
        3 => {
            // The queen: acid sprays, swarms and eggs.
            if e.timer <= 0.0 {
                e.timer = [1.1, 0.8, 0.6][phase as usize];
                let a = g.aim(x, y);
                g.fan(x, y + 60.0, a, 5 + phase as i32 * 2, 0.9, 165.0 * bs, S::BalleRonde, cols[0]);
            }
            if e.a <= 0.0 {
                e.a = [5.0, 4.0, 3.0][phase as usize];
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
                        m.vx = s * 40.0;
                        m.timer = 2.4;
                        m.spin = 2.0;
                        g.spawn(m);
                    }
                }
            }
        }
        _ => {
            // The heart: spirals, crossing lasers, and a supernova at the end.
            if e.timer <= 0.0 {
                e.timer = [0.1, 0.08, 0.06][phase as usize];
                e.c += [0.23, 0.31, 0.17][phase as usize];
                let arms = [3, 4, 6][phase as usize];
                for k in 0..arms {
                    let a = e.c + TAU * k as f32 / arms as f32;
                    g.bullet(x, y, a, 120.0 * bs, S::BalleEtoile, cols[k % 3]);
                }
            }
            if e.a <= 0.0 {
                e.a = [4.5, 3.5, 2.6][phase as usize];
                if phase >= 1 {
                    for k in 0..4 {
                        let a = e.b + std::f32::consts::FRAC_PI_4 + TAU * k as f32 / 4.0;
                        g.lasers.push(Laser { x, y, angle: a, sweep: -0.35, len: 900.0, width: 12.0, t: 0.0, charge: 1.1, dur: 2.2, owner: g.boss_slot, owner_gen: e.gen, col: cols[2], ox: 0.0, oy: 0.0 });
                    }
                }
                if phase == 2 {
                    // Rings of rings with gaps to slip through.
                    for r in 0..3 {
                        let gap = g.rng.range(0.0, TAU);
                        for j in 0..36 {
                            let a = TAU * j as f32 / 36.0;
                            if angle_diff(a, gap).abs() < 0.35 {
                                continue;
                            }
                            let idx = g.bullet(x, y, a, (90.0 + r as f32 * 25.0) * bs, S::BalleRonde, cols[r % 3]);
                            if idx != usize::MAX {
                                g.eb.life[idx] = -(r as f32) * 0.3;
                            }
                        }
                    }
                }
            }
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
    // Every other part of the boss goes with it.
    for s in 0..g.enemies.len() {
        let o = &g.enemies[s];
        if o.alive && o.kind == k::BOSS {
            let (ox, oy, r) = (o.x, o.y, o.r);
            g.kill_slot(s);
            g.explode(ox, oy, 2, g.pal.accent, r);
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
