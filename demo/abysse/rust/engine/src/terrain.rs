// The cave: a column of water and rock 135 m wide and 4 km deep, generated
// chunk by chunk as the sub goes down. Every cell keeps its signed distance to
// the rock (positive in the water), which serves the collisions, the creatures'
// steering, the sonar and, on the GPU, the rock's shape and the lamp's shadows.

use crate::math::*;

pub const CELL: f32 = 4.0;
pub const CW: usize = 270;
pub const W: f32 = CW as f32 * CELL;
pub const UNITS_PER_M: f32 = 8.0;
pub const MAX_M: f32 = 4000.0;
pub const CHUNK: usize = 64;
pub const CHUNKS: usize = (MAX_M * UNITS_PER_M / CELL) as usize / CHUNK + 3;
pub const ROWS: usize = CHUNKS * CHUNK;
pub const BAND: usize = 32; // cells: distances are exact up to this far
pub const RING: usize = 512; // rows of the GPU copy around the camera

// Where each zone starts, in metres.
pub const ZONE_M: [f32; 5] = [0.0, 150.0, 500.0, 1200.0, 2500.0];

pub fn zone_of(m: f32) -> usize {
    let mut z = 0;
    for (i, start) in ZONE_M.iter().enumerate() {
        if m >= *start {
            z = i;
        }
    }
    z
}

#[derive(Clone, Copy)]
pub struct Chamber {
    pub x: f32,
    pub y: f32,
    pub r: f32,
    pub kind: u8, // 0 grotto, 1 wreck, 2 kelp forest, 3 vents, 4 ruins, 5 crystal garden
}

pub struct Terrain {
    seed: u32,
    pub solid: Vec<u8>,
    pub dist: Vec<f32>,
    dens: Vec<f32>,
    pub mat: Vec<u8>,
    pub cx: Vec<f32>,
    pub hw: Vec<f32>,
    pub chambers: Vec<Chamber>,
    solid_done: Vec<bool>,
    pub dist_done: Vec<bool>,
    pub ring: Vec<u8>,
    ring_row: Vec<i32>,
    pub spans: Vec<u32>,
    // Scratch for the distance transform.
    g: Vec<f32>,
    tmp_f: Vec<f32>,
    tmp_d: Vec<f32>,
    tmp_v: Vec<usize>,
    tmp_z: Vec<f32>,
}

const INF: f32 = 1e20;

impl Terrain {
    pub fn new(seed: u32) -> Terrain {
        let mut t = Terrain {
            seed,
            solid: vec![0; ROWS * CW],
            dist: vec![0.0; ROWS * CW],
            dens: vec![0.0; ROWS * CW],
            mat: vec![0; ROWS * CW],
            cx: vec![W / 2.0; ROWS],
            hw: vec![200.0; ROWS],
            chambers: Vec::new(),
            solid_done: vec![false; CHUNKS],
            dist_done: vec![false; CHUNKS],
            ring: vec![0; RING * CW * 4],
            ring_row: vec![-1; RING],
            spans: Vec::with_capacity(64),
            g: Vec::new(),
            tmp_f: vec![0.0; ROWS.max(CW) + 1],
            tmp_d: vec![0.0; ROWS.max(CW) + 1],
            tmp_v: vec![0; ROWS.max(CW) + 1],
            tmp_z: vec![0.0; ROWS.max(CW) + 2],
        };
        t.plan();
        t
    }

