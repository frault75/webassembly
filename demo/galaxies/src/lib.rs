//! Direct N-body gravity: every star pulls on every other star, N² interactions.
//!
//! Exported as plain `extern "C"` functions over one buffer laid out as
//! x[n] y[n] z[n] m[n] ax[n] ay[n] az[n]. Each Web Worker owns an instance and
//! computes the accelerations of its slice of stars. Built twice by build.mjs:
//! with `+simd128` (4 interactions per instruction) and without, as a fallback.
#![allow(static_mut_refs)]

static mut BUF: Vec<f32> = Vec::new();

/// Makes room for n stars (n a multiple of 8) and returns the start of the buffer.
#[no_mangle]
pub extern "C" fn alloc(n: u32) -> *mut f32 {
    unsafe {
        BUF = vec![0.0; n as usize * 7];
        BUF.as_mut_ptr()
    }
}

#[no_mangle]
pub extern "C" fn has_simd() -> u32 {
    cfg!(target_feature = "simd128") as u32
}

/// Accelerations of stars start..end from all n stars (softened gravity, G = 1).
#[no_mangle]
pub extern "C" fn accel(n: u32, start: u32, end: u32, eps2: f32) {
    let n = n as usize;
    let buf = unsafe { &mut BUF[..n * 7] };
    let (pos, acc) = buf.split_at_mut(n * 4);
    let (x, rest) = pos.split_at(n);
    let (y, rest) = rest.split_at(n);
    let (z, m) = rest.split_at(n);
    let (ax, rest) = acc.split_at_mut(n);
    let (ay, az) = rest.split_at_mut(n);
    for i in start as usize..end as usize {
        let (sx, sy, sz) = pull(x, y, z, m, x[i], y[i], z[i], eps2);
        ax[i] = sx;
        ay[i] = sy;
        az[i] = sz;
    }
}

#[cfg(not(target_feature = "simd128"))]
#[inline(always)]
fn pull(x: &[f32], y: &[f32], z: &[f32], m: &[f32], xi: f32, yi: f32, zi: f32, eps2: f32) -> (f32, f32, f32) {
    let (mut sx, mut sy, mut sz) = (0.0f32, 0.0f32, 0.0f32);
    for j in 0..x.len() {
        let dx = x[j] - xi;
        let dy = y[j] - yi;
        let dz = z[j] - zi;
        let r2 = dx * dx + dy * dy + dz * dz + eps2;
        let inv = m[j] / (r2 * r2.sqrt());
        sx += dx * inv;
        sy += dy * inv;
        sz += dz * inv;
    }
    (sx, sy, sz)
}

/// Eight stars per iteration, in two independent groups of four, so the slow
/// square roots and divisions of one group overlap with the other.
#[cfg(target_feature = "simd128")]
#[inline(always)]
fn pull(x: &[f32], y: &[f32], z: &[f32], m: &[f32], xi: f32, yi: f32, zi: f32, eps2: f32) -> (f32, f32, f32) {
    use core::arch::wasm32::*;
    let (vx, vy, vz, ve) = (f32x4_splat(xi), f32x4_splat(yi), f32x4_splat(zi), f32x4_splat(eps2));
    let zero = f32x4_splat(0.0);
    let (mut sx0, mut sy0, mut sz0) = (zero, zero, zero);
    let (mut sx1, mut sy1, mut sz1) = (zero, zero, zero);
    let (px, py, pz, pm) = (x.as_ptr(), y.as_ptr(), z.as_ptr(), m.as_ptr());
    let mut j = 0;
    while j < x.len() {
        unsafe {
            let dx0 = f32x4_sub(v128_load(px.add(j) as *const v128), vx);
            let dy0 = f32x4_sub(v128_load(py.add(j) as *const v128), vy);
            let dz0 = f32x4_sub(v128_load(pz.add(j) as *const v128), vz);
            let dx1 = f32x4_sub(v128_load(px.add(j + 4) as *const v128), vx);
            let dy1 = f32x4_sub(v128_load(py.add(j + 4) as *const v128), vy);
            let dz1 = f32x4_sub(v128_load(pz.add(j + 4) as *const v128), vz);
            let r0 = f32x4_add(f32x4_add(f32x4_mul(dx0, dx0), f32x4_mul(dy0, dy0)), f32x4_add(f32x4_mul(dz0, dz0), ve));
            let r1 = f32x4_add(f32x4_add(f32x4_mul(dx1, dx1), f32x4_mul(dy1, dy1)), f32x4_add(f32x4_mul(dz1, dz1), ve));
            let i0 = f32x4_div(v128_load(pm.add(j) as *const v128), f32x4_mul(r0, f32x4_sqrt(r0)));
            let i1 = f32x4_div(v128_load(pm.add(j + 4) as *const v128), f32x4_mul(r1, f32x4_sqrt(r1)));
            sx0 = f32x4_add(sx0, f32x4_mul(dx0, i0));
            sy0 = f32x4_add(sy0, f32x4_mul(dy0, i0));
            sz0 = f32x4_add(sz0, f32x4_mul(dz0, i0));
            sx1 = f32x4_add(sx1, f32x4_mul(dx1, i1));
            sy1 = f32x4_add(sy1, f32x4_mul(dy1, i1));
            sz1 = f32x4_add(sz1, f32x4_mul(dz1, i1));
        }
        j += 8;
    }
    let sum = |v: v128| f32x4_extract_lane::<0>(v) + f32x4_extract_lane::<1>(v) + f32x4_extract_lane::<2>(v) + f32x4_extract_lane::<3>(v);
    (sum(f32x4_add(sx0, sx1)), sum(f32x4_add(sy0, sy1)), sum(f32x4_add(sz0, sz1)))
}
