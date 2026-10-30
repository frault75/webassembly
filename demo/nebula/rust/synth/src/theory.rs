//! Harmony and melody: modes, chord qualities, progressions, voice leading and the
//! motif-based melody writer (call / response / call / answer over each 8-bar section).

use crate::m::*;

pub const AEOLIAN: [i8; 7] = [0, 2, 3, 5, 7, 8, 10];
pub const DORIAN: [i8; 7] = [0, 2, 3, 5, 7, 9, 10];
pub const PHRYGIAN: [i8; 7] = [0, 1, 3, 5, 7, 8, 10];
pub const HARMONIC: [i8; 7] = [0, 2, 3, 5, 7, 8, 11];
pub const IONIAN: [i8; 7] = [0, 2, 4, 5, 7, 9, 11];
pub const LYDIAN: [i8; 7] = [0, 2, 4, 6, 7, 9, 11];

pub const Q_MIN: u8 = 0;
pub const Q_MAJ: u8 = 1;
pub const Q_M7: u8 = 2;
pub const Q_MAJ7: u8 = 3;
pub const Q_DOM7: u8 = 4;
#[allow(dead_code)]
pub const Q_SUS2: u8 = 5;
pub const Q_SUS4: u8 = 6;
pub const Q_MADD9: u8 = 7;
pub const Q_ADD9: u8 = 8;
pub const Q_POW: u8 = 9;
pub const Q_M9: u8 = 10;
pub const Q_MAJ9: u8 = 11;
pub const Q_DOM9: u8 = 12;
pub const Q_DIM: u8 = 13;
pub const Q_MMAJ7: u8 = 14;
pub const Q_M6: u8 = 15;
pub const Q_DIM7: u8 = 16;
pub const Q_AUG: u8 = 17;
pub const Q_MAJ7S11: u8 = 18;
pub const Q_7SUS4: u8 = 19;
/// Power chord as a four-note pad voicing (root, fifth, octave, twelfth): sectors 5..9.
pub const Q_POW8: u8 = 20;

pub static QUAL: [&[i8]; 21] = [
    &[0, 3, 7],
    &[0, 4, 7],
    &[0, 3, 7, 10],
    &[0, 4, 7, 11],
    &[0, 4, 7, 10],
    &[0, 2, 7],
    &[0, 5, 7],
    &[0, 3, 7, 14],
    &[0, 4, 7, 14],
    &[0, 7, 12],
    &[0, 3, 7, 10, 14],
    &[0, 4, 7, 11, 14],
    &[0, 4, 7, 10, 14],
    &[0, 3, 6],
    &[0, 3, 7, 11],
    &[0, 3, 7, 9],
    &[0, 3, 6, 9],
    &[0, 4, 8],
    &[0, 4, 7, 11, 18],
    &[0, 5, 7, 10],
    &[0, 7, 12, 19],
];

/// (root in semitones above the tonic, quality)
pub type Chord = (i8, u8);
pub type Prog = [Chord; 4];

