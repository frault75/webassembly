// The enemies: how each kind moves and shoots, the formations they come in,
// and what they leave when they die.

use crate::fluid::Splat;
use crate::math::*;
use crate::world::{pf, Enemy, Game, Laser, S, H, W};

pub mod k {
    pub const DRONE: u8 = 1;
    pub const CHASSEUR: u8 = 2;
    pub const KAMIKAZE: u8 = 3;
    pub const INTERCEPTEUR: u8 = 4;
    pub const TOURELLE: u8 = 5;
    pub const PORTEUR: u8 = 6;
    pub const MINEUR: u8 = 7;
    pub const MINE: u8 = 8;
    pub const SERPENT: u8 = 9;
    pub const SEGMENT: u8 = 10;
    pub const FREGATE: u8 = 11;
    pub const SENTINELLE: u8 = 12;
    pub const ESSAIM: u8 = 13;
    pub const ASTEROIDE: u8 = 14;
    pub const LANCIER: u8 = 15;
    pub const GARDIEN: u8 = 16;
    pub const FANTOME: u8 = 17;
    pub const FOUDRE: u8 = 18;
    pub const BOSS: u8 = 20; // bosses and their parts
}

// Life grows with the sector and each loop.
pub fn hp_scale(g: &Game) -> f32 {
    (1.0 + 0.45 * g.sector as f32) * (1.0 + 0.8 * g.loop_n as f32)
}

fn base(g: &Game, kind: u8, sprite: S, x: f32, y: f32, hp: f32, r: f32, w: f32, h: f32) -> Enemy {
    let mut e = Enemy::new(kind, sprite, x, y, hp * hp_scale(g), r, w, h);
    e.score = hp * 12.0;
    e.xp = (hp / 5.0).max(1.0);
    e
}

// ---------- formations ----------

pub mod f {
    pub const V_DRONES: u8 = 0;
    pub const LIGNE_CHASSEURS: u8 = 1;
    pub const KAMIKAZES: u8 = 2;
    pub const INTERCEPTEURS: u8 = 3;
    pub const TOURELLES: u8 = 4;
    pub const PORTEUR: u8 = 5;
    pub const MINEUR: u8 = 6;
    pub const SERPENT: u8 = 7;
    pub const FREGATE: u8 = 8;
    pub const SENTINELLES: u8 = 9;
    pub const ESSAIM: u8 = 10;
    pub const ASTEROIDES: u8 = 11;
    pub const SPIRALE_DRONES: u8 = 12;
    pub const LANCIERS: u8 = 13;
    pub const GARDIEN: u8 = 14;
    pub const FANTOMES: u8 = 15;
    pub const FOUDRES: u8 = 16;
    pub const N: usize = 17;
}

