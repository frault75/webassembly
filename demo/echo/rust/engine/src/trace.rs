// Rays of sound through the maze. A ray walks the grid cell by cell (a 2D
// DDA on the floor plan), meeting the floor, the cell's ceiling, the boxes in
// the cell, a wall when it enters rock, or the lip of a lower ceiling. Spheres
// (creatures' bodies, seals, pebbles, the page) are tested on the side.
// Each hit says how close it is to a real edge of the architecture (a corner,
// where a wall meets the floor or the ceiling, the edge of a box) and where
// that edge runs, so the echo can draw it as a line of light.

use crate::level::{mat, Level, CELL};
use crate::math::*;

#[derive(Clone, Copy)]
pub struct Hit {
    pub t: f32,
    pub p: V3,
    pub n: V3,
    pub mat: u8,
    pub edge: f32, // 0 on a flat surface, 1 right on an edge
    pub ep: V3,    // the hit moved onto that edge
    pub ed: V3,    // the edge's direction
    pub lw: f32,   // how bright that line is: 1 for the architecture, less for the joints of the stones
    pub who: i32,  // sphere id (creature, item), -1 for the maze
}

#[derive(Clone, Copy)]
pub struct Sphere {
    pub c: V3,
    pub r: f32,
    pub mat: u8,
    pub who: i32,
}

const W: f32 = 0.11; // how close to an edge counts as on it
const WJ: f32 = 0.035; // and to a joint between two stones
const JOINT: f32 = 0.32;

// Distance from v to the nearest cell boundary, and that boundary (0 below, 1 above).
#[inline]
fn boundary(v: f32) -> (f32, f32, i32) {
    let c = (v / CELL).floor();
    let f = v / CELL - c;
    if f < 0.5 {
        (f * CELL, c * CELL, -1)
    } else {
        ((1.0 - f) * CELL, (c + 1.0) * CELL, 1)
    }
}

#[inline]
fn closeness(d: f32) -> f32 {
    clamp(1.0 - d / W, 0.0, 1.0)
}
#[inline]
fn joint(d: f32) -> f32 {
    clamp(1.0 - d / WJ, 0.0, 1.0)
}

struct Best {
    e: f32,
    ep: V3,
    ed: V3,
    w: f32,
}

impl Best {
    fn new(p: V3) -> Best {
        Best { e: 0.0, ep: p, ed: v3(0.0, 0.0, 0.0), w: 1.0 }
    }
    fn offer(&mut self, e: f32, ep: V3, ed: V3) {
        self.offer_w(e, ep, ed, 1.0);
    }
    // The architecture wins over the joints of its stones.
    fn offer_w(&mut self, e: f32, ep: V3, ed: V3, w: f32) {
        if e * (0.5 + 0.5 * w) > self.e * (0.5 + 0.5 * self.w) {
            self.e = e;
            self.ep = ep;
            self.ed = ed;
            self.w = w;
        }
    }
}

// The joints of a stone wall: courses of 50 cm, stones of a metre, staggered; seams on metal,
// planks on wood. `u` runs along the wall, `top` is the ceiling.
fn wall_joints(b: &mut Best, m: u8, p: V3, u: f32, top: f32, at: &dyn Fn(f32, f32) -> V3, tan: V3) {
    let course = |b: &mut Best, step: f32| {
        let cy = (p.y / step).round() * step;
        if cy > 0.05 && cy < top - 0.05 {
            b.offer_w(joint((p.y - cy).abs()), at(u, cy), tan, JOINT);
        }
    };
    let seam = |b: &mut Best, step: f32, off: f32| {
        let cu = ((u - off) / step).round() * step + off;
        b.offer_w(joint((u - cu).abs()), at(cu, p.y), v3(0.0, 1.0, 0.0), JOINT);
    };
    match m {
        mat::STONE => {
            course(b, 0.5);
            let row = (p.y / 0.5).floor() as i32;
            seam(b, 1.0, if row % 2 == 0 { 0.0 } else { 0.5 });
        }
        mat::METAL => seam(b, 1.0, 0.0),
        mat::WOOD => course(b, 0.25),
        _ => {}
    }
}

