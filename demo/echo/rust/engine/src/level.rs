// The maze of a level: rooms joined by corridors on a grid of 2 m cells,
// each cell with its ceiling height and floor material, and boxes standing in
// it (pillars, crates, shelves, pipes, tombs, altars, the exit door). Five
// themes by depth change the shapes, the heights and the materials.

use crate::math::*;

pub const CELL: f32 = 2.0;

pub mod mat {
    pub const STONE: u8 = 0;
    pub const WATER: u8 = 1;
    pub const METAL: u8 = 2;
    pub const WOOD: u8 = 3;
    pub const BONE: u8 = 4;
    pub const FLESH: u8 = 5;
    pub const SEAL: u8 = 6;
    pub const EXIT: u8 = 7;
    pub const PEBBLE: u8 = 8;
    pub const PAGE: u8 = 9;
}

#[derive(Clone, Copy)]
pub struct Prop {
    pub min: V3,
    pub max: V3,
    pub mat: u8,
}

#[derive(Clone, Copy)]
pub struct Room {
    pub x: i32,
    pub z: i32,
    pub w: i32,
    pub h: i32,
    pub ceil: f32,
}

impl Room {
    pub fn center(&self) -> (f32, f32) {
        ((self.x as f32 + self.w as f32 * 0.5) * CELL, (self.z as f32 + self.h as f32 * 0.5) * CELL)
    }
}

pub struct Level {
    pub w: usize,
    pub h: usize,
    pub theme: u8,
    pub solid: Vec<u8>,
    pub ceil: Vec<f32>,
    pub floor: Vec<u8>, // floor material
    pub wall: Vec<u8>,  // wall material (of a solid cell)
    pub props: Vec<Prop>,
    pub cell_props: Vec<Vec<u16>>,
    pub rooms: Vec<Room>,
    pub spawn: (f32, f32),
    pub exit: (f32, f32),
    pub exit_facing: (f32, f32),
    pub seals: Vec<(f32, f32)>,
    pub pebbles: Vec<(f32, f32)>,
    pub page: Option<(f32, f32)>,
    pub lairs: Vec<(f32, f32)>,
}

impl Level {
    #[inline]
    pub fn idx(&self, i: i32, j: i32) -> Option<usize> {
        if i < 0 || j < 0 || i >= self.w as i32 || j >= self.h as i32 {
            None
        } else {
            Some(j as usize * self.w + i as usize)
        }
    }

    #[inline]
    pub fn open(&self, i: i32, j: i32) -> bool {
        self.idx(i, j).map_or(false, |k| self.solid[k] == 0)
    }

    pub fn cell_of(&self, x: f32, z: f32) -> (i32, i32) {
        ((x / CELL).floor() as i32, (z / CELL).floor() as i32)
    }

    pub fn ceil_at(&self, x: f32, z: f32) -> f32 {
        let (i, j) = self.cell_of(x, z);
        self.idx(i, j).map_or(0.0, |k| if self.solid[k] == 0 { self.ceil[k] } else { 0.0 })
    }

    pub fn floor_at(&self, x: f32, z: f32) -> u8 {
        let (i, j) = self.cell_of(x, z);
        self.idx(i, j).map_or(0, |k| self.floor[k])
    }

    // Pushes a circle (on the floor plane, at a given height band) out of walls and boxes.
    pub fn collide(&self, x: &mut f32, z: &mut f32, r: f32, y0: f32, y1: f32) -> bool {
        let mut hit = false;
        for _ in 0..2 {
            let (ci, cj) = self.cell_of(*x, *z);
            for dj in -1..=1 {
                for di in -1..=1 {
                    let (i, j) = (ci + di, cj + dj);
                    if !self.open(i, j) {
                        let (bx0, bz0) = (i as f32 * CELL, j as f32 * CELL);
                        hit |= push_out(x, z, r, bx0, bz0, bx0 + CELL, bz0 + CELL);
                    } else if let Some(k) = self.idx(i, j) {
                        for &p in self.cell_props[k].iter() {
                            let p = self.props[p as usize];
                            if p.max.y > y0 + 0.35 && p.min.y < y1 && p.mat != mat::PAGE {
                                hit |= push_out(x, z, r, p.min.x, p.min.z, p.max.x, p.max.z);
                            }
                        }
                    }
                }
            }
        }
        hit
    }