// --- minor (Aeolian) colour
pub static P_MIN: [Prog; 7] = [
    [(0, Q_MADD9), (8, Q_MAJ7), (3, Q_ADD9), (10, Q_MAJ)], // i VI III VII
    [(0, Q_MIN), (10, Q_MAJ), (8, Q_MAJ7), (10, Q_MAJ)],   // i VII VI VII
    [(0, Q_MADD9), (8, Q_MAJ), (10, Q_MAJ), (0, Q_MIN)],   // i VI VII i
    [(8, Q_MAJ7), (10, Q_MAJ), (0, Q_MADD9), (0, Q_MIN)],  // VI VII i i
    [(0, Q_MIN), (3, Q_MAJ), (10, Q_MAJ), (5, Q_M7)],      // i III VII iv
    [(5, Q_M7), (8, Q_MAJ7), (0, Q_MADD9), (10, Q_MAJ)],   // iv VI i VII
    [(0, Q_MIN), (8, Q_MAJ), (3, Q_MAJ), (7, Q_MAJ)],      // i VI III V
];
pub static P_MIN_B: [Prog; 5] = [
    [(8, Q_MAJ7), (10, Q_MAJ), (3, Q_ADD9), (7, Q_SUS4)],  // VI VII III Vsus4
    [(5, Q_M7), (3, Q_MAJ), (8, Q_MAJ7), (10, Q_MAJ)],     // iv III VI VII
    [(8, Q_MAJ7), (3, Q_MAJ), (10, Q_MAJ), (0, Q_MADD9)],  // VI III VII i
    [(3, Q_MAJ7), (10, Q_MAJ), (5, Q_M7), (7, Q_MAJ)],     // III VII iv V
    [(8, Q_MAJ7), (10, Q_ADD9), (8, Q_MAJ7), (10, Q_MAJ)], // VI VII vamp (Lydian of VI)
];
// --- Dorian (bright minor), with a Lydian lift on III for the B section
pub static P_DOR: [Prog; 4] = [
    [(0, Q_M7), (5, Q_MAJ), (3, Q_MAJ7), (10, Q_MAJ)],   // i IV III VII
    [(0, Q_MADD9), (10, Q_MAJ), (5, Q_MAJ), (0, Q_M7)],  // i VII IV i
    [(0, Q_M7), (3, Q_MAJ), (5, Q_ADD9), (5, Q_MAJ)],    // i III IV IV
    [(0, Q_M9), (5, Q_DOM9), (0, Q_M9), (5, Q_DOM9)],    // i IV vamp
];
pub static P_DOR_B: [Prog; 3] = [
    [(3, Q_MAJ7), (5, Q_MAJ), (3, Q_MAJ7), (5, Q_ADD9)], // III IV: Lydian wonder
    [(10, Q_MAJ), (3, Q_MAJ7), (5, Q_MAJ), (7, Q_M7)],   // VII III IV v
    [(3, Q_MAJ7), (10, Q_ADD9), (5, Q_MAJ), (0, Q_M7)],  // III VII IV i
];
// --- Phrygian (dark, industrial)
pub static P_PHR: [Prog; 3] = [
    [(0, Q_MIN), (1, Q_MAJ), (0, Q_MIN), (10, Q_MIN)], // i bII i bvii
    [(0, Q_POW), (1, Q_POW), (3, Q_POW), (1, Q_POW)],  // i5 bII5 bIII5 bII5
    [(0, Q_MIN), (1, Q_MAJ), (8, Q_MAJ), (1, Q_MAJ)],  // i bII bVI bII
];
pub static P_PHR_B: [Prog; 2] = [
    [(8, Q_MAJ), (1, Q_MAJ), (5, Q_MIN), (0, Q_POW)], // bVI bII iv i5
    [(5, Q_MIN), (3, Q_MAJ), (1, Q_MAJ), (0, Q_MIN)], // iv bIII bII i
];
// --- harmonic minor (bosses)
pub static P_HARM: [Prog; 4] = [
    [(0, Q_MIN), (8, Q_MAJ), (5, Q_MIN), (7, Q_MAJ)],  // i VI iv V
    [(0, Q_MIN), (1, Q_MAJ), (7, Q_MAJ), (0, Q_MIN)],  // i bII V i
    [(0, Q_MIN), (8, Q_MAJ), (1, Q_MAJ), (7, Q_MAJ)],  // i VI bII V
    [(0, Q_MIN), (5, Q_MIN), (8, Q_MAJ), (7, Q_DOM7)], // i iv VI V7
];
pub static P_HARM_B: [Prog; 2] = [
    [(8, Q_MAJ), (3, Q_MAJ), (5, Q_MIN), (7, Q_MAJ)],  // VI III iv V
    [(5, Q_MIN), (8, Q_MAJ), (11, Q_DIM), (7, Q_MAJ)], // iv VI vii° V
];
// --- major / Lydian (victory)
pub static P_MAJ: [Prog; 3] = [
    [(0, Q_MAJ7), (5, Q_MAJ7), (9, Q_M7), (7, Q_SUS4)], // I IV vi Vsus4
    [(0, Q_ADD9), (7, Q_MAJ), (9, Q_M7), (5, Q_MAJ7)],  // I V vi IV
    [(5, Q_MAJ7), (7, Q_MAJ), (4, Q_M7), (9, Q_M7)],    // IV V iii vi
];
pub static P_LYD: [Prog; 2] = [
    [(0, Q_MAJ7), (2, Q_MAJ), (0, Q_MAJ7), (2, Q_ADD9)], // I II
    [(0, Q_ADD9), (2, Q_MAJ), (9, Q_M7), (7, Q_MAJ)],    // I II vi V
];
// --- lo-fi (Dorian ninths)
pub static P_LOFI: [Prog; 3] = [
    [(0, Q_M9), (5, Q_DOM9), (10, Q_MAJ9), (3, Q_MAJ9)], // i9 IV9 VIImaj9 IIImaj9
    [(0, Q_M9), (3, Q_MAJ9), (5, Q_DOM9), (5, Q_DOM9)],
    [(3, Q_MAJ9), (2, Q_M7), (0, Q_M9), (5, Q_DOM9)],
];
// --- defeat drone
pub static P_DRONE: [Prog; 2] = [
    [(0, Q_MADD9), (8, Q_MAJ7), (5, Q_M7), (0, Q_MIN)], // i VI iv i
    [(0, Q_MADD9), (3, Q_MAJ7), (8, Q_MAJ7), (0, Q_MIN)],
];

