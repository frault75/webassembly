//! Sectors 5..9, each harder than the last, each with its own colour for "secteur" and a more
//! intense version for its boss. Everything here is reached only when `style.sx` is set, so
//! sectors 0..4 and the other scenes never take these paths.
//!
//! 5 Les Glaces   cold minor, maj7#11 colours over a pulsing tonic pedal; glass, ice plucks, chimes
//! 6 La Forge     power chords and the tritone; distorted chugs, anvils, war drums, a march
//! 7 Le Cimetière the line cliché and diminished chords; dead organ, ghost choir, music box,
//!                theremin; a slow pulse that turns aggressive
//! 8 La Tempête   Phrygian psytrance at the highest tempo; zapping arps, stutters, risers, thunder
//! 9 Le Néant     heroic and tragic, two bars per chord; horns, choir, strings, taiko; the final
//!                boss adds the Architect's pipe organ

use super::*;

pub const X_ICE: u8 = 1;
pub const X_FORGE: u8 = 2;
pub const X_GHOST: u8 = 3;
pub const X_STORM: u8 = 4;
pub const X_VOID: u8 = 5;

// grooves (after comp.rs's GR_*)
pub const GR_ICE: u8 = 8;
pub const GR_MARCH: u8 = 9;
pub const GR_DIRGE: u8 = 10;
pub const GR_PSY: u8 = 11;
pub const GR_EPIC: u8 = 12;

// percussion (after comp.rs's PC_*)
const PC_CHIME: u8 = 5;
const PC_HAMMER: u8 = 6;
const PC_CREAK: u8 = 7;
const PC_ZAP: u8 = 8;
pub const PC_TAIKO: u8 = 9;

/// One-off events (hammer blows, thunder, tolls), apart from the riser and impact track.
pub const T_FX2: u8 = 19;

/// La Forge riffs: X accented chug, x palm-muted chug, '-' tie, '.' rest (one per tier).
static RIFFS: [&[u8; 16]; 4] = [b"X-------X-------", b"X..X..X.X..X..X.", b"X.xxX.x.X.xxX.x.", b"XxxXxxXxXxxXxxXx"];

pub fn kit_x(id: u8, fe: f32) -> Kit {
    match id {
        // Les Glaces: tight and crisp, a long snare tail, glassy hats
        6 => Kit { kick: [fe, 210.0, 0.024, 0.34, 0.22, 1.6], kick_g: 0.4, sn: [230.0, 0.06, 0.24, 0.75, 2400.0, 0.0], sn_g: 0.3, clap_g: 0.22, hat_dec: 0.03, hat_open: 0.26, hat_tone: 1.45, hat_hz: 12500.0, hat_g: 0.17, crash_g: 0.16, tom_g: 0.3, perc_g: 0.2, sn_rev: 0.55, tom_f: 2.0, tom_dec: 0.3 },
        // La Forge: driven kick, metallic snare, big low toms
        7 => Kit { kick: [fe, 280.0, 0.02, 0.34, 0.45, 4.0], kick_g: 0.33, sn: [165.0, 0.1, 0.22, 0.7, 950.0, 3.2], sn_g: 0.27, clap_g: 0.0, hat_dec: 0.045, hat_open: 0.28, hat_tone: 1.2, hat_hz: 8500.0, hat_g: 0.15, crash_g: 0.17, tom_g: 0.36, perc_g: 0.24, sn_rev: 0.3, tom_f: 1.0, tom_dec: 0.55 },
        // Le Cimetière: deep long kick, dark snare in a huge room
        8 => Kit { kick: [fe, 150.0, 0.04, 0.42, 0.08, 1.8], kick_g: 0.37, sn: [150.0, 0.16, 0.32, 0.62, 800.0, 1.2], sn_g: 0.34, clap_g: 0.12, hat_dec: 0.035, hat_open: 0.4, hat_tone: 0.85, hat_hz: 7000.0, hat_g: 0.12, crash_g: 0.17, tom_g: 0.4, perc_g: 0.22, sn_rev: 0.75, tom_f: 1.0, tom_dec: 0.6 },
        // La Tempête: short punchy kick with a hard click, snappy snare, bright hats
        9 => Kit { kick: [fe, 300.0, 0.018, 0.24, 0.4, 2.6], kick_g: 0.42, sn: [205.0, 0.07, 0.17, 0.72, 1900.0, 0.6], sn_g: 0.32, clap_g: 0.24, hat_dec: 0.028, hat_open: 0.22, hat_tone: 1.3, hat_hz: 11500.0, hat_g: 0.19, crash_g: 0.18, tom_g: 0.3, perc_g: 0.22, sn_rev: 0.3, tom_f: 2.0, tom_dec: 0.25 },
        // Le Néant: cinematic and huge
        _ => Kit { kick: [fe, 170.0, 0.035, 0.46, 0.2, 2.0], kick_g: 0.37, sn: [175.0, 0.16, 0.33, 0.62, 1100.0, 1.2], sn_g: 0.32, clap_g: 0.2, hat_dec: 0.05, hat_open: 0.36, hat_tone: 1.0, hat_hz: 9500.0, hat_g: 0.14, crash_g: 0.22, tom_g: 0.4, perc_g: 0.2, sn_rev: 0.55, tom_f: 1.0, tom_dec: 0.45 },
    }
}