// The lines on a floor (y = 0) or a ceiling (y = h) of cell (i, j): where it meets a wall,
// or a ceiling of another height next door.
fn flat_edges(lv: &Level, i: i32, j: i32, p: V3, h: f32, ceiling: bool) -> Best {
    let mut b = Best::new(p);
    let (dx, bx, sx) = boundary(p.x);
    let (dz, bz, sz) = boundary(p.z);
    let differs = |ni: i32, nj: i32| {
        !lv.open(ni, nj) || (ceiling && lv.idx(ni, nj).map_or(false, |k| (lv.ceil[k] - h).abs() > 0.1))
    };
    if differs(i + sx, j) {
        b.offer(closeness(dx), v3(bx, h, p.z), v3(0.0, 0.0, 1.0));
    }
    if differs(i, j + sz) {
        b.offer(closeness(dz), v3(p.x, h, bz), v3(1.0, 0.0, 0.0));
    }
    // Flagstones of a metre on a stone floor.
    if !ceiling && lv.idx(i, j).map_or(false, |k| lv.floor[k] == mat::STONE) {
        let (jx, jz) = (p.x.round(), p.z.round());
        b.offer_w(joint((p.x - jx).abs()), v3(jx, h, p.z), v3(0.0, 0.0, 1.0), JOINT);
        b.offer_w(joint((p.z - jz).abs()), v3(p.x, h, jz), v3(1.0, 0.0, 0.0), JOINT);
    }
    b
}

// A sphere with `who` at or below this is the bound of the next -(who - GROUP) spheres:
// when the ray misses it, they are skipped.
pub const GROUP: i32 = -100;

// The spheres sorted by the cells they touch, so a ray only tests those along its way.
pub struct Buckets {
    cells: Vec<Vec<u16>>,
    used: Vec<usize>,
}

impl Buckets {
    pub fn new() -> Buckets {
        Buckets { cells: Vec::new(), used: Vec::new() }
    }

    pub fn fill(&mut self, lv: &Level, spheres: &[Sphere]) {
        if self.cells.len() != lv.w * lv.h {
            self.cells = vec![Vec::new(); lv.w * lv.h];
            self.used.clear();
        }
        for &k in self.used.iter() {
            self.cells[k].clear();
        }
        self.used.clear();
        let mut i = 0;
        while i < spheres.len() {
            let s = spheres[i];
            let (i0, j0) = lv.cell_of(s.c.x - s.r, s.c.z - s.r);
            let (i1, j1) = lv.cell_of(s.c.x + s.r, s.c.z + s.r);
            for cj in j0..=j1 {
                for ci in i0..=i1 {
                    if let Some(k) = lv.idx(ci, cj) {
                        if self.cells[k].is_empty() {
                            self.used.push(k);
                        }
                        self.cells[k].push(i as u16);
                    }
                }
            }
            i += 1 + if s.who <= GROUP { (GROUP - s.who) as usize } else { 0 };
        }
    }
}

// Tests the sphere (or the group of spheres) at index i; keeps the nearest hit.
#[inline]
fn test_sphere(o: V3, d: V3, spheres: &[Sphere], i: usize, limit: &mut f32, best: &mut Option<Hit>) {
    let s = &spheres[i];
    if s.who <= GROUP {
        let oc = o.sub(s.c);
        let b = oc.dot(d);
        let c = oc.dot(oc) - s.r * s.r;
        let disc = b * b - c;
        // Outside the bound and missing it, or it is all behind or beyond: skip the parts.
        if c > 0.0 && (disc < 0.0 || -b + disc.sqrt() < 0.0 || -b - disc.sqrt() > *limit) {
            return;
        }
        let n = (GROUP - s.who) as usize;
        for k in i + 1..(i + 1 + n).min(spheres.len()) {
            test_sphere(o, d, spheres, k, limit, best);
        }
        return;
    }
    let oc = o.sub(s.c);
    let b = oc.dot(d);
    let c = oc.dot(oc) - s.r * s.r;
    let disc = b * b - c;
    if disc < 0.0 {
        return;
    }
    let t = -b - disc.sqrt();
    if t > 0.02 && t < *limit {
        *limit = t;
        let p = o.add(d.mul(t));
        let n = p.sub(s.c).mul(1.0 / s.r);
        // Their rims count as edges, so bodies read as shapes.
        let rim = (1.0 - d.dot(n).abs()).powi(2);
        *best = Some(Hit { t, p, n, mat: s.mat, edge: rim, ep: p, ed: v3(0.0, 0.0, 0.0), lw: 1.0, who: s.who });
    }
}

pub fn cast(lv: &Level, o: V3, d: V3, max_t: f32, spheres: &[Sphere]) -> Option<Hit> {
    cast_in(lv, o, d, max_t, spheres, None)
}

