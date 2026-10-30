// The world of a run: pools of enemies, bullets, particles and pickups, the
// fixed-step update, collisions, explosions, and what the renderer reads.
// Everything lives in flat arrays so thousands of objects stay cheap.

use crate::fluid::{Fluid, Splat};
use crate::math::*;
use crate::player::Player;

pub const W: f32 = 360.0;
pub const H: f32 = 640.0;
pub const FIXED: f32 = 1.0 / 120.0;

macro_rules! sprites {
    ($($id:ident = $name:literal),* $(,)?) => {
        #[allow(non_camel_case_types, dead_code)]
        #[derive(Clone, Copy, PartialEq, Debug)]
        #[repr(u16)]
        pub enum S { $($id),* }
        pub const SPRITE_NAMES: &str = concat!($($name, "\n"),*);
    };
}

sprites! {
    JoueurEclair = "joueur_eclair", JoueurRempart = "joueur_rempart", JoueurSpectre = "joueur_spectre", JoueurNova = "joueur_nova", DroneAllie = "drone_allie",
    Drone = "drone", Chasseur = "chasseur", Kamikaze = "kamikaze", Intercepteur = "intercepteur", Tourelle = "tourelle", TourelleCanon = "tourelle_canon",
    Porteur = "porteur", Mineur = "mineur", Mine = "mine", SerpentTete = "serpent_tete", SerpentCorps = "serpent_corps", SerpentQueue = "serpent_queue",
    Fregate = "fregate", Sentinelle = "sentinelle", Essaim = "essaim",
    AsteroideA = "asteroide_a", AsteroideB = "asteroide_b", AsteroideC = "asteroide_c", AsteroideD = "asteroide_d",
    Fragment1 = "fragment_1", Fragment2 = "fragment_2", Fragment3 = "fragment_3", Fragment4 = "fragment_4", Fragment5 = "fragment_5", Fragment6 = "fragment_6",
    Boss1Corps = "boss1_corps", Boss1Bras = "boss1_bras", Boss2Cloche = "boss2_cloche", Boss2Tentacule = "boss2_tentacule", Boss2Noyau = "boss2_noyau",
    Boss3Noyau = "boss3_noyau", Boss3Anneau = "boss3_anneau", Boss3Tourelle = "boss3_tourelle", Boss4Corps = "boss4_corps", Boss4Aile = "boss4_aile",
    Boss5Oeil = "boss5_oeil", Boss5Petale = "boss5_petale",
    Boss6Noyau = "boss6_noyau", Boss6Eclat = "boss6_eclat", Boss7Corps = "boss7_corps", Boss7Marteau = "boss7_marteau",
    Boss8Coque = "boss8_coque", Boss8Tourelle = "boss8_tourelle", Boss9Noyau = "boss9_noyau", Boss9Anneau = "boss9_anneau", Boss9Pylone = "boss9_pylone",
    Boss10Masque = "boss10_masque", Boss10Main = "boss10_main",
    Lancier = "lancier", Gardien = "gardien", Fantome = "fantome", Foudre = "foudre",
    Cristal = "cristal", Reparation = "reparation", BombeBonus = "bombe_bonus", OrbeXp = "orbe_xp",
    TirBlaster = "tir_blaster", TirLourd = "tir_lourd", TirRail = "tir_rail", Missile = "missile", Plasma = "plasma", Eclat = "eclat",
    BalleRonde = "balle_ronde", BalleAiguille = "balle_aiguille", BalleEtoile = "balle_etoile", BalleAnneau = "balle_anneau", BalleLosange = "balle_losange",
    Lueur = "lueur", Etincelle = "etincelle", Fumee = "fumee", Onde = "onde", EclatLumiere = "eclat_lumiere",
    Debris1 = "debris_1", Debris2 = "debris_2", Debris3 = "debris_3", Debris4 = "debris_4", Bouclier = "bouclier",
}

// Events for the page (sounds, HUD, menus): [kind, x, y, a, b].
pub mod ev {
    pub const TIR: f32 = 1.0;
    pub const IMPACT: f32 = 2.0;
    pub const EXPLOSION: f32 = 3.0;
    pub const TOUCHE: f32 = 4.0;
    pub const BOUCLIER: f32 = 5.0;
    pub const RAMASSE: f32 = 6.0;
    pub const NIVEAU: f32 = 7.0;
    pub const ALERTE: f32 = 8.0;
    pub const BOSS: f32 = 9.0;
    pub const PHASE: f32 = 10.0;
    pub const BOSS_MORT: f32 = 11.0;
    pub const VAGUE: f32 = 12.0;
    pub const SECTEUR_FINI: f32 = 13.0;
    pub const FIN: f32 = 14.0;
    pub const BOMBE: f32 = 15.0;
    pub const TROU_NOIR: f32 = 16.0;
    pub const GRAZE: f32 = 17.0;
    pub const COMBO: f32 = 18.0;
    pub const OVERDRIVE: f32 = 19.0;
    pub const OVERDRIVE_PRET: f32 = 20.0;
    pub const MISSILE: f32 = 21.0;
    pub const RAIL: f32 = 22.0;
    pub const SECTEUR: f32 = 23.0;
    pub const LASER: f32 = 24.0;
}

// ---------- enemies ----------

#[derive(Clone)]
pub struct Enemy {
    pub alive: bool,
    pub gen: u16,
    pub kind: u8,
    pub x: f32,
    pub y: f32,
    pub vx: f32,
    pub vy: f32,
    pub angle: f32,
    pub spin: f32,
    pub hp: f32,
    pub max_hp: f32,
    pub r: f32,
    pub t: f32,
    pub timer: f32,
    pub a: f32,
    pub b: f32,
    pub c: f32,
    pub d: f32,
    pub state: u8,
    pub flash: f32,
    pub sprite: S,
    pub w: f32,
    pub h: f32,
    pub parent: i32,
    pub parent_gen: u16,
    pub score: f32,
    pub xp: f32,
    pub credits: f32,
    pub tint: Rgb,
    pub glow: f32,
    pub armor: f32,
    pub boss: bool,
    pub part: u8,
    pub invul: f32,
    pub contact: bool,
    pub size: u8,
    pub mirror: bool,
    pub z: f32,
    pub hits_bullets: bool,
    pub alpha: f32, // see-through when it fades (ghosts): it cannot be hit or touched then
}

impl Enemy {
    pub fn new(kind: u8, sprite: S, x: f32, y: f32, hp: f32, r: f32, w: f32, h: f32) -> Enemy {
        Enemy {
            alive: true,
            gen: 0,
            kind,
            x,
            y,
            vx: 0.0,
            vy: 0.0,
            angle: std::f32::consts::FRAC_PI_2, // facing down, toward the player
            spin: 0.0,
            hp,
            max_hp: hp,
            r,
            t: 0.0,
            timer: 0.0,
            a: 0.0,
            b: 0.0,
            c: 0.0,
            d: 0.0,
            state: 0,
            flash: 0.0,
            sprite,
            w,
            h,
            parent: -1,
            parent_gen: 0,
            score: hp * 10.0,
            xp: (hp / 4.0).max(1.0),
            credits: 0.0,
            tint: Rgb(1.0, 1.0, 1.0),
            glow: 1.0,
            armor: 0.0,
            boss: false,
            part: 0,
            invul: 0.0,
            contact: true,
            size: 0,
            mirror: false,
            z: 0.0,
            hits_bullets: true,
            alpha: 1.0,
        }
    }
}

// ---------- bullets, particles ----------