/// Hooks played an octave up, like the bell.
pub fn hp_bell(p: u8) -> bool {
    matches!(p, P_GLASS_BELL | P_ANVIL | P_MUSICBOX)
}
/// Hooks that hold their whole note, like the brass.
pub fn hp_held(p: u8) -> bool {
    matches!(p, P_HORN | P_ORGAN_GHOST | P_ORGAN_PIPE | P_LEAD_GHOST)
}
/// Chord stab length in 16ths.
pub fn stab_len(p: u8) -> f32 {
    match p {
        P_ORGAN_GHOST | P_ORGAN_PIPE | P_CHOIR_BIG => 3.5,
        P_ICE_PLUCK => 1.0,
        P_STAB => 1.2,
        _ => 1.5,
    }
}

impl Comp {
    pub(super) fn setup_game_x(&mut self, rng: &mut Rng, boss: bool, kit_id: &mut u8) {
        let i = (self.sector as usize).clamp(5, 9) - 5;
        const TONICS: [[i32; 4]; 5] = [[4, 6, 8, 1], [2, 4, 1, 11], [9, 10, 7, 11], [5, 6, 8, 3], [0, 2, 3, 7]];
        self.tonic = TONICS[i][rng.int(4) as usize];
        let base = if boss { [136.0, 138.0, 142.0, 152.0, 148.0][i] } else { [126.0, 128.0, 132.0, 146.0, 136.0][i] };
        self.bpm = base + rng.int(3) as f32 - 1.0;
        let mut st = STYLE0;
        st.sx = i as u8 + 1;
        match i {
            0 => {
                // Les Glaces: crystalline and cold; the pedal keeps the tension under the beauty
                if boss {
                    self.mode = HARMONIC;
                    self.progs = [P_ICE_BOSS[rng.int(3) as usize], P_ICE_BOSS_B[rng.int(2) as usize]];
                    st.bass_pat = [2, 4, 3, 9];
                    st.stab = P_STAB;
                    st.sc = 0.75;
                } else {
                    self.mode = AEOLIAN;
                    self.progs = [P_ICE[rng.int(4) as usize], P_ICE_B[rng.int(3) as usize]];
                    st.bass_pat = [0, 2, 4, 3];
                    st.stab = P_ICE_PLUCK;
                    st.sc = 0.6;
                }
                st.pad = P_ICE_PAD;
                st.pad2 = P_GLASS_PAD;
                st.pad_center = 64;
                st.bass = P_BASS_PULSE;
                st.arp = P_ICE_PLUCK;
                st.arp_pat = [1, 5, 2][rng.int(3) as usize];
                st.arp_lo = 69;
                st.lead = P_LEAD_ICE;
                st.hook = P_GLASS_BELL;
                st.bell = P_GLASS_BELL;
                st.stab_mask = 0x0909;
                st.groove = GR_ICE;
                st.perc = PC_CHIME;
                st.tex = K_WIND;
                st.bright = 1.1;
                st.rev_rt = 4.6;
                st.rev_damp = 9000.0;
                st.rev_wet = 1.1;
                st.dly_steps = 3.0;
                st.dly_fb = 0.5;
                st.dly_wet = 1.0;
                *kit_id = 6;
            }
            1 => {
                // La Forge: power chords chugging with the bass, anvils, war drums
                if boss {
                    self.mode = HARMONIC;
                    self.progs = [P_FORGE_BOSS[rng.int(3) as usize], P_FORGE_BOSS_B[rng.int(2) as usize]];
                    st.sc = 0.6;
                    st.gain = 0.92;
                } else {
                    self.mode = AEOLIAN;
                    self.progs = [P_FORGE[rng.int(4) as usize], P_FORGE_B[rng.int(3) as usize]];
                    st.sc = 0.5;
                }
                st.pad = P_PAD_DARK;
                st.pad_center = 57;
                st.bass = P_BASS_FORGE;
                st.bass_pat = [1, 13, 14, 9];
                st.bass_lo = 26;
                st.arp_pat = rng.int(3) as u8;
                st.lead = P_LEAD_FORGE;
                st.hook = P_ANVIL;
                st.bell = P_ANVIL;
                st.stab = P_GRIND;
                st.groove = GR_MARCH;
                st.perc = PC_HAMMER;
                st.tex = K_CRACKLE;
                st.bright = 0.85;
                st.fill_toms = true;
                st.rev_rt = 2.2;
                st.rev_damp = 3200.0;
                st.rev_wet = 0.7;
                st.dly_steps = 2.0;
                st.dly_fb = 0.25;
                st.dly_wet = 0.5;
                *kit_id = 7;
            }
            2 => {
                // Le Cimetière: haunted; the boss is the ghost battleship
                if boss {
                    self.mode = HARMONIC;
                    self.progs = [P_GHOST_BOSS[rng.int(3) as usize], P_GHOST_BOSS_B[rng.int(2) as usize]];
                    st.bass_pat = [12, 7, 6, 9];
                    st.stab = P_BRASS;
                    st.stab_mask = 0x0101;
                    st.lead2 = true;
                    st.sc = 0.65;
                    st.gain = 0.92;
                } else {
                    self.mode = AEOLIAN;
                    self.progs = [P_GHOST[rng.int(3) as usize], P_GHOST_B[rng.int(3) as usize]];
                    st.bass_pat = [0, 12, 7, 6];
                    st.stab = P_ORGAN_GHOST;
                    st.stab_mask = 0x0001;
                    st.mel_rh = 2;
                    st.wobble = 1.0;
                    st.sc = 0.45;
                }
                st.pad = P_ORGAN_GHOST;
                st.pad2 = P_CHOIR_GHOST;
                st.pad_center = 58;
                st.bass = P_BASS_GHOST;
                st.arp = P_MUSICBOX;
                st.arp_pat = [0, 1, 4][rng.int(3) as usize];
                st.arp_lo = 72;
                st.lead = P_LEAD_GHOST;
                st.hook = P_ORGAN_GHOST;
                st.bell = P_MUSICBOX;
                st.groove = GR_DIRGE;
                st.perc = PC_CREAK;
                st.tex = K_WIND;
                st.bright = 0.8;
                st.fill_toms = true;
                st.rev_rt = 6.5;
                st.rev_damp = 3200.0;
                st.rev_wet = 1.3;
                st.dly_steps = 4.0;
                st.dly_fb = 0.45;
                st.dly_wet = 0.7;
                *kit_id = 8;
            }
            3 => {
                // La Tempête: electric and relentless
                if boss {
                    self.mode = HARMONIC;
                    self.progs = [P_STORM_BOSS[rng.int(3) as usize], P_STORM_BOSS_B[rng.int(2) as usize]];
                    st.bass_pat = [3, 5, 5, 6];
                    st.sc = 0.85;
                } else {
                    self.mode = PHRYGIAN;
                    self.progs = [P_STORM[rng.int(4) as usize], P_STORM_B[rng.int(2) as usize]];
                    st.bass_pat = [1, 3, 5, 5];
                    st.sc = 0.8;
                }
                st.pad = P_PAD_STORM;
                st.bass = P_BASS_ROLL;
                st.arp = P_ARP_ZAP;
                st.arp_pat = [2, 3, 4][rng.int(3) as usize];
                st.arp_lo = 60;
                st.glitch = 0.35;
                st.lead = P_LEAD_STORM;
                st.hook = P_PLUCK;
                st.bell = P_BELL;
                st.stab = P_STAB;
                st.stab_mask = 0x9249;
                st.groove = GR_PSY;
                st.perc = PC_ZAP;
                st.tex = K_CRACKLE;
                st.bright = 1.05;
                st.rev_rt = 1.6;
                st.rev_damp = 7500.0;
                st.rev_wet = 0.6;
                st.dly_steps = 3.0;
                st.dly_fb = 0.4;
                st.dly_wet = 0.8;
                *kit_id = 9;
            }
            _ => {
                // Le Néant: epic and grand; L'Architecte, the final boss, plays the pipe organ
                if boss {
                    self.mode = HARMONIC;
                    self.progs = [P_VOID_BOSS[rng.int(4) as usize], P_VOID_BOSS_B[rng.int(3) as usize]];
                    st.pad = P_ORGAN_PIPE;
                    st.lead = P_LEAD;
                    st.stab_mask = 0x0109;
                    st.bass_pat = [11, 8, 10, 6];
                    st.sc = 0.6;
                } else {
                    self.mode = AEOLIAN;
                    self.progs = [P_VOID[rng.int(4) as usize], P_VOID_B[rng.int(3) as usize]];
                    self.bpc = 2;
                    st.pad = P_PAD;
                    st.lead = P_HORN;
                    st.stab_mask = 0x0101;
                    st.bass_pat = [0, 11, 8, 10];
                    st.mel_rh = 1;
                    st.sc = 0.5;
                }
                st.gain = 0.85;
                st.pad2 = P_CHOIR_BIG;
                st.bass = P_BASS;
                st.arp = P_SPICCATO;
                st.arp_pat = [0, 3, 1][rng.int(3) as usize];
                st.arp_lo = 55;
                st.lead2 = true;
                st.hook = P_HORN;
                st.bell = P_BELL;
                st.stab = P_BRASS;
                st.groove = GR_EPIC;
                st.perc = PC_TAIKO;
                st.tex = K_WIND;
                st.fill_toms = true;
                st.rev_rt = 4.8;
                st.rev_damp = 5000.0;
                st.rev_wet = 1.15;
                st.dly_steps = 4.0;
                st.dly_fb = 0.35;
                st.dly_wet = 0.6;
                *kit_id = 10;
            }
        }
        if boss {
            st.profile = PR_BOSS;
            st.tier_lo = 1;
            st.bright *= 1.08;
            st.rev_wet *= 0.85;
        }
        self.style = st;
    }