    // The shape of the descent: the shaft's centre and half-width for every row, and the side chambers.
    fn plan(&mut self) {
        let s = self.seed;
        let mut rng = Rng::new(s as u64 ^ 0xCAFE);
        let p1 = rng.range(0.0, TAU);
        let p2 = rng.range(0.0, TAU);
        for r in 0..ROWS {
            let y = (r as f32 + 0.5) * CELL;
            let m = y / UNITS_PER_M;
            let n = fbm(s ^ 0x11, y / 700.0, 0.5, 3);
            let base = if m < 150.0 {
                lerp(170.0, 150.0, m / 150.0)
            } else if m < 500.0 {
                120.0 + 50.0 * n
            } else if m < 1200.0 {
                112.0 + 50.0 * n
            } else if m < 2500.0 {
                100.0 + 40.0 * n
            } else {
                110.0 + 50.0 * n
            };
            // A rhythm: tight passages, then vast caverns.
            let rhythm = fbm(s ^ 0x12, y / 1300.0, 7.7, 3);
            let open = smoothstep(0.32, 0.7, rhythm);
            let hw = if m < 150.0 { base } else { base * lerp(0.5, 2.1, open) };
            let amp = (W / 2.0 - hw - 90.0).max(0.0);
            let wander = 0.55 * (y / 1100.0 + p1).sin() + 0.3 * (y / 430.0 + p2).sin() + 0.4 * (fbm(s ^ 0x22, y / 500.0, 3.3, 3) - 0.5);
            // The blue hole starts straight under the ship.
            let calm = smoothstep(500.0, 1600.0, y);
            self.cx[r] = W / 2.0 + amp * clamp(wander, -1.0, 1.0) * calm;
            self.hw[r] = hw;
        }
        // Side chambers, one every few chunks, alternating sides.
        let mut side = rng.sign();
        let mut c = 5;
        while c < CHUNKS - 3 {
            // Chambers come every two or three chunks.
            let row = c * CHUNK + rng.int(8, CHUNK as i32 - 8) as usize;
            let y = (row as f32 + 0.5) * CELL;
            let m = y / UNITS_PER_M;
            let z = zone_of(m);
            let r = match z {
                0 => rng.range(80.0, 130.0),
                1 => rng.range(90.0, 150.0),
                2 => rng.range(100.0, 170.0),
                3 => rng.range(100.0, 180.0),
                _ => rng.range(140.0, 240.0),
            };
            let kind = match z {
                0 => rng.pick(&[0u8, 2, 5]),
                1 => rng.pick(&[1u8, 2, 2, 0, 5]),
                2 => rng.pick(&[1u8, 0, 5, 1]),
                3 => rng.pick(&[3u8, 3, 4, 5, 0]),
                _ => rng.pick(&[4u8, 4, 3, 5, 0]),
            };
            let x = clamp(self.cx[row] + side * (self.hw[row] + r * 0.55), r + 40.0, W - r - 40.0);
            self.chambers.push(Chamber { x, y, r, kind });
            side = -side;
            c += rng.int(2, 3) as usize;
        }
    }

    // Rock (> 0) or water (< 0) at a point.
    fn density(&self, x: f32, y: f32) -> f32 {
        if y < 0.0 {
            return -1.0;
        }
        let s = self.seed;
        let m = y / UNITS_PER_M;
        let row = ((y / CELL) as usize).min(ROWS - 1);
        let cx = self.cx[row];
        let hw = self.hw[row];
        let dx = (x - cx).abs();
        let wx = fbm(s ^ 0x31, x / 260.0, y / 260.0, 3) - 0.5;
        let wy = fbm(s ^ 0x32, x / 260.0, y / 260.0, 3) - 0.5;
        let n = fbm(s ^ 0x33, (x + wx * 200.0) / 210.0, (y + wy * 200.0) / 210.0, 4);
        let detail = noise(s ^ 0x3a, x / 46.0, y / 46.0);
        let mut f = (dx - hw) / 80.0 + (n - 0.5) * 1.9 + (detail - 0.5) * 0.25;
        // Side caverns that open and close along the walls.
        let cav = fbm(s ^ 0x34, x / 320.0, y / 320.0, 3);
        f -= smoothstep(0.6, 0.78, cav) * 2.6;
        // Pillars and arches near the walls.
        let p = fbm(s ^ 0x35, x / 85.0, y / 85.0, 3);
        f += smoothstep(0.7, 0.84, p) * 2.2 * smoothstep(hw * 0.45, hw * 0.8, dx);
        // In the vast caverns, islands of rock split the way in two.
        let wide = smoothstep(210.0, 300.0, hw);
        let isl = fbm(s ^ 0x39, x / 130.0, y / 130.0, 3);
        f += wide * smoothstep(0.4, 0.58, isl) * 3.0 * smoothstep(hw * 0.5, hw * 0.15, dx);
        // The surface bay: a sunny reef floor on both sides of the blue hole.
        if m < 170.0 {
            let edge = 1.0 - clamp(x.min(W - x) / 300.0, 0.0, 1.0);
            let floor = 360.0 + 110.0 * fbm(s ^ 0x36, x / 210.0, 0.7, 4) - 230.0 * edge * edge;
            let mounds = fbm(s ^ 0x37, x / 60.0, y / 60.0, 3);
            let reef = ((y - floor) / 26.0).min((dx - hw) / 50.0) + (mounds - 0.5) * 1.1;
            f = lerp(reef, f, smoothstep(130.0, 170.0, m));
        }
        // Chambers.
        for ch in self.chambers.iter() {
            let dy = y - ch.y;
            if dy.abs() > ch.r * 1.3 {
                continue;
            }
            let d = len(x - ch.x, dy * 1.25) / ch.r;
            if d < 1.3 {
                f -= 3.2 * smoothstep(1.15, 0.55, d + (n - 0.5) * 0.35);
            }
        }
        // The way down never closes: the middle of a passage, or both sides of an island.
        if m < MAX_M - 40.0 && m > 40.0 {
            if (wide < 0.6 && dx < (hw * 0.3).max(28.0)) || (wide > 0.4 && (dx - hw * 0.68).abs() < 30.0) {
                f = f.min(-0.25);
            }
        }
        // Side walls and the floor of the world.
        if x < 30.0 || x > W - 30.0 || m > MAX_M - 6.0 {
            f = f.max(1.0);
        }
        // The trench floor: an uneven bottom.
        if m > MAX_M - 60.0 {
            f = f.max((m - (MAX_M - 30.0) + 25.0 * (fbm(s ^ 0x38, x / 90.0, 0.2, 3) - 0.5)) / 6.0);
        }
        f
    }