// ---------------------------------------------------------------- sectors 5..9
// --- Les Glaces: cold minor, major sevenths and the Lydian sixth (maj7#11) over a tonic pedal
pub static P_ICE: [Prog; 4] = [
    [(0, Q_MADD9), (8, Q_MAJ7S11), (0, Q_MADD9), (8, Q_MAJ7S11)], // i bVImaj7#11 vamp
    [(0, Q_M9), (10, Q_ADD9), (8, Q_MAJ7S11), (7, Q_M7)],         // i9 bVII bVImaj7#11 v7
    [(8, Q_MAJ7), (3, Q_MAJ7), (10, Q_ADD9), (5, Q_M9)],          // bVI bIII bVII iv9
    [(0, Q_MADD9), (3, Q_MAJ7), (8, Q_MAJ7S11), (10, Q_SUS2)],    // i bIII bVI bVIIsus2
];
pub static P_ICE_B: [Prog; 3] = [
    [(5, Q_M9), (8, Q_MAJ7S11), (3, Q_MAJ7), (10, Q_SUS4)],    // iv9 bVI bIII bVIIsus4
    [(8, Q_MAJ7S11), (10, Q_ADD9), (7, Q_M7), (0, Q_MADD9)],   // bVI bVII v i
    [(3, Q_MAJ7), (7, Q_M7), (8, Q_MAJ7S11), (10, Q_7SUS4)],   // bIII v bVI bVII7sus4
];
// boss: harmonic minor, the minor-major seventh and the augmented third: cold menace
pub static P_ICE_BOSS: [Prog; 3] = [
    [(0, Q_MMAJ7), (8, Q_MAJ7), (0, Q_MMAJ7), (7, Q_MAJ)], // i(maj7) bVImaj7 i(maj7) V
    [(0, Q_MIN), (3, Q_AUG), (8, Q_MAJ7), (7, Q_SUS4)],    // i bIII+ bVImaj7 Vsus4
    [(0, Q_MMAJ7), (5, Q_M9), (3, Q_AUG), (7, Q_MAJ)],     // i(maj7) iv9 bIII+ V
];
pub static P_ICE_BOSS_B: [Prog; 2] = [
    [(8, Q_MAJ7), (5, Q_MIN), (11, Q_DIM7), (7, Q_MAJ)],    // bVImaj7 iv vii°7 V
    [(5, Q_M9), (3, Q_AUG), (8, Q_MAJ7S11), (7, Q_DOM7)],   // iv9 bIII+ bVImaj7#11 V7
];
// --- La Forge: power chords, the flat second and the tritone
pub static P_FORGE: [Prog; 4] = [
    [(0, Q_POW), (8, Q_POW), (10, Q_POW), (0, Q_POW)], // i5 bVI5 bVII5 i5
    [(0, Q_POW), (1, Q_POW), (0, Q_POW), (6, Q_POW)],  // i5 bII5 i5 bV5
    [(0, Q_POW), (3, Q_POW), (5, Q_POW), (1, Q_POW)],  // i5 bIII5 iv5 bII5
    [(0, Q_MIN), (8, Q_MAJ), (5, Q_MIN), (6, Q_POW)],  // i bVI iv bV5
];
pub static P_FORGE_B: [Prog; 3] = [
    [(8, Q_MAJ), (10, Q_MAJ), (5, Q_MIN), (7, Q_MAJ)], // bVI bVII iv V
    [(5, Q_POW), (6, Q_POW), (8, Q_POW), (7, Q_POW)],  // iv5 bV5 bVI5 V5: the chromatic climb
    [(3, Q_MAJ), (1, Q_MAJ), (0, Q_POW), (7, Q_POW)],  // bIII bII i5 V5
];
// boss (Le Titan): harmonic minor, hammered
pub static P_FORGE_BOSS: [Prog; 3] = [
    [(0, Q_POW), (1, Q_MAJ), (7, Q_MAJ), (0, Q_POW)],  // i5 bII V i5
    [(0, Q_MIN), (6, Q_POW), (5, Q_MIN), (7, Q_DOM7)], // i bV5 iv V7
    [(0, Q_POW), (8, Q_POW), (1, Q_POW), (7, Q_POW)],  // i5 bVI5 bII5 V5
];
pub static P_FORGE_BOSS_B: [Prog; 2] = [
    [(8, Q_MAJ), (1, Q_MAJ), (11, Q_DIM7), (7, Q_MAJ)], // bVI bII vii°7 V
    [(5, Q_MIN), (6, Q_POW), (8, Q_MAJ), (7, Q_MAJ)],   // iv bV5 bVI V
];
// --- Le Cimetière: the line cliché (i, i(maj7), i7, i6), the minor mediant, diminished sevenths
pub static P_GHOST: [Prog; 3] = [
    [(0, Q_MIN), (0, Q_MMAJ7), (0, Q_M7), (0, Q_M6)],    // i i(maj7) i7 i6
    [(0, Q_MIN), (8, Q_MIN), (5, Q_MIN), (7, Q_MAJ)],    // i bvi iv V
    [(0, Q_MIN), (11, Q_DIM7), (0, Q_MIN), (8, Q_MAJ7)], // i vii°7 i bVImaj7
];
pub static P_GHOST_B: [Prog; 3] = [
    [(8, Q_MAJ), (1, Q_MAJ), (5, Q_MIN), (7, Q_DOM7)],   // bVI bII iv V7
    [(5, Q_M6), (0, Q_MIN), (2, Q_DIM), (7, Q_MAJ)],     // iv6 i ii° V
    [(8, Q_MAJ7), (5, Q_M7), (11, Q_DIM7), (7, Q_MAJ)],  // bVImaj7 iv7 vii°7 V
];
// boss (the ghost battleship): harmonic minor, diminished and Neapolitan
pub static P_GHOST_BOSS: [Prog; 3] = [
    [(0, Q_MIN), (11, Q_DIM7), (0, Q_MIN), (1, Q_MAJ)],  // i vii°7 i bII
    [(0, Q_MIN), (0, Q_MMAJ7), (0, Q_M7), (7, Q_MAJ)],   // the cliché, cut short by V
    [(0, Q_MIN), (8, Q_MIN), (1, Q_MAJ), (7, Q_MAJ)],    // i bvi bII V
];
pub static P_GHOST_BOSS_B: [Prog; 2] = [
    [(8, Q_MAJ), (1, Q_MAJ), (7, Q_MAJ), (7, Q_DOM7)],   // bVI bII V V7
    [(5, Q_MIN), (8, Q_MIN), (11, Q_DIM7), (7, Q_MAJ)],  // iv bvi vii°7 V
];
// --- La Tempête: Phrygian, the flat second at every turn
pub static P_STORM: [Prog; 4] = [
    [(0, Q_MIN), (1, Q_MAJ), (3, Q_MAJ), (1, Q_MAJ)],     // i bII bIII bII
    [(0, Q_MIN), (10, Q_MIN), (8, Q_MAJ), (1, Q_MAJ)],    // i bvii bVI bII
    [(0, Q_MADD9), (8, Q_MAJ), (1, Q_ADD9), (0, Q_MIN)],  // i bVI bII i
    [(0, Q_MIN), (5, Q_MIN), (1, Q_MAJ7), (0, Q_MIN)],    // i iv bIImaj7 i
];
pub static P_STORM_B: [Prog; 2] = [
    [(8, Q_MAJ), (10, Q_MIN), (1, Q_MAJ), (3, Q_MAJ)],    // bVI bvii bII bIII
    [(5, Q_MIN), (8, Q_MAJ), (1, Q_MAJ), (0, Q_SUS4)],    // iv bVI bII isus4
];
// boss: harmonic minor, Phrygian-dominant drama
pub static P_STORM_BOSS: [Prog; 3] = [
    [(0, Q_MIN), (1, Q_MAJ), (7, Q_MAJ), (7, Q_DOM7)],    // i bII V V7
    [(0, Q_MIN), (8, Q_MAJ), (1, Q_MAJ), (11, Q_DIM7)],   // i bVI bII vii°7
    [(0, Q_MIN), (3, Q_AUG), (8, Q_MAJ), (7, Q_MAJ)],     // i bIII+ bVI V
];
pub static P_STORM_BOSS_B: [Prog; 2] = [
    [(5, Q_MIN), (1, Q_MAJ), (8, Q_MAJ), (7, Q_MAJ)],     // iv bII bVI V
    [(1, Q_MAJ), (0, Q_MIN), (11, Q_DIM7), (7, Q_DOM7)],  // bII i vii°7 V7
];
// --- Le Néant: heroic but tragic; the major fourth (hope) inside the minor, two bars per chord
pub static P_VOID: [Prog; 4] = [
    [(0, Q_MIN), (10, Q_MAJ), (8, Q_MAJ), (5, Q_MAJ)],    // i bVII bVI IV
    [(0, Q_MIN), (5, Q_MIN), (8, Q_MAJ), (10, Q_SUS4)],   // i iv bVI bVIIsus4
    [(0, Q_MADD9), (3, Q_MAJ), (10, Q_MAJ), (5, Q_MAJ)],  // i bIII bVII IV
    [(0, Q_MIN), (8, Q_MAJ7), (3, Q_MAJ), (7, Q_SUS4)],   // i bVI bIII Vsus4
];
pub static P_VOID_B: [Prog; 3] = [
    [(8, Q_MAJ), (3, Q_MAJ), (10, Q_MAJ), (5, Q_MAJ)],    // bVI bIII bVII IV: the heroic lift
    [(5, Q_MIN), (8, Q_MAJ), (10, Q_MAJ), (7, Q_MAJ)],    // iv bVI bVII V: the tragic dominant
    [(3, Q_MAJ), (10, Q_MAJ), (8, Q_MAJ), (7, Q_SUS4)],   // bIII bVII bVI Vsus4
];
// boss (L'Architecte, the final boss): harmonic minor, Neapolitan and the minor mediant
pub static P_VOID_BOSS: [Prog; 4] = [
    [(0, Q_MIN), (8, Q_MAJ), (1, Q_MAJ), (7, Q_MAJ)],     // i bVI bII V
    [(0, Q_MIN), (3, Q_AUG), (5, Q_MIN), (7, Q_MAJ)],     // i bIII+ iv V
    [(0, Q_MIN), (8, Q_MIN), (0, Q_MIN), (7, Q_MAJ)],     // i bvi i V
    [(0, Q_MIN), (11, Q_DIM7), (8, Q_MAJ), (7, Q_DOM7)],  // i vii°7 bVI V7
];
pub static P_VOID_BOSS_B: [Prog; 3] = [
    [(8, Q_MAJ), (1, Q_MAJ), (3, Q_MAJ), (7, Q_MAJ)],     // bVI bII bIII V
    [(5, Q_MIN), (1, Q_MAJ), (11, Q_DIM7), (7, Q_MAJ)],   // iv bII vii°7 V
    [(8, Q_MAJ), (10, Q_MAJ), (0, Q_MIN), (7, Q_SUS4)],   // bVI bVII i Vsus4: the last hope
];

