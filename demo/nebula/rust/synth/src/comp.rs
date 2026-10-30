//! The composer: one per playing scene. It owns a key, a mode, two progressions (A and B),
//! three generated melodies (A, A' ornamented, B), and an arrangement that grows and shrinks
//! with intensity on bar lines. It runs on 16th-note steps, sample-accurately, inside the
//! audio thread.

use crate::engine::Pool;
use crate::m::*;
use crate::theory::*;
use crate::voice::*;

/// Sectors 5..9 (Les Glaces, La Forge, Le Cimetière, La Tempête, Le Néant).
mod sectors;
use sectors::*;
/// The ending ("fin").
mod fin;
use fin::*;
pub use fin::Motif;

pub const SC_TITRE: u8 = 0;
pub const SC_SECTEUR: u8 = 1;
pub const SC_BOSS: u8 = 2;
pub const SC_CHOIX: u8 = 3;
pub const SC_VICTOIRE: u8 = 4;
pub const SC_DEFAITE: u8 = 5;
pub const SC_HANGAR: u8 = 6;
pub const SC_FIN: u8 = 7;
pub const SCENE_NAMES: [&str; 8] = ["titre", "secteur", "boss", "choix", "victoire", "defaite", "hangar", "fin"];

// profiles: how the arrangement is driven
pub const PR_GAME: u8 = 0;
pub const PR_BOSS: u8 = 1;
pub const PR_TITRE: u8 = 2;
pub const PR_HANGAR: u8 = 3;
pub const PR_CALM: u8 = 4;
pub const PR_DRONE: u8 = 5;
pub const PR_FIN: u8 = 6;

// tracks
pub const T_PAD: u8 = 0;
pub const T_BASS: u8 = 1;
pub const T_ARP: u8 = 2;
pub const T_LEAD: u8 = 3;
pub const T_BELL: u8 = 4;
pub const T_STAB: u8 = 5;
pub const T_HOOK: u8 = 6;
pub const T_KICK: u8 = 7;
pub const T_SNARE: u8 = 8;
pub const T_CLAP: u8 = 9;
pub const T_HAT: u8 = 10;
pub const T_OHAT: u8 = 11;
pub const T_CRASH: u8 = 12;
pub const T_TOM: u8 = 13;
pub const T_PERC: u8 = 14;
pub const T_FX: u8 = 15;
pub const T_TEX: u8 = 16;
pub const T_LEAD2: u8 = 17;
pub const T_PAD2: u8 = 18;

const GR_NONE: u8 = 0;
const GR_FOUR: u8 = 1;
const GR_HALF: u8 = 2;
const GR_BREAK: u8 = 3;
const GR_LOFI: u8 = 4;
const GR_CINE: u8 = 5;
const GR_BOSS: u8 = 6;
const GR_HALF_ALWAYS: u8 = 7;

const PC_NONE: u8 = 0;
const PC_METAL: u8 = 1;
const PC_SHAKER: u8 = 2;
const PC_ANVIL: u8 = 3;
const PC_GLITCH: u8 = 4;

const NONE: u8 = 255;

/// Bass rhythms: R root, O octave, F fifth, A approach to the next chord, '-' tie, '.' rest.
static BASS_PATS: [&[u8; 16]; 16] = [
    b"R---------------",
    b"R-------R-------",
    b"R.R.R.R.R.R.R.R.",
    b"R.O.R.O.R.O.R.O.",
    b"..R...R...R...R.",
    b".RRR.RRR.RRR.RRR",
    b"R.RRR.RRR.RRR.RR",
    b"R..R..R...R..R..",
    b"R-----.R--F---A.",
    b"RRRRRRRRRRRRRRRR",
    b"R..R..R.R..R..A.",
    b"R-------F---O---",
    // sectors 5..9
    b"R.......R.......",
    b"R..R..R.R..R..R.",
    b"R.RRR.R.R.RRR.R.",
    b"RR.RRR.RRR.RRR.R",
];

static ARP_PATS: [&[u8]; 6] = [
    &[0, 1, 2, 3],
    &[0, 1, 2, 3, 4, 3, 2, 1],
    &[0, 2, 1, 3, 2, 4, 3, 5],
    &[0, 4, 1, 4, 2, 4, 3, 4],
    &[0, 1, 2, 4, 3, 2, 1, 2],
    &[0, 2, 4, 6, 5, 3, 1, 3],
];

const ACC: [f32; 16] = [1.0, 0.55, 0.72, 0.55, 0.9, 0.55, 0.72, 0.58, 0.95, 0.55, 0.72, 0.55, 0.9, 0.55, 0.75, 0.62];

#[derive(Clone, Copy, Default)]
pub struct Layers {
    pub pad: bool,
    pub bass: u8,
    pub kick: u8,
    pub snare: bool,
    pub hats: u8,
    pub ohat: bool,
    pub perc: bool,
    pub arp: u8,
    pub lead: bool,
    pub hook: bool,
    pub bells: bool,
    pub stabs: bool,
    pub tex: bool,
    pub fills: bool,
}

#[derive(Clone, Copy)]
pub struct Kit {
    pub kick: [f32; 6],
    pub kick_g: f32,
    pub sn: [f32; 6],
    pub sn_g: f32,
    pub clap_g: f32,
    pub hat_dec: f32,
    pub hat_open: f32,
    pub hat_tone: f32,
    pub hat_hz: f32,
    pub hat_g: f32,
    pub crash_g: f32,
    pub tom_g: f32,
    pub perc_g: f32,
    pub sn_rev: f32,
    /// Toms (sectors 5..9): pitch multiplier over the tonic and decay.
    pub tom_f: f32,
    pub tom_dec: f32,
}

#[derive(Clone, Copy)]
pub struct Style {
    pub profile: u8,
    pub pad: u8,
    pub pad2: u8,
    pub bass: u8,
    pub arp: u8,
    pub lead: u8,
    pub hook: u8,
    pub bell: u8,
    pub stab: u8,
    pub bass_pat: [u8; 4],
    pub arp_pat: u8,
    pub arp_lo: i32,
    pub bass_lo: i32,
    pub pad_center: i32,
    pub groove: u8,
    pub perc: u8,
    pub glitch: f32,
    pub lead2: bool,
    pub tex: u8,
    pub stab_mask: u16,
    pub bright: f32,
    pub sc: f32,
    pub fill_toms: bool,
    pub tier_lo: u8,
    pub wobble: f32,
    pub gain: f32,
    pub rev_rt: f32,
    pub rev_damp: f32,
    pub rev_wet: f32,
    pub dly_steps: f32,
    pub dly_fb: f32,
    pub dly_wet: f32,
    /// Sectors 5..9: which one (X_*), 0 for everything else.
    pub sx: u8,
    /// Melody rhythms: 0 by profile, 1 anthemic (RH_EPIC), 2 slow (RH_SLOW).
    pub mel_rh: u8,
}

const STYLE0: Style = Style {
    profile: PR_GAME,
    pad: P_PAD,
    pad2: NONE,
    bass: P_BASS,
    arp: P_ARP,
    lead: P_LEAD,
    hook: P_PLUCK,
    bell: P_BELL,
    stab: P_STAB,
    bass_pat: [0, 1, 2, 3],
    arp_pat: 0,
    arp_lo: 60,
    bass_lo: 28,
    pad_center: 60,
    groove: GR_FOUR,
    perc: PC_NONE,
    glitch: 0.0,
    lead2: false,
    tex: 0,
    stab_mask: 0x4444,
    bright: 1.0,
    sc: 0.7,
    fill_toms: false,
    tier_lo: 0,
    wobble: 0.0,
    gain: 1.0,
    rev_rt: 2.4,
    rev_damp: 6000.0,
    rev_wet: 0.8,
    dly_steps: 3.0,
    dly_fb: 0.38,
    dly_wet: 0.8,
    sx: 0,
    mel_rh: 0,
};

