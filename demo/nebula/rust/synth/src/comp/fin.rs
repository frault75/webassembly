//! "fin": the ending, after L'Architecte. A scripted arrangement that ignores intensity:
//!
//!   bars  0..7   Lumière     quiet and luminous (Lydian I-II, glass, bells); the title motif
//!                            comes back softly in bars 4..7
//!   bars  8..15  Élan        the title theme on horns over strings, choir and half-time drums
//!   bars 16..23  Gloire      the final sector's theme, now in major, on the full ensemble
//!   bars 24..31  Triomphe    the title theme again; vi IV bVI bVII ... and bar 32 lands on I
//!   bars 32..39  Apaisement  drums out, the final theme on a flute
//!   bars 40..    Paix        a warm, calm loop of four sections (summary, credits), forever
//!
//! The key is the parallel major of the music that was playing (the last boss): the minor turns
//! major. The motifs are the ones the player heard: the engine remembers the title's and the last
//! Néant sector's (rhythm, contour, anchor, sequence); without them they are derived from the
//! title screen's seed (7) and from this scene's seed. They are re-harmonized here by scale degree.

use super::*;

pub const X_FIN: u8 = 6;
pub const GR_SOFT: u8 = 13;
pub const PC_SOFT: u8 = 10;

/// The shape of a melody: enough to write it again over other chords, in another key and mode.
#[derive(Clone, Copy)]
pub struct Motif {
    pub ok: bool,
    /// Rhythm table: 0 RH_FAST, 1 RH_SLOW, 2 RH_EPIC.
    pub set: u8,
    pub rh: u8,
    pub con: [i32; 16],
    pub anchor: i32,
    pub seq: i32,
}

const F_LUM: Prog = [(0, Q_MAJ7), (2, Q_ADD9), (0, Q_MAJ7), (2, Q_MAJ)]; // I II: Lydian light
const F_HERO: Prog = [(0, Q_MAJ), (7, Q_MAJ), (9, Q_MIN), (5, Q_MAJ)]; // I V vi IV
const F_GLORY: Prog = [(0, Q_ADD9), (4, Q_MIN), (5, Q_MAJ), (7, Q_MAJ)]; // I iii IV V
const F_TRIUMPH: Prog = [(9, Q_MIN), (5, Q_MAJ), (8, Q_MAJ), (10, Q_MAJ)]; // vi IV bVI bVII (-> I)
const F_PEACE: Prog = [(0, Q_ADD9), (5, Q_MAJ7), (9, Q_M7), (7, Q_SUS4)]; // I IV vi Vsus4
const F_CALM_A: Prog = [(0, Q_MAJ9), (5, Q_MAJ9), (4, Q_M7), (9, Q_M9)]; // I IV iii vi
const F_CALM_B: Prog = [(2, Q_M9), (7, Q_DOM9), (0, Q_MAJ9), (5, Q_ADD9)]; // ii V I IV

/// Section of the script for the k-th 8-bar section (5..8 repeat for ever).
fn sec_of(k: u32) -> u32 {
    if k < 5 {
        k
    } else {
        5 + (k - 5) % 4
    }
}

fn prog_of(sec: u32) -> Prog {
    match sec {
        0 => F_LUM,
        1 => F_HERO,
        2 => F_GLORY,
        3 => F_TRIUMPH,
        4 => F_PEACE,
        5 | 7 => F_CALM_A,
        _ => F_CALM_B,
    }
}

impl Comp {
    /// The shape of this composer's main melody (for the ending to recall).
    pub fn motif(&self) -> Motif {
        let set = if self.style.mel_rh == 1 {
            2
        } else if matches!(self.style.profile, PR_TITRE | PR_CALM | PR_DRONE) || self.style.mel_rh == 2 {
            1
        } else {
            0
        };
        Motif { ok: true, set, rh: self.rh_a, con: self.con_a, anchor: self.anchor_a, seq: self.seq_a }
    }

    /// Motifs the engine did not remember are derived from the seeds that produce them.
    pub(super) fn fin_prepare(&mut self, seed: u32, sr: f32) {
        let src = [(SC_TITRE, 0u8, 7u32), (SC_SECTEUR, 9u8, seed)];
        for (i, &(scene, sector, sd)) in src.iter().enumerate() {
            if !self.fin_mot[i].ok {
                // all-zero is a valid idle composer (like the engine's static ones)
                let mut t: Comp = unsafe { core::mem::zeroed() };
                t.start(scene, sector, sd, -1, sr, 0);
                self.fin_mot[i] = t.motif();
            }
        }
    }