#[inline]
pub fn pc(x: i32) -> i32 {
    x.rem_euclid(12)
}

pub fn chord_has(c: Chord, tonic_rel_pc: i32, triad_only: bool) -> bool {
    let q = QUAL[c.1 as usize];
    let n = if triad_only { q.len().min(3) } else { q.len() };
    for &iv in &q[..n] {
        if pc(c.0 as i32 + iv as i32) == pc(tonic_rel_pc) {
            return true;
        }
    }
    false
}

/// The mode, adjusted so that chord tones outside the mode replace their neighbours
/// (e.g. the raised 7th over a major V in a minor key).
pub fn local_scale(mode: &[i8; 7], c: Chord) -> [i8; 7] {
    let mut s = *mode;
    let q = QUAL[c.1 as usize];
    for &iv in q {
        let t = pc(c.0 as i32 + iv as i32) as i8;
        if s.contains(&t) {
            continue;
        }
        for d in s.iter_mut() {
            let diff = pc(t as i32 - *d as i32);
            if diff == 1 || diff == 11 {
                *d = t;
                break;
            }
        }
    }
    s
}

pub fn deg_midi(d: i32, base: i32, scale: &[i8; 7]) -> i32 {
    let o = d.div_euclid(7);
    let i = d.rem_euclid(7) as usize;
    base + 12 * o + scale[i] as i32
}