fn kit(id: u8, tonic: i32) -> Kit {
    let mut fe = mtof((24 + tonic.rem_euclid(12)) as f32);
    if fe < 42.0 {
        fe *= 1.5;
    }
    match id {
        // soft: titles, nebula, victory
        1 => Kit { kick: [fe, 160.0, 0.032, 0.36, 0.1, 1.3], kick_g: 0.38, sn: [210.0, 0.07, 0.22, 0.7, 1800.0, 0.0], sn_g: 0.18, clap_g: 0.28, hat_dec: 0.04, hat_open: 0.3, hat_tone: 0.9, hat_hz: 9000.0, hat_g: 0.13, crash_g: 0.14, tom_g: 0.3, perc_g: 0.16, sn_rev: 0.45, tom_f: 2.0, tom_dec: 0.32 },
        // industrial
        2 => Kit { kick: [fe, 260.0, 0.022, 0.28, 0.35, 3.5], kick_g: 0.36, sn: [170.0, 0.08, 0.26, 0.8, 1200.0, 2.5], sn_g: 0.3, clap_g: 0.16, hat_dec: 0.05, hat_open: 0.3, hat_tone: 1.3, hat_hz: 11000.0, hat_g: 0.18, crash_g: 0.16, tom_g: 0.34, perc_g: 0.22, sn_rev: 0.25, tom_f: 2.0, tom_dec: 0.32 },
        // cinematic
        3 => Kit { kick: [fe, 180.0, 0.03, 0.45, 0.18, 1.6], kick_g: 0.42, sn: [180.0, 0.14, 0.35, 0.6, 1300.0, 0.8], sn_g: 0.38, clap_g: 0.18, hat_dec: 0.05, hat_open: 0.35, hat_tone: 1.0, hat_hz: 9500.0, hat_g: 0.15, crash_g: 0.2, tom_g: 0.42, perc_g: 0.18, sn_rev: 0.45, tom_f: 2.0, tom_dec: 0.32 },
        // lo-fi
        4 => Kit { kick: [fe, 140.0, 0.04, 0.3, 0.08, 1.4], kick_g: 0.36, sn: [220.0, 0.06, 0.15, 0.72, 2000.0, 0.0], sn_g: 0.26, clap_g: 0.0, hat_dec: 0.035, hat_open: 0.25, hat_tone: 0.8, hat_hz: 7500.0, hat_g: 0.11, crash_g: 0.1, tom_g: 0.25, perc_g: 0.12, sn_rev: 0.15, tom_f: 2.0, tom_dec: 0.32 },
        // boss
        5 => Kit { kick: [fe, 240.0, 0.026, 0.38, 0.32, 2.2], kick_g: 0.42, sn: [185.0, 0.1, 0.24, 0.65, 1400.0, 1.0], sn_g: 0.34, clap_g: 0.22, hat_dec: 0.045, hat_open: 0.3, hat_tone: 1.1, hat_hz: 10500.0, hat_g: 0.18, crash_g: 0.18, tom_g: 0.38, perc_g: 0.2, sn_rev: 0.22, tom_f: 2.0, tom_dec: 0.32 },
        6..=10 => kit_x(id, fe),
        // 909
        _ => Kit { kick: [fe, 230.0, 0.026, 0.3, 0.3, 1.8], kick_g: 0.4, sn: [190.0, 0.09, 0.2, 0.62, 1500.0, 0.0], sn_g: 0.36, clap_g: 0.0, hat_dec: 0.045, hat_open: 0.32, hat_tone: 1.0, hat_hz: 10000.0, hat_g: 0.2, crash_g: 0.18, tom_g: 0.32, perc_g: 0.2, sn_rev: 0.18, tom_f: 2.0, tom_dec: 0.32 },
    }
}

pub struct Comp {
    pub on: bool,
    pub dying: bool,
    pub scene: u8,
    pub sector: u8,
    pub seed: u32,
    pub dream: bool,
    pub gain: f32,
    pub gtarget: f32,
    pub gstep: f32,
    pub pitch: f32,
    pub ptarget: f32,
    pub cut: f32,
    pub ctarget: f32,
    pub bpm: f32,
    pub swing: f32,
    pub spb: f32,
    pub pos: f32,
    pub st: u8,
    pub bar: i32,
    pub sting: i32,
    pub tonic: i32,
    pub mode: [i8; 7],
    pub progs: [Prog; 2],
    pub bpc: u8,
    pub form: [u8; 4],
    pub mel: [Melody; 3],
    pub rh_a: u8,
    pub con_a: [i32; 16],
    pub anchor_a: i32,
    pub seq_a: i32,
    pub style: Style,
    pub kit: Kit,
    pub tier: u8,
    pub pending: u8,
    pub fill_from: u8,
    pub fill_toms: bool,
    pub layers: Layers,
    pub inten: f32,
    pub chord: Chord,
    pub voicing: [i32; 5],
    pub nv: usize,
    pub arp_i: u32,
    pub last_bass: f32,
    pub last_lead: f32,
    pub rng: Rng,
    pub duck_trig: bool,
    pub sec_i: u8,
    pub kind: u8,
    pub bar_in: u8,
    pub cycle: u32,
    pub pad_on: bool,
    pub tex_on: bool,
    pub age: u32,
    pub wob: f32,
    /// Tempo rate from the engine (slow motion): note lengths stretch with it.
    pub rate: f32,
    pub dream_seen: bool,
    /// Arrangement level: quieter in the sparse tiers so that the drop really lands.
    pub lvl: f32,
    pub lvl_t: f32,
    /// "fin": motifs to recall (title, final sector), set by the engine before start().
    pub fin_mot: [Motif; 2],
    /// "fin": melody slot of the current section (NONE: none), first segment, section index.
    pub fin_mi: u8,
    pub fin_seg0: u8,
    pub fin_k: u32,
    /// "fin": lead level of the current section.
    pub fin_lv: f32,
}

impl Comp {
    pub fn start(&mut self, scene: u8, sector: u8, seed: u32, inherit: i32, sr: f32, age: u32) {
        self.on = true;
        self.dying = false;
        self.scene = scene;
        self.sector = sector.min(9);
        self.seed = seed;
        self.dream = false;
        self.gain = 0.0;
        self.gtarget = 1.0;
        self.gstep = 0.0;
        self.pitch = 1.0;
        self.ptarget = 1.0;
        self.cut = 0.4;
        self.ctarget = 0.6;
        self.swing = 0.0;
        self.st = 0;
        self.bar = 0;
        self.sting = 0;
        self.bpc = 1;
        self.form = [0, 0, 1, 0];
        self.tier = 0;
        self.pending = NONE;
        self.fill_from = NONE;
        self.fill_toms = false;
        self.layers = Layers::default();
        self.nv = 0;
        self.arp_i = 0;
        self.last_bass = 0.0;
        self.last_lead = 0.0;
        self.duck_trig = false;
        self.pad_on = false;
        self.tex_on = false;
        self.age = age;
        self.pos = 0.0;
        self.wob = 0.0;
        self.rate = 1.0;
        self.dream_seen = false;
        self.lvl = 0.6;
        self.lvl_t = 0.6;
        let mut rng = Rng::new(seed.wrapping_mul(0x9e37_79b1) ^ ((scene as u32) << 20) ^ ((self.sector as u32) << 12));
        let mut k = 0;
        if scene == SC_FIN {
            self.fin_prepare(seed, sr);
        }
        match scene {
            SC_TITRE => self.setup_titre(&mut rng, &mut k),
            SC_BOSS => self.setup_game(&mut rng, true, &mut k),
            SC_VICTOIRE => self.setup_victoire(&mut rng, inherit, &mut k),
            SC_DEFAITE => self.setup_defaite(&mut rng, inherit, &mut k),
            SC_HANGAR => self.setup_hangar(&mut rng, &mut k),
            SC_FIN => self.setup_fin(&mut rng, inherit, &mut k),
            _ => self.setup_game(&mut rng, false, &mut k),
        }
        self.kit = kit(k, self.tonic);
        self.spb = sr * 60.0 / self.bpm / 4.0;
        self.write_melodies(&mut rng);
        self.rng = rng;
        if self.style.profile == PR_BOSS {
            self.tier = 1;
        }
    }

