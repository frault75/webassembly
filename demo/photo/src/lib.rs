//! Photo processing kernels, exported as plain `extern "C"` functions.
//!
//! Two kinds of work:
//! - `process`: the live pipeline run on one horizontal band of the picture
//!   per Web Worker (denoise -> sharpen -> background -> tone -> vignette).
//!   `kernel.js` holds the same pipeline in JavaScript for the comparison.
//! - `bokeh` and `refine_mask`: one-off whole-image steps after the AI cut-out.
//!
//! Built twice by build.mjs, with and without `+simd128`.
#![allow(static_mut_refs, clippy::too_many_arguments)]

const RADIUS: usize = 3; // denoise window: 7 x 7
const SIGMA_SPATIAL: f32 = 2.0;

/// A band of the picture: `h` rows including `HALO` extra rows on each inner side.
struct Band {
    w: usize,
    h: usize,
    src: Vec<u8>,
    mask: Vec<u8>,
    bg: Vec<u8>,
    out: Vec<u8>,
    planes: [Vec<f32>; 6],
}

static mut BAND: Option<Band> = None;

fn band() -> &'static mut Band {
    unsafe { BAND.as_mut().expect("band_alloc() first") }
}

#[no_mangle]
pub extern "C" fn band_alloc(w: u32, h: u32) {
    let (w, h) = (w as usize, h as usize);
    let n = w * h;
    unsafe {
        BAND = Some(Band {
            w,
            h,
            src: vec![0; n * 4],
            mask: vec![255; n],
            bg: vec![0; n * 4],
            out: vec![0; n * 4],
            planes: Default::default(),
        });
    }
    for p in band().planes.iter_mut() {
        *p = vec![0.0; n];
    }
}

#[no_mangle]
pub extern "C" fn band_src() -> *mut u8 { band().src.as_mut_ptr() }
#[no_mangle]
pub extern "C" fn band_mask() -> *mut u8 { band().mask.as_mut_ptr() }
#[no_mangle]
pub extern "C" fn band_bg() -> *mut u8 { band().bg.as_mut_ptr() }
#[no_mangle]
pub extern "C" fn band_out() -> *mut u8 { band().out.as_mut_ptr() }
#[no_mangle]
pub extern "C" fn has_simd() -> u32 { cfg!(target_feature = "simd128") as u32 }

/// Runs the pipeline on rows top..top+rows of the band and writes them to `out`
/// (from its first row). `y0` is the global row of `top`, for the vignette.
#[no_mangle]
pub extern "C" fn process(
    top: u32, rows: u32, y0: u32, full_w: u32, full_h: u32,
    denoise: f32, sharpen: f32, exposure: f32, contrast: f32, saturation: f32,
    temperature: f32, vignette: f32, bg_mode: u32, bg_color: u32,
) {
    let b = band();
    let (w, h) = (b.w, b.h);
    let (top, rows) = (top as usize, rows as usize);
    let [r, g, bl, r2, g2, b2] = &mut b.planes;

    // Rows the sharpen step reads (one around the output), and the denoise
    // step must therefore produce.
    let d0 = top.saturating_sub(1);
    let d1 = (top + rows + 1).min(h);
    let s0 = d0.saturating_sub(RADIUS);
    let s1 = (d1 + RADIUS).min(h);
    for i in s0 * w..s1 * w {
        r[i] = b.src[i * 4] as f32;
        g[i] = b.src[i * 4 + 1] as f32;
        bl[i] = b.src[i * 4 + 2] as f32;
    }
    if denoise > 0.0 {
        bilateral(r, g, bl, r2, g2, b2, w, h, d0, d1, 4.0 + 60.0 * denoise);
    } else {
        r2[d0 * w..d1 * w].copy_from_slice(&r[d0 * w..d1 * w]);
        g2[d0 * w..d1 * w].copy_from_slice(&g[d0 * w..d1 * w]);
        b2[d0 * w..d1 * w].copy_from_slice(&bl[d0 * w..d1 * w]);
    }
    for (src, dst) in [(&*r2, &mut *r), (&*g2, &mut *g), (&*b2, &mut *bl)] {
        sharpen_plane(src, dst, w, top, top + rows, d0, d1, sharpen);
    }

    let exposure = exposure.exp2();
    let (cx, cy) = (full_w as f32 / 2.0, full_h as f32 / 2.0);
    let corner = 1.0 / (cx * cx + cy * cy);
    let bg_rgb = [(bg_color & 255) as f32, ((bg_color >> 8) & 255) as f32, ((bg_color >> 16) & 255) as f32];
    for y in top..top + rows {
        let gy = (y0 as usize + y - top) as f32 + 0.5 - cy;
        for x in 0..w {
            let i = y * w + x;
            let mut c = [r[i], g[i], bl[i]];
            let m = b.mask[i] as f32 / 255.0;
            if bg_mode == 2 || bg_mode == 3 {
                for k in 0..3 {
                    let other = if bg_mode == 2 { b.bg[i * 4 + k] as f32 } else { bg_rgb[k] };
                    c[k] = c[k] * m + other * (1.0 - m);
                }
            }
            let gx = x as f32 + 0.5 - cx;
            let v = 1.0 - vignette * 0.85 * (gx * gx + gy * gy) * corner;
            let o = (y - top) * w + x;
            tone(&mut c, exposure, contrast, saturation, temperature, v);
            b.out[o * 4] = c[0] as u8;
            b.out[o * 4 + 1] = c[1] as u8;
            b.out[o * 4 + 2] = c[2] as u8;
            b.out[o * 4 + 3] = if bg_mode == 1 { b.mask[i] } else { 255 };
        }
    }
}