/// Nearest MIDI note that is a chord tone (triad by default). `dir` breaks ties (+1 up, -1 down).
pub fn snap(m: i32, tonic: i32, c: Chord, triad: bool, dir: i32) -> i32 {
    for d in 0..7 {
        let a = m + d * if dir >= 0 { 1 } else { -1 };
        if chord_has(c, a - tonic, triad) {
            return a;
        }
        let b = m - d * if dir >= 0 { 1 } else { -1 };
        if chord_has(c, b - tonic, triad) {
            return b;
        }
    }
    m
}

/// Chord tone near `m`, preferring one close to the previous melody note (smoother lines).
pub fn snap_near(m: i32, prev: i32, tonic: i32, c: Chord) -> i32 {
    let mut best = m;
    let mut cost = f32::MAX;
    for d in -4..=4 {
        let a = m + d;
        if chord_has(c, a - tonic, true) {
            let k = abs(d as f32) + if prev > 0 { 0.45 * abs((a - prev) as f32) } else { 0.0 };
            if k < cost {
                cost = k;
                best = a;
            }
        }
    }
    best
}

/// Pad voicing with voice leading: tries every inversion (close and drop-2), keeps the one that
/// moves least from `prev` while staying near `center`. Returns the number of notes.
pub fn voicing(prev: &[i32; 5], np: usize, c: Chord, tonic: i32, center: i32, out: &mut [i32; 5]) -> usize {
    let q = QUAL[c.1 as usize];
    let mut iv = [0i32; 4];
    let k: usize;
    if q.len() >= 5 {
        // ninth chords: root, third, seventh, ninth (drop the fifth)
        iv = [q[0] as i32, q[1] as i32, q[3] as i32, q[4] as i32];
        k = 4;
    } else if q.len() == 3 {
        iv = [q[0] as i32, q[1] as i32, q[2] as i32, 12];
        k = 4;
    } else {
        for i in 0..4 {
            iv[i] = q[i] as i32;
        }
        k = 4;
    }
    let root = tonic + c.0 as i32;
    let mut best = [0i32; 5];
    let mut best_cost = 1e9f32;
    for inv in 0..k {
        for drop in 0..2 {
            let mut notes = [0i32; 4];
            let mut first = root + iv[inv];
            while first < center - 8 {
                first += 12;
            }
            while first >= center + 4 {
                first -= 12;
            }
            notes[0] = first;
            for j in 1..k {
                let mut nn = root + iv[(inv + j) % k];
                while nn <= notes[j - 1] {
                    nn += 12;
                }
                while nn - 12 > notes[j - 1] {
                    nn -= 12;
                }
                notes[j] = nn;
            }
            if drop == 1 {
                notes[k - 2] -= 12;
            }
            // sort
            for a in 0..k {
                for b in a + 1..k {
                    if notes[b] < notes[a] {
                        notes.swap(a, b);
                    }
                }
            }
            if notes[k - 1] - notes[0] > 19 {
                continue;
            }
            let mean = notes.iter().take(k).sum::<i32>() as f32 / k as f32;
            let mut cost = abs(mean - center as f32) * 0.6;
            if np == k {
                for j in 0..k {
                    cost += (notes[j] - prev[j]).abs() as f32;
                }
            }
            // no semitone clusters (harsh on detuned saws), no close seconds down low (muddy)
            for j in 1..k {
                let d = notes[j] - notes[j - 1];
                if d == 1 {
                    cost += 9.0;
                } else if d == 2 && notes[j - 1] < 57 {
                    cost += 3.0;
                } else if d < 5 && notes[j - 1] < 50 {
                    cost += 4.0;
                }
            }
            if cost < best_cost {
                best_cost = cost;
                best[..k].copy_from_slice(&notes[..k]);
            }
        }
    }
    out[..k].copy_from_slice(&best[..k]);
    k
}