    /// Les Glaces: the bass holds the tonic under the chords until the drop.
    pub(super) fn pedal(&self) -> bool {
        self.style.sx == X_ICE && self.tier < 3
    }

    pub(super) fn layers_x(&self, l: &mut Layers, tier: u8) {
        match self.style.sx {
            X_ICE => {
                // the shimmer is there from the first bar; ice crystals join with the beat
                l.arp = l.arp.max(1);
                if tier >= 1 {
                    l.perc = true;
                }
            }
            X_FORGE => {
                // riffs instead of arpeggios; the anvils start with the beat
                l.arp = 0;
                if tier >= 1 {
                    l.perc = true;
                    l.stabs = true;
                }
            }
            X_GHOST => {
                // a slow pulse alone at first; the drums and the bass double at the top tier while
                // the music box keeps its lullaby tempo
                l.arp = l.arp.min(1);
                if tier == 1 {
                    l.hats = 0;
                }
                if tier == 2 {
                    l.hats = l.hats.min(1);
                }
                if tier >= 1 {
                    l.perc = true;
                }
            }
            X_STORM => {
                if tier >= 1 {
                    l.hats = 2;
                }
                if tier >= 2 {
                    l.ohat = true;
                    l.stabs = true;
                }
            }
            X_VOID => {
                if tier >= 2 {
                    l.stabs = true;
                }
            }
            _ => {}
        }
    }