pub fn formation(g: &mut Game, which: u8) {
    let side = g.rng.sign();
    match which {
        f::V_DRONES => {
            let n = g.rng.int(5, 9);
            let cx = g.rng.range(90.0, W - 90.0);
            for i in 0..n {
                let k = i as f32 - (n - 1) as f32 / 2.0;
                let mut e = base(g, k::DRONE, S::Drone, cx + k * 26.0, -30.0 - k.abs() * 22.0, 6.0, 11.0, 22.0, 22.0);
                e.vy = 120.0;
                e.a = cx + k * 26.0;
                e.b = g.rng.range(0.0, TAU);
                e.timer = g.rng.range(0.8, 2.0);
                e.state = 0;
                e.d = side;
                g.spawn(e);
            }
        }
        f::SPIRALE_DRONES => {
            let n = g.rng.int(8, 12);
            for i in 0..n {
                let mut e = base(g, k::DRONE, S::Drone, if side > 0.0 { -20.0 } else { W + 20.0 }, 90.0, 6.0, 11.0, 22.0, 22.0);
                e.state = 2;
                e.t = -(i as f32) * 0.18;
                e.d = side;
                e.timer = g.rng.range(1.0, 2.5);
                g.spawn(e);
            }
        }
        f::LIGNE_CHASSEURS => {
            let n = g.rng.int(3, 5);
            let y = g.rng.range(90.0, 180.0);
            for i in 0..n {
                let mut e = base(g, k::CHASSEUR, S::Chasseur, W * (i as f32 + 0.5) / n as f32, -40.0 - i as f32 * 30.0, 16.0, 14.0, 30.0, 32.0);
                e.a = y + (i % 2) as f32 * 30.0;
                e.b = g.rng.range(0.0, TAU);
                e.timer = g.rng.range(1.2, 2.2);
                g.spawn(e);
            }
        }
        f::KAMIKAZES => {
            let n = g.rng.int(4, 7);
            for i in 0..n {
                let x = if i % 2 == 0 { g.rng.range(20.0, 120.0) } else { g.rng.range(W - 120.0, W - 20.0) };
                let mut e = base(g, k::KAMIKAZE, S::Kamikaze, x, -30.0 - i as f32 * 40.0, 5.0, 10.0, 20.0, 26.0);
                e.vy = 60.0;
                e.timer = 0.8 + i as f32 * 0.25;
                g.spawn(e);
            }
        }
        f::INTERCEPTEURS => {
            for i in 0..4 {
                let from_left = (i % 2 == 0) == (side > 0.0);
                let mut e = base(g, k::INTERCEPTEUR, S::Intercepteur, if from_left { -30.0 } else { W + 30.0 }, 60.0 + i as f32 * 50.0, 12.0, 12.0, 26.0, 28.0);
                e.vx = if from_left { 260.0 } else { -260.0 };
                e.vy = 120.0;
                e.t = -(i as f32) * 0.4;
                e.timer = 0.5;
                g.spawn(e);
            }
        }
        f::TOURELLES => {
            let n = g.rng.int(2, 3);
            for i in 0..n {
                let x = W * (i as f32 + 0.5) / n as f32 + g.rng.range(-20.0, 20.0);
                let mut e = base(g, k::TOURELLE, S::Tourelle, x, -30.0 - i as f32 * 60.0, 34.0, 15.0, 30.0, 30.0);
                e.vy = g.scroll_speed * 1.6;
                e.timer = g.rng.range(0.8, 1.6);
                e.angle = std::f32::consts::FRAC_PI_2;
                e.size = 1;
                e.credits = 1.0;
                g.spawn(e);
            }
        }
        f::PORTEUR => {
            let x = g.rng.range(110.0, W - 110.0);
            let mut e = base(g, k::PORTEUR, S::Porteur, x, -60.0, 150.0, 36.0, 70.0, 84.0);
            e.a = g.rng.range(110.0, 150.0);
            e.timer = 1.5;
            e.size = 2;
            e.credits = 6.0;
            e.armor = 0.1;
            g.spawn(e);
        }
        f::MINEUR => {
            let y = g.rng.range(70.0, 170.0);
            let mut e = base(g, k::MINEUR, S::Mineur, if side > 0.0 { -30.0 } else { W + 30.0 }, y, 45.0, 18.0, 40.0, 40.0);
            e.vx = 70.0 * side;
            e.timer = 0.8;
            e.size = 1;
            e.credits = 2.0;
            g.spawn(e);
        }
        f::SERPENT => spawn_serpent(g, side),
        f::FREGATE => {
            let x = g.rng.range(100.0, W - 100.0);
            let mut e = base(g, k::FREGATE, S::Fregate, x, -60.0, 300.0, 34.0, 64.0, 80.0);
            e.a = g.rng.range(120.0, 170.0);
            e.timer = 1.5;
            e.size = 2;
            e.armor = 0.3;
            e.credits = 8.0;
            g.spawn(e);
        }
        f::SENTINELLES => {
            let n = g.rng.int(1, 2);
            for i in 0..n {
                let x = if n == 1 { W / 2.0 } else { W * (0.27 + 0.46 * i as f32) };
                let mut e = base(g, k::SENTINELLE, S::Sentinelle, x, -40.0, 70.0, 20.0, 44.0, 44.0);
                e.a = g.rng.range(90.0, 150.0);
                e.timer = 1.4 + i as f32 * 0.9;
                e.size = 1;
                e.credits = 3.0;
                g.spawn(e);
            }
        }
        f::ESSAIM => {
            let n = g.rng.int(60, 110) + 30 * g.loop_n as i32;
            let cx = g.rng.range(80.0, W - 80.0);
            for _ in 0..n {
                let a = g.rng.range(0.0, TAU);
                let d = g.rng.range(0.0, 60.0);
                let mut e = base(g, k::ESSAIM, S::Essaim, cx + a.cos() * d, -60.0 + a.sin() * d * 0.6, 2.0, 5.0, 10.0, 10.0);
                e.vx = g.rng.range(-30.0, 30.0);
                e.vy = g.rng.range(60.0, 120.0);
                e.score = 15.0;
                e.xp = 0.4;
                g.spawn(e);
            }
        }
        f::ASTEROIDES => {
            let n = g.rng.int(5, 9);
            for i in 0..n {
                let big = g.rng.chance(0.3);
                let (sprite, r, hp, size) = if big { (S::AsteroideD, 34.0, 90.0, 80.0) } else { [(S::AsteroideA, 26.0, 50.0, 60.0), (S::AsteroideB, 20.0, 30.0, 44.0), (S::AsteroideC, 13.0, 14.0, 30.0)][g.rng.int(0, 2) as usize] };
                let x = g.rng.range(20.0, W - 20.0);
                let y = -40.0 - i as f32 * g.rng.range(40.0, 90.0);
                let mut e = base(g, k::ASTEROIDE, sprite, x, y, hp, r, size, size * 0.94);
                e.vx = g.rng.range(-25.0, 25.0);
                e.vy = g.rng.range(50.0, 110.0);
                e.spin = g.rng.range(-1.2, 1.2);
                e.angle = g.rng.range(0.0, TAU);
                e.size = if big { 2 } else { 1 };
                e.credits = if big { 4.0 } else { 1.0 };
                e.score = hp * 6.0;
                g.spawn(e);
            }
        }
        f::LANCIERS => {
            // Lances: they line up with you, then dive, leaving a curtain behind.
            let n = g.rng.int(3, 5) + (g.sector as i32 - 5).max(0) / 2;
            for i in 0..n {
                let x = g.rng.range(30.0, W - 30.0);
                let mut e = base(g, k::LANCIER, S::Lancier, x, -40.0 - i as f32 * 50.0, 14.0, 11.0, 40.0, 48.0);
                e.a = g.rng.range(60.0, 150.0);
                e.timer = 0.6 + i as f32 * 0.55;
                g.spawn(e);
            }
        }
        f::GARDIEN => {
            // A shield frigate: hard to hurt until it lowers its shield to fire.
            let n = if g.sector >= 8 && g.rng.chance(0.5) { 2 } else { 1 };
            for i in 0..n {
                let x = if n == 1 { g.rng.range(100.0, W - 100.0) } else { W * (0.28 + 0.44 * i as f32) };
                let mut e = base(g, k::GARDIEN, S::Gardien, x, -50.0, 220.0, 30.0, 70.0, 64.0);
                e.a = g.rng.range(110.0, 170.0);
                e.timer = 2.4;
                e.size = 2;
                e.credits = 6.0;
                e.armor = 0.85;
                g.spawn(e);
            }
        }
        f::FANTOMES => {
            // Ghosts: they appear, fire, fade and come back somewhere else.
            let n = g.rng.int(4, 6);
            for i in 0..n {
                let fx = g.rng.range(40.0, W - 40.0);
                let fy = g.rng.range(60.0, H * 0.5);
                let mut e = base(g, k::FANTOME, S::Fantome, fx, fy, 18.0, 12.0, 44.0, 44.0);
                e.alpha = 0.0;
                e.t = -(i as f32) * 0.5;
                e.timer = 0.6;
                e.hits_bullets = false;
                e.contact = false;
                g.spawn(e);
            }
        }
        f::FOUDRES => {
            // Pairs of orbs with a live wire between them: break one to cut it.
            let pairs = if g.sector >= 8 { 2 } else { 1 + g.rng.int(0, 1) };
            for p in 0..pairs {
                let gap = g.rng.range(110.0, 190.0);
                let cx = g.rng.range(gap / 2.0 + 20.0, W - gap / 2.0 - 20.0);
                let y = -30.0 - p as f32 * 140.0;
                let mut a = base(g, k::FOUDRE, S::Foudre, cx - gap / 2.0, y, 26.0, 10.0, 32.0, 32.0);
                a.state = 1; // the one that carries the wire
                a.b = g.rng.range(0.0, TAU);
                a.timer = g.rng.range(1.0, 2.0);
                let sa = g.spawn(a);
                if sa < 0 {
                    continue;
                }
                let mut b = base(g, k::FOUDRE, S::Foudre, cx + gap / 2.0, y, 26.0, 10.0, 32.0, 32.0);
                b.parent = sa;
                b.parent_gen = g.enemies[sa as usize].gen;
                b.b = g.enemies[sa as usize].b;
                b.timer = g.rng.range(1.0, 2.0);
                let sb = g.spawn(b);
                if sb >= 0 {
                    let gen = g.enemies[sb as usize].gen;
                    let a = &mut g.enemies[sa as usize];
                    a.parent = sb;
                    a.parent_gen = gen;
                }
            }
        }
        _ => {}
    }
}

