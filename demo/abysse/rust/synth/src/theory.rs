//! Harmony and melody: modes, chord qualities, progressions for every zone and scene, voice
//! leading and the motif-based melody writer (call / response / call / answer over each
//! 8-bar section). The same motif, written in scale degrees, is rendered in each zone's mode:
//! the descent darkens one tune instead of changing it.

use crate::m::*;

pub const AEOLIAN: [i8; 7] = [0, 2, 3, 5, 7, 8, 10];
pub const DORIAN: [i8; 7] = [0, 2, 3, 5, 7, 9, 10];
pub const PHRYGIAN: [i8; 7] = [0, 1, 3, 5, 7, 8, 10];
pub const IONIAN: [i8; 7] = [0, 2, 4, 5, 7, 9, 11];
pub const LYDIAN: [i8; 7] = [0, 2, 4, 6, 7, 9, 11];

pub const Q_MIN: u8 = 0;
pub const Q_MAJ: u8 = 1;
pub const Q_M7: u8 = 2;
pub const Q_MAJ7: u8 = 3;
#[allow(dead_code)]
pub const Q_DOM7: u8 = 4;
pub const Q_SUS2: u8 = 5;
pub const Q_SUS4: u8 = 6;
pub const Q_MADD9: u8 = 7;
pub const Q_ADD9: u8 = 8;
pub const Q_POW: u8 = 9;
pub const Q_M9: u8 = 10;
pub const Q_MAJ9: u8 = 11;
pub const Q_DOM9: u8 = 12;
pub const Q_DIM: u8 = 13;
/// Minor-ninth cluster (root, flat second, fifth): the abyss.
pub const Q_CL: u8 = 14;
/// Stacked fourths: open, unresolved.
pub const Q_QRT: u8 = 15;
/// Six-nine: warm, sunny.
pub const Q_69: u8 = 16;

pub static QUAL: [&[i8]; 17] = [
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
    &[0, 1, 7],
    &[0, 5, 10],
    &[0, 4, 7, 9, 14],
];

/// (root in semitones above the tonic, quality)
pub type Chord = (i8, u8);
pub type Prog = [Chord; 4];