    pub(super) fn texture_x(&mut self, pool: &mut Pool, owner: u8) {
        match self.style.sx {
            // icy whistling wind
            X_ICE => {
                pool.drum(owner, T_TEX, 2, K_WIND, 0.06, 0.0, &[2300.0, 3.0, 3.0, 0.0, 0.0, 0.0]);
            }
            // the furnace: fire crackle
            X_FORGE => {
                pool.drum(owner, T_TEX, 2, K_CRACKLE, 0.34, 0.0, &[24.0, 0.07, 0.0, 0.0, 0.0, 0.0]);
            }
            // static and storm wind
            X_STORM => {
                pool.drum(owner, T_TEX, 2, K_CRACKLE, 0.36, 0.0, &[40.0, 0.09, 0.0, 0.0, 0.0, 0.0]);
                pool.drum(owner, T_TEX, 2, K_WIND, 0.08, 0.0, &[900.0, 2.0, 2.0, 0.0, 0.0, 0.0]);
            }
            // a hollow wreck / the void
            X_GHOST => {
                pool.drum(owner, T_TEX, 2, K_WIND, 0.18, 0.0, &[330.0, 4.0, 4.0, 0.0, 0.0, 0.0]);
            }
            _ => {
                pool.drum(owner, T_TEX, 2, K_WIND, 0.15, 0.0, &[240.0, 4.0, 4.0, 0.0, 0.0, 0.0]);
            }
        }
    }