/// Chord tones from `lo` upwards for arpeggios (up to 8 notes over two octaves).
pub fn arp_tones(c: Chord, tonic: i32, lo: i32, out: &mut [i32; 8]) -> usize {
    let q = QUAL[c.1 as usize];
    let n = q.len().min(4);
    let mut root = tonic + c.0 as i32;
    while root < lo {
        root += 12;
    }
    while root >= lo + 12 {
        root -= 12;
    }
    let mut tones = [0i32; 4];
    for i in 0..n {
        tones[i] = root + q[i] as i32;
    }
    // sort and dedupe pitch classes
    for a in 0..n {
        for b in a + 1..n {
            if tones[b] < tones[a] {
                tones.swap(a, b);
            }
        }
    }
    let mut k = 0;
    for o in 0..2 {
        for i in 0..n {
            if k < 8 {
                out[k] = tones[i] + 12 * o;
                k += 1;
            }
        }
    }
    k
}

// ---------------------------------------------------------------- melody

#[derive(Clone, Copy)]
pub struct MNote {
    pub st: u8,
    pub len: u8,
    pub pitch: u8,
}

pub const MAXN: usize = 48;

#[derive(Clone, Copy)]
pub struct Melody {
    pub n: u8,
    pub notes: [MNote; MAXN],
}
impl Melody {
    pub const EMPTY: Melody = Melody { n: 0, notes: [MNote { st: 0, len: 0, pitch: 0 }; MAXN] };
    fn push(&mut self, st: i32, len: i32, pitch: i32) {
        if (self.n as usize) < MAXN && st >= 0 && st < 128 && len > 0 {
            self.notes[self.n as usize] = MNote { st: st as u8, len: len.min(32) as u8, pitch: pitch.clamp(36, 100) as u8 };
            self.n += 1;
        }
    }
}