#[derive(Default)]
pub struct EBullets {
    pub n: usize,
    pub x: Vec<f32>,
    pub y: Vec<f32>,
    pub vx: Vec<f32>,
    pub vy: Vec<f32>,
    pub ax: Vec<f32>,
    pub ay: Vec<f32>,
    pub turn: Vec<f32>,
    pub life: Vec<f32>,
    pub r: Vec<f32>,
    pub col: Vec<Rgb>,
    pub sprite: Vec<S>,
    pub size: Vec<f32>,
    pub grazed: Vec<u8>,
}

pub const MAX_EB: usize = 12000;

impl EBullets {
    fn with_capacity(c: usize) -> EBullets {
        EBullets {
            n: 0,
            x: Vec::with_capacity(c),
            y: Vec::with_capacity(c),
            vx: Vec::with_capacity(c),
            vy: Vec::with_capacity(c),
            ax: Vec::with_capacity(c),
            ay: Vec::with_capacity(c),
            turn: Vec::with_capacity(c),
            life: Vec::with_capacity(c),
            r: Vec::with_capacity(c),
            col: Vec::with_capacity(c),
            sprite: Vec::with_capacity(c),
            size: Vec::with_capacity(c),
            grazed: Vec::with_capacity(c),
        }
    }

    pub fn push(&mut self, x: f32, y: f32, vx: f32, vy: f32, sprite: S, col: Rgb, r: f32, size: f32) -> usize {
        if self.n >= MAX_EB {
            return usize::MAX;
        }
        self.x.push(x);
        self.y.push(y);
        self.vx.push(vx);
        self.vy.push(vy);
        self.ax.push(0.0);
        self.ay.push(0.0);
        self.turn.push(0.0);
        self.life.push(0.0);
        self.r.push(r);
        self.col.push(col);
        self.sprite.push(sprite);
        self.size.push(size);
        self.grazed.push(0);
        self.n += 1;
        self.n - 1
    }

    pub fn remove(&mut self, i: usize) {
        self.x.swap_remove(i);
        self.y.swap_remove(i);
        self.vx.swap_remove(i);
        self.vy.swap_remove(i);
        self.ax.swap_remove(i);
        self.ay.swap_remove(i);
        self.turn.swap_remove(i);
        self.life.swap_remove(i);
        self.r.swap_remove(i);
        self.col.swap_remove(i);
        self.sprite.swap_remove(i);
        self.size.swap_remove(i);
        self.grazed.swap_remove(i);
        self.n -= 1;
    }

    pub fn clear(&mut self) {
        while self.n > 0 {
            self.remove(self.n - 1);
        }
    }
}

#[derive(Clone, Copy)]
pub struct PBullet {
    pub x: f32,
    pub y: f32,
    pub vx: f32,
    pub vy: f32,
    pub dmg: f32,
    pub life: f32,
    pub r: f32,
    pub sprite: S,
    pub pierce: u8,
    pub bounce: u8,
    pub kind: u8, // 0 shot, 1 missile, 2 plasma, 3 shard, 4 drone shot
    pub target: i32,
    pub last: i32,
    pub crit: bool,
    pub col: Rgb,
    pub w: f32,
    pub h: f32,
}

pub const MAX_PART: usize = 24000;

// Dust motes riding the gas: thousands of specks that make its flow visible.
// Each has a depth: far ones drift slowly, near ones follow every swirl.
pub struct Motes {
    pub x: Vec<f32>,
    pub y: Vec<f32>,
    pub z: Vec<f32>,
    pub tw: Vec<f32>,
}

pub const MOTES: usize = 2200;

impl Motes {
    pub fn new(rng: &mut Rng) -> Motes {
        let mut m = Motes { x: Vec::with_capacity(MOTES), y: Vec::with_capacity(MOTES), z: Vec::with_capacity(MOTES), tw: Vec::with_capacity(MOTES) };
        for _ in 0..MOTES {
            m.x.push(rng.range(0.0, W));
            m.y.push(rng.range(-20.0, H + 20.0));
            let z = rng.f();
            m.z.push(0.25 + 0.75 * z * z);
            m.tw.push(rng.range(1.0, 4.0));
        }
        m
    }

    pub fn update(&mut self, dt: f32, fluid: &Fluid) {
        for i in 0..self.x.len() {
            let (u, v) = fluid.velocity_at(self.x[i], self.y[i]);
            let z = self.z[i];
            self.x[i] += u * dt * z;
            self.y[i] += (v * z + 14.0 * (1.0 - z)) * dt;
            if self.y[i] > H + 20.0 {
                self.y[i] -= H + 40.0;
            } else if self.y[i] < -20.0 {
                self.y[i] += H + 40.0;
            }
            if self.x[i] < -10.0 {
                self.x[i] += W + 20.0;
            } else if self.x[i] > W + 10.0 {
                self.x[i] -= W + 20.0;
            }
        }
    }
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
    pub rot: Vec<f32>,
    pub spin: Vec<f32>,
    pub sprite: Vec<S>,
    pub flags: Vec<u8>,
}

pub mod pf {
    pub const ADD: u8 = 1; // additive, else lit
    pub const FLUID: u8 = 2; // carried by the gas
    pub const STRETCH: u8 = 4; // drawn along its speed
    pub const FADE_IN: u8 = 8;
}

impl Particles {
    fn with_capacity(c: usize) -> Particles {
        Particles {
            n: 0,
            x: Vec::with_capacity(c),
            y: Vec::with_capacity(c),
            vx: Vec::with_capacity(c),
            vy: Vec::with_capacity(c),
            life: Vec::with_capacity(c),
            max: Vec::with_capacity(c),
            s0: Vec::with_capacity(c),
            s1: Vec::with_capacity(c),
            col: Vec::with_capacity(c),
            alpha: Vec::with_capacity(c),
            drag: Vec::with_capacity(c),
            rot: Vec::with_capacity(c),
            spin: Vec::with_capacity(c),
            sprite: Vec::with_capacity(c),
            flags: Vec::with_capacity(c),
        }
    }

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
        self.rot.push(rot);
        self.spin.push(spin);
        self.sprite.push(sprite);
        self.flags.push(flags);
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
        self.rot.swap_remove(i);
        self.spin.swap_remove(i);
        self.sprite.swap_remove(i);
        self.flags.swap_remove(i);
        self.n -= 1;
    }

    // Integration in flat loops (SIMD-friendly), then the dead are removed.
    pub fn update(&mut self, dt: f32, fluid: &Fluid) {
        let n = self.n;
        for i in 0..n {
            self.life[i] -= dt;
        }
        for i in 0..n {
            let k = (1.0 - self.drag[i] * dt).max(0.0);
            self.vx[i] *= k;
            self.vy[i] *= k;
        }
        for i in 0..n {
            self.x[i] += self.vx[i] * dt;
            self.y[i] += self.vy[i] * dt;
            self.rot[i] += self.spin[i] * dt;
        }
        for i in 0..n {
            if self.flags[i] & pf::FLUID != 0 {
                let (u, v) = fluid.velocity_at(self.x[i], self.y[i]);
                self.x[i] += u * dt * 0.9;
                self.y[i] += v * dt * 0.9;
            }
        }
        let mut i = 0;
        while i < self.n {
            if self.life[i] <= 0.0 || self.y[i] > H + 60.0 || self.y[i] < -80.0 {
                self.remove(i);
            } else {
                i += 1;
            }
        }
    }
}

#[derive(Clone, Copy)]
pub struct Pickup {
    pub x: f32,
    pub y: f32,
    pub vx: f32,
    pub vy: f32,
    pub kind: u8, // 0 xp, 1 crystal, 2 repair, 3 bomb
    pub value: f32,
    pub t: f32,
    pub drawn: bool,
}

#[derive(Clone, Copy)]
pub struct Light {
    pub x: f32,
    pub y: f32,
    pub r: f32,
    pub col: Rgb,
    pub k: f32,
    pub life: f32,
    pub max: f32,
}