    fn setup_game(&mut self, rng: &mut Rng, boss: bool, kit_id: &mut u8) {
        let s = self.sector as usize;
        if s >= 5 {
            self.setup_game_x(rng, boss, kit_id);
            return;
        }
        const TONICS: [[i32; 4]; 5] = [[9, 11, 7, 4], [2, 4, 1, 6], [4, 5, 2, 1], [6, 7, 9, 11], [0, 2, 3, 5]];
        self.tonic = TONICS[s][rng.int(4) as usize];
        let base = if boss { [132.0, 128.0, 130.0, 140.0, 134.0][s] } else { [122.0, 118.0, 120.0, 124.0, 120.0][s] };
        self.bpm = base + rng.int(3) as f32 - 1.0;
        let mut st = STYLE0;
        st.arp_pat = rng.int(3) as u8;
        match s {
            0 => {
                // Ceinture d'astéroïdes: driving, metallic percussion
                self.mode = AEOLIAN;
                self.progs = [P_MIN[[0, 1, 2, 4][rng.int(4) as usize]], P_MIN_B[rng.int(4) as usize]];
                st.perc = PC_METAL;
                st.bass_pat = [0, 1, 2, 3];
                *kit_id = 0;
            }
            1 => {
                // Nébuleuse: ethereal, long reverb, Lydian lift in B
                self.mode = DORIAN;
                self.progs = [P_DOR[rng.int(3) as usize], P_DOR_B[[0, 2][rng.int(2) as usize]]];
                st.pad = P_PAD_DREAM;
                st.bass = P_BASS_SUB;
                st.bass_pat = [0, 0, 4, 4];
                st.arp = P_ARP_GLASS;
                st.arp_pat = [1, 5][rng.int(2) as usize];
                st.arp_lo = 62;
                st.lead = P_LEAD_SOFT;
                st.hook = P_BELL;
                st.groove = GR_HALF;
                st.perc = PC_SHAKER;
                st.tex = K_WIND;
                st.stab_mask = 0;
                st.bright = 0.85;
                st.sc = 0.45;
                st.rev_rt = 5.5;
                st.rev_damp = 4500.0;
                st.rev_wet = 1.25;
                st.dly_fb = 0.5;
                st.dly_wet = 1.0;
                *kit_id = 1;
            }
            2 => {
                // Station en ruine: industrial, dark, distorted bass
                self.mode = PHRYGIAN;
                self.progs = [P_PHR[rng.int(3) as usize], P_PHR_B[rng.int(2) as usize]];
                st.pad = P_PAD_DARK;
                st.bass = P_BASS_DIST;
                st.bass_pat = [0, 1, 4, 6];
                st.arp_lo = 52;
                st.lead = P_LEAD_DIST;
                st.perc = PC_ANVIL;
                st.glitch = 0.05;
                st.stab_mask = 0x0808;
                st.pad_center = 56;
                st.bright = 0.75;
                st.rev_rt = 2.6;
                st.rev_damp = 3500.0;
                st.rev_wet = 0.75;
                st.dly_steps = 2.0;
                st.dly_fb = 0.3;
                st.dly_wet = 0.6;
                *kit_id = 2;
            }
            3 => {
                // Essaim: frantic, glitchy arpeggios
                if rng.chance(0.5) {
                    self.mode = AEOLIAN;
                    self.progs = [P_MIN[[0, 1, 4, 6][rng.int(4) as usize]], P_MIN_B[rng.int(4) as usize]];
                } else {
                    self.mode = HARMONIC;
                    self.progs = [P_HARM[rng.int(4) as usize], P_HARM_B[rng.int(2) as usize]];
                }
                st.arp = P_ARP_GLITCH;
                st.arp_pat = [2, 3, 4][rng.int(3) as usize];
                st.bass_pat = [0, 1, 5, 9];
                st.lead = P_LEAD_SQ;
                st.groove = GR_BREAK;
                st.perc = PC_GLITCH;
                st.glitch = 0.3;
                st.stab_mask = 0x2424;
                st.bright = 1.05;
                st.rev_rt = 1.8;
                st.rev_damp = 7000.0;
                st.rev_wet = 0.6;
                st.dly_fb = 0.3;
                st.dly_wet = 0.7;
                *kit_id = 0;
            }
            _ => {
                // Le Cœur: epic, choir, cinematic
                self.mode = AEOLIAN;
                self.progs = [P_MIN[[0, 3, 5, 6][rng.int(4) as usize]], P_MIN_B[[0, 2, 3][rng.int(3) as usize]]];
                st.pad2 = P_CHOIR;
                st.arp = P_PLUCK;
                st.bass_pat = [0, 1, 3, 6];
                st.lead2 = true;
                st.hook = P_BRASS;
                st.stab = P_BRASS;
                st.stab_mask = 0x0101;
                st.groove = GR_CINE;
                st.fill_toms = true;
                st.sc = 0.55;
                st.rev_rt = 3.6;
                st.rev_damp = 5000.0;
                st.rev_wet = 1.0;
                st.dly_fb = 0.35;
                st.dly_wet = 0.7;
                *kit_id = 3;
            }
        }
        if boss {
            st.profile = PR_BOSS;
            st.tier_lo = 1;
            st.bright *= 1.08;
            if s != 2 {
                self.mode = HARMONIC;
                self.progs = [P_HARM[rng.int(4) as usize], P_HARM_B[rng.int(2) as usize]];
            }
            st.bass_pat = [0, 2, 6, if s == 3 { 9 } else { 5 }];
            if s == 1 || s == 4 {
                st.pad2 = P_CHOIR;
            }
            if s == 1 {
                st.lead = P_LEAD_SQ;
                st.groove = GR_FOUR;
            }
            st.stab = if s == 3 { P_STAB } else { P_BRASS };
            st.stab_mask = if s == 3 { 0x2424 } else { 0x0101 };
            st.hook = st.stab;
            if s == 0 || s == 1 {
                st.groove = GR_BOSS;
            }
            st.fill_toms = s != 3;
            st.sc = 0.75;
            st.rev_wet *= 0.85;
            *kit_id = match s {
                2 => 2,
                4 => 3,
                _ => 5,
            };
        }
        self.style = st;
    }

    fn setup_titre(&mut self, rng: &mut Rng, kit_id: &mut u8) {
        const T: [i32; 6] = [2, 4, 6, 9, 11, 1];
        self.tonic = T[rng.int(6) as usize];
        self.bpm = 88.0 + rng.int(5) as f32;
        if rng.chance(0.5) {
            self.mode = AEOLIAN;
            self.progs = [P_MIN[[0, 3, 5][rng.int(3) as usize]], P_MIN_B[[0, 4][rng.int(2) as usize]]];
        } else {
            self.mode = DORIAN;
            self.progs = [P_DOR[rng.int(3) as usize], P_DOR_B[[0, 2][rng.int(2) as usize]]];
        }
        self.bpc = 2;
        let mut st = STYLE0;
        st.profile = PR_TITRE;
        st.gain = 1.45;
        st.pad = P_PAD_DREAM;
        st.bass = P_BASS_SUB;
        st.bass_pat = [0, 0, 1, 1];
        st.arp = if rng.chance(0.5) { P_ARP_GLASS } else { P_ARP };
        st.arp_pat = rng.int(6) as u8;
        st.arp_lo = 60;
        st.lead = P_LEAD_SOFT;
        st.hook = P_BELL;
        st.groove = GR_HALF_ALWAYS;
        st.stab_mask = 0;
        st.bright = 0.9;
        st.sc = 0.25;
        st.rev_rt = 4.5;
        st.rev_damp = 5000.0;
        st.rev_wet = 1.15;
        st.dly_fb = 0.48;
        st.dly_wet = 1.0;
        self.style = st;
        *kit_id = 1;
    }

    fn setup_hangar(&mut self, rng: &mut Rng, kit_id: &mut u8) {
        const T: [i32; 5] = [2, 4, 5, 7, 9];
        self.tonic = T[rng.int(5) as usize];
        self.bpm = 82.0 + rng.int(5) as f32;
        self.swing = 0.2;
        self.mode = DORIAN;
        let a = rng.int(3) as usize;
        self.progs = [P_LOFI[a], P_LOFI[(a + 1 + rng.int(2) as usize) % 3]];
        let mut st = STYLE0;
        st.profile = PR_HANGAR;
        st.pad = P_WARM;
        st.bass = P_BASS_ROUND;
        st.bass_pat = [8, 8, 8, 8];
        st.bass_lo = 33;
        st.arp = P_EPIANO;
        st.lead = P_FLUTE;
        st.hook = P_BELL;
        st.stab = P_EPIANO;
        st.stab_mask = 0x0441;
        st.groove = GR_LOFI;
        st.tex = K_CRACKLE;
        st.bright = 0.8;
        st.sc = 0.2;
        st.wobble = 1.0;
        st.rev_rt = 2.0;
        st.rev_damp = 4000.0;
        st.rev_wet = 0.7;
        st.dly_fb = 0.3;
        st.dly_wet = 0.5;
        self.style = st;
        *kit_id = 4;
    }