// --- zone 0, Récif: Lydian wonder (the raised fourth, the major II)
pub static P_LYD_A: [Prog; 3] = [
    [(0, Q_MAJ9), (2, Q_ADD9), (9, Q_M7), (7, Q_ADD9)], // I II vi V
    [(0, Q_MAJ7), (2, Q_MAJ), (4, Q_M7), (2, Q_ADD9)],  // I II iii II
    [(0, Q_ADD9), (7, Q_MAJ), (2, Q_ADD9), (0, Q_MAJ7)], // I V II I
];
pub static P_LYD_B: [Prog; 2] = [
    [(9, Q_M7), (2, Q_MAJ), (7, Q_ADD9), (0, Q_MAJ7)], // vi II V I
    [(4, Q_M7), (9, Q_M7), (2, Q_ADD9), (7, Q_SUS4)],  // iii vi II Vsus4
];
// --- zone 1, Pente: Dorian, flowing (the major IV)
pub static P_DOR_A: [Prog; 3] = [
    [(0, Q_M7), (5, Q_MAJ), (3, Q_MAJ7), (10, Q_MAJ)],  // i IV III VII
    [(0, Q_MADD9), (10, Q_MAJ), (5, Q_MAJ), (0, Q_M7)], // i VII IV i
    [(0, Q_M9), (5, Q_DOM9), (0, Q_M9), (5, Q_DOM9)],   // i IV vamp
];
pub static P_DOR_B: [Prog; 2] = [
    [(3, Q_MAJ7), (5, Q_MAJ), (3, Q_MAJ7), (5, Q_ADD9)], // III IV
    [(3, Q_MAJ7), (10, Q_ADD9), (5, Q_MAJ), (0, Q_M7)],  // III VII IV i
];
// --- zone 2, Crépuscule: Aeolian, mysterious
pub static P_MIN_A: [Prog; 4] = [
    [(0, Q_MADD9), (8, Q_MAJ7), (3, Q_ADD9), (10, Q_MAJ)], // i VI III VII
    [(0, Q_MADD9), (8, Q_MAJ), (10, Q_MAJ), (0, Q_MIN)],   // i VI VII i
    [(8, Q_MAJ7), (10, Q_MAJ), (0, Q_MADD9), (0, Q_MIN)],  // VI VII i i
    [(5, Q_M7), (8, Q_MAJ7), (0, Q_MADD9), (10, Q_MAJ)],   // iv VI i VII
];
pub static P_MIN_B: [Prog; 3] = [
    [(8, Q_MAJ7), (10, Q_MAJ), (3, Q_ADD9), (7, Q_SUS4)], // VI VII III vsus4
    [(8, Q_MAJ7), (3, Q_MAJ), (10, Q_MAJ), (0, Q_MADD9)], // VI III VII i
    [(5, Q_M7), (3, Q_MAJ), (8, Q_MAJ7), (10, Q_MAJ)],    // iv III VI VII
];
// --- zone 3, Abysses: Phrygian, minimal
pub static P_PHR_A: [Prog; 3] = [
    [(0, Q_MIN), (1, Q_MAJ7), (0, Q_MIN), (8, Q_MAJ)], // i bII i bVI
    [(0, Q_MIN), (8, Q_MAJ), (1, Q_MAJ), (0, Q_MIN)],  // i bVI bII i
    [(0, Q_SUS4), (0, Q_MIN), (1, Q_MAJ7), (0, Q_MIN)], // i(sus) i bII i
];
pub static P_PHR_B: [Prog; 2] = [
    [(5, Q_MIN), (1, Q_MAJ7), (3, Q_MAJ), (0, Q_MIN)],  // iv bII bIII i
    [(8, Q_MAJ7), (1, Q_MAJ), (10, Q_MIN), (0, Q_MIN)], // bVI bII bvii i
];
// --- zone 4, Fosse: clusters and fourths around a Phrygian tonic, with notes from outside
pub static P_FOSSE_A: [Prog; 2] = [
    [(0, Q_CL), (10, Q_SUS2), (1, Q_MAJ7), (0, Q_POW)],
    [(0, Q_QRT), (1, Q_CL), (8, Q_QRT), (0, Q_CL)],
];
pub static P_FOSSE_B: [Prog; 2] = [
    [(8, Q_SUS2), (1, Q_CL), (10, Q_QRT), (0, Q_POW)],
    [(1, Q_MAJ7), (0, Q_CL), (8, Q_SUS2), (0, Q_QRT)],
];
/// The rare celestial chords of the Fosse: bright, from far away (relative to the tonic).
pub static CELESTIAL: [Chord; 4] = [(4, Q_MAJ), (6, Q_MAJ7), (2, Q_ADD9), (11, Q_MAJ)];
// --- the leviathan: Phrygian half-step menace
pub static P_LEV_A: [Prog; 2] = [
    [(0, Q_MIN), (1, Q_MAJ), (0, Q_MIN), (1, Q_MAJ)], // i bII
    [(0, Q_CL), (8, Q_MAJ), (1, Q_MAJ), (0, Q_CL)],
];
pub static P_LEV_B: [Prog; 2] = [
    [(5, Q_MIN), (1, Q_MAJ), (10, Q_MIN), (0, Q_CL)],
    [(8, Q_MAJ), (1, Q_MAJ), (7, Q_DIM), (0, Q_MIN)],
];
// --- the ascent: major, with the borrowed bVI-bVII-I of relief
pub static P_REM_A: [Prog; 3] = [
    [(5, Q_ADD9), (7, Q_MAJ), (9, Q_M7), (0, Q_ADD9)],  // IV V vi I
    [(0, Q_ADD9), (5, Q_MAJ7), (9, Q_M7), (7, Q_SUS4)], // I IV vi Vsus4
    [(9, Q_M7), (5, Q_MAJ7), (0, Q_ADD9), (7, Q_MAJ)],  // vi IV I V
];
pub static P_REM_B: [Prog; 2] = [
    [(8, Q_MAJ), (10, Q_MAJ), (0, Q_ADD9), (0, Q_MAJ7)],    // bVI bVII I
    [(5, Q_MAJ7), (7, Q_ADD9), (8, Q_MAJ), (10, Q_ADD9)],   // IV V bVI bVII
];
// --- the ship (surface): sunny, a little nostalgic (the borrowed minor iv)
pub static P_BASE: [Prog; 4] = [
    [(0, Q_69), (5, Q_MAJ7), (9, Q_M7), (7, Q_SUS4)],  // I IV vi Vsus4
    [(0, Q_MAJ7), (2, Q_ADD9), (9, Q_M7), (5, Q_MAJ7)], // I II vi IV (Lydian)
    [(5, Q_MAJ7), (7, Q_ADD9), (4, Q_M7), (9, Q_M7)],  // IV V iii vi
    [(0, Q_MAJ7), (4, Q_M7), (5, Q_MAJ7), (5, Q_M7)],  // I iii IV iv
];
// --- the bestiary: contemplative
pub static P_CODEX: [Prog; 3] = [
    [(0, Q_MAJ7), (5, Q_MAJ7), (9, Q_M7), (7, Q_SUS4)], // I IV vi Vsus4
    [(0, Q_ADD9), (9, Q_M7), (5, Q_MAJ7), (2, Q_M7)],   // I vi IV ii
    [(0, Q_MAJ7), (2, Q_ADD9), (0, Q_MAJ7), (2, Q_ADD9)], // I II (Lydian sway)
];
// --- the wreck: a lament
pub static P_NAUF: [Prog; 2] = [
    [(0, Q_MADD9), (8, Q_MAJ7), (5, Q_M7), (0, Q_MIN)], // i VI iv i
    [(0, Q_MADD9), (3, Q_MAJ7), (8, Q_MAJ7), (0, Q_MIN)],
];

/// Major pentatonic on `root`: notes on the other degrees move to their neighbour.
pub fn penta(m: i32, root: i32) -> i32 {
    match pc(m - root) {
        1 | 5 | 10 => m - 1,
        3 | 6 | 8 | 11 => m + 1,
        _ => m,
    }
}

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
        // a triad gets its octave; a power chord (root, fifth, octave) its fifth above
        iv = [q[0] as i32, q[1] as i32, q[2] as i32, if q[2] == 12 { 19 } else { 12 }];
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
    if best_cost >= 1e9 {
        // nothing passed the span limit (power chords, wide clusters): close position near the centre
        let mut r = root;
        while r < center - 6 {
            r += 12;
        }
        while r >= center + 6 {
            r -= 12;
        }
        for j in 0..k {
            best[j] = r + iv[j];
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

/// Two-bar rhythms (start step, length in 16ths), slow enough to sing underwater.
pub static RH_SLOW: [&[(u8, u8)]; 5] = [
    &[(0, 8), (8, 4), (12, 4), (16, 12), (28, 4)],
    &[(0, 6), (6, 2), (8, 8), (16, 4), (20, 4), (24, 8)],
    &[(0, 4), (4, 4), (8, 4), (12, 4), (16, 16)],
    &[(4, 4), (8, 4), (12, 4), (16, 6), (22, 2), (24, 8)],
    &[(0, 12), (12, 2), (14, 2), (16, 8), (24, 8)],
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