    // Path distances (metres) from a point through the open cells: how far sound travels around corners.
    pub fn flow(&self, x: f32, z: f32, out: &mut Vec<f32>) {
        out.clear();
        out.resize(self.w * self.h, f32::INFINITY);
        let (i, j) = self.cell_of(x, z);
        let Some(start) = self.idx(i, j) else { return };
        if self.solid[start] != 0 {
            return;
        }
        let mut queue = std::collections::VecDeque::with_capacity(self.w * self.h);
        out[start] = 0.0;
        queue.push_back(start);
        while let Some(k) = queue.pop_front() {
            let (ci, cj) = ((k % self.w) as i32, (k / self.w) as i32);
            for (di, dj, cost) in [(1, 0, CELL), (-1, 0, CELL), (0, 1, CELL), (0, -1, CELL), (1, 1, CELL * 1.414), (-1, 1, CELL * 1.414), (1, -1, CELL * 1.414), (-1, -1, CELL * 1.414)] {
                let (ni, nj) = (ci + di, cj + dj);
                if !self.open(ni, nj) {
                    continue;
                }
                // No cutting corners through rock.
                if di != 0 && dj != 0 && (!self.open(ci + di, cj) || !self.open(ci, cj + dj)) {
                    continue;
                }
                let n = nj as usize * self.w + ni as usize;
                let d = out[k] + cost;
                if d < out[n] {
                    out[n] = d;
                    queue.push_back(n);
                }
            }
        }
    }
}

fn push_out(x: &mut f32, z: &mut f32, r: f32, x0: f32, z0: f32, x1: f32, z1: f32) -> bool {
    let cx = clamp(*x, x0, x1);
    let cz = clamp(*z, z0, z1);
    let (dx, dz) = (*x - cx, *z - cz);
    let d2 = dx * dx + dz * dz;
    if d2 >= r * r {
        return false;
    }
    if d2 > 1e-8 {
        let d = d2.sqrt();
        *x = cx + dx / d * r;
        *z = cz + dz / d * r;
    } else {
        // Inside the box: out by the nearest side.
        let (l, rr, t, b) = (*x - x0, x1 - *x, *z - z0, z1 - *z);
        let m = l.min(rr).min(t).min(b);
        if m == l {
            *x = x0 - r;
        } else if m == rr {
            *x = x1 + r;
        } else if m == t {
            *z = z0 - r;
        } else {
            *z = z1 + r;
        }
    }
    true
}

// ---------- generation ----------