    fn gen_solid(&mut self, c: usize) {
        if c >= CHUNKS || self.solid_done[c] {
            return;
        }
        self.solid_done[c] = true;
        let s = self.seed;
        for r in c * CHUNK..(c + 1) * CHUNK {
            let y = (r as f32 + 0.5) * CELL;
            let m = y / UNITS_PER_M;
            let zf = zone_of(m);
            for i in 0..CW {
                let x = (i as f32 + 0.5) * CELL;
                let d = self.density(x, y);
                self.solid[r * CW + i] = (d > 0.0) as u8;
                self.dens[r * CW + i] = d;
                // Rock type by zone, dithered near the boundaries, and a variation.
                let jitter = (noise(s ^ 0x41, x / 30.0, y / 30.0) - 0.5) * 60.0;
                let z = zone_of(m + jitter).max(zf.saturating_sub(1)).min(zf + 1);
                let v = (fbm(s ^ 0x42, x / 40.0, y / 40.0, 2) * 31.0) as u8;
                self.mat[r * CW + i] = (z as u8) << 5 | v.min(31);
            }
        }
    }

    // Exact signed distances for a chunk (Felzenszwalb's transform over a window around it).
    pub fn gen_dist(&mut self, c: usize) {
        if c >= CHUNKS || self.dist_done[c] {
            return;
        }
        for k in c.saturating_sub(1)..(c + 2).min(CHUNKS) {
            self.gen_solid(k);
        }
        self.compute_dist(c);
        self.dist_done[c] = true;
    }

    fn compute_dist(&mut self, c: usize) {
        let r0 = (c * CHUNK).saturating_sub(BAND);
        let r1 = ((c + 1) * CHUNK + BAND).min(ROWS);
        let h = r1 - r0;
        let n = h * CW;
        if self.g.len() < n * 2 {
            self.g.resize(n * 2, 0.0);
        }
        // Two grids: distance to rock (for water cells) and to water (for rock cells).
        for r in 0..h {
            for i in 0..CW {
                let sol = self.solid[(r0 + r) * CW + i] != 0;
                self.g[r * CW + i] = if sol { 0.0 } else { INF };
                self.g[n + r * CW + i] = if sol { INF } else { 0.0 };
            }
        }
        for pass in 0..2 {
            let base = pass * n;
            // Columns.
            for i in 0..CW {
                for r in 0..h {
                    self.tmp_f[r] = self.g[base + r * CW + i];
                }
                edt_1d(&self.tmp_f, &mut self.tmp_d, &mut self.tmp_v, &mut self.tmp_z, h);
                for r in 0..h {
                    self.g[base + r * CW + i] = self.tmp_d[r];
                }
            }
            // Rows.
            for r in 0..h {
                self.tmp_f[..CW].copy_from_slice(&self.g[base + r * CW..base + (r + 1) * CW]);
                edt_1d(&self.tmp_f, &mut self.tmp_d, &mut self.tmp_v, &mut self.tmp_z, CW);
                self.g[base + r * CW..base + (r + 1) * CW].copy_from_slice(&self.tmp_d[..CW]);
            }
        }
        let max = BAND as f32 * CELL;
        for r in c * CHUNK..((c + 1) * CHUNK).min(ROWS) {
            let w = r - r0;
            for i in 0..CW {
                let k = w * CW + i;
                let mut d = (if self.solid[r * CW + i] != 0 { -(self.g[n + k].sqrt() - 0.5) } else { self.g[k].sqrt() - 0.5 }) * CELL;
                // Near the wall, the smooth density gives the distance below a cell: no staircase.
                if d.abs() < 2.5 * CELL && i > 0 && i < CW - 1 && r > 0 && r < ROWS - 1 && self.solid_done[(r + 1) / CHUNK] && self.solid_done[(r - 1) / CHUNK] {
                    let j = r * CW + i;
                    let gx = (self.dens[j + 1] - self.dens[j - 1]) / (2.0 * CELL);
                    let gy = (self.dens[j + CW] - self.dens[j - CW]) / (2.0 * CELL);
                    let gl = (gx * gx + gy * gy).sqrt();
                    if gl > 1e-5 {
                        let sub = clamp(-self.dens[j] / gl, -2.5 * CELL, 2.5 * CELL);
                        let k2 = smoothstep(2.5 * CELL, 1.5 * CELL, d.abs());
                        d = lerp(d, sub, k2);
                    }
                }
                self.dist[r * CW + i] = clamp(d, -max, max);
            }
        }
    }