// With buckets, the spheres are tested cell by cell along the ray; without, all of them first.
pub fn cast_in(lv: &Level, o: V3, d: V3, max_t: f32, spheres: &[Sphere], buckets: Option<&Buckets>) -> Option<Hit> {
    let mut best: Option<Hit> = None;
    let mut limit = max_t;
    if buckets.is_none() {
        let mut i = 0;
        while i < spheres.len() {
            test_sphere(o, d, spheres, i, &mut limit, &mut best);
            i += 1 + if spheres[i].who <= GROUP { (GROUP - spheres[i].who) as usize } else { 0 };
        }
    }
    let (mut i, mut j) = lv.cell_of(o.x, o.z);
    if !lv.open(i, j) {
        return best;
    }
    let sx: i32 = if d.x >= 0.0 { 1 } else { -1 };
    let sz: i32 = if d.z >= 0.0 { 1 } else { -1 };
    let inv_x = if d.x.abs() > 1e-9 { 1.0 / d.x.abs() } else { f32::INFINITY };
    let inv_z = if d.z.abs() > 1e-9 { 1.0 / d.z.abs() } else { f32::INFINITY };
    let bx = if sx > 0 { (i + 1) as f32 * CELL - o.x } else { o.x - i as f32 * CELL };
    let bz = if sz > 0 { (j + 1) as f32 * CELL - o.z } else { o.z - j as f32 * CELL };
    let mut tmx = bx * inv_x;
    let mut tmz = bz * inv_z;
    let (dtx, dtz) = (CELL * inv_x, CELL * inv_z);
    let mut t0 = 0.0f32;
    for _ in 0..96 {
        let k = j as usize * lv.w + i as usize;
        if let Some(b) = buckets {
            for &si in b.cells[k].iter() {
                test_sphere(o, d, spheres, si as usize, &mut limit, &mut best);
            }
        }
        if t0 >= limit {
            return best;
        }
        let t1 = tmx.min(tmz).min(limit);
        let ceil = lv.ceil[k];
        let mut cell_best: Option<Hit> = None;
        let take = |h: Hit, cb: &mut Option<Hit>| {
            if h.t >= t0 - 1e-4 && h.t <= t1 + 1e-4 && cb.map_or(true, |b| h.t < b.t) {
                *cb = Some(h);
            }
        };
        let inside = |t: f32| t >= t0 - 1e-4 && t <= t1 + 1e-4;
        // Floor or ceiling in this cell (the edges are only worked out for the hit kept).
        let mut flat_t = f32::INFINITY;
        if d.y < -1e-6 {
            flat_t = -o.y / d.y;
        } else if d.y > 1e-6 {
            flat_t = (ceil - o.y) / d.y;
        }
        let mut box_hit: Option<(f32, V3, usize)> = None;
        for &pi in lv.cell_props[k].iter() {
            let b = &lv.props[pi as usize];
            if let Some(h) = slab(o, d, b.min, b.max) {
                if inside(h.0) && box_hit.map_or(true, |bh| h.0 < bh.0) {
                    box_hit = Some((h.0, h.1, pi as usize));
                }
            }
        }
        if let Some((t, n, pi)) = box_hit.filter(|bh| !inside(flat_t) || bh.0 < flat_t) {
            let b = &lv.props[pi];
            let p = o.add(d.mul(t));
            let (edge, ep, ed) = box_edge(p, b.min, b.max);
            take(Hit { t, p, n, mat: b.mat, edge, ep, ed, lw: 1.0, who: -1 }, &mut cell_best);
        } else if inside(flat_t) {
            let t = flat_t;
            let p = o.add(d.mul(t));
            if d.y < 0.0 {
                let e = flat_edges(lv, i, j, p, 0.0, false);
                take(Hit { t, p, n: v3(0.0, 1.0, 0.0), mat: lv.floor[k], edge: e.e, ep: e.ep, ed: e.ed, lw: e.w, who: -1 }, &mut cell_best);
            } else {
                let e = flat_edges(lv, i, j, p, ceil, true);
                take(Hit { t, p, n: v3(0.0, -1.0, 0.0), mat: mat::STONE, edge: e.e, ep: e.ep, ed: e.ed, lw: e.w, who: -1 }, &mut cell_best);
            }
        }
        if let Some(h) = cell_best {
            return if best.map_or(true, |b| h.t < b.t) { Some(h) } else { best };
        }
        if t1 >= limit {
            return best;
        }
        // Into the next cell.
        let along_x = tmx < tmz;
        let (pi, pj) = (i, j);
        if along_x {
            i += sx;
            t0 = tmx;
            tmx += dtx;
        } else {
            j += sz;
            t0 = tmz;
            tmz += dtz;
        }
        let p = o.add(d.mul(t0));
        let n = if along_x { v3(-sx as f32, 0.0, 0.0) } else { v3(0.0, 0.0, -sz as f32) };
        let wall = !lv.open(i, j);
        let next_ceil = if wall { 0.0 } else { lv.ceil[j as usize * lv.w + i as usize] };
        let lip = !wall && p.y > next_ceil;
        if wall || lip || p.y < 0.0 {
            let wm = lv.idx(i, j).map_or(mat::STONE, |k| lv.wall[k]);
            let mut e = Best::new(p);
            // The tangent along the wall, and the corners at its ends where the wall really turns.
            let tan = if along_x { v3(0.0, 0.0, 1.0) } else { v3(1.0, 0.0, 0.0) };
            let (dc, bc, side) = boundary(if along_x { p.z } else { p.x });
            let (ni, nj, fi, fj) = if along_x { (i, j + side, pi, pj + side) } else { (i + side, j, pi + side, pj) };
            if wall && (lv.open(ni, nj) || !lv.open(fi, fj)) {
                let ep = if along_x { v3(p.x, p.y, bc) } else { v3(bc, p.y, p.z) };
                e.offer(closeness(dc), ep, v3(0.0, 1.0, 0.0));
            }
            // Where it meets the floor, the ceiling, or the underside of a lintel.
            e.offer(closeness(p.y), v3(p.x, 0.0, p.z), tan);
            e.offer(closeness((ceil - p.y).abs()), v3(p.x, ceil, p.z), tan);
            if lip {
                e.offer(closeness((p.y - next_ceil).abs()), v3(p.x, next_ceil, p.z), tan);
            }
            if wall {
                let at = |u: f32, y: f32| if along_x { v3(p.x, y, u) } else { v3(u, y, p.z) };
                wall_joints(&mut e, wm, p, if along_x { p.z } else { p.x }, ceil, &at, tan);
            }
            let h = Hit { t: t0, p, n, mat: if wall { wm } else { mat::STONE }, edge: e.e, ep: e.ep, ed: e.ed, lw: e.w, who: -1 };
            return if best.map_or(true, |b| h.t < b.t) { Some(h) } else { best };
        }
    }
    best
}