    fn tom_x(&mut self, pool: &mut Pool, owner: u8, track: u8, mul: f32, vel: f32, pan: f32) {
        let k = self.kit;
        let f = mtof((36 + self.tonic.rem_euclid(12)) as f32) * k.tom_f * mul;
        let max = if track == T_PERC { 2 } else { 3 };
        pool.drum(owner, track, max, K_TOM, k.tom_g * vel, pan, &[f, k.tom_dec, 0.0, 0.0, 0.0, 0.0]);
    }

    pub(super) fn drums_x(&mut self, pool: &mut Pool, owner: u8, s: u8) {
        let l = self.layers;
        let g = self.style.groove;
        let tier = self.tier;
        let bit = 1u16 << s;
        let k = self.kit;
        let boss = self.style.profile == PR_BOSS;
        let half = (self.spb * 0.5) as u32;
        let in_fill = self.fill_from != NONE && s >= self.fill_from && (l.kick > 0 || l.snare);
        // La Tempête: the last beat of every fourth bar stutters
        let stutter = g == GR_PSY && tier >= 2 && l.snare && self.bar_in % 4 == 3 && s >= 12 && self.fill_from == NONE;
        // ---- hats (they keep going through fills)
        let hat_mask: u16 = match (l.hats, g) {
            (0, _) => 0,
            (1, GR_PSY) => 0xffff,
            (1, _) => 0x5555,
            (_, GR_MARCH) | (_, GR_DIRGE) | (_, GR_EPIC) => {
                if tier >= 3 {
                    0xffff
                } else {
                    0x5555
                }
            }
            _ => 0xffff,
        };
        let ohat_mask: u16 = if l.ohat && g != GR_MARCH { 0x4444 } else { 0 };
        let hp = [k.hat_dec, k.hat_tone, k.hat_hz, 0.0, 0.0, 0.0];
        if ohat_mask & bit != 0 && !in_fill && !stutter {
            pool.drum(owner, T_OHAT, 1, K_HAT, k.hat_g * 0.9, 0.2, &[k.hat_open, k.hat_tone, k.hat_hz, 0.0, 0.0, 0.0]);
        } else if hat_mask & bit != 0 {
            pool.choke(owner, T_OHAT);
            let acc = if s % 2 == 0 { 0.8 } else { 0.55 } + self.rng.f() * 0.12;
            let v = k.hat_g * acc * if in_fill { 0.7 } else { 1.0 };
            pool.drum(owner, T_HAT, 2, K_HAT, v, 0.18, &hp);
            // Les Glaces: 32nd rolls into every other bar
            if g == GR_ICE && tier >= 2 && s >= 14 && self.bar_in % 2 == 1 {
                pool.later_drum(half, owner, T_HAT, 2, K_HAT, v * 0.8, -0.18, &hp);
            }
        }
        if in_fill {
            let from = self.fill_from as f32;
            let u = (s as f32 - from) / max(16.0 - from, 1.0);
            if s == self.fill_from && s % 4 == 0 && l.kick > 0 {
                self.kick(pool, owner, 0.95);
            }
            if self.fill_toms {
                self.tom_x(pool, owner, T_TOM, 1.6 - 0.9 * u, 0.6 + 0.4 * u, (0.4 - 0.8 * u) * 0.6);
            } else {
                let every = if self.fill_from >= 12 || tier >= 3 { 1 } else { 2 };
                if (s - self.fill_from) % every == 0 {
                    self.snare(pool, owner, 0.35 + 0.65 * u, false);
                    if g == GR_PSY && every == 1 {
                        pool.later_drum(half, owner, T_SNARE, 3, K_SNARE, k.sn_g * (0.3 + 0.6 * u), 0.0, &k.sn);
                    }
                }
            }
            return;
        }
        if stutter {
            // 32nd snares climbing in pitch, a zap on top
            let u = (s - 12) as f32 / 4.0;
            if s == 12 {
                self.kick(pool, owner, 0.9);
                pool.drum(owner, T_PERC, 3, K_GLITCH, k.perc_g * 0.9, self.rng.bi() * 0.6, &[3000.0, 0.003, 0.25, 0.0, 0.0, 0.0]);
            }
            let mut sp = k.sn;
            sp[0] *= 1.0 + 0.5 * u;
            self.snare(pool, owner, 0.4 + 0.45 * u, s == 15);
            sp[0] *= 1.12;
            pool.later_drum(half, owner, T_SNARE, 3, K_SNARE, k.sn_g * (0.45 + 0.45 * u), 0.0, &sp);
            return;
        }
        // ---- kick and snare grids
        let (km, sm): (u16, u16) = match (g, boss, tier) {
            (GR_ICE, false, 0..=1) => (0x0401, 0),
            (GR_ICE, false, 2) => (0x0421, 0x0100),
            (GR_ICE, false, _) => (0x1111, 0x1010),
            (GR_ICE, true, 0..=1) => (0x0421, 0),
            (GR_ICE, true, 2) => (0x1111, 0x0100),
            (GR_ICE, true, _) => (0x1191, 0x1010),
            (GR_MARCH, false, 0..=1) => (0x0101, 0),
            (GR_MARCH, false, 2) => (0x1111, 0x1010),
            (GR_MARCH, false, _) => (0x5555 | if self.bar_in % 2 == 1 { 0xe000 } else { 0 }, 0x1010),
            (GR_MARCH, true, 0..=1) => (0x1111, 0),
            (GR_MARCH, true, 2) => (0x5555, 0x1010),
            (GR_MARCH, true, _) => (0x5555 | 0xe0e0, 0x1010),
            (GR_DIRGE, false, 0..=1) => (0x0101, 0),
            (GR_DIRGE, false, 2) => (0x0401, 0x0100),
            (GR_DIRGE, false, _) => (0x1991, 0x1010),
            (GR_DIRGE, true, 0..=1) => (0x0401, 0),
            (GR_DIRGE, true, 2) => (0x1111, 0x0100),
            (GR_DIRGE, true, _) => (0x5dd5, 0x1010),
            (GR_PSY, false, 0..=1) => (0x0101, 0),
            (GR_PSY, _, _) => (0x1111, 0x1010),
            (GR_EPIC, false, 0..=1) => (0x0101, 0),
            (GR_EPIC, false, 2) => (0x0041, 0x0100),
            (GR_EPIC, false, _) => (0x1111, 0x1010),
            (GR_EPIC, true, 0..=1) => (0x0041, 0),
            (GR_EPIC, true, 2) => (0x1111, 0x0100),
            (GR_EPIC, true, _) => (0x1515, 0x1010),
            (GR_SOFT, _, _) => (0x0001, 0),
            _ => (0x1111, 0x1010),
        };
        let km = if l.kick > 0 { km } else { 0 };
        let sm = if l.snare { sm } else { 0 };
        if km & bit != 0 {
            self.kick(pool, owner, ACC[s as usize] * if g == GR_SOFT { 0.5 } else { 1.0 });
        }
        if sm & bit != 0 {
            let v = 0.95 + self.rng.f() * 0.05;
            self.snare(pool, owner, v, true);
        } else if l.snare {
            // ghost notes and drags
            let ghost = match g {
                GR_MARCH => {
                    if (s == 3 || s == 11) && self.rng.chance(0.6) {
                        0.22
                    } else if tier >= 3 && self.bar_in % 2 == 1 && s >= 14 {
                        0.3 + 0.15 * (s - 14) as f32
                    } else {
                        0.0
                    }
                }
                GR_DIRGE if tier >= 3 && (s == 7 || s == 15) && self.rng.chance(0.5) => 0.25,
                GR_ICE if tier >= 3 && s == 15 && self.rng.chance(0.3) => 0.2,
                _ => 0.0,
            };
            if ghost > 0.0 {
                self.snare(pool, owner, ghost, false);
            }
        }
        // La Forge: war drums
        if g == GR_MARCH && tier >= 2 && l.kick > 0 {
            if s == 6 || (tier >= 3 && self.bar_in % 2 == 1 && s == 14) {
                self.tom_x(pool, owner, T_TOM, 1.0, 0.8, 0.3);
            } else if s == 7 || (tier >= 3 && self.bar_in % 2 == 1 && s == 15) {
                self.tom_x(pool, owner, T_TOM, 0.75, 0.95, -0.3);
            }
        }
        if l.perc {
            self.perc_x(pool, owner, s);
        }
    }