/// Two-bar rhythms (start step, length in 16ths): driving (game) and slow (titles, calm).
pub static RH_FAST: [&[(u8, u8)]; 8] = [
    &[(0, 3), (3, 3), (6, 2), (8, 4), (12, 4), (16, 3), (19, 3), (22, 2), (24, 8)],
    &[(0, 2), (2, 2), (4, 4), (8, 2), (10, 6), (16, 2), (18, 2), (20, 4), (24, 8)],
    &[(0, 6), (6, 2), (8, 4), (12, 4), (16, 8), (24, 4), (28, 4)],
    &[(2, 2), (4, 2), (6, 2), (8, 6), (14, 2), (16, 4), (20, 4), (24, 8)],
    &[(0, 4), (4, 2), (6, 6), (12, 4), (16, 4), (20, 2), (22, 2), (24, 8)],
    &[(0, 3), (3, 3), (6, 4), (10, 2), (12, 4), (16, 3), (19, 3), (22, 10)],
    &[(0, 2), (2, 2), (4, 2), (6, 2), (8, 4), (12, 4), (16, 12)],
    &[(0, 4), (6, 2), (8, 4), (12, 2), (14, 2), (16, 6), (22, 2), (24, 8)],
];
pub static RH_SLOW: [&[(u8, u8)]; 5] = [
    &[(0, 8), (8, 4), (12, 4), (16, 12), (28, 4)],
    &[(0, 6), (6, 2), (8, 8), (16, 4), (20, 4), (24, 8)],
    &[(0, 4), (4, 4), (8, 4), (12, 4), (16, 16)],
    &[(4, 4), (8, 4), (12, 4), (16, 6), (22, 2), (24, 8)],
    &[(0, 12), (12, 2), (14, 2), (16, 8), (24, 8)],
];

/// Anthemic two-bar rhythms (Le Néant): long notes and dotted, heroic pickups.
pub static RH_EPIC: [&[(u8, u8)]; 4] = [
    &[(0, 6), (6, 2), (8, 8), (16, 6), (22, 2), (24, 8)],
    &[(0, 4), (4, 4), (8, 4), (12, 4), (16, 12), (28, 4)],
    &[(0, 8), (8, 4), (12, 4), (16, 8), (24, 8)],
    &[(0, 3), (3, 3), (6, 2), (8, 8), (16, 3), (19, 3), (22, 2), (24, 8)],
];

/// Scale-degree contour for `n` notes: an arch (rise then fall), mostly steps, leaps recovered.
pub fn contour(rng: &mut Rng, n: usize, out: &mut [i32; 16]) {
    out[0] = 0;
    let mut recover = 0;
    for i in 1..n {
        let r = rng.f();
        // mostly steps (singable), some thirds, rare fourths
        let mut st: i32 = if r < 0.37 {
            1
        } else if r < 0.71 {
            -1
        } else if r < 0.76 {
            0
        } else if r < 0.86 {
            2
        } else if r < 0.94 {
            -2
        } else if r < 0.97 {
            3
        } else {
            -3
        };
        if recover != 0 {
            st = -recover;
            recover = 0;
        }
        let up_half = i * 2 < n;
        if up_half && st < 0 && rng.chance(0.45) {
            st = -st;
        }
        if !up_half && st > 0 && rng.chance(0.45) {
            st = -st;
        }
        if st.abs() >= 3 {
            recover = st.signum();
        }
        out[i] = (out[i - 1] + st).clamp(-4, 6);
    }
}