#[derive(Clone, Copy)]
pub struct Wave {
    pub x: f32,
    pub y: f32,
    pub t: f32,
    pub max: f32,
    pub size: f32,
    pub strength: f32,
}

#[derive(Clone, Copy)]
pub struct Laser {
    pub x: f32,
    pub y: f32,
    pub angle: f32,
    pub sweep: f32,
    pub len: f32,
    pub width: f32,
    pub t: f32,
    pub charge: f32,
    pub dur: f32,
    pub owner: i32,
    pub owner_gen: u16,
    pub col: Rgb,
    pub ox: f32,
    pub oy: f32,
}

#[derive(Clone, Copy)]
pub struct Hole {
    pub x: f32,
    pub y: f32,
    pub t: f32,
    pub dur: f32,
    pub r: f32,
    pub dps: f32,
}

#[derive(Clone, Copy)]
pub struct Arc {
    pub x0: f32,
    pub y0: f32,
    pub x1: f32,
    pub y1: f32,
    pub t: f32,
    pub col: Rgb,
}

// A live wire of lightning between two enemies: it hurts like a laser, for as long as both live.
#[derive(Clone, Copy)]
pub struct Link {
    pub x0: f32,
    pub y0: f32,
    pub x1: f32,
    pub y1: f32,
    pub width: f32,
    pub col: Rgb,
}

// How many sectors before the game loops back to the first, harder.
pub const SECTORS: usize = 10;

// The colours of a sector: enemy bullets, gas, accents.
#[derive(Clone, Copy)]
pub struct Palette {
    pub bullets: [Rgb; 3],
    pub gas: [Rgb; 3],
    pub accent: Rgb,
}

// Bullets are chosen to stand out from that sector's sky and gas.
pub const PALETTES: [Palette; SECTORS] = [
    Palette { bullets: [hex(0xff8a3d), hex(0xff3d5a), hex(0xffd25a)], gas: [hex(0xff8a3d), hex(0x2fb8b0), hex(0xc0603a)], accent: hex(0xffb347) },
    // La Nébuleuse: deep violet and blue gas (no more pink mist), bright pink, cyan and yellow bullets.
    Palette { bullets: [hex(0xff6ad5), hex(0x5ff0ff), hex(0xffe86a)], gas: [hex(0x5a2a9a), hex(0x2a5aff), hex(0x2aa0c0)], accent: hex(0x5ff0ff) },
    Palette { bullets: [hex(0xff4040), hex(0xffb030), hex(0xffe6d0)], gas: [hex(0xff4a2a), hex(0xff9a2a), hex(0x6a7aa0)], accent: hex(0xff6a3a) },
    Palette { bullets: [hex(0x9dff4a), hex(0xb45cff), hex(0x4affc8)], gas: [hex(0x7aff4a), hex(0x9a4dff), hex(0x2affb0)], accent: hex(0x9dff4a) },
    Palette { bullets: [hex(0xffd25a), hex(0xfff2d0), hex(0xc58bff)], gas: [hex(0xffc04a), hex(0xc58bff), hex(0xff7ab8)], accent: hex(0xffd25a) },
    // Les Glaces: cold gas, warm bullets.
    Palette { bullets: [hex(0xffb84a), hex(0xff6a8a), hex(0xfff0b0)], gas: [hex(0x2a6ab8), hex(0x5ac8ff), hex(0x7a6aff)], accent: hex(0x9ff6ff) },
    // La Forge: embers in the gas, white-hot and cyan bullets.
    Palette { bullets: [hex(0xfff06a), hex(0x4ad8ff), hex(0xffffff)], gas: [hex(0xff5a1a), hex(0x8a2a10), hex(0xffa040)], accent: hex(0xff7a2a) },
    // Le Cimetière: ghost green gas, green, blood and pale bullets.
    Palette { bullets: [hex(0x9aff6a), hex(0xff4a6a), hex(0xe6f2ff)], gas: [hex(0x1a9a6a), hex(0x2a4a46), hex(0x4a7a6a)], accent: hex(0x6aff9a) },
    // La Tempête: violet storm, lightning-yellow and white bullets.
    Palette { bullets: [hex(0xffe04a), hex(0xc88aff), hex(0xffffff)], gas: [hex(0x4a2ab8), hex(0x2a4ab8), hex(0x8a6a2a)], accent: hex(0xffe04a) },
    // Le Néant: almost nothing; gold, pale violet and red bullets (pure white washed out in the bloom).
    Palette { bullets: [hex(0xffc05a), hex(0xb898ff), hex(0xff4a5a)], gas: [hex(0x6a5a3a), hex(0x3a3a4a), hex(0x3a2a4a)], accent: hex(0xffd27a) },
];

pub const HUD_LEN: usize = 48;

pub struct Game {
    pub rng: Rng,
    pub fx_rng: Rng,
    pub fluid: Fluid,
    pub enemies: Vec<Enemy>,
    pub free: Vec<usize>,
    pub eb: EBullets,
    pub pb: Vec<PBullet>,
    pub parts: Particles,
    pub motes: Motes,
    pub pickups: Vec<Pickup>,
    pub lights: Vec<Light>,
    pub waves: Vec<Wave>,
    pub lasers: Vec<Laser>,
    pub holes: Vec<Hole>,
    pub arcs: Vec<Arc>,
    pub links: Vec<Link>,
    pub pull: (f32, f32), // a force on the player's ship this tick (the last boss's singularity)
    pub player: Player,
    pub events: Vec<f32>,
    pub hud: [f32; HUD_LEN],
    pub lit: Vec<f32>,
    pub add: Vec<f32>,
    pub under: Vec<f32>,
    pub light_out: Vec<f32>,
    pub wave_out: Vec<f32>,
    pub accum: f32,
    pub time: f32,
    pub time_scale: f32,
    pub hitstop: f32,
    pub slowmo: f32,
    pub shake: f32,
    pub chroma: f32,
    pub flash: f32,
    pub scroll: f32,
    pub scroll_speed: f32,
    pub sector: usize,
    pub loop_n: u32,
    pub pal: Palette,
    pub dir: crate::director::Director,
    pub boss_slot: i32,
    pub boss_id: u8,
    pub state: u8, // 0 playing, 1 dead, 2 sector cleared, 3 attract
    pub grid: Vec<Vec<u16>>,
    pub attract: bool,
    pub ambient_t: f32,
    pub boss_phase: u8,
    pub dead_t: f32,
    pub boss_death: (f32, f32),
}

pub const GRID_CELL: f32 = 40.0;
pub const GX: usize = 11; // covers -40..400
pub const GY: usize = 19; // covers -60..700

impl Game {
    pub fn new(seed: u64, ship: u8, sector: usize, attract: bool) -> Game {
        let mut g = Game {
            rng: Rng::new(seed),
            fx_rng: Rng::new(seed ^ 0xABCDEF),
            fluid: Fluid::new(),
            enemies: Vec::with_capacity(1200),
            free: Vec::new(),
            eb: EBullets::with_capacity(MAX_EB),
            pb: Vec::with_capacity(4096),
            parts: Particles::with_capacity(MAX_PART),
            motes: Motes::new(&mut Rng::new(seed ^ 0x51ED)),
            pickups: Vec::with_capacity(512),
            lights: Vec::with_capacity(64),
            waves: Vec::with_capacity(16),
            lasers: Vec::with_capacity(32),
            holes: Vec::with_capacity(4),
            arcs: Vec::with_capacity(64),
            links: Vec::with_capacity(16),
            pull: (0.0, 0.0),
            player: Player::new(ship),
            events: Vec::with_capacity(1024),
            hud: [0.0; HUD_LEN],
            lit: Vec::with_capacity(4096 * 12),
            add: Vec::with_capacity(40000 * 12),
            under: Vec::with_capacity(512 * 12),
            light_out: Vec::with_capacity(16 * 8),
            wave_out: Vec::with_capacity(8 * 4),
            accum: 0.0,
            time: 0.0,
            time_scale: 1.0,
            hitstop: 0.0,
            slowmo: 0.0,
            shake: 0.0,
            chroma: 0.0,
            flash: 0.0,
            scroll: 0.0,
            scroll_speed: 46.0,
            sector,
            loop_n: 0,
            pal: PALETTES[sector % SECTORS],
            dir: crate::director::Director::new(),
            boss_slot: -1,
            boss_id: 0,
            state: if attract { 3 } else { 0 },
            grid: vec![Vec::with_capacity(16); GX * GY],
            attract,
            ambient_t: 0.0,
            boss_phase: 0,
            dead_t: 0.0,
            boss_death: (W / 2.0, 150.0),
        };
        g.start_sector(sector);
        g
    }