pub fn generate(seed: u64, depth: u32) -> Level {
    let mut rng = Rng::new(seed ^ (depth as u64).wrapping_mul(0x51_7CC1_B727_220A));
    let theme = (depth.min(4)) as u8;
    let size = (22 + 4 * depth.min(7) as usize).min(52);
    let (w, h) = (size, size);
    let mut lv = Level {
        w,
        h,
        theme,
        solid: vec![1; w * h],
        ceil: vec![0.0; w * h],
        floor: vec![mat::STONE; w * h],
        wall: vec![mat::STONE; w * h],
        props: Vec::new(),
        cell_props: vec![Vec::new(); w * h],
        rooms: Vec::new(),
        spawn: (0.0, 0.0),
        exit: (0.0, 0.0),
        exit_facing: (0.0, 1.0),
        seals: Vec::new(),
        pebbles: Vec::new(),
        page: None,
        lairs: Vec::new(),
    };
    // Rooms.
    let want = 6 + depth.min(8) as usize;
    let mut tries = 0;
    while lv.rooms.len() < want && tries < 400 {
        tries += 1;
        let hall = rng.chance(if theme == 3 { 0.4 } else { 0.18 });
        let (rw, rh) = if hall { (rng.int(5, 8), rng.int(5, 8)) } else { (rng.int(2, 5), rng.int(2, 5)) };
        let x = rng.int(1, w as i32 - rw - 2);
        let z = rng.int(1, h as i32 - rh - 2);
        if lv.rooms.iter().any(|r| x < r.x + r.w + 1 && x + rw + 1 > r.x && z < r.z + r.h + 1 && z + rh + 1 > r.z) {
            continue;
        }
        let ceil = match theme {
            0 => rng.range(2.6, 3.6),
            1 => rng.range(3.0, 4.5),
            2 => rng.range(2.3, 3.0),
            3 => if hall { rng.range(7.0, 11.0) } else { rng.range(3.5, 5.0) },
            _ => rng.range(3.0, 8.0),
        } * if hall && theme != 3 { 1.5 } else { 1.0 };
        lv.rooms.push(Room { x, z, w: rw, h: rh, ceil });
    }
    for r in lv.rooms.clone().iter() {
        for j in r.z..r.z + r.h {
            for i in r.x..r.x + r.w {
                let k = j as usize * w + i as usize;
                lv.solid[k] = 0;
                lv.ceil[k] = r.ceil;
            }
        }
    }
    // Corridors: a spanning tree over the rooms, plus a few loops.
    let n = lv.rooms.len();
    let mut joined = vec![false; n];
    joined[0] = true;
    let mut edges: Vec<(usize, usize)> = Vec::new();
    for _ in 1..n {
        let mut best = (0, 0, f32::INFINITY);
        for a in 0..n {
            if !joined[a] {
                continue;
            }
            for b in 0..n {
                if joined[b] {
                    continue;
                }
                let (ax, az) = lv.rooms[a].center();
                let (bx, bz) = lv.rooms[b].center();
                let d = (ax - bx).abs() + (az - bz).abs();
                if d < best.2 {
                    best = (a, b, d);
                }
            }
        }
        joined[best.1] = true;
        edges.push((best.0, best.1));
    }
    for _ in 0..(n / 3) {
        let a = rng.int(0, n as i32 - 1) as usize;
        let b = rng.int(0, n as i32 - 1) as usize;
        if a != b {
            edges.push((a, b));
        }
    }
    let corridor_ceil = match theme {
        2 => 2.2,
        1 => 2.8,
        _ => 2.5,
    };
    for (a, b) in edges {
        let (ra, rb) = (lv.rooms[a], lv.rooms[b]);
        let (mut i, mut j) = (rng.int(ra.x, ra.x + ra.w - 1), rng.int(ra.z, ra.z + ra.h - 1));
        let (ti, tj) = (rng.int(rb.x, rb.x + rb.w - 1), rng.int(rb.z, rb.z + rb.h - 1));
        let horizontal_first = rng.chance(0.5);
        let wide = rng.chance(0.15);
        let carve = |lv: &mut Level, i: i32, j: i32| {
            for (di, dj) in if wide { vec![(0, 0), (1, 0), (0, 1)] } else { vec![(0, 0)] } {
                if let Some(k) = lv.idx(i + di, j + dj) {
                    if i + di <= 0 || j + dj <= 0 || i + di >= w as i32 - 1 || j + dj >= h as i32 - 1 {
                        continue;
                    }
                    if lv.solid[k] != 0 {
                        lv.solid[k] = 0;
                        lv.ceil[k] = corridor_ceil + if wide { 0.6 } else { 0.0 };
                    }
                }
            }
        };
        for phase in 0..2 {
            let along_x = (phase == 0) == horizontal_first;
            if along_x {
                while i != ti {
                    i += (ti - i).signum();
                    carve(&mut lv, i, j);
                }
            } else {
                while j != tj {
                    j += (tj - j).signum();
                    carve(&mut lv, i, j);
                }
            }
        }
    }
    // Lintels: where a corridor meets a room, the ceiling drops (a doorway).
    for j in 1..h as i32 - 1 {
        for i in 1..w as i32 - 1 {
            let k = j as usize * w + i as usize;
            if lv.solid[k] != 0 || lv.rooms.iter().any(|r| i >= r.x && i < r.x + r.w && j >= r.z && j < r.z + r.h) {
                continue;
            }
            let near_room = [(1, 0), (-1, 0), (0, 1), (0, -1)].iter().any(|(di, dj)| lv.rooms.iter().any(|r| i + di >= r.x && i + di < r.x + r.w && j + dj >= r.z && j + dj < r.z + r.h));
            if near_room {
                lv.ceil[k] = lv.ceil[k].min(2.25);
            }
        }
    }
    // Materials.
    for k in 0..w * h {
        lv.wall[k] = match theme {
            1 => if rng.chance(0.25) { mat::METAL } else { mat::STONE },
            2 => if rng.chance(0.5) { mat::BONE } else { mat::STONE },
            4 => mat::FLESH,
            _ => mat::STONE,
        };
    }
    if theme == 1 {
        // Sewers: water in the corridors and the low rooms.
        for k in 0..w * h {
            if lv.solid[k] == 0 && (lv.ceil[k] < 3.0 || rng.chance(0.3)) {
                lv.floor[k] = mat::WATER;
            }
        }
    }
    if theme == 4 {
        for k in 0..w * h {
            if lv.solid[k] == 0 && rng.chance(0.25) {
                lv.floor[k] = mat::WATER;
            }
        }
    }
    // Spawn, exit, seals, pebbles, the page, the lairs.
    let (sx, sz) = lv.rooms[0].center();
    lv.spawn = (sx, sz);
    let mut dist = Vec::new();
    lv.flow(sx, sz, &mut dist);
    let room_d = |lv: &Level, r: &Room, dist: &Vec<f32>| {
        let (cx, cz) = r.center();
        let (i, j) = lv.cell_of(cx, cz);
        lv.idx(i, j).map_or(0.0, |k| if dist[k].is_finite() { dist[k] } else { 0.0 })
    };
    let mut order: Vec<usize> = (1..n).collect();
    order.sort_by(|a, b| room_d(&lv, &lv.rooms[*b], &dist).partial_cmp(&room_d(&lv, &lv.rooms[*a], &dist)).unwrap_or(std::cmp::Ordering::Equal));
    let exit_room = lv.rooms[*order.first().unwrap_or(&0)];
    place_exit(&mut lv, &mut rng, exit_room);
    // What stands in the rooms, never in the way: the spawn, the door, every way in stay reachable.
    for (ri, r) in lv.rooms.clone().iter().enumerate() {
        let keep = if ri == 0 { Some(lv.spawn) } else if r.x == exit_room.x && r.z == exit_room.z { Some(lv.exit) } else { None };
        furnish(&mut lv, &mut rng, *r, theme, keep);
    }
    // Rooms touch and overlap: one's furniture can still close another's door. Clear the way.
    unblock(&mut lv);
    let seals = (1 + depth / 2).min(4) as usize;
    let mut used = vec![order.first().copied().unwrap_or(0)];
    for &ri in order.iter().skip(1) {
        if lv.seals.len() >= seals {
            break;
        }
        let r = lv.rooms[ri];
        if let Some(p) = free_spot(&lv, &mut rng, r) {
            lv.seals.push(p);
            used.push(ri);
        }
    }
    // If the maze is small, seals share rooms.
    while lv.seals.len() < seals {
        let r = lv.rooms[rng.int(1, n as i32 - 1).max(0) as usize];
        if let Some(p) = free_spot(&lv, &mut rng, r) {
            lv.seals.push(p);
        }
    }
    for _ in 0..(5 + depth.min(6)) {
        let r = lv.rooms[rng.int(0, n as i32 - 1) as usize];
        if let Some(p) = free_spot(&lv, &mut rng, r) {
            lv.pebbles.push(p);
        }
    }
    if n > 2 {
        let r = lv.rooms[rng.int(1, n as i32 - 1) as usize];
        lv.page = free_spot(&lv, &mut rng, r);
    }
    for &ri in order.iter() {
        if room_d(&lv, &lv.rooms[ri], &dist) > 18.0 {
            lv.lairs.push(lv.rooms[ri].center());
        }
    }
    if lv.lairs.is_empty() {
        lv.lairs.push(exit_room.center());
    }
    lv.index_props();
    lv
}

