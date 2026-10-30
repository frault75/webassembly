// The nebula gas: a real-time fluid simulation (Stam's stable fluids with
// vorticity confinement) over the whole playfield. Engines, explosions and
// black holes stir it; the dye it carries is the glowing gas drawn behind the
// fight. 120 × 214 cells, a pressure solve of 20 Jacobi sweeps per frame:
// the loops are plain slices that the compiler turns into SIMD.

pub const NX: usize = 120;
pub const NY: usize = 214;
pub const N: usize = NX * NY;
pub const CELL: f32 = 3.0; // world units per cell

pub struct Fluid {
    pub u: Vec<f32>,
    pub v: Vec<f32>,
    tu: Vec<f32>,
    tv: Vec<f32>,
    p: Vec<f32>,
    tp: Vec<f32>,
    div: Vec<f32>,
    curl: Vec<f32>,
    pub dye: [Vec<f32>; 3],
    tdye: [Vec<f32>; 3],
    pub rgba: Vec<u8>,
    splats: Vec<Splat>,
    pub wind: f32, // cells per second the gas drifts down: the ship flies up
    pub vorticity: f32,
    pub fade: f32,
    // How bright the gas is on average (measured each step): when it gets thick, it fades faster.
    pub mean: f32,
}

#[derive(Clone, Copy)]
pub struct Splat {
    pub x: f32,
    pub y: f32,
    pub r: f32,
    pub fx: f32,
    pub fy: f32,
    pub rgb: [f32; 3],
    pub swirl: f32,  // tangential force (black holes)
    pub inward: f32, // radial force, negative pushes out
}

impl Fluid {
    pub fn new() -> Fluid {
        Fluid {
            u: vec![0.0; N],
            v: vec![0.0; N],
            tu: vec![0.0; N],
            tv: vec![0.0; N],
            p: vec![0.0; N],
            tp: vec![0.0; N],
            div: vec![0.0; N],
            curl: vec![0.0; N],
            dye: [vec![0.0; N], vec![0.0; N], vec![0.0; N]],
            tdye: [vec![0.0; N], vec![0.0; N], vec![0.0; N]],
            rgba: vec![0; N * 4],
            splats: Vec::with_capacity(256),
            wind: 6.0,
            vorticity: 9.0,
            fade: 0.35,
            mean: 0.0,
        }
    }

    pub fn clear(&mut self) {
        for a in [&mut self.u, &mut self.v, &mut self.p] {
            a.iter_mut().for_each(|x| *x = 0.0);
        }
        for d in self.dye.iter_mut() {
            d.iter_mut().for_each(|x| *x = 0.0);
        }
    }

    // A splat in world coordinates: force in world units per second, dye amounts.
    pub fn splat(&mut self, s: Splat) {
        if self.splats.len() < 256 {
            self.splats.push(s);
        }
    }

    // World velocity of the gas at a world point (for smoke that follows it).
    pub fn velocity_at(&self, x: f32, y: f32) -> (f32, f32) {
        let gx = x / CELL - 0.5;
        let gy = y / CELL - 0.5;
        (sample(&self.u, gx, gy) * CELL, (sample(&self.v, gx, gy) + self.wind) * CELL)
    }

    // The gas colour at a world point.
    pub fn dye_at(&self, x: f32, y: f32) -> (f32, f32, f32) {
        let gx = x / CELL - 0.5;
        let gy = y / CELL - 0.5;
        (sample(&self.dye[0], gx, gy), sample(&self.dye[1], gx, gy), sample(&self.dye[2], gx, gy))
    }

    pub fn step(&mut self, dt: f32) {
        let dt = dt.min(1.0 / 30.0);
        self.apply_splats();
        self.confine(dt);
        // Velocity carries itself.
        advect_velocity(&self.u, &self.v, &mut self.tu, &mut self.tv, dt);
        std::mem::swap(&mut self.u, &mut self.tu);
        std::mem::swap(&mut self.v, &mut self.tv);
        self.project();
        // The dye drifts with the gas and the wind, and slowly fades: faster when the screen fills
        // up (a stacked ship, black holes, bombs), so it never turns into a sheet of light.
        let extra = ((self.mean - 0.05) * 18.0).clamp(0.0, 3.0);
        let keep = (-(self.fade + extra) * dt).exp();
        advect_dye(&self.u, &self.v, &self.dye, &mut self.tdye, dt, self.wind, keep);
        std::mem::swap(&mut self.dye, &mut self.tdye);
        self.to_rgba();
    }