    pub fn event(&mut self, kind: f32, x: f32, y: f32, a: f32, b: f32) {
        if self.events.len() < 1000 {
            self.events.extend_from_slice(&[kind, x, y, a, b]);
        }
    }

    pub fn start_sector(&mut self, sector: usize) {
        self.sector = sector;
        self.pal = PALETTES[sector % SECTORS];
        self.dir.start(sector, &mut self.rng);
        self.state = if self.attract { 3 } else { 0 };
        self.boss_slot = -1;
        if !self.attract {
            self.event(ev::SECTEUR, 0.0, 0.0, sector as f32, self.loop_n as f32);
        }
    }

    // ---------- enemies pool ----------

    pub fn spawn(&mut self, mut e: Enemy) -> i32 {
        if let Some(slot) = self.free.pop() {
            e.gen = self.enemies[slot].gen.wrapping_add(1);
            self.enemies[slot] = e;
            slot as i32
        } else if self.enemies.len() < 1200 {
            self.enemies.push(e);
            (self.enemies.len() - 1) as i32
        } else {
            -1
        }
    }

    pub fn get(&self, slot: i32, gen: u16) -> Option<&Enemy> {
        if slot < 0 {
            return None;
        }
        let e = self.enemies.get(slot as usize)?;
        if e.alive && e.gen == gen {
            Some(e)
        } else {
            None
        }
    }

    pub fn kill_slot(&mut self, slot: usize) {
        if self.enemies[slot].alive {
            self.enemies[slot].alive = false;
            self.free.push(slot);
        }
    }

    pub fn count_enemies(&self) -> usize {
        self.enemies.iter().filter(|e| e.alive && !e.boss).count()
    }

    // ---------- enemy bullets ----------

    pub fn bullet(&mut self, x: f32, y: f32, angle: f32, speed: f32, sprite: S, col: Rgb) -> usize {
        let (r, size) = match sprite {
            S::BalleAiguille => (2.6, 10.0),
            S::BalleEtoile => (4.5, 13.0),
            S::BalleAnneau => (5.0, 15.0),
            S::BalleLosange => (3.2, 10.0),
            _ => (3.6, 10.0),
        };
        self.eb.push(x, y, angle.cos() * speed, angle.sin() * speed, sprite, col, r, size)
    }

    pub fn aim(&self, x: f32, y: f32) -> f32 {
        (self.player.y - y).atan2(self.player.x - x)
    }

    // count bullets spread over `spread` radians around `angle`.
    pub fn fan(&mut self, x: f32, y: f32, angle: f32, count: i32, spread: f32, speed: f32, sprite: S, col: Rgb) {
        for i in 0..count {
            let a = if count == 1 { angle } else { angle - spread / 2.0 + spread * i as f32 / (count - 1) as f32 };
            self.bullet(x, y, a, speed, sprite, col);
        }
    }

    pub fn ring(&mut self, x: f32, y: f32, count: i32, offset: f32, speed: f32, sprite: S, col: Rgb) {
        for i in 0..count {
            self.bullet(x, y, offset + TAU * i as f32 / count as f32, speed, sprite, col);
        }
    }

    pub fn bullet_speed(&self) -> f32 {
        // Faster with each sector and each loop (gentler past the fifth: those get denser instead).
        let s = self.sector as f32;
        1.0 + 0.06 * s.min(4.0) + 0.035 * (s - 4.0).max(0.0) + 0.12 * self.loop_n as f32
    }

    // ---------- the loop ----------

    pub fn step(&mut self, real_dt: f32) {
        self.events.clear();
        let real_dt = real_dt.min(0.1);
        // Hitstop and slow motion stretch the game's time, not the page's.
        let mut scale = self.time_scale;
        if self.hitstop > 0.0 {
            self.hitstop -= real_dt;
            scale *= 0.08;
        }
        if self.slowmo > 0.0 {
            self.slowmo -= real_dt;
            scale *= 0.35;
        }
        let dt = real_dt * scale;
        self.accum += dt;
        let mut steps = 0;
        while self.accum >= FIXED && steps < 8 {
            self.accum -= FIXED;
            steps += 1;
            self.tick(FIXED);
        }
        if steps == 8 {
            self.accum = 0.0;
        }
        // Once per frame: the gas, particles, lights.
        self.ambient(dt);
        self.fluid.step(dt.max(0.0001));
        self.parts.update(dt, &self.fluid);
        self.motes.update(dt, &self.fluid);
        for l in self.lights.iter_mut() {
            l.life -= dt;
        }
        self.lights.retain(|l| l.life > 0.0);
        for w in self.waves.iter_mut() {
            w.t += dt;
        }
        self.waves.retain(|w| w.t < w.max);
        for a in self.arcs.iter_mut() {
            a.t -= dt;
        }
        self.arcs.retain(|a| a.t > 0.0);
        self.shake = (self.shake - real_dt * 30.0).max(0.0);
        self.chroma = (self.chroma - real_dt * 2.5).max(0.0);
        self.flash = (self.flash - real_dt * 3.0).max(0.0);
        self.fill_hud();
    }

    fn tick(&mut self, dt: f32) {
        self.time += dt;
        self.scroll += self.scroll_speed * dt;
        if self.state == 1 {
            self.dead_t += dt;
        }
        if !self.attract && self.state == 0 {
            crate::director::update(self, dt);
        } else if self.attract {
            crate::director::attract(self, dt);
        }
        crate::player::update(self, dt);
        self.links.clear();
        self.pull = (0.0, 0.0);
        crate::enemies::update(self, dt);
        self.update_bullets(dt);
        self.update_lasers(dt);
        self.update_holes(dt);
        self.build_grid();
        self.collide_player_bullets();
        self.collide_enemy_bullets(dt);
        self.update_pickups(dt);
    }

    // Background life: slow plumes of the sector's gas.
    fn ambient(&mut self, dt: f32) {
        self.ambient_t -= dt;
        if self.ambient_t <= 0.0 {
            self.ambient_t = self.fx_rng.range(0.35, 0.8);
            let c = self.pal.gas[self.fx_rng.int(0, 2) as usize];
            let x = self.fx_rng.range(-10.0, W + 10.0);
            let y = self.fx_rng.range(-20.0, H * 0.5);
            let fx = self.fx_rng.range(-60.0, 60.0);
            self.fluid.splat(Splat { x, y, r: self.fx_rng.range(18.0, 40.0), fx, fy: self.fx_rng.range(-20.0, 40.0), rgb: [c.0 * 0.35, c.1 * 0.35, c.2 * 0.35], swirl: self.fx_rng.range(-30.0, 30.0), inward: 0.0 });
        }
        // Distant dust drifting past.
        if self.fx_rng.chance(dt * 30.0) {
            let c = self.pal.accent.mix(Rgb(1.0, 1.0, 1.0), 0.5);
            let x = self.fx_rng.range(0.0, W);
            self.parts.push(x, -10.0, 0.0, self.fx_rng.range(60.0, 140.0), 8.0, 0.8, 0.8, c, self.fx_rng.range(0.2, 0.5), 0.0, S::Lueur, pf::ADD, 0.0, 0.0);
        }
    }