fn spawn_serpent(g: &mut Game, side: f32) {
    let segs = g.rng.int(9, 14);
    let x = if side > 0.0 { 60.0 } else { W - 60.0 };
    let mut head = base(g, k::SERPENT, S::SerpentTete, x, -40.0, 40.0, 13.0, 26.0, 30.0);
    head.d = side;
    head.timer = 1.5;
    head.size = 1;
    head.credits = 3.0;
    let hs = g.spawn(head);
    if hs < 0 {
        return;
    }
    let mut prev = hs;
    for i in 0..segs {
        let last = i == segs - 1;
        let mut s = base(g, k::SEGMENT, if last { S::SerpentQueue } else { S::SerpentCorps }, x, -40.0 - 16.0 * (i + 1) as f32, 12.0, 10.0, if last { 18.0 } else { 22.0 }, 22.0);
        s.parent = prev;
        s.parent_gen = g.enemies[prev as usize].gen;
        s.timer = g.rng.range(1.0, 4.0);
        s.xp = 1.0;
        s.score = 120.0;
        let slot = g.spawn(s);
        if slot < 0 {
            break;
        }
        prev = slot;
    }
}

// ---------- behaviours ----------

pub fn update(g: &mut Game, dt: f32) {
    let n = g.enemies.len();
    let (px, py) = (g.player.x, g.player.y);
    let bs = g.bullet_speed();
    for i in 0..n {
        if !g.enemies[i].alive {
            continue;
        }
        let mut e = g.enemies[i].clone();
        e.t += dt;
        e.flash = (e.flash - dt).max(-1.0); // below zero: the cooldown between two flashes on a big hull
        e.invul = (e.invul - dt).max(0.0);
        let col = g.pal.bullets[(i % 3) as usize];
        let mut leave = false;
        match e.kind {
            k::DRONE => {
                if e.state == 2 {
                    // Spiral entry: a curve from the side.
                    if e.t > 0.0 {
                        let a = e.t * 1.6;
                        e.x = if e.d > 0.0 { -20.0 + 60.0 * a + 110.0 * a.sin() } else { W + 20.0 - 60.0 * a - 110.0 * a.sin() };
                        e.y = 90.0 + 90.0 * (1.0 - a.cos()) + 30.0 * a;
                    }
                } else {
                    e.y += e.vy * dt;
                    e.x = e.a + (e.t * 2.0 + e.b).sin() * 28.0;
                    if e.y > 140.0 && e.state == 0 {
                        e.state = 1;
                    }
                    if e.state == 1 {
                        e.vy = (e.vy - 40.0 * dt).max(70.0);
                    }
                }
                e.timer -= dt;
                if e.timer <= 0.0 && e.y > 0.0 && e.y < H * 0.7 {
                    e.timer = 2.2;
                    let a = g.aim(e.x, e.y);
                    g.bullet(e.x, e.y + 8.0, a, 150.0 * bs, S::BalleRonde, col);
                }
                leave = e.y > H + 40.0 || e.x < -60.0 || e.x > W + 60.0;
                e.angle = std::f32::consts::FRAC_PI_2;
            }
            k::CHASSEUR => {
                // Dives to its line, strafes, fires fans.
                if e.state == 0 {
                    e.y += (e.a - e.y) * 2.5 * dt + 40.0 * dt;
                    if (e.y - e.a).abs() < 6.0 {
                        e.state = 1;
                    }
                } else {
                    e.x += (e.t * 1.3 + e.b).cos() * 80.0 * dt;
                    e.y += 8.0 * dt;
                }
                e.x = clamp(e.x, 16.0, W - 16.0);
                e.timer -= dt;
                if e.timer <= 0.0 && e.state == 1 {
                    e.timer = 1.6;
                    let a = g.aim(e.x, e.y);
                    g.fan(e.x, e.y + 12.0, a, 3 + g.sector.min(2) as i32, 0.5, 165.0 * bs, S::BalleLosange, col);
                }
                leave = e.t > 14.0 && {
                    e.y += 120.0 * dt;
                    e.y > H + 40.0
                };
            }
            k::KAMIKAZE => {
                e.timer -= dt;
                if e.timer > 0.0 {
                    e.y += e.vy * dt;
                    e.angle = std::f32::consts::FRAC_PI_2;
                } else {
                    if e.state == 0 {
                        e.state = 1;
                        let a = g.aim(e.x, e.y);
                        e.vx = a.cos() * 60.0;
                        e.vy = a.sin() * 60.0;
                    }
                    let a = e.vy.atan2(e.vx);
                    let want = (py - e.y).atan2(px - e.x);
                    let na = a + clamp(angle_diff(a, want), -1.2 * dt, 1.2 * dt);
                    let sp = (len(e.vx, e.vy) + 420.0 * dt).min(340.0);
                    e.vx = na.cos() * sp;
                    e.vy = na.sin() * sp;
                    e.x += e.vx * dt;
                    e.y += e.vy * dt;
                    e.angle = na;
                    if g.fx_rng.chance(0.5) {
                        g.parts.push(e.x - na.cos() * 10.0, e.y - na.sin() * 10.0, 0.0, 0.0, 0.25, 6.0, 1.0, hex(0xff8a3d), 0.8, 0.0, S::Lueur, pf::ADD, 0.0, 0.0);
                    }
                }
                leave = e.y > H + 40.0 || e.x < -60.0 || e.x > W + 60.0;
            }
            k::INTERCEPTEUR => {
                if e.t > 0.0 {
                    e.x += e.vx * dt;
                    e.y += e.vy * dt;
                    e.vy -= 60.0 * dt;
                    e.angle = e.vy.atan2(e.vx);
                    e.timer -= dt;
                    if e.timer <= 0.0 {
                        e.timer = 0.45;
                        let a = g.aim(e.x, e.y);
                        g.bullet(e.x, e.y, a, 230.0 * bs, S::BalleAiguille, col);
                    }
                }
                leave = e.t > 0.5 && (e.x < -60.0 || e.x > W + 60.0 || e.y < -80.0 || e.y > H + 40.0);
            }
            k::TOURELLE => {
                e.y += e.vy * dt;
                // The barrel turns toward the player.
                let want = g.aim(e.x, e.y);
                e.angle += clamp(angle_diff(e.angle, want), -2.0 * dt, 2.0 * dt);
                e.timer -= dt;
                if e.timer <= 0.0 && e.y > 10.0 && e.y < H * 0.75 {
                    if e.state < 3 {
                        e.state += 1;
                        e.timer = 0.12;
                        g.bullet(e.x + e.angle.cos() * 16.0, e.y + e.angle.sin() * 16.0, e.angle, 220.0 * bs, S::BalleRonde, col);
                    } else {
                        e.state = 0;
                        e.timer = 1.6;
                    }
                }
                leave = e.y > H + 40.0;
            }
            k::PORTEUR => {
                if e.t < 14.0 {
                    e.y += (e.a - e.y) * 1.2 * dt;
                    e.x += (e.t * 0.5).sin() * 20.0 * dt;
                } else {
                    e.y += 70.0 * dt;
                }
                e.timer -= dt;
                if e.timer <= 0.0 && e.t < 14.0 {
                    e.timer = 1.3;
                    // Launches drones from its bay.
                    for s in [-1.0, 1.0] {
                        let mut d = base(g, k::DRONE, S::Drone, e.x + s * 18.0, e.y + 30.0, 6.0, 11.0, 22.0, 22.0);
                        d.vy = 110.0;
                        d.a = e.x + s * 60.0;
                        d.b = g.rng.range(0.0, TAU);
                        d.timer = 1.0;
                        d.state = 1;
                        g.spawn(d);
                    }
                    if g.sector >= 1 {
                        g.ring(e.x, e.y, 12, e.t, 120.0 * bs, S::BalleRonde, col);
                    }
                }
                leave = e.y > H + 60.0;
            }
            k::MINEUR => {
                e.x += e.vx * dt;
                e.timer -= dt;
                if e.timer <= 0.0 {
                    e.timer = 0.9;
                    let mut m = base(g, k::MINE, S::Mine, e.x, e.y + 16.0, 4.0, 7.0, 14.0, 14.0);
                    m.vy = 40.0;
                    m.timer = 2.6;
                    m.spin = 2.0;
                    m.score = 40.0;
                    g.spawn(m);
                }
                leave = e.x < -60.0 || e.x > W + 60.0;
            }
            k::MINE => {
                e.y += e.vy * dt;
                e.angle += e.spin * dt;
                e.timer -= dt;
                let near = (e.x - px).powi(2) + (e.y - py).powi(2) < 60.0 * 60.0;
                e.glow = 1.0 + (e.t * if e.timer < 1.0 { 20.0 } else { 6.0 }).sin().max(0.0) * 2.0;
                if e.timer <= 0.0 || near {
                    let off = g.rng.range(0.0, 1.0);
                    g.ring(e.x, e.y, 8 + 2 * g.sector.min(3) as i32, off, 130.0 * bs, S::BalleEtoile, col);
                    g.explode(e.x, e.y, 0, col, 6.0);
                    e.alive = false;
                    g.free.push(i);
                    g.enemies[i] = e;
                    continue;
                }
                leave = e.y > H + 20.0;
            }
            k::SERPENT => {
                // The head weaves down; segments follow its trail.
                e.y += 70.0 * dt;
                e.x = W / 2.0 + e.d * (W * 0.35) * (e.t * 0.9).sin();
                let vx = e.d * (W * 0.35) * 0.9 * (e.t * 0.9).cos();
                e.angle = 70.0f32.atan2(vx);
                e.timer -= dt;
                if e.timer <= 0.0 && e.y > 0.0 {
                    e.timer = 1.8;
                    let a = g.aim(e.x, e.y);
                    g.fan(e.x, e.y, a, 5, 0.8, 150.0 * bs, S::BalleAiguille, col);
                }
                leave = e.y > H + 60.0;
            }
            k::SEGMENT => {
                if let Some(p) = g.get(e.parent, e.parent_gen) {
                    let (tx, ty) = (p.x, p.y);
                    let dx = tx - e.x;
                    let dy = ty - e.y;
                    let d = len(dx, dy).max(0.01);
                    let gap = 15.0;
                    if d > gap {
                        e.x = tx - dx / d * gap;
                        e.y = ty - dy / d * gap;
                    }
                    e.angle = dy.atan2(dx);
                } else {
                    // Head gone: the body drifts and falls.
                    e.y += 60.0 * dt;
                    e.parent = -1;
                }
                e.timer -= dt;
                if e.timer <= 0.0 && e.y > 20.0 && e.y < H * 0.7 {
                    e.timer = g.rng.range(2.5, 4.5);
                    let a = g.aim(e.x, e.y);
                    g.bullet(e.x, e.y, a, 140.0 * bs, S::BalleRonde, col);
                }
                leave = e.y > H + 60.0;
            }
            k::FREGATE => {
                if e.t < 16.0 {
                    e.y += (e.a - e.y) * 0.8 * dt;
                } else {
                    e.y += 50.0 * dt;
                }
                e.timer -= dt;
                if e.timer <= 0.0 && e.t < 16.0 {
                    e.state = (e.state + 1) % 3;
                    match e.state {
                        0 => {
                            e.timer = 0.08;
                            e.c += 1.0;
                            let a = e.t * 2.2;
                            for s in [-1.0, 1.0] {
                                g.bullet(e.x + s * 26.0, e.y + 10.0, a * s + std::f32::consts::FRAC_PI_2, 150.0 * bs, S::BalleRonde, col);
                            }
                            if e.c < 24.0 {
                                e.state = 2;
                            } else {
                                e.c = 0.0;
                                e.timer = 1.4;
                            }
                        }
                        1 => {
                            e.timer = 1.4;
                            let a = g.aim(e.x, e.y);
                            g.fan(e.x, e.y + 30.0, a, 9, 1.2, 170.0 * bs, S::BalleLosange, col);
                        }
                        _ => {
                            e.timer = 0.08;
                            e.state = 2;
                            e.c += 1.0;
                            let a = e.t * 2.2;
                            for s in [-1.0, 1.0] {
                                g.bullet(e.x + s * 26.0, e.y + 10.0, a * s + std::f32::consts::FRAC_PI_2, 150.0 * bs, S::BalleRonde, col);
                            }
                            if e.c >= 24.0 {
                                e.c = 0.0;
                                e.state = 0;
                                e.timer = 1.6;
                            }
                        }
                    }
                }
                leave = e.y > H + 60.0;
            }
            k::SENTINELLE => {
                if e.t < 15.0 {
                    e.y += (e.a - e.y) * 1.5 * dt;
                } else {
                    e.y += 60.0 * dt;
                }
                e.timer -= dt;
                if e.timer <= 0.0 && e.t < 15.0 {
                    e.timer = 4.0;
                    // A laser that sweeps after a visible charge.
                    let a = g.aim(e.x, e.y);
                    let sweep = if px > e.x { -0.25 } else { 0.25 };
                    g.lasers.push(Laser { x: e.x, y: e.y, angle: a - sweep * 1.2, sweep, len: 900.0, width: 12.0, t: 0.0, charge: 1.1, dur: 1.6, owner: i as i32, owner_gen: e.gen, col, ox: 0.0, oy: 14.0 });
                }
                leave = e.y > H + 60.0;
            }
            k::ESSAIM => {
                // Boids: neighbours steer it, the player draws it.
                boid(g, i, &mut e, dt);
                leave = e.y > H + 40.0 || e.t > 25.0;
            }
            k::ASTEROIDE => {
                e.x += e.vx * dt;
                e.y += e.vy * dt;
                e.angle += e.spin * dt;
                leave = e.y > H + 60.0;
            }
            k::LANCIER => {
                match e.state {
                    0 => {
                        // Comes down to its height.
                        e.y += (e.a - e.y) * 3.0 * dt + 30.0 * dt;
                        e.timer -= dt;
                        if e.timer <= 0.0 && e.y > 30.0 {
                            e.state = 1;
                            e.timer = 0.75;
                        }
                    }
                    1 => {
                        // Lines up with you while its tip charges: then it goes.
                        e.x += clamp(px - e.x, -260.0 * dt, 260.0 * dt);
                        e.timer -= dt;
                        e.glow = 1.0 + 2.5 * (1.0 - e.timer / 0.75).max(0.0);
                        if e.timer <= 0.0 {
                            e.state = 2;
                            e.vy = 140.0;
                            e.c = 0.0;
                        }
                    }
                    _ => {
                        e.vy = (e.vy + 1400.0 * dt).min(600.0);
                        e.y += e.vy * dt;
                        e.c -= dt;
                        if e.c <= 0.0 && e.y > 20.0 && e.y < H - 60.0 {
                            e.c = 0.085;
                            for s in [-1.0, 1.0] {
                                let idx = g.bullet(e.x + s * 8.0, e.y - 10.0, if s > 0.0 { 0.0 } else { PI }, 55.0 * bs, S::BalleAiguille, col);
                                if idx != usize::MAX {
                                    g.eb.ay[idx] = 55.0;
                                }
                            }
                        }
                        if g.fx_rng.chance(0.6) {
                            g.parts.push(e.x, e.y - 22.0, 0.0, -40.0, 0.2, 6.0, 1.0, col, 0.8, 0.0, S::Lueur, pf::ADD, 0.0, 0.0);
                        }
                    }
                }
                e.angle = std::f32::consts::FRAC_PI_2;
                leave = e.y > H + 50.0;
            }
            k::GARDIEN => {
                if e.t < 18.0 {
                    e.y += (e.a - e.y) * 1.0 * dt;
                    e.x += (e.t * 0.6).sin() * 18.0 * dt;
                } else {
                    e.y += 55.0 * dt;
                }
                e.timer -= dt;
                if e.state == 0 {
                    // Shield up: slow aimed shots.
                    e.armor = 0.85;
                    e.d -= dt;
                    if e.d <= 0.0 && e.y > 20.0 {
                        e.d = 0.9;
                        let a = g.aim(e.x, e.y);
                        g.bullet(e.x, e.y + 24.0, a, 150.0 * bs, S::BalleRonde, col);
                    }
                    if e.timer <= 0.0 && e.t < 18.0 {
                        e.state = 1;
                        e.timer = 1.6;
                        e.armor = 0.0;
                        let a = g.aim(e.x, e.y);
                        g.fan(e.x, e.y + 26.0, a, 11, 1.5, 165.0 * bs, S::BalleLosange, col);
                        let off = g.rng.range(0.0, TAU);
                        g.ring(e.x, e.y, 14, off, 110.0 * bs, S::BalleRonde, g.pal.bullets[(i + 1) % 3]);
                    }
                } else if e.timer <= 0.0 {
                    e.state = 0;
                    e.timer = 2.8;
                }
                leave = e.y > H + 60.0;
            }
            k::FANTOME => {
                if e.t >= 0.0 {
                    e.timer -= dt;
                    match e.state {
                        0 => {
                            // Fading in where it chose.
                            e.alpha = (e.alpha + dt / 0.6).min(1.0);
                            if e.timer <= 0.0 {
                                e.state = 1;
                                e.timer = 1.9;
                                e.hits_bullets = true;
                                e.contact = true;
                                let off = g.rng.range(0.0, TAU);
                                g.ring(e.x, e.y, 9, off, 95.0 * bs, S::BalleAnneau, col);
                            }
                        }
                        1 => {
                            e.alpha = 0.85 + 0.15 * (e.t * 9.0).sin();
                            if e.timer < 1.0 && e.c == 0.0 {
                                e.c = 1.0;
                                let a = g.aim(e.x, e.y);
                                g.fan(e.x, e.y, a, 3, 0.25, 175.0 * bs, S::BalleAiguille, col);
                            }
                            if e.timer <= 0.0 {
                                e.state = 2;
                                e.timer = 0.6;
                                e.hits_bullets = false;
                                e.contact = false;
                            }
                        }
                        _ => {
                            e.alpha = (e.alpha - dt / 0.6).max(0.0);
                            if e.timer <= 0.0 {
                                e.d += 1.0;
                                if e.d >= 3.0 {
                                    leave = true;
                                } else {
                                    // Somewhere else, not right on top of you.
                                    for _ in 0..6 {
                                        e.x = g.rng.range(40.0, W - 40.0);
                                        e.y = g.rng.range(60.0, H * 0.55);
                                        if (e.x - px).powi(2) + (e.y - py).powi(2) > 140.0 * 140.0 {
                                            break;
                                        }
                                    }
                                    e.state = 0;
                                    e.timer = 0.6;
                                    e.c = 0.0;
                                }
                            }
                        }
                    }
                }
                e.angle = std::f32::consts::FRAC_PI_2;
            }
            k::FOUDRE => {
                e.y += 42.0 * dt;
                e.x += (e.t * 1.3 + e.b).sin() * 26.0 * dt;
                e.angle += 3.0 * dt;
                e.glow = 1.3 + 0.7 * (e.t * 12.0).sin().abs();
                if e.state == 1 {
                    if let Some(o) = g.get(e.parent, e.parent_gen) {
                        let (ox, oy) = (o.x, o.y);
                        if e.y > -10.0 || oy > -10.0 {
                            g.links.push(crate::world::Link { x0: e.x, y0: e.y, x1: ox, y1: oy, width: 7.0, col });
                        }
                    }
                }
                e.timer -= dt;
                if e.timer <= 0.0 && e.y > 10.0 && e.y < H * 0.7 {
                    e.timer = g.rng.range(1.8, 2.8);
                    let off = g.rng.range(0.0, TAU);
                    g.ring(e.x, e.y, 6, off, 120.0 * bs, S::BalleRonde, col);
                }
                leave = e.y > H + 40.0;
            }
            k::BOSS => crate::bosses::update_part(g, i, &mut e, dt),
            _ => {}
        }
        if leave {
            e.alive = false;
            g.free.push(i);
        }
        if g.enemies[i].alive || leave {
            // A damage call during this update may have killed it: keep that.
            if !g.enemies[i].alive && !leave {
                continue;
            }
            g.enemies[i] = e;
        }
    }
}