    fn setup_victoire(&mut self, rng: &mut Rng, inherit: i32, kit_id: &mut u8) {
        self.tonic = if inherit >= 0 { (inherit + 3).rem_euclid(12) } else { [0, 2, 5, 7][rng.int(4) as usize] };
        self.bpm = 100.0;
        if rng.chance(0.4) {
            self.mode = LYDIAN;
            self.progs = [P_LYD[rng.int(2) as usize], P_MAJ[rng.int(3) as usize]];
        } else {
            self.mode = IONIAN;
            let a = rng.int(3) as usize;
            self.progs = [P_MAJ[a], P_MAJ[(a + 1) % 3]];
        }
        self.bpc = 2;
        self.sting = 2;
        let mut st = STYLE0;
        st.profile = PR_CALM;
        st.gain = 1.2;
        st.pad = P_PAD_DREAM;
        st.bass = P_BASS_SUB;
        st.bass_pat = [0, 0, 0, 0];
        st.arp = P_ARP_GLASS;
        st.arp_pat = 1;
        st.arp_lo = 64;
        st.hook = P_BELL;
        st.groove = GR_NONE;
        st.stab_mask = 0;
        st.sc = 0.0;
        st.rev_rt = 3.5;
        st.rev_wet = 1.0;
        st.dly_fb = 0.4;
        self.style = st;
        *kit_id = 3;
    }

    fn setup_defaite(&mut self, rng: &mut Rng, inherit: i32, kit_id: &mut u8) {
        self.tonic = if inherit >= 0 { inherit.rem_euclid(12) } else { [9, 4, 2][rng.int(3) as usize] };
        self.bpm = 66.0;
        self.mode = AEOLIAN;
        let a = rng.int(2) as usize;
        self.progs = [P_DRONE[a], P_DRONE[1 - a]];
        self.bpc = 2;
        self.sting = 2;
        let mut st = STYLE0;
        st.profile = PR_DRONE;
        st.pad = P_WARM;
        st.pad_center = 55;
        st.bass = P_BASS_SUB;
        st.bass_pat = [0, 0, 0, 0];
        st.lead = P_LEAD_SOFT;
        st.groove = GR_NONE;
        st.tex = K_WIND;
        st.stab_mask = 0;
        st.bright = 0.7;
        st.sc = 0.0;
        st.rev_rt = 6.0;
        st.rev_damp = 3500.0;
        st.rev_wet = 1.2;
        st.dly_steps = 4.0;
        st.dly_fb = 0.45;
        st.dly_wet = 0.6;
        self.style = st;
        *kit_id = 1;
    }