pub struct SecSpec<'a> {
    pub rhythm: &'a [(u8, u8)],
    pub contour: &'a [i32; 16],
    pub prog: &'a Prog,
    pub bpc: u8,
    pub mode: &'a [i8; 7],
    pub tonic: i32,
    pub anchor: i32,
    pub seq: i32,
    pub ornament: bool,
}

/// Writes one 8-bar section: call (bars 1-2), response (3-4, ends open), call again (5-6),
/// answer (7-8, comes home to the tonic).
pub fn write_section(rng: &mut Rng, s: &SecSpec) -> Melody {
    let mut mel = Melody::EMPTY;
    let base = 60 + s.tonic;
    let n = s.rhythm.len().min(16);
    let chord_at = |step: i32| -> Chord { s.prog[((step / 16) / s.bpc as i32) as usize % 4] };
    let mut last = 0;
    for seg in 0..4i32 {
        let anchor = match seg {
            1 => s.anchor + s.seq,
            3 => s.anchor + if s.seq > 0 { 0 } else { -1 },
            _ => s.anchor,
        };
        let off = seg * 32;
        let mut count = n;
        if seg == 3 {
            count = s.rhythm.iter().take(n).filter(|r| r.0 < 20).count().max(1);
        }
        for i in 0..count {
            let (st, len) = (s.rhythm[i].0 as i32, s.rhythm[i].1 as i32);
            let abs_st = off + st;
            let c = chord_at(abs_st);
            let scale = local_scale(s.mode, c);
            let mut m = deg_midi(anchor + s.contour[i], base, &scale);
            let strong = st % 8 == 0 || len >= 6;
            let dir = if i > 0 { s.contour[i] - s.contour[i - 1] } else { 0 };
            if strong {
                m = snap_near(m, if i > 0 { last } else { 0 }, s.tonic, c);
                if i > 0 && dir != 0 && fit(m) == last {
                    let alt = snap(m + dir.signum() * 2, s.tonic, c, true, dir);
                    if (alt - m).abs() <= 5 {
                        m = alt;
                    }
                }
            } else {
                // avoid a sustained minor ninth against the chord
                for &iv in QUAL[c.1 as usize] {
                    if pc(m - (s.tonic + c.0 as i32 + iv as i32)) == 1 && len >= 3 {
                        m -= 1;
                        break;
                    }
                }
            }
            let mut len = if seg == 3 { len.min(24 - st).max(1) } else { len };
            let last_in_seg = i + 1 == count;
            if seg == 1 && last_in_seg {
                // the response ends open: on the third or fifth, held
                let mut q = snap(m, s.tonic, c, true, 1);
                if pc(q - s.tonic) == 0 {
                    q = snap(q + 1, s.tonic, c, true, 1);
                }
                m = q;
                len = (30 - st).max(len);
            }
            if s.ornament && len >= 4 && !last_in_seg && rng.chance(0.4) {
                // split into a held note and a neighbour leading to the next note
                let nb = deg_midi(anchor + s.contour[i] + if rng.chance(0.5) { 1 } else { -1 }, base, &scale);
                mel.push(abs_st, len - 2, fit(m));
                mel.push(abs_st + len - 2, 2, fit(nb));
            } else {
                mel.push(abs_st, len, fit(m));
            }
            last = fit(m);
        }
        if seg == 3 {
            // the answer: come home to the tonic (or the chord tone nearest to it)
            let st = 24;
            let c = chord_at(off + st);
            let mut home = s.tonic + 60;
            while home < last - 6 {
                home += 12;
            }
            while home > last + 6 {
                home -= 12;
            }
            if !chord_has(c, 0, false) {
                home = snap(home, s.tonic, c, true, -1);
            }
            mel.push(off + st, 6, fit(home));
        }
    }
    mel
}

fn fit(mut m: i32) -> i32 {
    while m < 64 {
        m += 12;
    }
    while m > 86 {
        m -= 12;
    }
    m
}