    pub(super) fn setup_fin(&mut self, rng: &mut Rng, inherit: i32, kit_id: &mut u8) {
        self.tonic = if inherit >= 0 { inherit.rem_euclid(12) } else { [0, 2, 5, 7][rng.int(4) as usize] };
        self.bpm = 94.0 + rng.int(3) as f32;
        self.mode = IONIAN;
        self.bpc = 2;
        self.form = [0, 1, 0, 1];
        self.progs = [F_LUM, F_HERO];
        let mut st = STYLE0;
        st.profile = PR_FIN;
        st.sx = X_FIN;
        self.style = st;
        self.fin_mi = NONE;
        self.fin_seg0 = 0;
        self.fin_k = 0;
        *kit_id = 1;
    }

    /// Script position: (section 0..8, bar in section).
    fn fin_sec(&self) -> u32 {
        sec_of(self.fin_k)
    }

    /// Called on the first bar of every 8-bar section: chords, sounds and melody of the section.
    pub(super) fn fin_section(&mut self, pool: &mut Pool, owner: u8, k: u32) {
        self.fin_k = k;
        let sec = sec_of(k);
        let lap = if k < 5 { 0 } else { (k - 5) / 4 };
        // alternate progression slots so that the bass can lead into the next section
        let slot = (k % 2) as usize;
        self.progs[slot] = prog_of(sec);
        self.progs[1 - slot] = prog_of(sec_of(k + 1));
        let mut st = STYLE0;
        st.profile = PR_FIN;
        st.sx = X_FIN;
        st.groove = GR_NONE;
        st.stab_mask = 0;
        st.sc = 0.0;
        st.rev_rt = 4.5;
        st.rev_damp = 6500.0;
        st.rev_wet = 1.15;
        st.dly_steps = 3.0;
        st.dly_fb = 0.42;
        st.dly_wet = 0.8;
        st.arp_pat = ((lap + sec) % 6) as u8;
        let mut kid = 1;
        let mut lv = 0.95;
        // (motif: 0 title, 1 final sector, NONE; first two-bar segment; ornamented)
        let (mot, seg0, orn) = match sec {
            0 => {
                // Lumière
                st.pad = P_PAD_DREAM;
                st.pad_center = 64;
                st.arp = P_ARP_GLASS;
                st.arp_lo = 67;
                st.arp_pat = 1;
                st.bell = P_BELL;
                st.bass = P_BASS_SUB;
                st.bass_pat = [0, 0, 0, 0];
                st.lead = P_LEAD_SOFT;
                st.gain = 1.0;
                st.rev_rt = 5.2;
                st.rev_damp = 7500.0;
                st.rev_wet = 1.3;
                st.dly_fb = 0.5;
                st.dly_wet = 1.0;
                (0, 2, false)
            }
            1 => {
                // Élan
                st.pad = P_PAD;
                st.pad2 = P_CHOIR_BIG;
                st.arp = P_SPICCATO;
                st.arp_lo = 55;
                st.arp_pat = 0;
                st.bass = P_BASS;
                st.bass_pat = [11, 11, 11, 11];
                st.lead = P_HORN;
                st.lead2 = true;
                lv = 1.35;
                st.gain = 0.95;
                st.groove = GR_EPIC;
                st.perc = PC_TAIKO;
                st.fill_toms = true;
                st.sc = 0.35;
                st.rev_rt = 4.2;
                st.rev_wet = 1.1;
                st.dly_steps = 4.0;
                st.dly_fb = 0.35;
                st.dly_wet = 0.6;
                kid = 10;
                (0, 0, false)
            }
            2 | 3 => {
                // Gloire, Triomphe
                st.pad = P_PAD;
                st.pad2 = P_CHOIR_BIG;
                st.arp = P_SPICCATO;
                st.arp_lo = 55;
                st.arp_pat = if sec == 2 { 3 } else { 0 };
                st.bass = P_BASS;
                st.bass_pat = if sec == 2 { [8, 8, 8, 8] } else { [10, 10, 10, 10] };
                st.lead = P_LEAD;
                st.lead2 = true;
                st.stab = P_BRASS;
                st.stab_mask = if sec == 2 { 0x0101 } else { 0x0109 };
                st.groove = GR_EPIC;
                st.perc = PC_TAIKO;
                st.fill_toms = true;
                st.bright = 1.08;
                st.gain = 0.92;
                st.sc = 0.45;
                st.rev_rt = 4.0;
                st.rev_wet = 1.05;
                st.dly_steps = 4.0;
                st.dly_fb = 0.35;
                st.dly_wet = 0.6;
                kid = 10;
                if sec == 2 {
                    (1, 0, false)
                } else {
                    (0, 0, true)
                }
            }
            4 => {
                // Apaisement
                st.pad = P_PAD_DREAM;
                st.pad2 = P_CHOIR_BIG;
                st.arp = P_ARP_GLASS;
                st.arp_lo = 64;
                st.bell = P_BELL;
                st.bass = P_BASS_SUB;
                st.bass_pat = [0, 0, 0, 0];
                st.lead = P_FLUTE;
                lv = 0.5;
                st.gain = 0.93;
                st.rev_rt = 5.0;
                st.rev_wet = 1.25;
                (1, 0, false)
            }
            5 | 7 => {
                // Paix: warm electric piano, round bass, a flute or a soft voice with a motif
                st.pad = P_WARM;
                st.pad_center = 58;
                st.stab = P_EPIANO;
                st.stab_mask = 0x0441;
                st.bass = P_BASS_ROUND;
                st.bass_pat = [8, 8, 8, 8];
                st.bass_lo = 33;
                st.lead = if sec == 5 { P_FLUTE } else { P_LEAD_SOFT };
                lv = if sec == 5 { 0.45 } else { 0.7 };
                st.groove = GR_SOFT;
                st.perc = PC_SOFT;
                st.bright = 0.85;
                st.sc = 0.15;
                st.gain = if sec == 5 { 0.84 } else { 0.7 };
                st.rev_rt = 3.4;
                st.rev_damp = 5000.0;
                st.rev_wet = 1.0;
                st.dly_fb = 0.35;
                st.dly_wet = 0.6;
                // the two motifs trade places every other lap, ornamented on the way back
                (if (sec == 5) == (lap % 2 == 0) { 0 } else { 1 }, 0, lap % 2 == 1)
            }
            6 => {
                // Paix: glass and bells over a soft pulse
                st.pad = P_WARM;
                st.pad_center = 60;
                st.arp = P_ARP_GLASS;
                st.arp_lo = 67;
                st.bell = P_BELL;
                st.bass = P_BASS_ROUND;
                st.bass_pat = [0, 0, 0, 0];
                st.bass_lo = 33;
                st.groove = GR_SOFT;
                st.perc = PC_SOFT;
                st.bright = 0.85;
                st.gain = 0.9;
                st.rev_rt = 3.8;
                st.rev_damp = 5000.0;
                st.rev_wet = 1.05;
                (NONE, 0, false)
            }
            _ => {
                // Paix: a soft choir and a music-box piano
                st.pad = P_PAD_DREAM;
                st.pad2 = P_CHOIR;
                st.pad_center = 60;
                st.arp = P_EPIANO;
                st.arp_lo = 60;
                st.bell = P_BELL;
                st.bass = P_BASS_SUB;
                st.bass_pat = [0, 0, 0, 0];
                st.bright = 0.9;
                st.gain = 0.78;
                st.rev_rt = 4.2;
                st.rev_wet = 1.15;
                (NONE, 0, false)
            }
        };
        if st.pad2 == NONE && self.style.pad2 != NONE {
            pool.release(owner, T_PAD2);
        }
        self.style = st;
        self.fin_lv = lv;
        self.kit = kit(kid, self.tonic);
        if mot != NONE {
            self.mel[slot] = self.fin_melody(mot as usize, self.progs[slot], orn);
            self.fin_mi = slot as u8;
        } else {
            self.fin_mi = NONE;
        }
        self.fin_seg0 = seg0;
    }