impl Level {
    // For the tests: can a body walk from a to b, around the walls and the furniture? (25 cm grid)
    pub fn walkable(&self, a: (f32, f32), b: (f32, f32)) -> bool {
        const RES: f32 = 0.25;
        const BODY: f32 = 0.28;
        let (nx, nz) = ((self.w as f32 * CELL / RES) as i32, (self.h as f32 * CELL / RES) as i32);
        let free = |gx: i32, gz: i32| {
            let (x, z) = ((gx as f32 + 0.5) * RES, (gz as f32 + 0.5) * RES);
            let (mut px, mut pz) = (x, z);
            let (i, j) = self.cell_of(x, z);
            self.open(i, j) && !self.collide(&mut px, &mut pz, BODY, 0.0, 1.7)
        };
        let g = |p: (f32, f32)| (((p.0 / RES) as i32).clamp(0, nx - 1), ((p.1 / RES) as i32).clamp(0, nz - 1));
        let (s, t) = (g(a), g(b));
        let mut seen = vec![false; (nx * nz) as usize];
        let mut stack = vec![s];
        seen[(s.1 * nx + s.0) as usize] = true;
        while let Some((x, z)) = stack.pop() {
            if (x - t.0).abs() <= 2 && (z - t.1).abs() <= 2 {
                return true;
            }
            for (dx, dz) in [(1, 0), (-1, 0), (0, 1), (0, -1)] {
                let (ax, az) = (x + dx, z + dz);
                if ax < 0 || az < 0 || ax >= nx || az >= nz {
                    continue;
                }
                let k = (az * nx + ax) as usize;
                if !seen[k] && free(ax, az) {
                    seen[k] = true;
                    stack.push((ax, az));
                }
            }
        }
        false
    }