#[inline(always)]
fn tone(c: &mut [f32; 3], exposure: f32, contrast: f32, saturation: f32, temperature: f32, vignette: f32) {
    c[0] += 30.0 * temperature;
    c[2] -= 30.0 * temperature;
    let l = 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
    for v in c.iter_mut() {
        let s = l + (*v - l) * (1.0 + saturation);
        let e = s * exposure;
        let k = (e - 128.0) * (1.0 + contrast) + 128.0;
        *v = (k * vignette + 0.5).clamp(0.0, 255.0);
    }
}

#[inline(always)]
fn spatial_weights() -> [f32; (2 * RADIUS + 1) * (2 * RADIUS + 1)] {
    let mut ws = [0.0; (2 * RADIUS + 1) * (2 * RADIUS + 1)];
    let r = RADIUS as i32;
    for dy in -r..=r {
        for dx in -r..=r {
            ws[((dy + r) * (2 * r + 1) + dx + r) as usize] = (-((dx * dx + dy * dy) as f32) / (2.0 * SIGMA_SPATIAL * SIGMA_SPATIAL)).exp();
        }
    }
    ws
}

/// Edge-preserving smoothing: each pixel becomes a weighted mean of its 7x7
/// neighbours, the weight falling with distance and with colour difference.
fn bilateral(r: &[f32], g: &[f32], b: &[f32], ro: &mut [f32], go: &mut [f32], bo: &mut [f32], w: usize, h: usize, y0: usize, y1: usize, sigma: f32) {
    let ws = spatial_weights();
    let s2 = sigma * sigma;
    for y in y0..y1 {
        let rows: [usize; 2 * RADIUS + 1] = core::array::from_fn(|k| (y + k).saturating_sub(RADIUS).min(h - 1) * w);
        let simd_end = bilateral_row_simd(r, g, b, ro, go, bo, w, y, &rows, &ws, s2);
        for x in (0..RADIUS.min(w)).chain(simd_end.max(RADIUS.min(w))..w) {
            bilateral_pixel(r, g, b, ro, go, bo, w, y, x, &rows, &ws, s2);
        }
    }
}

#[inline(always)]
fn bilateral_pixel(r: &[f32], g: &[f32], b: &[f32], ro: &mut [f32], go: &mut [f32], bo: &mut [f32], w: usize, y: usize, x: usize, rows: &[usize; 2 * RADIUS + 1], ws: &[f32], s2: f32) {
    let i = y * w + x;
    let (cr, cg, cb) = (r[i], g[i], b[i]);
    let (mut sr, mut sg, mut sb, mut sw) = (0.0, 0.0, 0.0, 0.0);
    for (ky, row) in rows.iter().enumerate() {
        for kx in 0..2 * RADIUS + 1 {
            let j = row + (x + kx).saturating_sub(RADIUS).min(w - 1);
            let (dr, dg, db) = (r[j] - cr, g[j] - cg, b[j] - cb);
            let d2 = (dr * dr + dg * dg + db * db) * (1.0 / 3.0);
            let wt = ws[ky * (2 * RADIUS + 1) + kx] * s2 / (s2 + d2);
            sr += wt * r[j];
            sg += wt * g[j];
            sb += wt * b[j];
            sw += wt;
        }
    }
    ro[i] = sr / sw;
    go[i] = sg / sw;
    bo[i] = sb / sw;
}