    fn update_bullets(&mut self, dt: f32) {
        // Enemy bullets: flat arrays, curved by acceleration and turn rate.
        let n = self.eb.n;
        let slow = self.player.slow_field();
        let (px, py) = (self.player.x, self.player.y);
        for i in 0..n {
            self.eb.life[i] += dt;
            if self.eb.turn[i] != 0.0 {
                let (s, c) = (self.eb.turn[i] * dt).sin_cos();
                let vx = self.eb.vx[i];
                let vy = self.eb.vy[i];
                self.eb.vx[i] = vx * c - vy * s;
                self.eb.vy[i] = vx * s + vy * c;
            }
            self.eb.vx[i] += self.eb.ax[i] * dt;
            self.eb.vy[i] += self.eb.ay[i] * dt;
            let mut k = dt;
            if slow > 0.0 {
                let dx = self.eb.x[i] - px;
                let dy = self.eb.y[i] - py;
                if dx * dx + dy * dy < slow * slow {
                    k *= 0.55;
                }
            }
            self.eb.x[i] += self.eb.vx[i] * k;
            self.eb.y[i] += self.eb.vy[i] * k;
        }
        let mut i = 0;
        while i < self.eb.n {
            let (x, y) = (self.eb.x[i], self.eb.y[i]);
            if x < -30.0 || x > W + 30.0 || y < -60.0 || y > H + 30.0 || self.eb.life[i] > 14.0 {
                self.eb.remove(i);
            } else {
                i += 1;
            }
        }
        // Player bullets: missiles home in, others fly and maybe bounce.
        let ricochet = self.player.lv[crate::player::up::RICOCHET];
        let mut k = 0;
        while k < self.pb.len() {
            let mut b = self.pb[k];
            b.life += dt;
            if b.kind == 1 {
                // Homing: turn toward the target, find another when it is gone.
                let mut target = None;
                if b.target >= 0 {
                    if let Some(e) = self.enemies.get(b.target as usize) {
                        if e.alive {
                            target = Some((e.x, e.y));
                        }
                    }
                }
                if target.is_none() {
                    b.target = self.nearest_enemy(b.x, b.y, 400.0);
                }
                if let Some((tx, ty)) = target {
                    let want = (ty - b.y).atan2(tx - b.x);
                    let cur = b.vy.atan2(b.vx);
                    let turn = clamp(angle_diff(cur, want), -7.0 * dt, 7.0 * dt);
                    let sp = len(b.vx, b.vy).min(560.0) + 900.0 * dt;
                    let a = cur + turn;
                    b.vx = a.cos() * sp;
                    b.vy = a.sin() * sp;
                }
                // Exhaust: a little smoke in the gas.
                if self.fx_rng.chance(0.6) {
                    let a = b.vy.atan2(b.vx);
                    self.parts.push(b.x - a.cos() * 6.0, b.y - a.sin() * 6.0, 0.0, 0.0, 0.5, 3.0, 9.0, Rgb(0.6, 0.65, 0.75), 0.25, 1.0, S::Fumee, pf::ADD | pf::FLUID, self.fx_rng.range(0.0, TAU), 1.0);
                }
            }
            b.x += b.vx * dt;
            b.y += b.vy * dt;
            if ricochet > 0 && b.bounce < ricochet && (b.x < 4.0 || b.x > W - 4.0) {
                b.vx = -b.vx;
                b.x = clamp(b.x, 4.0, W - 4.0);
                b.bounce += 1;
            }
            let out = b.y < -40.0 || b.y > H + 40.0 || b.x < -40.0 || b.x > W + 40.0 || b.life > 4.0;
            if out {
                self.pb.swap_remove(k);
            } else {
                self.pb[k] = b;
                k += 1;
            }
        }
    }

    pub fn nearest_enemy(&self, x: f32, y: f32, maxd: f32) -> i32 {
        let mut best = -1;
        let mut bd = maxd * maxd;
        for (i, e) in self.enemies.iter().enumerate() {
            if !e.alive || e.invul > 0.0 || !e.hits_bullets || e.y < -10.0 {
                continue;
            }
            let d = (e.x - x).powi(2) + (e.y - y).powi(2);
            if d < bd {
                bd = d;
                best = i as i32;
            }
        }
        best
    }

    fn build_grid(&mut self) {
        for c in self.grid.iter_mut() {
            c.clear();
        }
        for (i, e) in self.enemies.iter().enumerate() {
            if !e.alive {
                continue;
            }
            let x0 = (((e.x - e.r) + 40.0) / GRID_CELL).floor().max(0.0) as usize;
            let x1 = ((((e.x + e.r) + 40.0) / GRID_CELL).floor() as usize).min(GX - 1);
            let y0 = (((e.y - e.r) + 60.0) / GRID_CELL).floor().max(0.0) as usize;
            let y1 = ((((e.y + e.r) + 60.0) / GRID_CELL).floor() as usize).min(GY - 1);
            if x0 > GX - 1 || y0 > GY - 1 {
                continue;
            }
            for gy in y0..=y1 {
                for gx in x0..=x1 {
                    self.grid[gy * GX + gx].push(i as u16);
                }
            }
        }
    }

    fn collide_player_bullets(&mut self) {
        let mut k = 0;
        while k < self.pb.len() {
            let b = self.pb[k];
            let gx = ((b.x + 40.0) / GRID_CELL).floor();
            let gy = ((b.y + 60.0) / GRID_CELL).floor();
            let mut hit = -1i32;
            if gx >= 0.0 && gy >= 0.0 && (gx as usize) < GX && (gy as usize) < GY {
                let cell = &self.grid[gy as usize * GX + gx as usize];
                for &s in cell {
                    let e = &self.enemies[s as usize];
                    if !e.alive || e.invul > 0.0 || !e.hits_bullets || s as i32 == b.last {
                        continue;
                    }
                    let rr = e.r + b.r;
                    if (e.x - b.x).powi(2) + (e.y - b.y).powi(2) < rr * rr {
                        hit = s as i32;
                        break;
                    }
                }
            }
            if hit >= 0 {
                let dmg = b.dmg;
                self.damage(hit as usize, dmg, b.x, b.y, b.crit);
                self.on_bullet_hit(&b, hit);
                if b.kind == 2 {
                    // Plasma bursts on impact.
                    self.blast(b.x, b.y, 26.0 + 6.0 * self.player.lv[crate::player::up::PLASMA] as f32, dmg * 0.6, Rgb(1.0, 0.35, 0.9));
                }
                if b.pierce > 0 {
                    self.pb[k].pierce -= 1;
                    self.pb[k].last = hit;
                    k += 1;
                } else {
                    self.pb.swap_remove(k);
                }
            } else {
                k += 1;
            }
        }
    }