    // The rock is cut away (the drill): returns how many cells were removed.
    pub fn carve(&mut self, x: f32, y: f32, radius: f32) -> u32 {
        let r = (radius / CELL).ceil() as i32;
        let ci = (x / CELL) as i32;
        let cr = (y / CELL) as i32;
        let mut removed = 0;
        let mut chunks = [usize::MAX; 3];
        for dr in -r..=r {
            for di in -r..=r {
                let (i, row) = (ci + di, cr + dr);
                if i < 2 || i >= CW as i32 - 2 || row < 1 || row >= ROWS as i32 - 2 {
                    continue;
                }
                if (di * di + dr * dr) as f32 > (radius / CELL).powi(2) {
                    continue;
                }
                let k = row as usize * CW + i as usize;
                if self.solid[k] != 0 {
                    self.solid[k] = 0;
                    self.dens[k] = -0.5;
                    removed += 1;
                    let c = row as usize / CHUNK;
                    if !chunks.contains(&c) {
                        if let Some(slot) = chunks.iter_mut().find(|s| **s == usize::MAX) {
                            *slot = c;
                        }
                    }
                }
            }
        }
        if removed > 0 {
            // The chunks around the hole get new distances, and the GPU copy is refreshed.
            let mut redo: Vec<usize> = Vec::new();
            for c in chunks.iter().filter(|c| **c != usize::MAX) {
                for k in c.saturating_sub(1)..(c + 2).min(CHUNKS) {
                    if self.dist_done[k] && !redo.contains(&k) {
                        redo.push(k);
                    }
                }
            }
            for k in redo {
                self.compute_dist(k);
                for row in k * CHUNK..(k + 1) * CHUNK {
                    let rr = row % RING;
                    if self.ring_row[rr] == row as i32 {
                        self.ring_row[rr] = -1;
                    }
                }
            }
        }
        removed
    }

    // Signed distance at a world point (bilinear between cell centres); rock outside the world.
    pub fn sdf(&self, x: f32, y: f32) -> f32 {
        if y < 0.0 {
            return 200.0 - y;
        }
        let fx = x / CELL - 0.5;
        let fy = y / CELL - 0.5;
        if fx < 0.0 || fx >= (CW - 1) as f32 || fy >= (ROWS - 1) as f32 {
            return -50.0;
        }
        let fy = fy.max(0.0);
        let i = fx as usize;
        let r = fy as usize;
        if !self.dist_done[r / CHUNK] || !self.dist_done[(r + 1) / CHUNK] {
            return 100.0;
        }
        let tx = fx - i as f32;
        let ty = fy - r as f32;
        let k = r * CW + i;
        let a = self.dist[k] + (self.dist[k + 1] - self.dist[k]) * tx;
        let b = self.dist[k + CW] + (self.dist[k + CW + 1] - self.dist[k + CW]) * tx;
        a + (b - a) * ty
    }

    // Direction away from the rock.
    pub fn normal(&self, x: f32, y: f32) -> (f32, f32) {
        let e = CELL;
        let gx = self.sdf(x + e, y) - self.sdf(x - e, y);
        let gy = self.sdf(x, y + e) - self.sdf(x, y - e);
        let l = len(gx, gy).max(1e-4);
        (gx / l, gy / l)
    }

    pub fn is_rock(&self, x: f32, y: f32) -> bool {
        self.sdf(x, y) < 0.0
    }