#[cfg(not(target_feature = "simd128"))]
fn bilateral_row_simd(_: &[f32], _: &[f32], _: &[f32], _: &mut [f32], _: &mut [f32], _: &mut [f32], _: usize, _: usize, _: &[usize; 2 * RADIUS + 1], _: &[f32], _: f32) -> usize {
    0 // no SIMD: the scalar loop does the whole row
}

/// Four pixels at a time for the interior of the row; returns where it stopped.
#[cfg(target_feature = "simd128")]
fn bilateral_row_simd(r: &[f32], g: &[f32], b: &[f32], ro: &mut [f32], go: &mut [f32], bo: &mut [f32], w: usize, y: usize, rows: &[usize; 2 * RADIUS + 1], ws: &[f32], s2: f32) -> usize {
    use core::arch::wasm32::*;
    if w < 2 * RADIUS + 4 {
        return 0;
    }
    let end = RADIUS + (w - 2 * RADIUS) / 4 * 4;
    let (vs2, third) = (f32x4_splat(s2), f32x4_splat(1.0 / 3.0));
    let (pr, pg, pb) = (r.as_ptr(), g.as_ptr(), b.as_ptr());
    let mut x = RADIUS;
    while x < end {
        unsafe {
            let i = y * w + x;
            let (cr, cg, cb) = (v128_load(pr.add(i) as *const v128), v128_load(pg.add(i) as *const v128), v128_load(pb.add(i) as *const v128));
            let zero = f32x4_splat(0.0);
            let (mut sr, mut sg, mut sb, mut sw) = (zero, zero, zero, zero);
            for (ky, row) in rows.iter().enumerate() {
                for kx in 0..2 * RADIUS + 1 {
                    let j = row + x + kx - RADIUS;
                    let (nr, ng, nb) = (v128_load(pr.add(j) as *const v128), v128_load(pg.add(j) as *const v128), v128_load(pb.add(j) as *const v128));
                    let (dr, dg, db) = (f32x4_sub(nr, cr), f32x4_sub(ng, cg), f32x4_sub(nb, cb));
                    let d2 = f32x4_mul(f32x4_add(f32x4_add(f32x4_mul(dr, dr), f32x4_mul(dg, dg)), f32x4_mul(db, db)), third);
                    let wt = f32x4_div(f32x4_mul(f32x4_splat(ws[ky * (2 * RADIUS + 1) + kx]), vs2), f32x4_add(vs2, d2));
                    sr = f32x4_add(sr, f32x4_mul(wt, nr));
                    sg = f32x4_add(sg, f32x4_mul(wt, ng));
                    sb = f32x4_add(sb, f32x4_mul(wt, nb));
                    sw = f32x4_add(sw, wt);
                }
            }
            v128_store(ro.as_mut_ptr().add(i) as *mut v128, f32x4_div(sr, sw));
            v128_store(go.as_mut_ptr().add(i) as *mut v128, f32x4_div(sg, sw));
            v128_store(bo.as_mut_ptr().add(i) as *mut v128, f32x4_div(sb, sw));
        }
        x += 4;
    }
    end
}

/// Unsharp mask with a 3x3 box: out = c + amount * (c - mean). Reads rows d0..d1.
fn sharpen_plane(src: &[f32], dst: &mut [f32], w: usize, y0: usize, y1: usize, d0: usize, d1: usize, amount: f32) {
    for y in y0..y1 {
        let up = y.saturating_sub(1).max(d0) * w;
        let mid = y * w;
        let down = (y + 1).min(d1 - 1) * w;
        for x in 0..w {
            let (l, rr) = (x.saturating_sub(1), (x + 1).min(w - 1));
            let sum = src[up + l] + src[up + x] + src[up + rr] + src[mid + l] + src[mid + x] + src[mid + rr] + src[down + l] + src[down + x] + src[down + rr];
            let c = src[mid + x];
            dst[mid + x] = c + amount * (c - sum * (1.0 / 9.0));
        }
    }
}

// ---------- whole-image steps (main thread) ----------

static mut IMAGE: Vec<u8> = Vec::new();
static mut MASK: Vec<u8> = Vec::new();
static mut OUT: Vec<u8> = Vec::new();

