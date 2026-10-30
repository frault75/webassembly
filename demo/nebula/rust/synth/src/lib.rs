//! Nébula synthesizer: music and sound effects for the game, synthesized in real time inside
//! an AudioWorklet. No allocator, no imports: all state lives in static memory, and the host
//! (worklet.js) calls the exported functions below, then copies 128 stereo frames per call.
#![no_std]

mod beam;
mod comp;
mod dsp;
mod engine;
mod m;
mod sfx;
mod theory;
mod voice;

use core::ptr::addr_of_mut;
use engine::Engine;

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

/// Delay memory (reverbs, delay, chorus): enough for 192 kHz.
const ARENA: usize = 900_000;
static mut ARENA_MEM: [f32; ARENA + dsp::SPARE] = [0.0; ARENA + dsp::SPARE];
// All-zero is a valid (idle) engine, so this lives in .bss and costs nothing in the file.
static mut ENGINE: Engine = unsafe { core::mem::zeroed() };
static mut NAMES: [u8; 1024] = [0; 1024];
static mut DUMP: [f32; 512] = [0.0; 512];
static mut NAMES_LEN: [u32; 2] = [0; 2];

#[inline(always)]
fn eng() -> &'static mut Engine {
    unsafe { &mut *addr_of_mut!(ENGINE) }
}

/// Must be called first, with the AudioContext sample rate.
#[no_mangle]
pub extern "C" fn init(sample_rate: f32, seed: u32) {
    let mut arena = dsp::Arena { base: addr_of_mut!(ARENA_MEM) as *mut f32, cap: ARENA, used: 0 };
    eng().init(sample_rate, seed, &mut arena);
    // name tables for the host: sfx names then scene names, '\n'-separated
    let names = unsafe { &mut *addr_of_mut!(NAMES) };
    let lens = unsafe { &mut *addr_of_mut!(NAMES_LEN) };
    let mut k = 0;
    for d in sfx::DEFS.iter().take(sfx::PUBLIC_SFX) {
        for &c in d.name.as_bytes() {
            names[k] = c;
            k += 1;
        }
        names[k] = b'\n';
        k += 1;
    }
    lens[0] = k as u32;
    for s in comp::SCENE_NAMES.iter() {
        for &c in s.as_bytes() {
            names[k] = c;
            k += 1;
        }
        names[k] = b'\n';
        k += 1;
    }
    lens[1] = k as u32 - lens[0];
}

#[no_mangle]
pub extern "C" fn names_ptr(kind: u32) -> *const u8 {
    let base = addr_of_mut!(NAMES) as *const u8;
    if kind == 0 {
        base
    } else {
        unsafe { base.add(NAMES_LEN[0] as usize) }
    }
}

#[no_mangle]
pub extern "C" fn names_len(kind: u32) -> u32 {
    unsafe { NAMES_LEN[(kind as usize).min(1)] }
}

#[no_mangle]
pub extern "C" fn out_l() -> *const f32 {
    eng().b.outl.as_ptr()
}

#[no_mangle]
pub extern "C" fn out_r() -> *const f32 {
    eng().b.outr.as_ptr()
}

/// Renders `frames` (<= 128) frames into out_l/out_r.
#[no_mangle]
pub extern "C" fn process(frames: u32) {
    let e = eng();
    if e.ready {
        e.process(frames as usize);
    }
}

/// scene: index in SCENE_NAMES, or -1 for silence.
#[no_mangle]
pub extern "C" fn music(scene: i32, sector: i32, seed: u32) {
    let e = eng();
    if e.ready {
        e.set_music(scene, sector, seed);
    }
}

#[no_mangle]
pub extern "C" fn intensity(x: f32) {
    eng().set_intensity(x);
}

#[no_mangle]
pub extern "C" fn danger(on: i32) {
    eng().danger = on != 0;
}

#[no_mangle]
pub extern "C" fn slowmo(on: i32) {
    eng().slow = on != 0;
}

/// Linear 0..1 each (squared here, so sliders feel even).
#[no_mangle]
pub extern "C" fn volumes(music: f32, sfx: f32) {
    let e = eng();
    let m = if music.is_finite() { m::clamp(music, 0.0, 1.0) } else { 1.0 };
    let s = if sfx.is_finite() { m::clamp(sfx, 0.0, 1.0) } else { 1.0 };
    e.vm_t = m * m;
    e.vs_t = s * s;
}