    fn write_melodies(&mut self, rng: &mut Rng) {
        let slow = matches!(self.style.profile, PR_TITRE | PR_CALM | PR_DRONE) || self.style.mel_rh == 2;
        let (a, b, rha, rhb) = if self.style.mel_rh == 1 {
            let a = rng.int(4) as usize;
            let b = (a + 1 + rng.int(3) as usize) % 4;
            (a, b, RH_EPIC[a], RH_EPIC[b])
        } else if slow {
            let a = rng.int(5) as usize;
            let b = (a + 1 + rng.int(4) as usize) % 5;
            (a, b, RH_SLOW[a], RH_SLOW[b])
        } else {
            let a = rng.int(8) as usize;
            let b = (a + 1 + rng.int(7) as usize) % 8;
            (a, b, RH_FAST[a], RH_FAST[b])
        };
        let _ = b;
        let mut ca = [0i32; 16];
        let mut cb = [0i32; 16];
        contour(rng, rha.len(), &mut ca);
        contour(rng, rhb.len(), &mut cb);
        let base = 60 + self.tonic;
        let mut cands = [0i32; 4];
        let mut nc = 0;
        for d in [2, 4, 7, 9] {
            let m = deg_midi(d, base, &self.mode);
            // the whole contour (-4..+6 degrees, +2 more in B) must stay inside 64..86
            if (66..=78).contains(&m) && deg_midi(d - 4, base, &self.mode) >= 63 && deg_midi(d + 8, base, &self.mode) <= 87 {
                cands[nc] = d;
                nc += 1;
            }
        }
        let anchor = if nc > 0 { cands[rng.int(nc as u32) as usize] } else { 4 };
        let seq = [1, -1, 2, -2][rng.int(4) as usize];
        self.rh_a = a as u8;
        self.con_a = ca;
        self.anchor_a = anchor;
        self.seq_a = seq;
        let spec = |r: &'static [(u8, u8)], c: &[i32; 16], p: Prog, an: i32, sq: i32, orn: bool, mode: [i8; 7], tonic: i32, bpc: u8, rng: &mut Rng| -> Melody {
            write_section(rng, &SecSpec { rhythm: r, contour: c, prog: &p, bpc, mode: &mode, tonic, anchor: an, seq: sq, ornament: orn })
        };
        self.mel[0] = spec(rha, &ca, self.progs[0], anchor, seq, false, self.mode, self.tonic, self.bpc, rng);
        self.mel[1] = spec(rha, &ca, self.progs[0], anchor, seq, true, self.mode, self.tonic, self.bpc, rng);
        self.mel[2] = spec(rhb, &cb, self.progs[1], anchor + 2, -seq, false, self.mode, self.tonic, self.bpc, rng);
    }

    fn refresh_variation(&mut self) {
        if self.scene == SC_FIN {
            return; // "fin" writes its melodies section by section
        }
        let slow = matches!(self.style.profile, PR_TITRE | PR_CALM | PR_DRONE) || self.style.mel_rh == 2;
        let rh = if self.style.mel_rh == 1 {
            RH_EPIC[self.rh_a as usize % 4]
        } else if slow {
            RH_SLOW[self.rh_a as usize % 5]
        } else {
            RH_FAST[self.rh_a as usize % 8]
        };
        let mut rng = self.rng;
        let ca = self.con_a;
        self.mel[1] = write_section(&mut rng, &SecSpec { rhythm: rh, contour: &ca, prog: &self.progs[0], bpc: self.bpc, mode: &self.mode, tonic: self.tonic, anchor: self.anchor_a, seq: self.seq_a, ornament: true });
        self.rng = rng;
    }

    // ------------------------------------------------------------ timing

    /// Samples until the next 16th at the given tempo rate.
    pub fn until_step(&self, rate: f32) -> usize {
        let n = self.pos / max(rate, 0.05);
        if n <= 0.0 {
            0
        } else {
            (n + 0.999) as usize
        }
    }
    /// Advance by `n` samples; true when a step is due.
    pub fn advance(&mut self, n: usize, rate: f32) -> bool {
        self.pos -= n as f32 * rate;
        self.pos <= 0.0001
    }
    fn next_len(&self) -> f32 {
        // swing delays the off-beat 16ths
        let sw = self.swing * self.spb;
        if self.st % 2 == 1 {
            self.spb + sw
        } else {
            self.spb - sw
        }
    }

    // ------------------------------------------------------------ arrangement

    fn auto_profile(&self) -> bool {
        matches!(self.style.profile, PR_TITRE | PR_HANGAR | PR_CALM | PR_DRONE | PR_FIN)
    }

    fn auto_tier(&self) -> u8 {
        let c0 = self.cycle == 0;
        let i = self.sec_i as usize & 3;
        match self.style.profile {
            PR_TITRE => {
                if c0 {
                    [0, 1, 2, 3][i]
                } else {
                    [1, 2, 2, 3][i]
                }
            }
            PR_HANGAR => {
                if c0 {
                    [1, 2, 3, 2][i]
                } else {
                    [2, 3, 2, 3][i]
                }
            }
            PR_CALM => {
                if c0 {
                    [0, 0, 1, 1][i]
                } else {
                    [1, 1, 0, 1][i]
                }
            }
            PR_FIN => self.fin_tier(),
            _ => 0,
        }
    }

    fn tier_from(&self, x: f32) -> u8 {
        const UP: [f32; 3] = [0.2, 0.45, 0.8];
        const DOWN: [f32; 3] = [0.15, 0.4, 0.74];
        let mut t = self.tier as usize;
        while t < 3 && x >= UP[t] {
            t += 1;
        }
        while t > 0 && x < DOWN[t - 1] {
            t -= 1;
        }
        t as u8
    }

    fn layers_for(&self, tier: u8) -> Layers {
        let mut l = Layers::default();
        l.pad = true;
        match self.style.profile {
            PR_GAME | PR_BOSS => {
                let boss = self.style.profile == PR_BOSS;
                l.bass = tier + 1;
                match tier {
                    0 => {
                        l.arp = if self.inten >= 0.08 { 1 } else { 0 };
                        l.bells = true;
                        l.tex = true;
                    }
                    1 => {
                        l.kick = if boss { 2 } else { 1 };
                        l.hats = 1;
                        l.arp = 1;
                        l.bells = !boss;
                        l.stabs = boss;
                        l.tex = true;
                    }
                    2 => {
                        l.kick = 2;
                        l.snare = true;
                        l.hats = 2;
                        l.perc = true;
                        l.arp = 2;
                        l.hook = true;
                        l.fills = true;
                        l.stabs = boss;
                    }
                    _ => {
                        l.kick = 2;
                        l.snare = true;
                        l.hats = 2;
                        l.ohat = true;
                        l.perc = true;
                        l.arp = 3;
                        l.lead = true;
                        l.stabs = true;
                        l.fills = true;
                    }
                }
            }
            PR_TITRE => {
                l.arp = if tier >= 2 { 2 } else { 1 };
                l.bass = if tier >= 1 { tier } else { 0 };
                l.bells = tier >= 1;
                l.kick = if tier >= 2 { 1 } else { 0 };
                l.snare = tier >= 2;
                l.hats = if tier >= 2 { 1 } else { 0 };
                l.hook = tier == 2;
                l.lead = tier >= 3;
                l.fills = tier >= 3;
            }
            PR_HANGAR => {
                l.bass = 1;
                l.stabs = true;
                l.tex = true;
                l.kick = if tier >= 2 { 2 } else { 0 };
                l.snare = tier >= 2;
                l.hats = if tier >= 2 { 1 } else { 0 };
                l.ohat = tier >= 3;
                l.lead = tier >= 3;
                l.bells = tier == 2;
            }
            PR_CALM => {
                l.arp = 1;
                l.bells = true;
                l.bass = if tier >= 1 { 1 } else { 0 };
                l.hook = tier >= 1;
            }
            PR_FIN => l = self.fin_layers(),
            _ => {
                l.bass = 1;
                l.tex = true;
                l.bells = true;
            }
        }
        if self.style.sx != 0 {
            self.layers_x(&mut l, tier);
        }
        if self.dream {
            l.kick = 0;
            l.snare = false;
            l.hats = 0;
            l.ohat = false;
            l.perc = false;
            l.lead = false;
            l.hook = false;
            l.stabs = self.style.profile == PR_HANGAR;
            l.fills = false;
            l.bass = l.bass.min(1);
            l.arp = l.arp.min(1);
            l.bells = true;
        }
        l
    }

    fn tier_level(&self) -> f32 {
        let t = self.tier as usize & 3;
        let g = self.style.gain;
        if self.dream {
            return 0.8 * g;
        }
        g * match self.style.profile {
            PR_GAME | PR_BOSS => [0.56, 0.71, 0.89, 1.0][t],
            PR_DRONE => 0.8,
            PR_FIN => [0.6, 0.75, 0.9, 1.0][t],
            _ => [0.78, 0.86, 0.94, 1.0][t],
        }
    }

    fn mel_index(&self) -> usize {
        if self.kind == 1 {
            2
        } else if self.sec_i == 1 {
            1
        } else {
            0
        }
    }

    fn bass_note(&self, root_rel: i32) -> i32 {
        let mut n = self.tonic + root_rel;
        let lo = self.style.bass_lo;
        while n < lo {
            n += 12;
        }
        while n >= lo + 12 {
            n -= 12;
        }
        n
    }

    fn next_chord(&self) -> Chord {
        let next_bar = self.bar_in as i32 + 1;
        if next_bar >= 8 {
            let ns = (self.sec_i as usize + 1) % 4;
            self.progs[self.form[ns] as usize][0]
        } else {
            self.progs[self.kind as usize][((next_bar / self.bpc as i32) % 4) as usize]
        }
    }

    fn bright(&self) -> f32 {
        self.style.bright * (0.75 + 0.5 * self.inten.min(1.0))
    }

    // ------------------------------------------------------------ the step

    /// One 16th note. `owner` is this composer's slot in the engine.
    pub fn step(&mut self, pool: &mut Pool, owner: u8) {
        let s = self.st;
        // note lengths are computed from this: stretched while time slows down
        let spb_nominal = self.spb;
        self.spb = spb_nominal / max(self.rate, 0.3);
        if s == 0 {
            self.bar_start(pool, owner);
        } else if s % 4 == 0 && self.dream != self.dream_seen && self.bar >= self.sting {
            // entering or leaving the upgrade choice: change the arrangement on the next beat
            self.layers = self.layers_for(self.tier);
            self.dream_seen = self.dream;
            self.lvl_t = self.tier_level();
            self.ctarget = if self.dream { 0.7 } else { [0.55, 0.75, 0.95, 1.15][self.tier as usize & 3] };
            if !self.dream {
                self.pads(pool, owner, true);
            }
        }
        if s % 4 == 0 && !self.auto_profile() && self.bar >= self.sting {
            self.beat_check(pool, owner, s);
        }
        if self.bar < self.sting {
            if self.scene == SC_VICTOIRE {
                self.sting_win(pool, owner, s);
            } else {
                self.sting_lose(pool, owner, s);
            }
        } else {
            self.drums(pool, owner, s);
            self.bass(pool, owner, s);
            self.arp(pool, owner, s);
            self.melody(pool, owner, s);
            self.bells(pool, owner, s);
            self.stabs(pool, owner, s);
            if self.style.sx != 0 {
                self.extras(pool, owner, s);
            }
            if self.scene == SC_DEFAITE {
                self.drone_bells(pool, owner, s);
            }
        }
        self.spb = spb_nominal;
        self.pos += self.next_len();
        self.st += 1;
        if self.st >= 16 {
            self.st = 0;
            self.bar += 1;
        }
    }

    fn beat_check(&mut self, pool: &mut Pool, owner: u8, s: u8) {
        let x = if self.style.profile == PR_BOSS { 0.35 + 0.65 * self.inten } else { self.inten };
        let t = self.tier_from(x).max(self.style.tier_lo);
        if t == self.tier {
            self.pending = NONE;
            return;
        }
        if self.pending == t {
            return;
        }
        self.pending = t;
        if t > self.tier && t >= 2 && s <= 8 && !self.dream && self.fill_from == NONE {
            // build into the next bar: snare roll, riser, filter opening
            let from = (s + 4).max(8);
            self.fill_from = from;
            self.fill_toms = self.style.fill_toms && t < 3;
            if t == 3 {
                let d = (16 - from) as f32 * self.spb / pool.sr;
                pool.drum(owner, T_FX, 2, K_RISER, 0.15, 0.0, &[300.0, 9000.0, d, 0.3, 110.0, 0.0]);
                self.ctarget = 1.35;
            }
        }
    }

    fn bar_start(&mut self, pool: &mut Pool, owner: u8) {
        let was = self.tier;
        if self.pending != NONE {
            self.tier = self.pending;
            self.pending = NONE;
        }
        let sbar = self.bar - self.sting;
        let mut section_start = false;
        if sbar >= 0 {
            let sb = sbar as u32;
            self.sec_i = ((sb / 8) % 4) as u8;
            self.kind = self.form[self.sec_i as usize];
            self.bar_in = (sb % 8) as u8;
            let cycle = sb / 32;
            if cycle != self.cycle {
                self.cycle = cycle;
                self.refresh_variation();
            }
            section_start = self.bar_in == 0;
            if self.scene == SC_FIN && section_start {
                self.fin_section(pool, owner, sb / 8);
            }
            if self.auto_profile() {
                self.tier = self.auto_tier();
            }
            self.chord = self.progs[self.kind as usize][((self.bar_in / self.bpc) % 4) as usize];
        }
        let drop_entry = self.tier == 3 && was < 3 && !self.auto_profile();
        self.layers = self.layers_for(self.tier);
        self.dream_seen = self.dream;
        self.lvl_t = self.tier_level();
        let l = self.layers;
        let mut ct = [0.55, 0.75, 0.95, 1.15][self.tier as usize & 3];
        if self.kind == 1 {
            ct += 0.08;
        }
        if self.dream {
            ct = 0.7;
        }
        if self.scene == SC_FIN {
            ct = self.fin_cut(ct);
        }
        self.ctarget = ct;
        // phrase-end fills
        self.fill_from = NONE;
        self.fill_toms = self.style.fill_toms;
        if l.fills && sbar >= 0 {
            if self.bar_in == 7 {
                self.fill_from = if self.tier >= 3 { 8 } else { 12 };
            } else if self.bar_in == 3 && self.tier >= 2 {
                self.fill_from = 14;
                self.fill_toms = false;
            }
        }
        if sbar >= 0 && self.bar_in == 7 && self.tier >= 2 && !self.dream && !self.auto_profile() {
            let next = self.form[(self.sec_i as usize + 1) % 4];
            if next != self.kind || self.sec_i == 3 {
                let d = 16.0 * self.spb / pool.sr;
                pool.drum(owner, T_FX, 2, K_RISER, 0.13, 0.0, &[300.0, 8000.0, d, 0.25, 110.0, 0.0]);
            }
        }
        let drums = l.kick > 0 || l.snare;
        if drums && sbar >= 0 && (section_start || drop_entry) && !self.dream && !(self.scene == SC_FIN && self.tier < 2) {
            self.crash(pool, owner, if drop_entry { 1.0 } else { 0.8 });
        }
        if drop_entry && !self.dream {
            pool.drum(owner, T_FX, 2, K_IMPACT, 0.3, 0.0, &[70.0, 32.0, 1.3, 0.5, 0.0, 0.0]);
        }
        if sbar >= 0 {
            self.pads(pool, owner, false);
        }
        self.texture(pool, owner);
    }

    fn crash(&mut self, pool: &mut Pool, owner: u8, vel: f32) {
        let dec = if self.style.groove == GR_CINE || self.style.groove == GR_EPIC { 2.2 } else { 1.6 };
        pool.drum(owner, T_CRASH, 2, K_CRASH, vel * self.kit.crash_g, 0.15, &[dec, 1.0, 0.0, 0.0, 0.0, 0.0]);
    }

    fn pads(&mut self, pool: &mut Pool, owner: u8, force: bool) {
        let l = self.layers;
        if !l.pad {
            if self.pad_on {
                pool.release(owner, T_PAD);
                pool.release(owner, T_PAD2);
                self.pad_on = false;
            }
            return;
        }
        if !force && self.pad_on && self.bar_in % self.bpc != 0 {
            return;
        }
        let mut v = [0i32; 5];
        let ch = if self.style.sx != 0 && self.chord.1 == Q_POW { (self.chord.0, Q_POW8) } else { self.chord };
        let k = voicing(&self.voicing, self.nv, ch, self.tonic, self.style.pad_center, &mut v);
        pool.release_except(owner, T_PAD, &v[..k]);
        let bright = self.style.bright;
        for &n in &v[..k] {
            if !pool.has_note(owner, T_PAD, n as f32) {
                pool.synth(owner, T_PAD, 6, self.style.pad, n as f32, 0.9, i32::MAX, 0.0, bright, 0.0);
            }
        }
        if self.style.pad2 != NONE {
            pool.release_except(owner, T_PAD2, &v[..k]);
            for &n in &v[..k] {
                if !pool.has_note(owner, T_PAD2, n as f32) {
                    pool.synth(owner, T_PAD2, 6, self.style.pad2, n as f32, 0.85, i32::MAX, 0.0, 1.0, 0.0);
                }
            }
        }
        self.voicing = v;
        self.nv = k;
        self.pad_on = true;
    }

    fn texture(&mut self, pool: &mut Pool, owner: u8) {
        let want = self.layers.tex && self.style.tex != 0;
        if want && !self.tex_on && self.style.sx != 0 {
            self.texture_x(pool, owner);
            self.tex_on = true;
        } else if want && !self.tex_on {
            if self.style.tex == K_CRACKLE {
                pool.drum(owner, T_TEX, 1, K_CRACKLE, 0.3, 0.0, &[9.0, 0.05, 0.0, 0.0, 0.0, 0.0]);
            } else {
                let g = if self.style.profile == PR_DRONE { 0.22 } else { 0.1 };
                pool.drum(owner, T_TEX, 1, K_WIND, g, 0.0, &[520.0, 3.0, 3.0, 0.0, 0.0, 0.0]);
            }
            self.tex_on = true;
        } else if !want && self.tex_on {
            pool.release(owner, T_TEX);
            self.tex_on = false;
        }
    }

    // ------------------------------------------------------------ drums

    fn drums(&mut self, pool: &mut Pool, owner: u8, s: u8) {
        if self.style.sx != 0 {
            self.drums_x(pool, owner, s);
            return;
        }
        let l = self.layers;
        let g = self.style.groove;
        let tier = self.tier;
        let bit = 1u16 << s;
        let k = self.kit;
        let in_fill = self.fill_from != NONE && s >= self.fill_from && (l.kick > 0 || l.snare);
        // hats keep going through fills
        let hat_mask: u16 = match l.hats {
            0 => 0,
            1 => {
                if g == GR_FOUR || g == GR_BOSS {
                    0x4444
                } else {
                    0x5555
                }
            }
            _ => 0xffff,
        };
        let ohat_mask: u16 = if l.ohat { 0x4444 } else { 0 };
        if ohat_mask & bit != 0 && !in_fill {
            pool.drum(owner, T_OHAT, 1, K_HAT, k.hat_g * 0.9, 0.2, &[k.hat_open, k.hat_tone, k.hat_hz, 0.0, 0.0, 0.0]);
        } else if hat_mask & bit != 0 {
            pool.choke(owner, T_OHAT);
            let acc = if s % 2 == 0 { 0.8 } else { 0.55 } + self.rng.f() * 0.12;
            let pan = if g == GR_LOFI { 0.25 } else { 0.18 };
            pool.drum(owner, T_HAT, 2, K_HAT, k.hat_g * acc * if in_fill { 0.7 } else { 1.0 }, pan, &[k.hat_dec, k.hat_tone, k.hat_hz, 0.0, 0.0, 0.0]);
        }
        if in_fill {
            let from = self.fill_from as f32;
            let u = (s as f32 - from) / max(16.0 - from, 1.0);
            if s == self.fill_from && s % 4 == 0 && l.kick > 0 {
                self.kick(pool, owner, 0.95);
            }
            if self.fill_toms {
                let base = mtof((36 + self.tonic.rem_euclid(12)) as f32) * 2.0;
                let f = base * (1.6 - 0.9 * u);
                pool.drum(owner, T_TOM, 3, K_TOM, k.tom_g * (0.6 + 0.4 * u), (0.4 - 0.8 * u) * 0.6, &[f, 0.32, 0.0, 0.0, 0.0, 0.0]);
            } else {
                let every = if self.fill_from >= 12 || tier >= 3 { 1 } else { 2 };
                if (s - self.fill_from) % every == 0 {
                    self.snare(pool, owner, 0.35 + 0.65 * u, false);
                }
            }
            return;
        }
        let kick_mask: u16 = match (l.kick, g) {
            (0, _) => 0,
            (_, GR_HALF) => {
                if tier >= 3 {
                    0x1111
                } else {
                    0x0401
                }
            }
            (_, GR_HALF_ALWAYS) => 0x0401,
            (_, GR_LOFI) => 0x0481,
            (1, _) => 0x0101,
            (_, GR_BREAK) => {
                if tier >= 3 {
                    0x1445
                } else {
                    0x0441
                }
            }
            (_, GR_BOSS) => {
                if tier >= 3 {
                    0x5111
                } else {
                    0x1111
                }
            }
            (_, GR_CINE) => {
                if tier >= 3 {
                    0x1111
                } else {
                    0x0101
                }
            }
            _ => 0x1111,
        };
        let snare_mask: u16 = if !l.snare {
            0
        } else {
            match g {
                GR_HALF => {
                    if tier >= 3 {
                        0x1010
                    } else {
                        0x0100
                    }
                }
                GR_HALF_ALWAYS => 0x0100,
                GR_CINE => {
                    if tier >= 3 {
                        0x1010
                    } else {
                        0x0100
                    }
                }
                _ => 0x1010,
            }
        };
        if kick_mask & bit != 0 {
            self.kick(pool, owner, ACC[s as usize]);
        }
        if snare_mask & bit != 0 {
            let v = 0.95 + self.rng.f() * 0.05;
            self.snare(pool, owner, v, true);
        }
        // ghost notes for the breakbeat
        if g == GR_BREAK && l.snare && (s == 7 || s == 15) && self.rng.chance(0.5) {
            self.snare(pool, owner, 0.28, false);
        }
        if l.perc {
            let pg = k.perc_g;
            match self.style.perc {
                PC_METAL => {
                    if 0x4848u16 & bit != 0 || (s == 13 && self.rng.chance(0.3)) {
                        let f = mtof((self.tonic.rem_euclid(12) + 84 + if self.rng.chance(0.5) { 7 } else { 0 }) as f32);
                        let pan = if s < 8 { -0.45 } else { 0.45 };
                        pool.drum(owner, T_PERC, 3, K_METAL, pg * (0.6 + 0.3 * self.rng.f()), pan, &[f, 1.41, 0.12, 2.5, 0.0, 0.0]);
                    }
                }
                PC_SHAKER => {
                    let acc = if s % 2 == 1 { 0.7 } else { 0.4 };
                    pool.drum(owner, T_PERC, 3, K_SHAKER, pg * acc, -0.3, &[0.05, 7000.0, 0.0, 0.0, 0.0, 0.0]);
                }
                PC_ANVIL => {
                    if 0x4040u16 & bit != 0 || (s % 2 == 1 && self.rng.chance(0.08)) {
                        let pan = self.rng.bi() * 0.5;
                        pool.drum(owner, T_PERC, 3, K_METAL, pg * 0.9, pan, &[mtof((self.tonic.rem_euclid(12) + 72) as f32), 2.76, 0.3, 5.0, 0.0, 0.0]);
                    }
                }
                PC_GLITCH => {
                    if s % 4 != 0 && self.rng.chance(0.3) {
                        let pan = self.rng.bi() * 0.7;
                        pool.drum(owner, T_PERC, 3, K_GLITCH, pg * 0.8, pan, &[2000.0 + 2000.0 * self.rng.f(), 0.006, 0.05, 0.0, 0.0, 0.0]);
                    }
                }
                _ => {}
            }
        }
        // cinematic toms on the last beat of every 4th bar
        if g == GR_CINE && tier >= 2 && self.bar_in % 4 == 3 && s >= 12 && self.fill_from == NONE {
            let base = mtof((36 + self.tonic.rem_euclid(12)) as f32) * 2.0;
            let f = base * [1.5, 1.25, 1.0, 0.75][(s - 12) as usize];
            pool.drum(owner, T_TOM, 3, K_TOM, k.tom_g * 0.8, 0.3 - 0.2 * (s - 12) as f32, &[f, 0.35, 0.0, 0.0, 0.0, 0.0]);
        }
    }

    fn kick(&mut self, pool: &mut Pool, owner: u8, vel: f32) {
        let k = self.kit;
        pool.drum(owner, T_KICK, 2, K_KICK, k.kick_g * vel, 0.0, &k.kick);
        self.duck_trig = true;
    }

    fn snare(&mut self, pool: &mut Pool, owner: u8, vel: f32, clap: bool) {
        let k = self.kit;
        let i = pool.drum(owner, T_SNARE, 3, K_SNARE, k.sn_g * vel, 0.0, &k.sn);
        pool.v[i].rev = k.sn_rev;
        if clap && k.clap_g > 0.0 {
            let i = pool.drum(owner, T_CLAP, 2, K_CLAP, k.clap_g * vel, 0.0, &[1150.0, 0.18, 0.45, 0.0, 0.0, 0.0]);
            pool.v[i].rev = k.sn_rev * 1.2;
        }
    }

    // ------------------------------------------------------------ pitched tracks

    fn bass(&mut self, pool: &mut Pool, owner: u8, s: u8) {
        let l = self.layers;
        if l.bass == 0 {
            return;
        }
        let pat = BASS_PATS[self.style.bass_pat[(l.bass as usize - 1) & 3] as usize];
        let c = pat[s as usize];
        if c == b'.' || c == b'-' {
            return;
        }
        let mut ties = 0;
        while (s as usize) + 1 + ties < 16 && pat[s as usize + 1 + ties] == b'-' {
            ties += 1;
        }
        let mut run = 1;
        while (s as usize) + run < 16 && (pat[s as usize + run] == b'.' || pat[s as usize + run] == b'-') {
            run += 1;
        }
        let gate = if ties > 0 { ((ties + 1) as f32 + 0.25) * self.spb } else { (run.min(2) as f32) * self.spb * 0.55 };
        // Les Glaces: a tonic pedal under the moving chords until the drop
        let root = if self.pedal() { self.bass_note(0) } else { self.bass_note(self.chord.0 as i32) };
        let note = match c {
            b'O' => root + 12,
            b'F' => root + 7,
            b'A' => {
                let nr = self.bass_note(self.next_chord().0 as i32);
                if nr == root {
                    root + 7
                } else if nr > root {
                    nr - 1
                } else {
                    nr + 1
                }
            }
            _ => root,
        };
        // dense patterns (rolling, gallop, pulse) play softer per note
        let dense = pat.iter().filter(|&&c| c != b'.' && c != b'-').count() >= 10;
        let vel = (ACC[s as usize] * 0.25 + 0.75) * if dense { 0.72 } else { 1.0 } * if self.style.profile == PR_DRONE { 0.6 } else if self.style.profile == PR_FIN { 0.6 } else { 1.0 };
        let mut bright = self.bright();
        if l.bass >= 4 {
            bright *= 1.3;
        } else if l.bass <= 1 {
            bright *= 0.7;
        }
        pool.release(owner, T_BASS);
        let from = self.last_bass;
        pool.synth(owner, T_BASS, 3, self.style.bass, note as f32, vel, gate as i32, 0.0, bright, from);
        self.last_bass = note as f32;
    }

    fn arp(&mut self, pool: &mut Pool, owner: u8, s: u8) {
        let l = self.layers;
        if l.arp == 0 {
            return;
        }
        let every = if l.arp >= 2 { 1 } else { 2 };
        if s % every != 0 {
            return;
        }
        let game = matches!(self.style.profile, PR_GAME | PR_BOSS);
        let dens = if game { clamp(0.5 + self.inten, 0.55, 1.0) } else { 1.0 };
        if s % 4 != 0 && self.rng.f() > dens {
            return;
        }
        let mut tones = [0i32; 8];
        let k = arp_tones(self.chord, self.tonic, self.style.arp_lo, &mut tones);
        let pat = ARP_PATS[self.style.arp_pat as usize % ARP_PATS.len()];
        let idx = pat[self.arp_i as usize % pat.len()] as usize % k;
        self.arp_i += 1;
        let mut note = tones[idx];
        if l.arp >= 3 && (self.bar_in / 2) % 2 == 1 && note + 12 <= 86 {
            note += 12;
        }
        let gl = self.style.glitch;
        if gl > 0.0 && self.rng.chance(gl * 0.4) {
            let up = self.rng.chance(0.5);
            if up && note + 12 <= 86 {
                note += 12;
            } else if !up && note - 12 >= 48 {
                note -= 12;
            }
        }
        let pan = if self.arp_i % 2 == 0 { -0.35 } else { 0.35 };
        let gate = (self.spb * every as f32 * 0.6) as i32;
        let vel = ACC[s as usize] * 0.35 + 0.65;
        let mut bright = self.bright();
        if gl > 0.0 {
            bright *= 0.6 + self.rng.f() * 1.0;
        }
        pool.synth(owner, T_ARP, 4, self.style.arp, note as f32, vel, gate, pan, bright, 0.0);
        // ratchets: repeat the note inside the step
        if gl > 0.0 && l.arp >= 2 && self.rng.chance(gl) {
            let reps = if self.rng.chance(0.4) { 2 } else { 1 };
            for r in 1..=reps {
                let d = (self.spb * r as f32 / (reps + 1) as f32) as u32;
                pool.later(d, owner, T_ARP, 4, self.style.arp, note as f32 + if r == 2 { 12.0 } else { 0.0 }, vel * 0.7, gate / 2, -pan, bright);
            }
        }
    }

    fn melody(&mut self, pool: &mut Pool, owner: u8, s: u8) {
        let l = self.layers;
        if !l.lead && !l.hook {
            return;
        }
        let at = self.bar_in as u32 * 16 + s as u32;
        let (mi, seg0) = if self.scene == SC_FIN {
            if self.fin_mi == NONE {
                return;
            }
            (self.fin_mi as usize, self.fin_seg0 as u32)
        } else {
            (self.mel_index(), 0)
        };
        let n = self.mel[mi].n as usize;
        for i in 0..n {
            let note = self.mel[mi].notes[i];
            if note.st as u32 != at || at / 32 < seg0 {
                continue;
            }
            let gate = (note.len as f32 * self.spb * 0.92) as i32;
            let p = note.pitch as f32;
            if l.lead {
                pool.choke(owner, T_LEAD);
                let from = self.last_lead;
                let b = self.bright();
                let lv = if self.scene == SC_FIN { self.fin_lv } else { 0.95 };
                pool.synth(owner, T_LEAD, 2, self.style.lead, p, lv, gate, 0.0, b, from);
                if self.style.lead2 {
                    pool.choke(owner, T_LEAD2);
                    pool.synth(owner, T_LEAD2, 2, self.style.lead, p - 12.0, 0.55, gate, 0.0, b * 0.8, from - 12.0);
                }
            } else {
                let seg = at / 32;
                if seg == 0 || seg == 2 {
                    let hp = self.style.hook;
                    let up = if (hp == P_BELL || hp_bell(hp)) && p + 12.0 <= 86.0 { 12.0 } else { 0.0 };
                    let g = if hp == P_BRASS || hp_held(hp) { gate } else { gate.min((self.spb * 3.0) as i32) };
                    pool.synth(owner, T_HOOK, 4, hp, p + up, 0.8, g, if i % 2 == 0 { -0.2 } else { 0.2 }, self.bright(), 0.0);
                }
            }
            self.last_lead = p;
        }
    }

    fn bells(&mut self, pool: &mut Pool, owner: u8, s: u8) {
        let l = self.layers;
        if !l.bells || l.lead {
            return;
        }
        let first = s == 0 && self.bar_in % 2 == 0;
        let second = s == 10 && self.rng.chance(0.3);
        if !(first || second) || (first && !self.rng.chance(0.85)) {
            return;
        }
        let mut tones = [0i32; 8];
        let k = arp_tones(self.chord, self.tonic, 69, &mut tones);
        let pick = [1usize, 2, 3, 2][self.rng.int(4) as usize] % k;
        let pan = self.rng.bi() * 0.5;
        let vel = if first { 0.75 } else { 0.5 };
        // Le Cimetière: the music box is slightly out of tune
        let det = if self.style.sx == X_GHOST { self.rng.bi() * 0.16 } else { 0.0 };
        pool.synth(owner, T_BELL, 6, self.style.bell, tones[pick] as f32 + det, vel, (self.spb * 6.0) as i32, pan, 1.0, 0.0);
    }

    fn drone_bells(&mut self, pool: &mut Pool, owner: u8, s: u8) {
        // sparse, distant minor-pentatonic notes
        if s % 4 != 0 || !self.rng.chance(0.18) {
            return;
        }
        const PENT: [i32; 5] = [0, 3, 5, 7, 10];
        let n = self.tonic + 72 + PENT[self.rng.int(5) as usize] + if self.rng.chance(0.3) { 12 } else { 0 };
        let pan = self.rng.bi() * 0.6;
        pool.synth(owner, T_BELL, 6, P_BELL, n as f32, 0.45, (self.spb * 8.0) as i32, pan, 0.8, 0.0);
    }

    fn stabs(&mut self, pool: &mut Pool, owner: u8, s: u8) {
        let l = self.layers;
        if self.style.sx == X_FORGE && l.stabs {
            self.riff(pool, owner, s);
            return;
        }
        if !l.stabs || self.style.stab_mask & (1u16 << s) == 0 || self.nv == 0 {
            return;
        }
        let p = self.style.stab;
        let len = if p == P_BRASS { 3.5 } else if p == P_EPIANO { if s == 0 { 5.5 } else { 3.5 } } else if self.style.sx != 0 { stab_len(p) } else { 1.5 };
        let gate = (self.spb * len) as i32;
        let up = if p == P_EPIANO { 0 } else { 12 };
        let vel = ACC[s as usize] * 0.3 + 0.7;
        let b = self.bright();
        // sectors 5..9: a new stab cuts the tail of the last one (polyphony)
        let maxv = if self.style.sx != 0 && p != P_EPIANO { 4 } else { 10 };
        for i in 0..self.nv {
            let n = self.voicing[i] + up;
            pool.synth(owner, T_STAB, maxv, p, n as f32, vel, gate, 0.0, b, 0.0);
        }
    }

    // ------------------------------------------------------------ stingers

    fn sting_win(&mut self, pool: &mut Pool, owner: u8, s: u8) {
        let t = self.tonic;
        let spb = self.spb;
        if self.bar == 0 {
            if s == 0 || s == 4 || s == 8 {
                let (root, q, steps) = match s {
                    0 => (8, Q_MAJ, 4.0),
                    4 => (10, Q_MAJ, 4.0),
                    _ => (0, Q_ADD9, 24.0),
                };
                let ch: Chord = (root as i8, q);
                let mut v = [0i32; 5];
                let k = voicing(&self.voicing, self.nv, ch, t, 64, &mut v);
                for &n in &v[..k] {
                    pool.synth(owner, T_STAB, 10, P_BRASS, n as f32, 0.9, (steps * spb) as i32, 0.0, 1.2, 0.0);
                }
                self.voicing = v;
                self.nv = k;
                let b = self.bass_note(root);
                pool.release(owner, T_BASS);
                pool.synth(owner, T_BASS, 2, P_BASS, b as f32, 0.9, (steps.min(12.0) * spb * 0.95) as i32, 0.0, 1.1, 0.0);
                // rising thirds on top: the fanfare
                let mut lead = t + root + 4;
                while lead < 72 {
                    lead += 12;
                }
                while lead >= 84 {
                    lead -= 12;
                }
                pool.choke(owner, T_LEAD);
                let from = self.last_lead;
                pool.synth(owner, T_LEAD, 2, P_LEAD, lead as f32, 0.9, (steps * spb * 0.95) as i32, 0.0, 1.15, from);
                self.last_lead = lead as f32;
                self.kick(pool, owner, 1.0);
                if s != 4 {
                    self.crash(pool, owner, 1.0);
                }
                if s == 8 {
                    pool.drum(owner, T_FX, 2, K_IMPACT, 0.4, 0.0, &[75.0, 34.0, 1.6, 0.45, 0.0, 0.0]);
                    self.chord = ch;
                    self.layers.pad = true;
                    self.pads(pool, owner, true);
                }
            }
            if (4..8).contains(&s) {
                let u = (s - 4) as f32 / 4.0;
                self.snare(pool, owner, 0.45 + 0.5 * u, false);
            }
            if s >= 8 {
                const UP: [i32; 8] = [0, 4, 7, 12, 16, 19, 24, 28];
                let n = t + 72 + UP[(s - 8) as usize];
                let pan = -0.5 + (s - 8) as f32 * 0.14;
                pool.synth(owner, T_BELL, 8, P_BELL, n as f32, 0.7, (spb * 8.0) as i32, pan, 1.0, 0.0);
            }
        } else if s == 0 {
            pool.synth(owner, T_BELL, 8, P_BELL, (t + 96) as f32, 0.55, (spb * 12.0) as i32, 0.3, 1.0, 0.0);
        }
    }

    fn sting_lose(&mut self, pool: &mut Pool, owner: u8, s: u8) {
        let t = self.tonic;
        let spb = self.spb;
        const CH: [Chord; 4] = [(0, Q_MIN), (8, Q_MAJ), (5, Q_MIN), (0, Q_MIN)];
        // the lament: 5 b6 5 4 b3 | 2 1
        const LINE: [(i32, u8, u8, i32); 7] = [(0, 0, 4, 7), (0, 4, 2, 8), (0, 6, 2, 7), (0, 8, 4, 5), (0, 12, 4, 3), (1, 0, 6, 2), (1, 8, 8, 0)];
        if s % 8 == 0 {
            let h = (self.bar * 2 + (s / 8) as i32) as usize & 3;
            self.chord = CH[h];
            self.layers.pad = true;
            self.pads(pool, owner, true);
            let b = self.bass_note(CH[h].0 as i32);
            pool.release(owner, T_BASS);
            pool.synth(owner, T_BASS, 2, P_BASS_SUB, b as f32, 0.6, (8.0 * spb) as i32, 0.0, 0.8, 0.0);
        }
        for &(b, st, len, semi) in LINE.iter() {
            if b == self.bar && st == s {
                let mut n = t + 72 + semi;
                while n > 81 {
                    n -= 12;
                }
                pool.choke(owner, T_LEAD);
                let from = self.last_lead;
                pool.synth(owner, T_LEAD, 2, P_LEAD_SOFT, n as f32, 0.9, (len as f32 * spb * 0.95) as i32, 0.0, 0.9, from);
                self.last_lead = n as f32;
            }
        }
        if self.bar == 0 && s == 0 {
            pool.drum(owner, T_FX, 2, K_IMPACT, 0.4, 0.0, &[60.0, 28.0, 2.5, 0.3, 0.0, 0.0]);
        }
        if self.bar == 1 && s == 8 {
            self.ptarget = 0.944; // tape slowing down: a semitone lower
            pool.drum(owner, T_TOM, 2, K_TOM, 0.3, 0.0, &[mtof((t.rem_euclid(12) + 36) as f32), 0.9, 0.0, 0.0, 0.0, 0.0]);
        }
    }
}