fn boid(g: &mut Game, i: usize, e: &mut Enemy, dt: f32) {
    let (mut sx, mut sy, mut ax, mut ay, mut cx, mut cy, mut n) = (0.0f32, 0.0f32, 0.0f32, 0.0f32, 0.0f32, 0.0f32, 0.0f32);
    let gx = ((e.x + 40.0) / crate::world::GRID_CELL).floor() as i32;
    let gy = ((e.y + 60.0) / crate::world::GRID_CELL).floor() as i32;
    for oy in -1..=1 {
        for ox in -1..=1 {
            let x = gx + ox;
            let y = gy + oy;
            if x < 0 || y < 0 || x >= crate::world::GX as i32 || y >= crate::world::GY as i32 {
                continue;
            }
            for &s in &g.grid[y as usize * crate::world::GX + x as usize] {
                if s as usize == i {
                    continue;
                }
                let o = &g.enemies[s as usize];
                if !o.alive || o.kind != k::ESSAIM {
                    continue;
                }
                let dx = e.x - o.x;
                let dy = e.y - o.y;
                let d2 = dx * dx + dy * dy;
                if d2 > 45.0 * 45.0 {
                    continue;
                }
                if d2 < 12.0 * 12.0 {
                    sx += dx / d2.max(1.0) * 12.0;
                    sy += dy / d2.max(1.0) * 12.0;
                }
                ax += o.vx;
                ay += o.vy;
                cx += o.x;
                cy += o.y;
                n += 1.0;
            }
        }
    }
    let mut fx = sx * 260.0;
    let mut fy = sy * 260.0;
    if n > 0.0 {
        fx += (ax / n - e.vx) * 1.4 + (cx / n - e.x) * 0.9;
        fy += (ay / n - e.vy) * 1.4 + (cy / n - e.y) * 0.9;
    }
    // Hunt the player, but keep coming down.
    let dx = g.player.x - e.x;
    let dy = g.player.y - e.y;
    let d = len(dx, dy).max(1.0);
    fx += dx / d * 140.0;
    fy += dy / d * 110.0 + 30.0;
    e.vx += fx * dt;
    e.vy += fy * dt;
    let sp = len(e.vx, e.vy);
    let max = 150.0 + 30.0 * g.sector as f32;
    if sp > max {
        e.vx *= max / sp;
        e.vy *= max / sp;
    }
    e.x += e.vx * dt;
    e.y += e.vy * dt;
    e.angle = e.vy.atan2(e.vx);
    e.x = clamp(e.x, -20.0, W + 20.0);
}