    pub fn index_props(&mut self) {
        for c in self.cell_props.iter_mut() {
            c.clear();
        }
        for (pi, p) in self.props.iter().enumerate() {
            let (i0, j0) = self.cell_of(p.min.x, p.min.z);
            let (i1, j1) = self.cell_of(p.max.x - 1e-4, p.max.z - 1e-4);
            for j in j0..=j1 {
                for i in i0..=i1 {
                    if let Some(k) = self.idx(i, j) {
                        self.cell_props[k].push(pi as u16);
                    }
                }
            }
        }
    }
}

fn boxp(lv: &mut Level, x: f32, z: f32, sx: f32, sy: f32, sz: f32, y0: f32, m: u8) {
    lv.props.push(Prop { min: v3(x - sx * 0.5, y0, z - sz * 0.5), max: v3(x + sx * 0.5, y0 + sy, z + sz * 0.5), mat: m });
}

fn free_spot(lv: &Level, rng: &mut Rng, r: Room) -> Option<(f32, f32)> {
    for _ in 0..30 {
        let x = (r.x as f32 + rng.range(0.25, r.w as f32 - 0.25)) * CELL;
        let z = (r.z as f32 + rng.range(0.25, r.h as f32 - 0.25)) * CELL;
        let clear = !lv.props.iter().any(|p| x > p.min.x - 0.5 && x < p.max.x + 0.5 && z > p.min.z - 0.5 && z < p.max.z + 0.5);
        if clear {
            return Some((x, z));
        }
    }
    None
}

// Does a body of radius r stand clear of the rock at (x, z)? The same test as collide(),
// corners included.
fn clear_of_rock(lv: &Level, x: f32, z: f32, r: f32) -> bool {
    let (ci, cj) = lv.cell_of(x, z);
    if !lv.open(ci, cj) {
        return false;
    }
    for dj in -1..=1 {
        for di in -1..=1 {
            let (i, j) = (ci + di, cj + dj);
            if lv.open(i, j) {
                continue;
            }
            let (x0, z0) = (i as f32 * CELL, j as f32 * CELL);
            let (dx, dz) = (x - clamp(x, x0, x0 + CELL), z - clamp(z, z0, z0 + CELL));
            if dx * dx + dz * dz < r * r {
                return false;
            }
        }
    }
    true
}