    // Does a straight line stay in the water? (Sight, sonar, creatures.)
    pub fn clear(&self, x0: f32, y0: f32, x1: f32, y1: f32, margin: f32) -> bool {
        let dx = x1 - x0;
        let dy = y1 - y0;
        let l = len(dx, dy);
        if l < 1.0 {
            return true;
        }
        let mut t = 0.0;
        while t < l {
            let d = self.sdf(x0 + dx * t / l, y0 + dy * t / l);
            if d < margin {
                return false;
            }
            t += (d - margin).max(CELL);
        }
        true
    }

    // Makes sure the chunks near a depth exist (a few ahead of the sub).
    pub fn ensure(&mut self, y: f32, ahead: usize) {
        let c = ((y.max(0.0) / CELL) as usize / CHUNK).min(CHUNKS - 1);
        for k in c.saturating_sub(2)..(c + ahead + 1).min(CHUNKS) {
            self.gen_dist(k);
        }
    }

    // Refreshes the GPU copy around the camera: rows that changed are listed in `spans`.
    pub fn update_ring(&mut self, cam_y: f32) {
        self.spans.clear();
        let cam_row = (cam_y.max(0.0) / CELL) as usize;
        let top = cam_row.saturating_sub(RING / 2).min(ROWS - RING);
        let mut run_start: i64 = -1;
        let mut run_len = 0u32;
        for row in top..top + RING {
            let rr = row % RING;
            if self.ring_row[rr] == row as i32 {
                if run_start >= 0 {
                    self.spans.push(run_start as u32);
                    self.spans.push(run_len);
                    run_start = -1;
                }
                continue;
            }
            if !self.dist_done[row / CHUNK] {
                self.gen_dist(row / CHUNK);
            }
            self.write_ring_row(row);
            self.ring_row[rr] = row as i32;
            if run_start >= 0 && (run_start as usize + run_len as usize) == rr {
                run_len += 1;
            } else {
                if run_start >= 0 {
                    self.spans.push(run_start as u32);
                    self.spans.push(run_len);
                }
                run_start = rr as i64;
                run_len = 1;
            }
        }
        if run_start >= 0 {
            self.spans.push(run_start as u32);
            self.spans.push(run_len);
        }
    }

    // A row for the GPU: R fine distance (±16 units), G coarse (±128), B rock type, A variation.
    fn write_ring_row(&mut self, row: usize) {
        let rr = row % RING;
        for i in 0..CW {
            let k = row * CW + i;
            let d = self.dist[k];
            let o = (rr * CW + i) * 4;
            self.ring[o] = (clamp(d / 16.0, -1.0, 1.0) * 127.5 + 127.5) as u8;
            self.ring[o + 1] = (clamp(d / 128.0, -1.0, 1.0) * 127.5 + 127.5) as u8;
            let m = self.mat[k];
            self.ring[o + 2] = (m >> 5) * 51;
            self.ring[o + 3] = (m & 31) * 8;
        }
    }

    pub fn cx_at(&self, y: f32) -> f32 {
        self.cx[((y.max(0.0) / CELL) as usize).min(ROWS - 1)]
    }

    pub fn hw_at(&self, y: f32) -> f32 {
        self.hw[((y.max(0.0) / CELL) as usize).min(ROWS - 1)]
    }
}

// Squared Euclidean distance transform of a sampled function (Felzenszwalb & Huttenlocher).
fn edt_1d(f: &[f32], d: &mut [f32], v: &mut [usize], z: &mut [f32], n: usize) {
    let mut k = 0usize;
    v[0] = 0;
    z[0] = -INF;
    z[1] = INF;
    for q in 1..n {
        let fq = f[q] + (q * q) as f32;
        loop {
            let p = v[k];
            let s = (fq - (f[p] + (p * p) as f32)) / (2.0 * (q as f32 - p as f32));
            if s <= z[k] {
                if k == 0 {
                    // Nothing left to compare: q starts over.
                    v[0] = q;
                    z[0] = -INF;
                    z[1] = INF;
                    break;
                }
                k -= 1;
            } else {
                k += 1;
                v[k] = q;
                z[k] = s;
                z[k + 1] = INF;
                break;
            }
        }
    }
    k = 0;
    for q in 0..n {
        while z[k + 1] < q as f32 {
            k += 1;
        }
        let p = v[k];
        let dq = q as f32 - p as f32;
        d[q] = dq * dq + f[p];
    }
}