    /// A metal hit from phase zero (drum voices otherwise inherit the phases left in their slot,
    /// which differ between the SIMD and scalar builds).
    fn metal(pool: &mut Pool, owner: u8, vel: f32, pan: f32, p: &[f32; 6]) {
        let i = pool.drum(owner, T_PERC, 3, K_METAL, vel, pan, p);
        pool.v[i].ph = [0.0; 8];
    }

    fn perc_x(&mut self, pool: &mut Pool, owner: u8, s: u8) {
        let k = self.kit;
        let pg = k.perc_g;
        let tier = self.tier;
        let pc = self.tonic.rem_euclid(12);
        match self.style.perc {
            PC_CHIME => {
                // ice crystals: high chord tones on the off-16ths
                if s % 2 == 1 && self.rng.chance(0.14 + 0.07 * tier as f32) {
                    let mut tones = [0i32; 8];
                    let n = arp_tones(self.chord, self.tonic, 86, &mut tones);
                    let f = mtof(tones[self.rng.int(n.min(4) as u32) as usize] as f32);
                    let pan = self.rng.bi() * 0.8;
                    Self::metal(pool, owner, pg * (0.35 + 0.2 * self.rng.f()), pan, &[f, 3.0, 0.45, 1.0, 0.0, 0.0]);
                }
            }
            PC_HAMMER => {
                // the smith: a blow on the backbeat, then the hammer bouncing on the anvil
                let f = mtof((pc + 72) as f32);
                let blow = s == 4 || s == 12 || (self.style.profile == PR_BOSS && tier >= 3 && s == 0);
                if blow {
                    let pan = if s == 4 { -0.3 } else { 0.3 };
                    Self::metal(pool, owner, pg * 0.9, pan, &[f, 2.76, 0.35, 5.0, 0.0, 0.0]);
                } else if tier >= 2 && (s == 6 || s == 7 || s == 14 || s == 15) {
                    let v = if s % 2 == 0 { 0.45 } else { 0.3 };
                    Self::metal(pool, owner, pg * v, self.rng.bi() * 0.3, &[f, 2.76, 0.15, 2.5, 0.0, 0.0]);
                }
            }
            PC_CREAK => {
                // the wreck: sparse low metal, slightly detuned; chains at the top tier
                if s % 2 == 1 && self.rng.chance(0.04 + 0.03 * tier as f32) {
                    let iv = [0, 7, 12][self.rng.int(3) as usize];
                    let f = mtof((pc + 48 + iv) as f32) * (1.0 + 0.02 * self.rng.bi());
                    Self::metal(pool, owner, pg * (0.5 + 0.3 * self.rng.f()), self.rng.bi() * 0.8, &[f, 1.414, 0.8, 3.5, 0.0, 0.0]);
                }
                if tier >= 3 && (s == 6 || s == 14) {
                    let f = mtof((pc + 60) as f32);
                    Self::metal(pool, owner, pg * 0.6, if s == 6 { -0.4 } else { 0.4 }, &[f, 2.76, 0.35, 4.0, 0.0, 0.0]);
                }
            }
            PC_ZAP => {
                // electricity: bit-crushed zaps between the beats
                if s % 4 != 0 && self.rng.chance(0.24 + 0.08 * tier as f32) {
                    let f = 2500.0 + 5000.0 * self.rng.f();
                    pool.drum(owner, T_PERC, 3, K_GLITCH, pg * 0.65, self.rng.bi() * 0.8, &[f, 0.004, 0.04, 0.0, 0.0, 0.0]);
                }
            }
            PC_SOFT => {
                // "fin": a soft shaker on the off-beats
                if s % 4 == 2 || (s % 2 == 1 && self.rng.chance(0.3)) {
                    let v = if s % 4 == 2 { 0.4 } else { 0.2 };
                    pool.drum(owner, T_PERC, 3, K_SHAKER, pg * v, -0.3, &[0.05, 6500.0, 0.0, 0.0, 0.0, 0.0]);
                }
            }
            PC_TAIKO => {
                // taiko ensemble: 3-3-2 ostinato, denser at the top
                let mask: u16 = if tier >= 3 { 0xc24d } else { 0xc249 };
                if tier >= 2 && mask & (1u16 << s) != 0 {
                    let low = s == 0 || s == 8;
                    let mul = if low { 0.62 } else if s >= 14 { 0.95 } else { 0.8 };
                    let vel = if low { 0.5 } else { 0.28 + 0.08 * self.rng.f() };
                    let pan = if s % 2 == 0 { -0.25 } else { 0.25 };
                    self.tom_x(pool, owner, T_PERC, mul, vel, pan);
                }
            }
            _ => {}
        }
    }

