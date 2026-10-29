// The water around the sub: a stable-fluids simulation (Stam, with vorticity
// confinement) on a window of 72 × 128 cells that follows the camera. Thrusters,
// creatures and vents stir it; it carries silt (the murk that hides the view
// when the sub scrapes the bottom) and moves the plankton, the bubbles and the
// fish. Rock cells are walls.

use crate::terrain::Terrain;

pub const NX: usize = 72;
pub const NY: usize = 128;
pub const N: usize = NX * NY;
pub const CELL: f32 = 8.0;

pub struct Fluid {
    pub u: Vec<f32>,
    pub v: Vec<f32>,
    pub silt: Vec<f32>,
    wall: Vec<u8>,
    tu: Vec<f32>,
    tv: Vec<f32>,
    ts: Vec<f32>,
    p: Vec<f32>,
    tp: Vec<f32>,
    div: Vec<f32>,
    curl: Vec<f32>,
    pub ox: i32, // origin, in cells of the world
    pub oy: i32,
    pub tex: Vec<u8>, // silt for the GPU
    splats: Vec<Splat>,
}

#[derive(Clone, Copy)]
pub struct Splat {
    pub x: f32,
    pub y: f32,
    pub r: f32,
    pub fx: f32,
    pub fy: f32,
    pub silt: f32,
}

impl Fluid {
    pub fn new() -> Fluid {
        Fluid {
            u: vec![0.0; N],
            v: vec![0.0; N],
            silt: vec![0.0; N],
            wall: vec![0; N],
            tu: vec![0.0; N],
            tv: vec![0.0; N],
            ts: vec![0.0; N],
            p: vec![0.0; N],
            tp: vec![0.0; N],
            div: vec![0.0; N],
            curl: vec![0.0; N],
            ox: 0,
            oy: 0,
            tex: vec![0; N],
            splats: Vec::with_capacity(128),
        }
    }

    pub fn splat(&mut self, s: Splat) {
        if self.splats.len() < 128 {
            self.splats.push(s);
        }
    }

    // World velocity of the water at a point (zero outside the window).
    pub fn velocity_at(&self, x: f32, y: f32) -> (f32, f32) {
        let gx = x / CELL - self.ox as f32 - 0.5;
        let gy = y / CELL - self.oy as f32 - 0.5;
        if gx < 0.0 || gy < 0.0 || gx >= (NX - 1) as f32 || gy >= (NY - 1) as f32 {
            return (0.0, 0.0);
        }
        (sample(&self.u, gx, gy) * CELL, sample(&self.v, gx, gy) * CELL)
    }

    pub fn silt_at(&self, x: f32, y: f32) -> f32 {
        let gx = x / CELL - self.ox as f32 - 0.5;
        let gy = y / CELL - self.oy as f32 - 0.5;
        if gx < 0.0 || gy < 0.0 || gx >= (NX - 1) as f32 || gy >= (NY - 1) as f32 {
            return 0.0;
        }
        sample(&self.silt, gx, gy)
    }

    // Keeps the window centred on the camera, shifting what it holds.
    pub fn follow(&mut self, cam_x: f32, cam_y: f32, terrain: &Terrain) {
        let nox = ((cam_x / CELL) as i32 - NX as i32 / 2).max(0).min((crate::terrain::W / CELL) as i32 - NX as i32);
        let noy = (cam_y / CELL) as i32 - NY as i32 / 2;
        let (dx, dy) = (nox - self.ox, noy - self.oy);
        if dx != 0 || dy != 0 {
            for f in [&mut self.u, &mut self.v, &mut self.silt, &mut self.p] {
                shift(f, dx, dy, &mut self.tu);
            }
            self.ox = nox;
            self.oy = noy;
        }
        // Rock cells, from the cave.
        for j in 0..NY {
            let y = (self.oy + j as i32) as f32 * CELL + CELL * 0.5;
            for i in 0..NX {
                let x = (self.ox + i as i32) as f32 * CELL + CELL * 0.5;
                self.wall[j * NX + i] = (terrain.sdf(x, y) < 0.0) as u8;
            }
        }
    }

    pub fn step(&mut self, dt: f32) {
        let dt = dt.min(1.0 / 30.0);
        self.apply_splats();
        self.confine(dt, 6.0);
        advect2(&self.u, &self.v, &mut self.tu, &mut self.tv, dt);
        std::mem::swap(&mut self.u, &mut self.tu);
        std::mem::swap(&mut self.v, &mut self.tv);
        self.walls();
        self.project();
        self.walls();
        advect1(&self.u, &self.v, &self.silt, &mut self.ts, dt, (-0.25 * dt).exp());
        std::mem::swap(&mut self.silt, &mut self.ts);
        for (t, s) in self.tex.iter_mut().zip(self.silt.iter()) {
            let x = s.max(0.0) * 1.3;
            *t = (x / (1.0 + x) * 255.0) as u8;
        }
    }

    fn walls(&mut self) {
        for k in 0..N {
            if self.wall[k] != 0 {
                self.u[k] = 0.0;
                self.v[k] = 0.0;
            }
        }
    }