// Ray against a box: entry distance and the normal of the face hit.
fn slab(o: V3, d: V3, mn: V3, mx: V3) -> Option<(f32, V3)> {
    let mut t_near = -f32::INFINITY;
    let mut t_far = f32::INFINITY;
    let mut n = v3(0.0, 0.0, 0.0);
    for axis in 0..3 {
        let (oa, da, a0, a1) = match axis {
            0 => (o.x, d.x, mn.x, mx.x),
            1 => (o.y, d.y, mn.y, mx.y),
            _ => (o.z, d.z, mn.z, mx.z),
        };
        if da.abs() < 1e-9 {
            if oa < a0 || oa > a1 {
                return None;
            }
            continue;
        }
        let mut ta = (a0 - oa) / da;
        let mut tb = (a1 - oa) / da;
        let mut sgn = -1.0;
        if ta > tb {
            std::mem::swap(&mut ta, &mut tb);
            sgn = 1.0;
        }
        if ta > t_near {
            t_near = ta;
            n = match axis {
                0 => v3(sgn, 0.0, 0.0),
                1 => v3(0.0, sgn, 0.0),
                _ => v3(0.0, 0.0, sgn),
            };
        }
        t_far = t_far.min(tb);
        if t_near > t_far {
            return None;
        }
    }
    if t_near > 0.01 {
        Some((t_near, n))
    } else {
        None
    }
}

// An edge of a box is where two of its faces meet: two coordinates near the box's bounds.
// Returns how close, the point moved onto that edge, and its direction.
fn box_edge(p: V3, mn: V3, mx: V3) -> (f32, V3, V3) {
    let w = 0.05;
    let snap = |v: f32, a: f32, b: f32| if (v - a).abs() < (v - b).abs() { (a, (v - a).abs()) } else { (b, (v - b).abs()) };
    let (sx, dx) = snap(p.x, mn.x, mx.x);
    let (sy, dy) = snap(p.y, mn.y, mx.y);
    let (sz, dz) = snap(p.z, mn.z, mx.z);
    let e = |d: f32| clamp(1.0 - d / w, 0.0, 1.0);
    // The axis farthest from a bound is the one the edge runs along.
    if dx >= dy && dx >= dz {
        (e(dy.max(dz)), v3(p.x, sy, sz), v3(1.0, 0.0, 0.0))
    } else if dy >= dz {
        (e(dx.max(dz)), v3(sx, p.y, sz), v3(0.0, 1.0, 0.0))
    } else {
        (e(dx.max(dy)), v3(sx, sy, p.z), v3(0.0, 0.0, 1.0))
    }
}