    /// La Forge: power chords (root, fifth, octave on accents) in unison with the bass riff.
    pub(super) fn riff(&mut self, pool: &mut Pool, owner: u8, s: u8) {
        let pat = RIFFS[(self.tier as usize).min(3)];
        let c = pat[s as usize];
        if c == b'.' || c == b'-' {
            return;
        }
        let mut ties = 0;
        while (s as usize) + 1 + ties < 16 && pat[s as usize + 1 + ties] == b'-' {
            ties += 1;
        }
        let accent = c == b'X';
        let spb = self.spb;
        let gate = if ties > 0 { (ties + 1) as f32 * spb } else if accent { spb * 0.9 } else { spb * 0.45 };
        let root = self.bass_note(self.chord.0 as i32) + 12;
        let vel = if accent { 1.0 } else { 0.62 } * (ACC[s as usize] * 0.2 + 0.8);
        let b = self.bright();
        pool.release(owner, T_STAB);
        pool.synth(owner, T_STAB, 6, P_GRIND, root as f32, vel, gate as i32, -0.3, b, 0.0);
        pool.synth(owner, T_STAB, 6, P_GRIND, (root + 7) as f32, vel * 0.85, gate as i32, 0.3, b, 0.0);
        if accent {
            pool.synth(owner, T_STAB, 6, P_GRIND, (root + 12) as f32, vel * 0.6, gate as i32, 0.0, b, 0.0);
        }
    }