#[no_mangle]
pub extern "C" fn image_alloc(w: u32, h: u32) {
    let n = (w * h) as usize;
    unsafe {
        IMAGE = vec![0; n * 4];
        MASK = vec![0; n];
        OUT = vec![0; n * 4];
    }
}
#[no_mangle]
pub extern "C" fn image_ptr() -> *mut u8 { unsafe { IMAGE.as_mut_ptr() } }

static mut SMALL: Vec<u8> = Vec::new();

#[no_mangle]
pub extern "C" fn small_alloc(n: u32) -> *mut u8 {
    unsafe {
        SMALL = vec![0; n as usize];
        SMALL.as_mut_ptr()
    }
}

/// Bilinear enlargement of the sw x sh mask in SMALL into MASK (w x h).
#[no_mangle]
pub extern "C" fn upscale_mask(sw: u32, sh: u32, w: u32, h: u32) {
    let (sw, sh, w, h) = (sw as usize, sh as usize, w as usize, h as usize);
    let (small, mask) = unsafe { (&SMALL, &mut MASK) };
    if mask.len() != w * h {
        *mask = vec![0; w * h];
    }
    let (kx, ky) = (sw as f32 / w as f32, sh as f32 / h as f32);
    for y in 0..h {
        let fy = ((y as f32 + 0.5) * ky - 0.5).clamp(0.0, (sh - 1) as f32);
        let (y0, ty) = (fy as usize, fy.fract());
        let y1 = (y0 + 1).min(sh - 1);
        for x in 0..w {
            let fx = ((x as f32 + 0.5) * kx - 0.5).clamp(0.0, (sw - 1) as f32);
            let (x0, tx) = (fx as usize, fx.fract());
            let x1 = (x0 + 1).min(sw - 1);
            let top = small[y0 * sw + x0] as f32 * (1.0 - tx) + small[y0 * sw + x1] as f32 * tx;
            let bottom = small[y1 * sw + x0] as f32 * (1.0 - tx) + small[y1 * sw + x1] as f32 * tx;
            mask[y * w + x] = (top * (1.0 - ty) + bottom * ty + 0.5) as u8;
        }
    }
}
#[no_mangle]
pub extern "C" fn mask_ptr() -> *mut u8 { unsafe { MASK.as_mut_ptr() } }
#[no_mangle]
pub extern "C" fn out_ptr() -> *mut u8 { unsafe { OUT.as_mut_ptr() } }

/// Mean over a (2r+1)^2 window, clamped at the borders, with running sums: O(1) per pixel.
fn box_mean(src: &[f32], dst: &mut [f32], tmp: &mut [f32], w: usize, h: usize, r: usize) {
    for y in 0..h {
        let row = &src[y * w..(y + 1) * w];
        let mut acc = 0.0;
        for x in 0..=r.min(w - 1) {
            acc += row[x];
        }
        for x in 0..w {
            let n = (x + r).min(w - 1) - x.saturating_sub(r) + 1;
            tmp[y * w + x] = acc / n as f32;
            if x + r + 1 < w {
                acc += row[x + r + 1];
            }
            if x >= r {
                acc -= row[x - r];
            }
        }
    }
    // Vertical pass row by row, with one running sum per column: memory is
    // read in order, which is much faster than walking down each column.
    let mut acc = vec![0.0f32; w];
    for y in 0..=r.min(h - 1) {
        for x in 0..w {
            acc[x] += tmp[y * w + x];
        }
    }
    for y in 0..h {
        let inv = 1.0 / ((y + r).min(h - 1) - y.saturating_sub(r) + 1) as f32;
        for x in 0..w {
            dst[y * w + x] = acc[x] * inv;
        }
        if y + r + 1 < h {
            let add = &tmp[(y + r + 1) * w..(y + r + 2) * w];
            for x in 0..w {
                acc[x] += add[x];
            }
        }
        if y >= r {
            let sub = &tmp[(y - r) * w..(y - r + 1) * w];
            for x in 0..w {
                acc[x] -= sub[x];
            }
        }
    }
}