// After a death: asteroids break, mines and kamikazes burst.
pub fn on_death(g: &mut Game, e: &Enemy) {
    let col = g.pal.bullets[1];
    match e.kind {
        k::ASTEROIDE => {
            let next = match e.sprite {
                S::AsteroideD => Some((S::AsteroideA, 26.0, 40.0, 60.0, 2)),
                S::AsteroideA => Some((S::AsteroideB, 20.0, 22.0, 44.0, 2)),
                S::AsteroideB => Some((S::AsteroideC, 13.0, 10.0, 30.0, 2)),
                _ => None,
            };
            if let Some((sprite, r, hp, size, n)) = next {
                for _ in 0..n {
                    let a = g.rng.range(0.0, TAU);
                    let mut c = base(g, k::ASTEROIDE, sprite, e.x + a.cos() * r * 0.5, e.y + a.sin() * r * 0.5, hp, r, size, size * 0.94);
                    c.vx = e.vx + a.cos() * 70.0;
                    c.vy = e.vy.max(40.0) + a.sin() * 50.0;
                    c.spin = g.rng.range(-2.0, 2.0);
                    c.angle = g.rng.range(0.0, TAU);
                    c.size = 1;
                    c.credits = 0.5;
                    c.score = hp * 6.0;
                    g.spawn(c);
                }
            }
            // Rock shards, lit like the ships.
            for _ in 0..6 {
                let a = g.fx_rng.range(0.0, TAU);
                let sp = g.fx_rng.range(40.0, 160.0);
                let spr = [S::Fragment1, S::Fragment2, S::Fragment3, S::Fragment4, S::Fragment5, S::Fragment6][g.fx_rng.int(0, 5) as usize];
                let sz = g.fx_rng.range(6.0, 12.0) * (e.r / 20.0).max(0.6);
                g.parts.push(e.x, e.y, a.cos() * sp, a.sin() * sp, g.fx_rng.range(0.8, 1.6), sz, sz * 0.7, Rgb(1.0, 1.0, 1.0), 1.0, 0.8, spr, 0, g.fx_rng.range(0.0, TAU), g.fx_rng.range(-6.0, 6.0));
            }
        }
        k::KAMIKAZE if g.sector >= 2 => g.ring(e.x, e.y, 8, 0.0, 120.0 * g.bullet_speed(), S::BalleRonde, col),
        k::SERPENT => {
            // Without its head, the body breaks up.
            for s in 0..g.enemies.len() {
                if g.enemies[s].alive && g.enemies[s].kind == k::SEGMENT {
                    g.enemies[s].timer = g.enemies[s].timer.min(0.3);
                }
            }
        }
        k::BOSS => crate::bosses::on_part_death(g, e),
        _ => {}
    }
    if e.size >= 2 {
        let c = g.pal.gas[0];
        g.fluid.splat(Splat { x: e.x, y: e.y, r: 30.0, fx: 0.0, fy: 0.0, rgb: [c.0 * 0.5, c.1 * 0.5, c.2 * 0.5], swirl: 120.0, inward: -200.0 });
    }
}