// Can a body (0.3 m in radius, up to 1.8 m tall) go from every way into the room to every free
// spot of it, and to `keep`? On a grid of 25 cm, the boxes grown by the body's radius.
fn passable(lv: &Level, r: Room, keep: Option<(f32, f32)>) -> bool {
    const RES: f32 = 0.25;
    const BODY: f32 = 0.3;
    let (nx, nz) = ((r.w as f32 * CELL / RES) as i32, (r.h as f32 * CELL / RES) as i32);
    let (x0, z0) = (r.x as f32 * CELL, r.z as f32 * CELL);
    let at = |gx: i32, gz: i32| (x0 + (gx as f32 + 0.5) * RES, z0 + (gz as f32 + 0.5) * RES);
    let mut free = vec![true; (nx * nz) as usize];
    for gz in 0..nz {
        for gx in 0..nx {
            let (cx, cz) = at(gx, gz);
            // Against a wall (not a way in), the body does not fit.
            let mut ok = clear_of_rock(lv, cx, cz, BODY);
            for p in lv.props.iter() {
                if p.max.y > 0.35 && p.min.y < 1.8 && cx > p.min.x - BODY && cx < p.max.x + BODY && cz > p.min.z - BODY && cz < p.max.z + BODY {
                    ok = false;
                    break;
                }
            }
            free[(gz * nx + gx) as usize] = ok;
        }
    }
    // Flood from the first free spot.
    let Some(start) = free.iter().position(|&f| f) else { return false };
    let mut seen = vec![false; free.len()];
    let mut stack = vec![start];
    seen[start] = true;
    while let Some(c) = stack.pop() {
        let (gx, gz) = (c as i32 % nx, c as i32 / nx);
        for (dx, dz) in [(1, 0), (-1, 0), (0, 1), (0, -1)] {
            let (ax, az) = (gx + dx, gz + dz);
            if ax < 0 || az < 0 || ax >= nx || az >= nz {
                continue;
            }
            let k = (az * nx + ax) as usize;
            if free[k] && !seen[k] {
                seen[k] = true;
                stack.push(k);
            }
        }
    }
    // No pocket left out (an item could fall in it)...
    if free.iter().zip(seen.iter()).any(|(&f, &s)| f && !s) {
        return false;
    }
    // ...every way in reaches the room...
    for gz in 0..nz {
        for gx in 0..nx {
            if gx != 0 && gz != 0 && gx != nx - 1 && gz != nz - 1 {
                continue;
            }
            let (cx, cz) = at(gx, gz);
            let (ci, cj) = lv.cell_of(cx, cz);
            for (di, dj, edge) in [(-1, 0, gx == 0), (1, 0, gx == nx - 1), (0, -1, gz == 0), (0, 1, gz == nz - 1)] {
                if !edge || !lv.open(ci + di, cj + dj) {
                    continue;
                }
                // A way in: some spot along it must be reached.
                let along: Vec<usize> = (0..(CELL / RES) as i32)
                    .map(|s| {
                        let (bx, bz) = if di != 0 { (gx, (cj - r.z) * (CELL / RES) as i32 + s) } else { ((ci - r.x) * (CELL / RES) as i32 + s, gz) };
                        (bz.clamp(0, nz - 1) * nx + bx.clamp(0, nx - 1)) as usize
                    })
                    .collect();
                if !along.iter().any(|&k| seen[k]) {
                    return false;
                }
            }
        }
    }
    // ...and so does the spot to keep (the spawn, the way out).
    if let Some((kx, kz)) = keep {
        let gx = (((kx - x0) / RES) as i32).clamp(0, nx - 1);
        let gz = (((kz - z0) / RES) as i32).clamp(0, nz - 1);
        if !seen[(gz * nx + gx) as usize] {
            return false;
        }
    }
    true
}