/// Guided filter (He et al.): snaps the coarse AI mask to the edges of the photo.
/// Seven planes of w*h floats, reused as the computation goes.
#[no_mangle]
pub extern "C" fn refine_mask(w: u32, h: u32, radius: u32, eps: f32) {
    let (w, h, r) = (w as usize, h as usize, radius as usize);
    let n = w * h;
    let (img, mask) = unsafe { (&IMAGE, &mut MASK) };
    let i: Vec<f32> = (0..n).map(|k| (0.299 * img[k * 4] as f32 + 0.587 * img[k * 4 + 1] as f32 + 0.114 * img[k * 4 + 2] as f32) / 255.0).collect();
    let mut p: Vec<f32> = mask.iter().map(|&m| m as f32 / 255.0).collect();
    let (mut t, mut a, mut b, mut c, mut d) = (vec![0.0; n], vec![0.0; n], vec![0.0; n], vec![0.0; n], vec![0.0; n]);
    box_mean(&i, &mut a, &mut t, w, h, r); // mean of I
    box_mean(&p, &mut b, &mut t, w, h, r); // mean of p
    for k in 0..n {
        c[k] = i[k] * p[k];
    }
    box_mean(&c, &mut d, &mut t, w, h, r); // mean of I*p
    for k in 0..n {
        c[k] = i[k] * i[k];
    }
    box_mean(&c, &mut p, &mut t, w, h, r); // mean of I*I (p no longer needed)
    for k in 0..n {
        let var = p[k] - a[k] * a[k];
        let cov = d[k] - a[k] * b[k];
        c[k] = cov / (var + eps);
        d[k] = b[k] - c[k] * a[k];
    }
    box_mean(&c, &mut a, &mut t, w, h, r);
    box_mean(&d, &mut b, &mut t, w, h, r);
    // A slightly steeper edge: semi-transparent fringes carry background colour.
    for k in 0..n {
        let q = ((a[k] * i[k] + b[k] - 0.12) / 0.76).clamp(0.0, 1.0);
        mask[k] = (q * 255.0 + 0.5) as u8;
    }
}

/// Background blur for the portrait mode: blurs IMAGE at a quarter of its size,
/// weighting each pixel by how much it is background, so the subject's colours
/// do not bleed into the blur. Writes OUT at full size.
#[no_mangle]
pub extern "C" fn bokeh(w: u32, h: u32, radius: u32) {
    let (w, h) = (w as usize, h as usize);
    let (img, mask, out) = unsafe { (&IMAGE, &MASK, &mut OUT) };
    let (sw, sh) = ((w + 3) / 4, (h + 3) / 4);
    let n = sw * sh;
    let mut planes: [Vec<f32>; 4] = Default::default();
    for p in planes.iter_mut() {
        *p = vec![0.0; n];
    }
    for y in 0..h {
        for x in 0..w {
            let k = y * w + x;
            let s = (y / 4) * sw + x / 4;
            let bgw = 1.0 - mask[k] as f32 / 255.0 + 1e-3;
            planes[0][s] += img[k * 4] as f32 * bgw;
            planes[1][s] += img[k * 4 + 1] as f32 * bgw;
            planes[2][s] += img[k * 4 + 2] as f32 * bgw;
            planes[3][s] += bgw;
        }
    }
    let r = ((radius as usize) / 4).max(1);
    let mut tmp = vec![0.0; n];
    let mut blurred = vec![0.0; n];
    for p in planes.iter_mut() {
        for _ in 0..3 {
            box_mean(p, &mut blurred, &mut tmp, sw, sh, r);
            p.copy_from_slice(&blurred);
        }
    }
    let at = |p: &Vec<f32>, x: usize, y: usize| p[y.min(sh - 1) * sw + x.min(sw - 1)];
    for y in 0..h {
        let fy = ((y as f32 + 0.5) / 4.0 - 0.5).max(0.0);
        let (y0, ty) = (fy as usize, fy.fract());
        for x in 0..w {
            let fx = ((x as f32 + 0.5) / 4.0 - 0.5).max(0.0);
            let (x0, tx) = (fx as usize, fx.fract());
            let sample = |p: &Vec<f32>| {
                let top = at(p, x0, y0) * (1.0 - tx) + at(p, x0 + 1, y0) * tx;
                let bottom = at(p, x0, y0 + 1) * (1.0 - tx) + at(p, x0 + 1, y0 + 1) * tx;
                top * (1.0 - ty) + bottom * ty
            };
            let weight = sample(&planes[3]).max(1e-6);
            let k = y * w + x;
            for c in 0..3 {
                out[k * 4 + c] = (sample(&planes[c]) / weight).clamp(0.0, 255.0) as u8;
            }
            out[k * 4 + 3] = 255;
        }
    }
}
