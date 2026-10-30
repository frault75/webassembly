// The director: it builds each sector from hand-made formations, picked by
// the sector's taste and spaced by how busy the screen is, then calls the boss.
// The same seed gives the same sector.

use crate::enemies::{f, formation};
use crate::math::*;
use crate::world::{ev, Game, H, W};

pub struct Director {
    pub sector: usize,
    pub wave: u32,
    pub waves: u32,
    pub t: f32,
    pub next_t: f32,
    pub phase: u8, // 0 waves, 1 warning, 2 boss, 3 cleared
    pub warn_t: f32,
    pub last: u8,
}

// How much each sector likes each formation (indexes of enemies::f).
const TASTE: [[f32; f::N]; crate::world::SECTORS] = [
    // V, ligne, kami, inter, tour, porteur, mineur, serpent, fregate, sentin, essaim, asteroides, spirale, lanciers, gardien, fantomes, foudres
    [3.0, 2.0, 2.0, 0.5, 2.0, 0.6, 1.5, 0.3, 0.0, 0.3, 0.0, 4.0, 1.5, 0.0, 0.0, 0.0, 0.0],
    [2.5, 2.0, 1.0, 1.0, 0.5, 0.8, 0.8, 2.5, 0.4, 2.0, 1.0, 0.5, 2.5, 0.0, 0.0, 0.0, 0.0],
    [1.5, 2.0, 1.0, 2.5, 3.0, 1.5, 1.5, 0.8, 1.5, 2.0, 0.3, 0.6, 1.0, 0.0, 0.0, 0.0, 0.0],
    [1.5, 1.0, 2.5, 1.0, 0.5, 1.5, 0.5, 2.0, 0.5, 0.8, 4.0, 0.3, 2.0, 0.0, 0.0, 0.0, 0.0],
    [1.5, 1.5, 1.5, 2.0, 1.5, 1.2, 1.0, 1.8, 2.0, 2.5, 2.0, 0.8, 1.5, 0.0, 0.0, 0.0, 0.0],
    // Les Glaces: lances diving out of the ice fields, rocks, interceptors.
    [1.0, 1.5, 1.0, 2.0, 0.8, 0.8, 1.0, 1.0, 1.0, 1.2, 0.5, 3.0, 1.2, 3.0, 0.8, 0.0, 0.5],
    // La Forge: heavy ships, turrets, shields.
    [0.8, 1.5, 1.5, 1.5, 2.5, 1.5, 2.0, 0.8, 2.0, 1.5, 0.5, 0.8, 0.8, 1.5, 2.5, 0.0, 0.8],
    // Le Cimetière: ghosts, serpents, mines among the wrecks.
    [1.0, 1.0, 1.0, 1.0, 1.5, 1.0, 2.0, 2.0, 1.5, 1.5, 1.0, 1.0, 1.0, 1.0, 1.5, 3.5, 0.8],
    // La Tempête: wires of lightning everywhere, swarms, lances.
    [1.0, 1.0, 1.5, 2.0, 1.0, 1.0, 1.0, 1.5, 1.5, 2.0, 2.0, 0.5, 1.5, 2.0, 1.5, 1.5, 3.5],
    // Le Néant: a little of everything, all of it at its hardest.
    [1.0, 1.5, 1.5, 2.0, 1.5, 1.5, 1.0, 2.0, 2.0, 2.5, 2.0, 0.8, 1.5, 2.0, 2.0, 2.0, 2.0],
];

impl Director {
    pub fn new() -> Director {
        Director { sector: 0, wave: 0, waves: 9, t: 0.0, next_t: 3.0, phase: 0, warn_t: 0.0, last: 255 }
    }

    pub fn start(&mut self, sector: usize, _rng: &mut Rng) {
        self.sector = sector;
        self.wave = 0;
        // Longer sectors, up to a point: past the fifth they get denser rather than longer.
        self.waves = 10 + 2 * sector.min(4) as u32 + sector.saturating_sub(4) as u32;
        self.t = 0.0;
        self.next_t = 3.5;
        self.phase = 0;
        self.warn_t = 0.0;
        self.last = 255;
    }

    pub fn progress(&self) -> f32 {
        match self.phase {
            0 => 0.85 * self.wave as f32 / self.waves as f32,
            1 => 0.88,
            2 => 0.9,
            _ => 1.0,
        }
    }
}

pub fn update(g: &mut Game, dt: f32) {
    let d = &mut g.dir;
    d.t += dt;
    match d.phase {
        0 => {
            let busy = g.count_enemies();
            let d = &mut g.dir;
            if d.wave < d.waves && (d.t >= d.next_t || (busy < 3 && d.t > d.next_t - 4.0)) {
                d.wave += 1;
                let wave = d.wave;
                // Later waves are denser: sometimes two formations at once.
                let count = if wave > 4 && g.rng.chance((0.25 + 0.05 * g.sector as f32).min(0.6)) { 2 } else { 1 };
                for _ in 0..count {
                    let mut w = TASTE[g.sector % crate::world::SECTORS];
                    if g.dir.last < 255 {
                        w[g.dir.last as usize] *= 0.2;
                    }
                    let which = g.rng.weighted(&w) as u8;
                    g.dir.last = which;
                    formation(g, which);
                }
                let interval = 9.0 - 0.25 * wave as f32 - 0.4 * g.sector as f32;
                g.dir.next_t = g.dir.t + interval.max(4.5);
                g.event(ev::VAGUE, 0.0, 0.0, wave as f32, 0.0);
            } else if d.wave >= d.waves && (busy == 0 || d.t > d.next_t + 12.0) {
                d.phase = 1;
                d.warn_t = 3.2;
                let s = g.sector as f32;
                g.event(ev::ALERTE, W / 2.0, H / 3.0, s, 0.0);
            }
        }
        1 => {
            g.dir.warn_t -= dt;
            if g.dir.warn_t <= 0.0 {
                g.dir.phase = 2;
                let s = g.sector;
                crate::bosses::spawn(g, s);
            }
        }
        3 => crate::bosses::death_sequence(g, dt),
        _ => {}
    }
}

// The title screen: a ship flies by itself through endless light formations.
pub fn attract(g: &mut Game, dt: f32) {
    g.dir.t += dt;
    let t = g.dir.t;
    g.player.mode = 0;
    g.player.tx = W / 2.0 + (t * 0.45).sin() * 120.0 + (t * 1.3).sin() * 20.0;
    g.player.ty = H * 0.56 + (t * 0.7).sin() * 30.0;
    g.player.invul = 1.0;
    if g.dir.t >= g.dir.next_t && g.count_enemies() < 25 {
        let which = [f::V_DRONES, f::ASTEROIDES, f::SPIRALE_DRONES, f::LIGNE_CHASSEURS, f::ESSAIM][g.rng.int(0, 4) as usize];
        formation(g, which);
        g.dir.next_t = g.dir.t + 5.0;
    }
    // Calm: no enemy bullets on the title.
    g.eb.clear();
}