#[no_mangle]
pub extern "C" fn sfx(id: i32, pan: f32, pitch: f32, gain: f32) {
    let e = eng();
    if e.ready {
        e.sfx(id, pan, pitch, gain);
    }
}

/// The continuous beam: call it every frame while the beam exists (on), burning a target (hit),
/// with the ship's pan. Without a call for 0.5 s it turns itself off.
#[no_mangle]
pub extern "C" fn beam(on: i32, hit: i32, pan: f32) {
    let e = eng();
    if e.ready {
        let sr = e.sr;
        e.beam.set(on != 0, hit != 0, pan, sr);
    }
}

#[no_mangle]
pub extern "C" fn stop() {
    let e = eng();
    if e.ready {
        e.stop();
    }
}

/// Debug: mute music tracks by bit mask (see comp.rs T_* constants).
#[no_mangle]
pub extern "C" fn mute(mask: u32) {
    eng().mute = mask;
}

/// Debug: note log (4 floats per event: time in samples, owner*256+track, note or -kind, velocity).
#[no_mangle]
pub extern "C" fn log_enable(on: i32) {
    let e = eng();
    e.pool.log_on = on != 0;
    e.pool.log_n = 0;
}
#[no_mangle]
pub extern "C" fn log_ptr() -> *const f32 {
    eng().pool.log.as_ptr() as *const f32
}
#[no_mangle]
pub extern "C" fn log_count() -> u32 {
    let e = eng();
    let n = e.pool.log_n;
    e.pool.log_n = 0;
    n
}

/// Debug: the current composition, for tests (tonic, mode, bpc, progressions, melodies).
/// Layout: [tonic, mode x7, bpc, (root, quality) x8, then 3 melodies of (n, (start, len, pitch) x48)].
#[no_mangle]
pub extern "C" fn dump() -> *const f32 {
    let e = eng();
    let d = unsafe { &mut *addr_of_mut!(DUMP) };
    if e.main < 0 {
        d[0] = -1.0;
        return d.as_ptr();
    }
    let c = &e.comps[e.main as usize];
    let mut k = 0;
    let mut put = |v: f32| {
        if k < d.len() {
            d[k] = v;
            k += 1;
        }
    };
    put(c.tonic as f32);
    for &m in c.mode.iter() {
        put(m as f32);
    }
    put(c.bpc as f32);
    for p in c.progs.iter() {
        for &(r, q) in p.iter() {
            put(r as f32);
            put(q as f32);
        }
    }
    for m in c.mel.iter() {
        put(m.n as f32);
        for i in 0..theory::MAXN {
            let n = m.notes[i];
            put(n.st as f32);
            put(n.len as f32);
            put(n.pitch as f32);
        }
    }
    d.as_ptr()
}

/// Diagnostics for tests: 0 bpm, 1 tonic, 2 tier, 3 bar, 4 music voices, 5 effect voices,
/// 6 limiter minimum gain since last read, 7 scene, 8 output peak since last read, 9 dream.
#[no_mangle]
pub extern "C" fn info(k: u32) -> f32 {
    let e = eng();
    let c = if e.main >= 0 { Some(&e.comps[e.main as usize]) } else { None };
    match k {
        0 => c.map(|c| c.bpm).unwrap_or(0.0),
        1 => c.map(|c| c.tonic as f32).unwrap_or(-1.0),
        2 => c.map(|c| c.tier as f32).unwrap_or(-1.0),
        3 => c.map(|c| c.bar as f32).unwrap_or(-1.0),
        4 => e.pool.v.iter().filter(|v| v.on).count() as f32,
        5 => e.sv.iter().filter(|v| v.on).count() as f32,
        6 => {
            let g = e.lim.gr_min;
            e.lim.gr_min = 1.0;
            g
        }
        7 => c.map(|c| c.scene as f32).unwrap_or(-1.0),
        8 => {
            let p = e.peak;
            e.peak = 0.0;
            p
        }
        9 => c.map(|c| if c.dream { 1.0 } else { 0.0 }).unwrap_or(0.0),
        10 => e.comps.iter().filter(|c| c.on).count() as f32,
        _ => 0.0,
    }
}