// Every spot a body fits in, on a grid of 25 cm, must be reachable on foot from the spawn: while
// some are not, take away a piece of furniture that stands between the two.
fn unblock(lv: &mut Level) {
    const RES: f32 = 0.25;
    const BODY: f32 = 0.3;
    let (nx, nz) = ((lv.w as f32 * CELL / RES) as i32, (lv.h as f32 * CELL / RES) as i32);
    let blocks = |p: &Prop| p.max.y > 0.35 && p.min.y < 1.8 && p.mat != mat::EXIT;
    for _ in 0..24 {
        lv.index_props();
        let at = |gx: i32, gz: i32| ((gx as f32 + 0.5) * RES, (gz as f32 + 0.5) * RES);
        let mut free = vec![false; (nx * nz) as usize];
        for gz in 0..nz {
            for gx in 0..nx {
                let (x, z) = at(gx, gz);
                if !clear_of_rock(lv, x, z, BODY) {
                    continue;
                }
                let (ci, cj) = lv.cell_of(x, z);
                let mut ok = true;
                'n: for dj in -1..=1 {
                    for di in -1..=1 {
                        if let Some(k) = lv.idx(ci + di, cj + dj) {
                            for &pi in lv.cell_props[k].iter() {
                                let p = &lv.props[pi as usize];
                                if blocks(p) && x > p.min.x - BODY && x < p.max.x + BODY && z > p.min.z - BODY && z < p.max.z + BODY {
                                    ok = false;
                                    break 'n;
                                }
                            }
                        }
                    }
                }
                free[(gz * nx + gx) as usize] = ok;
            }
        }
        let g = |p: (f32, f32)| ((((p.1 / RES) as i32).clamp(0, nz - 1)) * nx + ((p.0 / RES) as i32).clamp(0, nx - 1)) as usize;
        let start = g(lv.spawn);
        let mut seen = vec![false; free.len()];
        let mut stack = vec![start];
        seen[start] = true;
        while let Some(c) = stack.pop() {
            let (gx, gz) = (c as i32 % nx, c as i32 / nx);
            for (dx, dz) in [(1, 0), (-1, 0), (0, 1), (0, -1)] {
                let (ax, az) = (gx + dx, gz + dz);
                if ax < 0 || az < 0 || ax >= nx || az >= nz {
                    continue;
                }
                let k = (az * nx + ax) as usize;
                if free[k] && !seen[k] {
                    seen[k] = true;
                    stack.push(k);
                }
            }
        }
        if free.iter().zip(seen.iter()).all(|(&f, &s)| !f || s) {
            return;
        }
        // The furniture with reached ground on one side and unreached ground on the other.
        let mut culprits: Vec<usize> = Vec::new();
        for (pi, p) in lv.props.iter().enumerate() {
            if !blocks(p) {
                continue;
            }
            let (x0, z0) = (((p.min.x - BODY) / RES) as i32 - 1, ((p.min.z - BODY) / RES) as i32 - 1);
            let (x1, z1) = (((p.max.x + BODY) / RES) as i32 + 1, ((p.max.z + BODY) / RES) as i32 + 1);
            let (mut reached, mut lost) = (false, false);
            for gz in z0.max(0)..=z1.min(nz - 1) {
                for gx in x0.max(0)..=x1.min(nx - 1) {
                    let k = (gz * nx + gx) as usize;
                    reached |= seen[k];
                    lost |= free[k] && !seen[k];
                }
            }
            if reached && lost {
                culprits.push(pi);
            }
        }
        if culprits.is_empty() {
            return;
        }
        for pi in culprits.into_iter().rev() {
            lv.props.remove(pi);
        }
    }
}