    // Damage to an enemy; kills it when its life is gone.
    pub fn damage(&mut self, slot: usize, dmg: f32, x: f32, y: f32, crit: bool) {
        let e = &mut self.enemies[slot];
        if !e.alive || e.invul > 0.0 {
            return;
        }
        let d = dmg * (1.0 - e.armor);
        e.hp -= d;
        // Small ships pop white on every hit. Big hulls blink at most four times a second, so steady
        // fire never bleaches their art into a white silhouette.
        if !(e.boss || e.kind == crate::enemies::k::BOSS || e.size >= 2) || e.flash <= -0.17 {
            e.flash = 0.08;
        }
        let col = self.pal.accent;
        let big = e.boss;
        let dead = e.hp <= 0.0;
        // Sparks where the shot lands.
        let n = if crit { 6 } else { 2 };
        for _ in 0..n {
            let a = -std::f32::consts::FRAC_PI_2 + self.fx_rng.range(-1.2, 1.2) + PI;
            let s = self.fx_rng.range(80.0, 260.0);
            let c = if crit { Rgb(1.0, 0.95, 0.6) } else { col.mix(Rgb(1.0, 1.0, 1.0), 0.6) };
            self.parts.push(x, y, a.cos() * s, a.sin() * s, self.fx_rng.range(0.12, 0.3), 2.0, 0.5, c, 1.0, 4.0, S::Etincelle, pf::ADD | pf::STRETCH, 0.0, 0.0);
        }
        if crit {
            self.parts.push(x, y, 0.0, 0.0, 0.18, 10.0, 22.0, Rgb(1.0, 0.9, 0.5), 0.9, 0.0, S::EclatLumiere, pf::ADD, self.fx_rng.range(0.0, TAU), 0.0);
        }
        if self.fx_rng.chance(0.15) || big {
            self.event(ev::IMPACT, x, y, if big { 1.0 } else { 0.0 }, 0.0);
        }
        if dead {
            self.destroy(slot);
        }
    }

    // An enemy dies: explosion, rewards, children, score.
    pub fn destroy(&mut self, slot: usize) {
        let e = self.enemies[slot].clone();
        if !e.alive {
            return;
        }
        self.kill_slot(slot);
        let size = e.size;
        let col = if e.kind == crate::enemies::k::ESSAIM { self.pal.bullets[0] } else { self.pal.accent };
        self.explode(e.x, e.y, size, col, e.r);
        crate::enemies::on_death(self, &e);
        // Rewards.
        let p = &mut self.player;
        p.kills += 1;
        p.combo_t = 2.5;
        p.mult = (p.mult + 0.05 + 0.1 * size as f32).min(16.0);
        p.score += (e.score * p.mult) as f64;
        let od_gain = 0.0085 * (1.0 + size as f32 * 2.0) * (1.0 + 0.25 * p.lv[crate::player::up::OVERDRIVE] as f32) * if p.ship == 3 { 1.5 } else { 1.0 };
        let was_ready = p.od >= 1.0;
        p.od = (p.od + od_gain).min(1.0);
        if !was_ready && p.od >= 1.0 && p.od_time <= 0.0 {
            self.event(ev::OVERDRIVE_PRET, 0.0, 0.0, 0.0, 0.0);
        }
        let mult = self.player.mult;
        if (mult as i32) > ((mult - 0.05 - 0.1 * size as f32) as i32) && mult >= 2.0 {
            self.event(ev::COMBO, e.x, e.y, mult.floor(), 0.0);
        }
        // Orbs of experience, crystals sometimes.
        let orbs = (e.xp / 2.0).ceil().min(12.0) as i32;
        for _ in 0..orbs {
            let a = self.fx_rng.range(0.0, TAU);
            let s = self.fx_rng.range(20.0, 90.0);
            self.pickups.push(Pickup { x: e.x, y: e.y, vx: a.cos() * s, vy: a.sin() * s - 30.0, kind: 0, value: e.xp / orbs as f32, t: 0.0, drawn: false });
        }
        let cristal = 1.0 + 0.25 * self.player.lv[crate::player::up::CRISTAL] as f32;
        let mut credits = e.credits * cristal;
        while credits > 0.0 {
            let v = credits.min(5.0);
            credits -= v;
            if v < 1.0 && !self.fx_rng.chance(v) {
                break;
            }
            let a = self.fx_rng.range(0.0, TAU);
            self.pickups.push(Pickup { x: e.x, y: e.y, vx: a.cos() * 60.0, vy: a.sin() * 60.0 - 40.0, kind: 1, value: v.max(1.0), t: 0.0, drawn: false });
        }
        if self.pickups.len() > 480 {
            self.pickups.drain(0..self.pickups.len() - 480);
        }
        // Calice-like sustain: big kills may drop repairs.
        if size >= 2 && self.fx_rng.chance(0.35) {
            self.pickups.push(Pickup { x: e.x, y: e.y, vx: 0.0, vy: -20.0, kind: 2, value: 1.0, t: 0.0, drawn: false });
        } else if size == 1 && self.fx_rng.chance(0.03) {
            self.pickups.push(Pickup { x: e.x, y: e.y, vx: 0.0, vy: -20.0, kind: 3, value: 1.0, t: 0.0, drawn: false });
        }
    }

    // A blast of light, sparks, smoke and debris. size 0 small, 1 medium, 2 big, 3 boss.
    pub fn explode(&mut self, x: f32, y: f32, size: u8, col: Rgb, r: f32) {
        let s = [1.0, 1.8, 3.0, 5.0][size.min(3) as usize];
        let hot = Rgb(1.0, 0.85, 0.55);
        // The flash.
        self.parts.push(x, y, 0.0, 0.0, 0.16 + 0.05 * s, 16.0 * s, 46.0 * s, Rgb(1.0, 0.95, 0.85), 1.0, 0.0, S::Lueur, pf::ADD, 0.0, 0.0);
        self.parts.push(x, y, 0.0, 0.0, 0.25 + 0.06 * s, 10.0 * s, 70.0 * s, col, 0.8, 0.0, S::Lueur, pf::ADD, 0.0, 0.0);
        // Sparks.
        let n = (16.0 * s) as i32;
        for _ in 0..n {
            let a = self.fx_rng.range(0.0, TAU);
            let sp = self.fx_rng.range(80.0, 360.0) * (0.7 + 0.3 * s);
            let c = hot.mix(col, self.fx_rng.f());
            self.parts.push(x, y, a.cos() * sp, a.sin() * sp, self.fx_rng.range(0.25, 0.6), 2.5, 0.4, c, 1.0, 3.0, S::Etincelle, pf::ADD | pf::STRETCH, 0.0, 0.0);
        }
        // Fire and smoke that the gas carries away.
        let m = (5.0 * s) as i32;
        for _ in 0..m {
            let a = self.fx_rng.range(0.0, TAU);
            let sp = self.fx_rng.range(10.0, 90.0) * s.sqrt();
            let c = hot.mix(col, 0.5).scale(self.fx_rng.range(0.6, 1.0));
            self.parts.push(x + a.cos() * r * 0.4, y + a.sin() * r * 0.4, a.cos() * sp, a.sin() * sp, self.fx_rng.range(0.5, 1.1), 8.0 * s.sqrt(), 26.0 * s.sqrt(), c, 0.55, 1.5, S::Fumee, pf::ADD | pf::FLUID, self.fx_rng.range(0.0, TAU), self.fx_rng.range(-2.0, 2.0));
        }
        // Embers: slow sparks the gas carries off in its swirls.
        if size >= 1 {
            let e = (22.0 * s) as i32;
            for _ in 0..e {
                let a = self.fx_rng.range(0.0, TAU);
                let sp = self.fx_rng.range(20.0, 150.0) * s.sqrt();
                let c = hot.mix(col, self.fx_rng.range(0.2, 0.9));
                let sz = self.fx_rng.range(1.2, 2.4);
                self.parts.push(x, y, a.cos() * sp, a.sin() * sp, self.fx_rng.range(0.9, 2.4), sz, sz * 0.5, c, 1.0, 2.2, S::Lueur, pf::ADD | pf::FLUID, 0.0, 0.0);
            }
        }
        // Metal debris, lit by the scene.
        if size >= 1 {
            let d = (3.0 * s) as i32;
            for _ in 0..d {
                let a = self.fx_rng.range(0.0, TAU);
                let sp = self.fx_rng.range(60.0, 220.0);
                let spr = [S::Debris1, S::Debris2, S::Debris3, S::Debris4][self.fx_rng.int(0, 3) as usize];
                let sz = self.fx_rng.range(5.0, 9.0) * (0.8 + 0.2 * s);
                self.parts.push(x, y, a.cos() * sp, a.sin() * sp, self.fx_rng.range(0.6, 1.4), sz, sz, Rgb(1.0, 1.0, 1.0), 1.0, 1.2, spr, 0, self.fx_rng.range(0.0, TAU), self.fx_rng.range(-12.0, 12.0));
            }
        }
        // Light, shockwave, gas, shake.
        self.lights.push(Light { x, y, r: 60.0 * s, col: hot.mix(col, 0.4), k: 1.6 + 0.3 * s, life: 0.25 + 0.08 * s, max: 0.25 + 0.08 * s });
        if size >= 1 {
            self.waves.push(Wave { x, y, t: 0.0, max: 0.45 + 0.1 * s, size: 50.0 * s, strength: 0.6 + 0.2 * s });
        }
        // Smoke in the gas, not too bright: big fights used to leave clouds the bullets hid in.
        let k = 0.7 * s.sqrt();
        self.fluid.splat(Splat { x, y, r: 10.0 * s, fx: 0.0, fy: 0.0, rgb: [col.0 * k, col.1 * k, col.2 * k], swirl: self.fx_rng.range(-60.0, 60.0), inward: -140.0 * s.sqrt() });
        self.shake = self.shake.max(1.5 * s);
        if size >= 2 {
            self.hitstop = self.hitstop.max(0.05);
        }
        self.event(ev::EXPLOSION, x, y, size as f32, 0.0);
    }