    fn apply_splats(&mut self) {
        let splats = std::mem::take(&mut self.splats);
        for s in &splats {
            let cx = s.x / CELL - self.ox as f32 - 0.5;
            let cy = s.y / CELL - self.oy as f32 - 0.5;
            let r = (s.r / CELL).max(0.7);
            let reach = (r * 2.5).ceil() as i32;
            let inv = 1.0 / (r * r);
            for y in (cy as i32 - reach).max(1)..=(cy as i32 + reach).min(NY as i32 - 2) {
                for x in (cx as i32 - reach).max(1)..=(cx as i32 + reach).min(NX as i32 - 2) {
                    let ddx = x as f32 - cx;
                    let ddy = y as f32 - cy;
                    let w = (-(ddx * ddx + ddy * ddy) * inv).exp();
                    if w < 0.01 {
                        continue;
                    }
                    let i = y as usize * NX + x as usize;
                    self.u[i] += s.fx / CELL * w;
                    self.v[i] += s.fy / CELL * w;
                    self.silt[i] += s.silt * w;
                }
            }
        }
        self.splats = splats;
        self.splats.clear();
    }

    fn confine(&mut self, dt: f32, strength: f32) {
        for y in 1..NY - 1 {
            for x in 1..NX - 1 {
                let i = y * NX + x;
                self.curl[i] = 0.5 * ((self.v[i + 1] - self.v[i - 1]) - (self.u[i + NX] - self.u[i - NX]));
            }
        }
        let eps = strength * dt;
        for y in 2..NY - 2 {
            for x in 2..NX - 2 {
                let i = y * NX + x;
                let nx = 0.5 * (self.curl[i + 1].abs() - self.curl[i - 1].abs());
                let ny = 0.5 * (self.curl[i + NX].abs() - self.curl[i - NX].abs());
                let l = (nx * nx + ny * ny).sqrt() + 1e-5;
                let w = self.curl[i];
                self.u[i] += eps * (ny / l) * w;
                self.v[i] -= eps * (nx / l) * w;
            }
        }
    }

    fn project(&mut self) {
        for y in 1..NY - 1 {
            for x in 1..NX - 1 {
                let i = y * NX + x;
                self.div[i] = 0.5 * (self.u[i + 1] - self.u[i - 1] + self.v[i + NX] - self.v[i - NX]);
            }
        }
        self.p.iter_mut().for_each(|p| *p *= 0.8);
        for _ in 0..16 {
            for y in 1..NY - 1 {
                let row = y * NX;
                let up: &[f32; NX] = self.p[row - NX..row].try_into().unwrap();
                let mid: &[f32; NX] = self.p[row..row + NX].try_into().unwrap();
                let down: &[f32; NX] = self.p[row + NX..row + 2 * NX].try_into().unwrap();
                let d: &[f32; NX] = self.div[row..row + NX].try_into().unwrap();
                let out: &mut [f32; NX] = (&mut self.tp[row..row + NX]).try_into().unwrap();
                for x in 1..NX - 1 {
                    out[x] = (mid[x - 1] + mid[x + 1] + up[x] + down[x] - d[x]) * 0.25;
                }
            }
            std::mem::swap(&mut self.p, &mut self.tp);
        }
        for y in 1..NY - 1 {
            for x in 1..NX - 1 {
                let i = y * NX + x;
                self.u[i] -= 0.5 * (self.p[i + 1] - self.p[i - 1]);
                self.v[i] -= 0.5 * (self.p[i + NX] - self.p[i - NX]);
            }
        }
    }
}

// Moves a field by whole cells (new cells start empty).
fn shift(f: &mut Vec<f32>, dx: i32, dy: i32, tmp: &mut Vec<f32>) {
    for j in 0..NY as i32 {
        for i in 0..NX as i32 {
            let (si, sj) = (i + dx, j + dy);
            tmp[(j as usize) * NX + i as usize] = if si >= 0 && sj >= 0 && si < NX as i32 && sj < NY as i32 { f[sj as usize * NX + si as usize] } else { 0.0 };
        }
    }
    f.copy_from_slice(tmp);
}

#[inline(always)]
fn sample(f: &[f32], x: f32, y: f32) -> f32 {
    let x = x.max(0.0).min(NX as f32 - 1.001);
    let y = y.max(0.0).min(NY as f32 - 1.001);
    let (x0, y0) = (x as usize, y as usize);
    let (tx, ty) = (x - x0 as f32, y - y0 as f32);
    let i = y0 * NX + x0;
    let a = f[i] + (f[i + 1] - f[i]) * tx;
    let b = f[i + NX] + (f[i + NX + 1] - f[i + NX]) * tx;
    a + (b - a) * ty
}

fn advect2(u: &[f32], v: &[f32], tu: &mut [f32], tv: &mut [f32], dt: f32) {
    for y in 0..NY {
        for x in 0..NX {
            let i = y * NX + x;
            let bx = x as f32 - dt * u[i];
            let by = y as f32 - dt * v[i];
            tu[i] = sample(u, bx, by) * 0.995;
            tv[i] = sample(v, bx, by) * 0.995;
        }
    }
}

fn advect1(u: &[f32], v: &[f32], s: &[f32], out: &mut [f32], dt: f32, keep: f32) {
    for y in 0..NY {
        for x in 0..NX {
            let i = y * NX + x;
            out[i] = sample(s, x as f32 - dt * u[i], y as f32 - dt * v[i]) * keep;
        }
    }
}