    /// One-off events: hammer blows, tolls, thunder, risers, booms.
    pub(super) fn extras(&mut self, pool: &mut Pool, owner: u8, s: u8) {
        if self.dream || self.bar < self.sting {
            return;
        }
        let tier = self.tier;
        let boss = self.style.profile == PR_BOSS;
        let drums = self.layers.kick > 0 || self.layers.snare;
        let pc = self.tonic.rem_euclid(12);
        match self.style.sx {
            X_FORGE => {
                // Le Titan: the giant hammer falls, steam escapes
                let every = if boss { if tier >= 3 { 1 } else { 2 } } else { 4 };
                let on = if boss { tier >= 2 } else { tier >= 3 };
                if on && drums && s == 0 && self.bar_in % every == 0 {
                    pool.drum(owner, T_FX2, 2, K_IMPACT, 0.2, 0.0, &[110.0, 38.0, 0.9, 0.5, 0.0, 0.0]);
                    if boss {
                        pool.later_drum((self.spb * 3.0) as u32, owner, T_FX2, 2, K_SHAKER, self.kit.perc_g * 0.55, 0.35, &[0.45, 4200.0, 0.0, 0.0, 0.0, 0.0]);
                    }
                }
            }
            X_GHOST => {
                // the funeral toll
                let every = if boss { 1 } else { 2 };
                if s == 0 && tier <= 2 && self.bar_in % every == 0 {
                    pool.synth(owner, T_FX2, 3, P_BELL_TOLL, (pc + 48) as f32, 0.7, (self.spb * 14.0) as i32, -0.15, 1.0, 0.0);
                }
            }
            X_STORM => {
                // thunder, and a riser into every fourth bar
                if s == 0 && tier >= 1 && self.rng.chance(if boss { 0.25 } else { 0.18 }) {
                    pool.drum(owner, T_FX2, 2, K_IMPACT, 0.2, 0.0, &[52.0, 22.0, 3.0, 0.9, 0.0, 0.0]);
                }
                if s == 0 && tier >= 2 && self.bar_in % 4 == 3 && self.bar_in != 7 {
                    let d = 16.0 * self.spb / pool.sr;
                    pool.drum(owner, T_FX, 2, K_RISER, 0.1, 0.0, &[400.0, 9000.0, d, 0.25, 110.0, 0.0]);
                }
            }
            X_FIN => self.fin_events(pool, owner, s),
            X_VOID => {
                // a boom every four bars; the final boss tolls its bell
                if s == 0 && tier >= 2 && drums && self.bar_in % 4 == 0 {
                    pool.drum(owner, T_FX2, 2, K_IMPACT, 0.2, 0.0, &[65.0, 30.0, 1.6, 0.4, 0.0, 0.0]);
                }
                if boss && s == 0 && tier >= 2 && self.bar_in % 4 == 0 {
                    pool.synth(owner, T_FX2, 3, P_BELL_TOLL, (pc + 60) as f32, 0.6, (self.spb * 12.0) as i32, 0.2, 1.0, 0.0);
                }
            }
            _ => {}
        }
    }
}