    // Area damage around a point (plasma, flak, bombs).
    pub fn blast(&mut self, x: f32, y: f32, r: f32, dmg: f32, col: Rgb) {
        self.parts.push(x, y, 0.0, 0.0, 0.25, r * 0.4, r * 1.6, col, 0.8, 0.0, S::Onde, pf::ADD, 0.0, 0.0);
        self.lights.push(Light { x, y, r: r * 2.0, col, k: 1.2, life: 0.18, max: 0.18 });
        for i in 0..self.enemies.len() {
            let e = &self.enemies[i];
            if !e.alive || e.invul > 0.0 || !e.hits_bullets {
                continue;
            }
            let rr = r + e.r;
            if (e.x - x).powi(2) + (e.y - y).powi(2) < rr * rr {
                self.damage(i, dmg, e.x, e.y, false);
            }
        }
    }

    fn on_bullet_hit(&mut self, b: &PBullet, slot: i32) {
        let lv = self.player.lv;
        // Flak: shards fly on.
        if lv[crate::player::up::ECLATS] > 0 && b.kind != 3 && self.fx_rng.chance(0.35) {
            let n = 2 + lv[crate::player::up::ECLATS] as i32;
            for i in 0..n {
                let a = -std::f32::consts::FRAC_PI_2 + (i as f32 - (n - 1) as f32 / 2.0) * 0.35;
                self.pb.push(PBullet { x: b.x, y: b.y, vx: a.cos() * 500.0, vy: a.sin() * 500.0, dmg: b.dmg * 0.35, life: 0.0, r: 2.5, sprite: S::Eclat, pierce: 0, bounce: 0, kind: 3, target: -1, last: slot, crit: false, col: self.player.color(), w: 3.0, h: 8.0 });
            }
        }
        // Chain lightning to the nearest others.
        let chain = lv[crate::player::up::CHAINE];
        if chain > 0 && self.fx_rng.chance(0.08 + 0.06 * chain as f32) {
            let mut from = (b.x, b.y);
            let mut done = vec![slot];
            for _ in 0..(1 + chain as usize) {
                let mut best = -1;
                let mut bd = 130.0f32 * 130.0;
                for (i, e) in self.enemies.iter().enumerate() {
                    if !e.alive || done.contains(&(i as i32)) || !e.hits_bullets {
                        continue;
                    }
                    let d = (e.x - from.0).powi(2) + (e.y - from.1).powi(2);
                    if d < bd {
                        bd = d;
                        best = i as i32;
                    }
                }
                if best < 0 {
                    break;
                }
                let (ex, ey) = (self.enemies[best as usize].x, self.enemies[best as usize].y);
                self.arcs.push(Arc { x0: from.0, y0: from.1, x1: ex, y1: ey, t: 0.18, col: Rgb(0.6, 0.85, 1.0) });
                self.damage(best as usize, 6.0 + 3.0 * chain as f32, ex, ey, false);
                done.push(best);
                from = (ex, ey);
            }
        }
    }

    fn collide_enemy_bullets(&mut self, dt: f32) {
        if self.state == 1 || self.attract {
            return;
        }
        let p = &self.player;
        let (px, py) = (p.x, p.y);
        let hit_r = p.hitbox;
        let graze_r = p.graze_r();
        let mut hit = false;
        let mut grazes = 0;
        let mut i = 0;
        while i < self.eb.n {
            let dx = self.eb.x[i] - px;
            let dy = self.eb.y[i] - py;
            let d2 = dx * dx + dy * dy;
            let rr = hit_r + self.eb.r[i];
            if d2 < rr * rr && self.player.invul <= 0.0 {
                hit = true;
                self.eb.remove(i);
                continue;
            }
            if self.eb.grazed[i] == 0 && d2 < graze_r * graze_r {
                self.eb.grazed[i] = 1;
                grazes += 1;
            }
            i += 1;
        }
        if grazes > 0 {
            self.player.graze(grazes);
            if self.fx_rng.chance(0.4) {
                self.event(ev::GRAZE, px, py, grazes as f32, 0.0);
            }
            for _ in 0..grazes.min(4) {
                let a = self.fx_rng.range(0.0, TAU);
                self.parts.push(px + a.cos() * 10.0, py + a.sin() * 10.0, a.cos() * 60.0, a.sin() * 60.0, 0.25, 2.0, 0.5, Rgb(0.7, 0.95, 1.0), 0.9, 2.0, S::Etincelle, pf::ADD | pf::STRETCH, 0.0, 0.0);
            }
        }
        // Lasers.
        for l in self.lasers.iter() {
            if l.t < l.charge || self.player.invul > 0.0 {
                continue;
            }
            let (s, c) = l.angle.sin_cos();
            let rx = px - l.x;
            let ry = py - l.y;
            let along = rx * c + ry * s;
            let across = (-rx * s + ry * c).abs();
            if along > 0.0 && along < l.len && across < l.width * 0.5 + hit_r {
                hit = true;
            }
        }
        // Live wires of lightning.
        if self.player.invul <= 0.0 {
            for l in self.links.iter() {
                let (dx, dy) = (l.x1 - l.x0, l.y1 - l.y0);
                let len2 = (dx * dx + dy * dy).max(1e-3);
                let k = clamp(((px - l.x0) * dx + (py - l.y0) * dy) / len2, 0.0, 1.0);
                let (cx, cy) = (l.x0 + dx * k, l.y0 + dy * k);
                if (px - cx).powi(2) + (py - cy).powi(2) < (l.width * 0.5 + hit_r).powi(2) {
                    hit = true;
                }
            }
        }
        // Bodies of enemies.
        if self.player.invul <= 0.0 {
            for e in self.enemies.iter() {
                if !e.alive || !e.contact || e.invul > 0.0 {
                    continue;
                }
                let rr = e.r * 0.8 + hit_r;
                if (e.x - px).powi(2) + (e.y - py).powi(2) < rr * rr {
                    hit = true;
                    break;
                }
            }
        }
        if hit {
            crate::player::hurt(self);
        }
        let _ = dt;
    }