    fn apply_splats(&mut self) {
        let splats = std::mem::take(&mut self.splats);
        for s in &splats {
            let cx = s.x / CELL - 0.5;
            let cy = s.y / CELL - 0.5;
            let r = (s.r / CELL).max(0.7);
            let reach = (r * 2.5).ceil() as i32;
            let x0 = (cx as i32 - reach).max(1);
            let x1 = (cx as i32 + reach).min(NX as i32 - 2);
            let y0 = (cy as i32 - reach).max(1);
            let y1 = (cy as i32 + reach).min(NY as i32 - 2);
            let inv = 1.0 / (r * r);
            let fx = s.fx / CELL;
            let fy = s.fy / CELL;
            for y in y0..=y1 {
                for x in x0..=x1 {
                    let dx = x as f32 - cx;
                    let dy = y as f32 - cy;
                    let d2 = dx * dx + dy * dy;
                    let w = (-d2 * inv).exp();
                    if w < 0.01 {
                        continue;
                    }
                    let i = y as usize * NX + x as usize;
                    let mut ax = fx;
                    let mut ay = fy;
                    if s.swirl != 0.0 || s.inward != 0.0 {
                        let d = d2.sqrt().max(0.5);
                        ax += (-dy / d) * s.swirl - dx / d * s.inward;
                        ay += (dx / d) * s.swirl - dy / d * s.inward;
                    }
                    self.u[i] += ax * w;
                    self.v[i] += ay * w;
                    for c in 0..3 {
                        self.dye[c][i] += s.rgb[c] * w;
                    }
                }
            }
        }
        self.splats = splats;
        self.splats.clear();
    }

    // Vorticity confinement: puts back the small whirls the coarse grid loses.
    fn confine(&mut self, dt: f32) {
        for y in 1..NY - 1 {
            let row = y * NX;
            for x in 1..NX - 1 {
                let i = row + x;
                self.curl[i] = 0.5 * ((self.v[i + 1] - self.v[i - 1]) - (self.u[i + NX] - self.u[i - NX]));
            }
        }
        let eps = self.vorticity * dt;
        for y in 2..NY - 2 {
            let row = y * NX;
            for x in 2..NX - 2 {
                let i = row + x;
                let nx = 0.5 * (self.curl[i + 1].abs() - self.curl[i - 1].abs());
                let ny = 0.5 * (self.curl[i + NX].abs() - self.curl[i - NX].abs());
                let l = (nx * nx + ny * ny).sqrt() + 1e-5;
                let w = self.curl[i];
                self.u[i] += eps * (ny / l) * w;
                self.v[i] -= eps * (nx / l) * w;
            }
        }
    }

    // Makes the flow divergence-free: the gas swirls instead of piling up.
    fn project(&mut self) {
        for y in 1..NY - 1 {
            let row = y * NX;
            for x in 1..NX - 1 {
                let i = row + x;
                self.div[i] = 0.5 * (self.u[i + 1] - self.u[i - 1] + self.v[i + NX] - self.v[i - NX]);
            }
        }
        // Warm start from the last solve.
        self.p.iter_mut().for_each(|p| *p *= 0.8);
        for _ in 0..20 {
            for y in 1..NY - 1 {
                let row = y * NX;
                // Rows as fixed-length slices: no bounds checks left, the loop becomes SIMD.
                let up: &[f32; NX] = self.p[row - NX..row].try_into().unwrap();
                let mid: &[f32; NX] = self.p[row..row + NX].try_into().unwrap();
                let down: &[f32; NX] = self.p[row + NX..row + 2 * NX].try_into().unwrap();
                let d: &[f32; NX] = self.div[row..row + NX].try_into().unwrap();
                let out: &mut [f32; NX] = (&mut self.tp[row..row + NX]).try_into().unwrap();
                for x in 1..NX - 1 {
                    out[x] = (mid[x - 1] + mid[x + 1] + up[x] + down[x] - d[x]) * 0.25;
                }
            }
            // Edges: no pressure jump across the walls.
            for x in 0..NX {
                self.tp[x] = self.tp[NX + x];
                self.tp[(NY - 1) * NX + x] = self.tp[(NY - 2) * NX + x];
            }
            for y in 0..NY {
                self.tp[y * NX] = self.tp[y * NX + 1];
                self.tp[y * NX + NX - 1] = self.tp[y * NX + NX - 2];
            }
            std::mem::swap(&mut self.p, &mut self.tp);
        }
        for y in 1..NY - 1 {
            let row = y * NX;
            for x in 1..NX - 1 {
                let i = row + x;
                self.u[i] -= 0.5 * (self.p[i + 1] - self.p[i - 1]);
                self.v[i] -= 0.5 * (self.p[i + NX] - self.p[i - NX]);
            }
        }
        for x in 0..NX {
            self.v[x] = 0.0;
            self.v[(NY - 1) * NX + x] = 0.0;
        }
        for y in 0..NY {
            self.u[y * NX] = 0.0;
            self.u[y * NX + NX - 1] = 0.0;
        }
    }