    /// A remembered motif written again over this section's chords, in this key and mode.
    fn fin_melody(&mut self, which: usize, prog: Prog, orn: bool) -> Melody {
        let m = self.fin_mot[which];
        let rh: &'static [(u8, u8)] = match m.set {
            2 => RH_EPIC[m.rh as usize % 4],
            1 => RH_SLOW[m.rh as usize % 5],
            _ => RH_FAST[m.rh as usize % 8],
        };
        // keep the original anchor degree if its range fits this key, else the nearest that does
        let base = 60 + self.tonic;
        let mode = self.mode;
        let fits = |d: i32| (66..=78).contains(&deg_midi(d, base, &mode)) && deg_midi(d - 4, base, &mode) >= 63 && deg_midi(d + 8, base, &mode) <= 87;
        let mut anchor = m.anchor;
        if !fits(anchor) {
            for d in [m.anchor - 7, m.anchor + 7, 4, 2, 7, 9] {
                if fits(d) {
                    anchor = d;
                    break;
                }
            }
        }
        let mut rng = self.rng;
        let mel = write_section(&mut rng, &SecSpec { rhythm: rh, contour: &m.con, prog: &prog, bpc: self.bpc, mode: &self.mode, tonic: self.tonic, anchor, seq: m.seq, ornament: orn });
        self.rng = rng;
        mel
    }

    pub(super) fn fin_tier(&self) -> u8 {
        match self.fin_sec() {
            0 => {
                if self.bar_in < 4 {
                    0
                } else {
                    1
                }
            }
            1 => 2,
            2 | 3 => 3,
            _ => 1,
        }
    }

    /// Filter opening: luminous from the first bar.
    pub(super) fn fin_cut(&self, ct: f32) -> f32 {
        match self.fin_sec() {
            1 => 0.95,
            2 | 3 => 1.15,
            _ => max(ct, 0.82),
        }
    }

    pub(super) fn fin_layers(&self) -> Layers {
        let mut l = Layers::default();
        l.pad = true;
        let b = self.bar_in;
        match self.fin_sec() {
            0 => {
                l.arp = 1;
                l.bells = true;
                if b >= 4 {
                    l.bass = 1;
                    l.lead = true;
                }
            }
            1 => {
                l.bass = 2;
                l.arp = 1;
                l.lead = true;
                l.kick = 2;
                l.snare = true;
                l.hats = 1;
                l.perc = true;
                l.fills = true;
            }
            2 | 3 => {
                l.bass = 3;
                l.arp = 2;
                l.lead = true;
                l.stabs = true;
                l.kick = 2;
                l.snare = true;
                l.hats = 2;
                l.ohat = true;
                l.perc = true;
                l.fills = true;
            }
            4 => {
                l.bass = 1;
                l.arp = 1;
                l.lead = true;
            }
            5 | 7 => {
                l.bass = 1;
                l.stabs = true;
                l.lead = true;
                l.perc = true;
            }
            6 => {
                l.bass = 1;
                l.arp = 1;
                l.bells = true;
                l.kick = 1;
                l.perc = true;
            }
            _ => {
                l.bass = 1;
                l.arp = 1;
                l.bells = true;
            }
        }
        l
    }

    /// Swells into the big sections; the resolution on bar 32 rings the bells.
    pub(super) fn fin_events(&mut self, pool: &mut Pool, owner: u8, s: u8) {
        if s != 0 {
            return;
        }
        let sec = self.fin_sec();
        let b = self.bar_in;
        let d = 16.0 * self.spb / pool.sr;
        if (sec == 0 || sec == 1) && b == 7 {
            let v = if sec == 0 { 0.08 } else { 0.12 };
            pool.drum(owner, T_FX, 2, K_RISER, v, 0.0, &[300.0, 8000.0, d, 0.25, 110.0, 0.0]);
        }
        if sec == 2 && b == 0 {
            pool.drum(owner, T_FX2, 2, K_IMPACT, 0.24, 0.0, &[70.0, 32.0, 1.4, 0.45, 0.0, 0.0]);
        }
        if sec == 4 && b == 0 && self.fin_k == 4 {
            // bVII -> I: the whole game resolves
            pool.drum(owner, T_FX2, 2, K_IMPACT, 0.26, 0.0, &[75.0, 34.0, 1.8, 0.45, 0.0, 0.0]);
            self.crash(pool, owner, 1.0);
            let t = self.tonic.rem_euclid(12);
            pool.synth(owner, T_FX2, 3, P_BELL_TOLL, (t + 60) as f32, 0.7, (self.spb * 16.0) as i32, -0.2, 1.0, 0.0);
            pool.synth(owner, T_FX2, 3, P_BELL_TOLL, (t + 67) as f32, 0.45, (self.spb * 16.0) as i32, 0.25, 1.0, 0.0);
        }
    }
}