    fn update_pickups(&mut self, dt: f32) {
        let (px, py) = (self.player.x, self.player.y);
        let magnet = self.player.magnet();
        let dead = self.state == 1;
        let mut i = 0;
        while i < self.pickups.len() {
            let mut p = self.pickups[i];
            p.t += dt;
            let dx = px - p.x;
            let dy = py - p.y;
            let d = len(dx, dy).max(0.01);
            if !dead && (d < magnet || p.t > 6.0 || self.state == 2) && p.t > 0.25 {
                // Pulled in, faster and faster.
                let sp = 380.0 + 600.0 * (p.t - 0.25).min(1.0);
                p.vx = dx / d * sp;
                p.vy = dy / d * sp;
            } else {
                p.vx *= 1.0 - 2.5 * dt;
                p.vy = p.vy * (1.0 - 2.5 * dt) + 50.0 * dt;
            }
            p.x += p.vx * dt;
            p.y += p.vy * dt;
            if !dead && d < 16.0 {
                crate::player::pickup(self, &p);
                self.pickups.swap_remove(i);
                continue;
            }
            if p.y > H + 20.0 {
                self.pickups.swap_remove(i);
                continue;
            }
            self.pickups[i] = p;
            i += 1;
        }
    }

    fn update_lasers(&mut self, dt: f32) {
        let mut i = 0;
        while i < self.lasers.len() {
            let mut l = self.lasers[i];
            l.t += dt;
            if l.owner >= 0 {
                match self.get(l.owner, l.owner_gen) {
                    Some(e) => {
                        l.x = e.x + l.ox;
                        l.y = e.y + l.oy;
                    }
                    None => l.t = l.charge + l.dur,
                }
            }
            // While it charges, the beam already leans a little the way it will sweep: a tell.
            l.angle += l.sweep * dt * if l.t > l.charge { 1.0 } else { 0.12 };
            if l.t >= l.charge + l.dur {
                self.lasers.swap_remove(i);
                continue;
            }
            self.lasers[i] = l;
            i += 1;
        }
    }

    fn update_holes(&mut self, dt: f32) {
        let mut i = 0;
        while i < self.holes.len() {
            let mut h = self.holes[i];
            h.t += dt;
            let k = (h.t / 0.4).min(1.0) * (1.0 - ((h.t - h.dur + 0.5) / 0.5).max(0.0));
            let r = h.r * k;
            // Swallows enemy bullets, pulls and grinds enemies.
            let mut j = 0;
            while j < self.eb.n {
                let dx = h.x - self.eb.x[j];
                let dy = h.y - self.eb.y[j];
                let d = len(dx, dy);
                if d < r * 0.35 {
                    self.eb.remove(j);
                    continue;
                }
                if d < r * 1.6 {
                    let pull = 900.0 * (1.0 - d / (r * 1.6)) * dt / d.max(1.0);
                    self.eb.vx[j] += dx * pull + dy * pull * 0.6;
                    self.eb.vy[j] += dy * pull - dx * pull * 0.6;
                }
                j += 1;
            }
            for s in 0..self.enemies.len() {
                let e = &self.enemies[s];
                if !e.alive || e.boss || !e.hits_bullets {
                    continue;
                }
                let dx = h.x - e.x;
                let dy = h.y - e.y;
                let d = len(dx, dy).max(1.0);
                if d < r * 1.5 {
                    let pull = 220.0 * (1.0 - d / (r * 1.5)) * dt;
                    let e = &mut self.enemies[s];
                    e.x += dx / d * pull;
                    e.y += dy / d * pull;
                    if d < r * 0.6 {
                        let (x, y) = (e.x, e.y);
                        self.damage(s, h.dps * dt, x, y, false);
                    }
                }
            }
            // The gas spirals in.
            if self.fx_rng.chance(0.5) {
                // Motion only, no colour: open holes used to fill the screen with violet.
                self.fluid.splat(Splat { x: h.x, y: h.y, r: r * 0.9, fx: 0.0, fy: 0.0, rgb: [0.0, 0.0, 0.0], swirl: 260.0 * k, inward: 160.0 * k });
            }
            for _ in 0..3 {
                let a = self.fx_rng.range(0.0, TAU);
                let d = r * self.fx_rng.range(1.0, 1.8);
                let x = h.x + a.cos() * d;
                let y = h.y + a.sin() * d;
                let t = a + 1.3;
                self.parts.push(x, y, (h.x - x) * 2.5 + t.cos() * 120.0, (h.y - y) * 2.5 + t.sin() * 120.0, 0.4, 2.0, 0.5, Rgb(0.75, 0.5, 1.0), 0.9, 0.0, S::Etincelle, pf::ADD | pf::STRETCH, 0.0, 0.0);
            }
            if h.t >= h.dur {
                // It collapses with a flash.
                self.explode(h.x, h.y, 1, Rgb(0.7, 0.4, 1.0), 20.0);
                self.holes.swap_remove(i);
                continue;
            }
            self.holes[i] = h;
            i += 1;
        }
    }

    // ---------- what the page reads ----------

    fn fill_hud(&mut self) {
        let p = &self.player;
        let boss = if self.boss_slot >= 0 { self.enemies.get(self.boss_slot as usize).filter(|e| e.alive && e.boss) } else { None };
        let h = &mut self.hud;
        h[0] = p.score as f32;
        h[1] = p.hull as f32;
        h[2] = p.max_hull as f32;
        h[3] = p.shield as f32;
        h[4] = p.max_shield() as f32;
        h[5] = p.xp;
        h[6] = p.xp_next;
        h[7] = p.level as f32;
        h[8] = p.bombs as f32;
        h[9] = p.max_bombs as f32;
        h[10] = p.od;
        h[11] = p.od_time;
        h[12] = p.mult;
        h[13] = (p.combo_t / 2.5).max(0.0);
        h[14] = boss.map(|e| (e.hp / e.max_hp).max(0.0)).unwrap_or(-1.0);
        h[15] = self.boss_id as f32;
        h[16] = self.sector as f32;
        h[17] = self.dir.progress();
        h[18] = p.credits;
        h[19] = self.time;
        h[20] = p.kills as f32;
        h[21] = self.shake;
        h[22] = self.chroma;
        h[23] = self.flash;
        h[24] = p.x;
        h[25] = p.y;
        h[26] = self.state as f32;
        h[27] = self.time_scale;
        h[28] = p.grazes as f32;
        h[29] = self.loop_n as f32;
        h[30] = self.boss_phase as f32;
        h[31] = self.enemies.iter().filter(|e| e.alive).count() as f32;
        h[32] = self.eb.n as f32;
        h[33] = self.parts.n as f32;
        let hole = self.holes.first();
        h[34] = hole.map(|h| h.x).unwrap_or(0.0);
        h[35] = hole.map(|h| h.y).unwrap_or(0.0);
        h[36] = hole.map(|h| h.r * (h.t / 0.4).min(1.0) * (1.0 - ((h.t - h.dur + 0.5) / 0.5).max(0.0))).unwrap_or(0.0);
        h[37] = if p.od >= 1.0 && p.od_time <= 0.0 { 1.0 } else { 0.0 };
        h[38] = if p.hull <= 1 { 1.0 } else { 0.0 };
        h[39] = self.scroll;
        h[40] = p.invul;
        h[41] = self.slowmo.max(0.0) + self.hitstop.max(0.0);
        h[42] = self.dead_t;
        // The beam: 1 while it fires, 2 while it burns something (the page gives it its sound).
        h[43] = if p.laser_len > 0.0 && !p.hidden && self.state == 0 { if p.laser_hit { 2.0 } else { 1.0 } } else { 0.0 };
    }
}