fn furnish(lv: &mut Level, rng: &mut Rng, r: Room, theme: u8, keep: Option<(f32, f32)>) {
    let (x0, z0) = (r.x as f32 * CELL, r.z as f32 * CELL);
    let (x1, z1) = ((r.x + r.w) as f32 * CELL, (r.z + r.h) as f32 * CELL);
    let big = r.w >= 5 && r.h >= 5;
    // Rows of pillars in the big halls.
    if big {
        let m = if theme == 2 { mat::BONE } else { mat::STONE };
        let step = 4.0;
        let mut z = z0 + 3.0;
        while z < z1 - 2.5 {
            for x in [x0 + 3.0, x1 - 3.0] {
                let start = lv.props.len();
                boxp(lv, x, z, 0.8, r.ceil, 0.8, 0.0, m);
                if !passable(lv, r, keep) {
                    lv.props.truncate(start);
                }
            }
            z += step;
        }
    }
    let n = (r.w * r.h / 4).max(1) as i32;
    for _ in 0..rng.int(1, n + 1) {
        let start = lv.props.len();
        let x = rng.range(x0 + 0.8, x1 - 0.8);
        let z = rng.range(z0 + 0.8, z1 - 0.8);
        // Keep the middle of small rooms free to walk.
        let along_wall = rng.chance(0.7);
        let (x, z) = if along_wall {
            if rng.chance(0.5) {
                (x, if rng.chance(0.5) { z0 + 0.5 } else { z1 - 0.5 })
            } else {
                (if rng.chance(0.5) { x0 + 0.5 } else { x1 - 0.5 }, z)
            }
        } else {
            (x, z)
        };
        match theme {
            0 => match rng.int(0, 3) {
                0 => boxp(lv, x, z, 0.7, 0.95, 0.7, 0.0, mat::WOOD),                   // barrel
                1 => boxp(lv, x, z, rng.range(0.7, 1.2), rng.range(0.6, 1.1), rng.range(0.7, 1.2), 0.0, mat::WOOD), // crate
                2 => boxp(lv, x, z, 0.5, 2.0, 1.6, 0.0, mat::WOOD),                   // shelf
                _ => {
                    boxp(lv, x, z, 0.9, 0.7, 0.9, 0.0, mat::WOOD);
                    boxp(lv, x + 0.1, z, 0.7, 0.5, 0.7, 0.7, mat::WOOD);
                }
            },
            1 => match rng.int(0, 2) {
                0 => boxp(lv, x, z, 0.35, 0.35, CELL * 2.0, (r.ceil - 0.8).max(1.95), mat::METAL), // pipe, overhead
                1 => boxp(lv, x, z, 0.9, 1.2, 0.9, 0.0, mat::METAL),                  // tank
                _ => boxp(lv, x, z, 1.4, 0.15, 1.4, 0.0, mat::METAL),                 // grate
            },
            2 => match rng.int(0, 2) {
                0 => boxp(lv, x, z, 2.0, 0.9, 0.8, 0.0, mat::STONE),                  // sarcophagus
                1 => boxp(lv, x, z, 0.6, 1.8, 1.8, 0.0, mat::BONE),                   // ossuary shelf
                _ => boxp(lv, x, z, 0.5, 0.5, 0.5, 0.0, mat::BONE),                   // skull pile
            },
            3 => match rng.int(0, 2) {
                0 => boxp(lv, x, z, 1.6, 1.0, 0.9, 0.0, mat::STONE),                  // altar
                1 => {
                    boxp(lv, x, z, 0.9, 0.6, 0.9, 0.0, mat::STONE);                    // statue
                    boxp(lv, x, z, 0.5, 1.4, 0.4, 0.6, mat::STONE);
                    boxp(lv, x, z, 0.3, 0.3, 0.3, 2.0, mat::STONE);
                }
                _ => boxp(lv, x, z, 0.8, 2.4, 0.8, 0.0, mat::STONE),                  // stele
            },
            _ => {
                // Organic growths of uneven sizes.
                let hgt = rng.range(0.6, r.ceil);
                boxp(lv, x, z, rng.range(0.3, 1.1), hgt, rng.range(0.3, 1.1), 0.0, mat::FLESH);
            }
        }
        if !passable(lv, r, keep) {
            lv.props.truncate(start);
        }
    }
}

fn place_exit(lv: &mut Level, rng: &mut Rng, r: Room) {
    // A tall door set against one of the room's walls, a solid one: never across a way in.
    let (x0, z0) = (r.x as f32 * CELL, r.z as f32 * CELL);
    let (x1, z1) = ((r.x + r.w) as f32 * CELL, (r.z + r.h) as f32 * CELL);
    let (mx, mz) = ((x0 + x1) * 0.5, (z0 + z1) * 0.5);
    let solid_behind = |side: i32| {
        let span = |a: f32| [lv.cell_of(a - 0.8, 0.0).0, lv.cell_of(a + 0.8 - 1e-3, 0.0).0];
        match side {
            0 => span(mx).iter().all(|&i| !lv.open(i, r.z - 1)),
            1 => span(mx).iter().all(|&i| !lv.open(i, r.z + r.h)),
            2 => span(mz).iter().all(|&j| !lv.open(r.x - 1, j)),
            _ => span(mz).iter().all(|&j| !lv.open(r.x + r.w, j)),
        }
    };
    let first = rng.int(0, 3);
    let side = (0..4).map(|k| (first + k) % 4).find(|&s| solid_behind(s)).unwrap_or(first);
    let (x, z, sx, sz, f) = match side {
        0 => (mx, z0 + 0.1, 1.4, 0.2, (0.0, 1.0)),
        1 => (mx, z1 - 0.1, 1.4, 0.2, (0.0, -1.0)),
        2 => (x0 + 0.1, mz, 0.2, 1.4, (1.0, 0.0)),
        _ => (x1 - 0.1, mz, 0.2, 1.4, (-1.0, 0.0)),
    };
    boxp(lv, x, z, sx, 2.6_f32.min(r.ceil - 0.05), sz, 0.0, mat::EXIT);
    lv.exit = (x + f.0 * 0.7, z + f.1 * 0.7);
    lv.exit_facing = f;
}