    // Dye to 8-bit colour for the GPU: a soft tone curve, alpha from brightness.
    fn to_rgba(&mut self) {
        let (r, g, b) = (&self.dye[0][..N], &self.dye[1][..N], &self.dye[2][..N]);
        let tone = |x: f32| {
            let x = x.max(0.0) * 1.4;
            x / (1.0 + x)
        };
        let mut sum = 0.0f32;
        for (i, px) in self.rgba.chunks_exact_mut(4).enumerate().take(N) {
            let cr = tone(r[i]);
            let cg = tone(g[i]);
            let cb = tone(b[i]);
            sum += cr.max(cg).max(cb);
            px[0] = (cr * 255.0) as u8;
            px[1] = (cg * 255.0) as u8;
            px[2] = (cb * 255.0) as u8;
            px[3] = (cr.max(cg).max(cb) * 255.0) as u8;
        }
        self.mean = sum / N as f32;
    }
}

// Bilinear sample with clamping, in cell coordinates.
#[inline]
fn sample(f: &[f32], x: f32, y: f32) -> f32 {
    let x = x.max(0.0).min(NX as f32 - 1.001);
    let y = y.max(0.0).min(NY as f32 - 1.001);
    let x0 = x as usize;
    let y0 = y as usize;
    let tx = x - x0 as f32;
    let ty = y - y0 as f32;
    let i = y0 * NX + x0;
    let a = f[i] + (f[i + 1] - f[i]) * tx;
    let b = f[i + NX] + (f[i + NX + 1] - f[i + NX]) * tx;
    a + (b - a) * ty
}

// Where a backtraced point falls: the cell's index and the bilinear weights.
#[inline(always)]
fn locate(x: f32, y: f32) -> (usize, f32, f32) {
    let x = x.max(0.0).min(NX as f32 - 1.001);
    let y = y.max(0.0).min(NY as f32 - 1.001);
    let x0 = x as usize;
    let y0 = y as usize;
    (y0 * NX + x0, x - x0 as f32, y - y0 as f32)
}

#[inline(always)]
fn bilerp(f: &[f32], i: usize, tx: f32, ty: f32) -> f32 {
    // locate() keeps i + NX + 1 inside the grid.
    unsafe {
        let a = *f.get_unchecked(i);
        let b = *f.get_unchecked(i + 1);
        let c = *f.get_unchecked(i + NX);
        let d = *f.get_unchecked(i + NX + 1);
        let ab = a + (b - a) * tx;
        let cd = c + (d - c) * tx;
        ab + (cd - ab) * ty
    }
}

// Semi-Lagrangian advection: each cell looks back along the flow, once for
// both velocity components and once for the three dye channels.
fn advect_velocity(u: &[f32], v: &[f32], tu: &mut [f32], tv: &mut [f32], dt: f32) {
    let (u, v, tu, tv) = (&u[..N], &v[..N], &mut tu[..N], &mut tv[..N]);
    for y in 0..NY {
        let row = y * NX;
        for x in 0..NX {
            let i = row + x;
            let (j, tx, ty) = locate(x as f32 - dt * u[i], y as f32 - dt * v[i]);
            tu[i] = bilerp(u, j, tx, ty) * 0.998;
            tv[i] = bilerp(v, j, tx, ty) * 0.998;
        }
    }
}

fn advect_dye(u: &[f32], v: &[f32], src: &[Vec<f32>; 3], dst: &mut [Vec<f32>; 3], dt: f32, wind: f32, keep: f32) {
    let (u, v) = (&u[..N], &v[..N]);
    let (s0, s1, s2) = (&src[0][..N], &src[1][..N], &src[2][..N]);
    let [d0, d1, d2] = dst;
    let (d0, d1, d2) = (&mut d0[..N], &mut d1[..N], &mut d2[..N]);
    for y in 0..NY {
        let row = y * NX;
        for x in 0..NX {
            let i = row + x;
            let (j, tx, ty) = locate(x as f32 - dt * u[i], y as f32 - dt * (v[i] + wind));
            d0[i] = bilerp(s0, j, tx, ty) * keep;
            d1[i] = bilerp(s1, j, tx, ty) * keep;
            d2[i] = bilerp(s2, j, tx, ty) * keep;
        }
    }
}
