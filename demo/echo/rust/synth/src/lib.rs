//! Écho synthesizer: the binaural world, the room, the player's body, the ambiences, the music
//! and every sound effect of the game, synthesized in real time inside an AudioWorklet. No
//! allocator, no imports: all state lives in static memory, and the host (worklet.js) calls the
//! exported functions below, then copies 128 stereo frames per call.
#![no_std]

mod amb;
mod bin;
mod body;
mod comp;
mod dsp;
mod engine;
mod m;
mod room;
mod sfx;
mod theory;
mod voice;

use bin::Pos;
use core::ptr::addr_of_mut;
use engine::Engine;

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

/// Delay memory (room, music reverb, delay, chorus): enough for 192 kHz.
const ARENA: usize = 1_600_000;
static mut ARENA_MEM: [f32; ARENA + dsp::SPARE] = [0.0; ARENA + dsp::SPARE];
// All-zero is a valid (idle) engine, so this lives in .bss and costs nothing in the file.
static mut ENGINE: Engine = unsafe { core::mem::zeroed() };
static mut NAMES: [u8; 1024] = [0; 1024];
static mut NAMES_LEN: [u32; 2] = [0; 2];

#[inline(always)]
fn eng() -> &'static mut Engine {
    unsafe { &mut *addr_of_mut!(ENGINE) }
}

fn unit(x: f32) -> f32 {
    if x.is_finite() {
        m::clamp(x, 0.0, 1.0)
    } else {
        0.0
    }
}

fn fin(x: f32, d: f32) -> f32 {
    if x.is_finite() {
        x
    } else {
        d
    }
}

/// Must be called first, with the AudioContext sample rate.
#[no_mangle]
pub extern "C" fn init(sample_rate: f32, seed: u32) {
    let mut arena = dsp::Arena { base: addr_of_mut!(ARENA_MEM) as *mut f32, cap: ARENA, used: 0 };
    eng().init(fin(sample_rate, 48000.0), seed, &mut arena);
    // name tables for the host: effect names (public first, then internal), then scene names
    let names = unsafe { &mut *addr_of_mut!(NAMES) };
    let lens = unsafe { &mut *addr_of_mut!(NAMES_LEN) };
    let mut k = 0;
    for d in sfx::DEFS.iter() {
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

/// Number of effects the game may name (the first ones in the table).
#[no_mangle]
pub extern "C" fn public_sfx() -> u32 {
    sfx::PUBLIC_SFX as u32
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

/// scene: index in SCENE_NAMES, or -1 for silence. theme: 0..4.
#[no_mangle]
pub extern "C" fn music(scene: i32, theme: i32, seed: u32) {
    let e = eng();
    if e.ready {
        e.set_music(scene, theme, seed);
    }
}

/// Chase tension over the level ambience, 0..1.
#[no_mangle]
pub extern "C" fn intensity(x: f32) {
    eng().intensity = unit(x);
}

/// The player's heartbeat, 0..1 (0: none).
#[no_mangle]
pub extern "C" fn heartbeat(x: f32) {
    eng().heart.x_t = unit(x);
}

/// The player's breathing, 0..1 (0: none).
#[no_mangle]
pub extern "C" fn breath(x: f32) {
    eng().breath.x_t = unit(x);
}

/// The space: size in metres (2 corridor, 6 room, 25 hall), damping 0..1.
#[no_mangle]
pub extern "C" fn room(size: f32, damping: f32) {
    let e = eng();
    if e.ready {
        e.room.request(size, damping);
    }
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

/// A one-shot effect at (azimuth, elevation, distance); the position is ignored for the
/// interface sounds.
#[no_mangle]
pub extern "C" fn sfx(id: i32, az: f32, el: f32, dist: f32, gain: f32, pitch: f32) {
    let e = eng();
    if e.ready && id >= 0 && (id as usize) < sfx::DEFS.len() {
        e.trigger(id as usize, Pos::new(az, el, dist), pitch, fin(gain, 1.0), 255, 0.0, false);
    }
}

/// Starts (if new) or moves a looping voice; `id` is chosen by the game.
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn voice(id: i32, def: i32, az: f32, el: f32, dist: f32, gain: f32, pitch: f32) {
    let e = eng();
    if e.ready && def >= 0 && (def as usize) < sfx::DEFS.len() {
        e.voice(id, def as usize, Pos::new(az, el, dist), fin(gain, 1.0), pitch);
    }
}

#[no_mangle]
pub extern "C" fn voice_stop(id: i32) {
    let e = eng();
    if e.ready {
        e.voice_stop(id);
    }
}

#[no_mangle]
pub extern "C" fn stop() {
    let e = eng();
    if e.ready {
        e.stop();
    }
}

/// Debug: mute parts (1 music, 2 beds, 4 room, 8 head bus, 16 emitters dry, 32 interface).
#[no_mangle]
pub extern "C" fn mute(mask: u32) {
    eng().mute = mask;
}

/// Diagnostics for tests: 0 bpm, 1 scene, 2 theme, 3 music voices, 4 effect voices,
/// 5 emitters on, 6 loops on, 7 limiter minimum gain since last read, 8 output peak since last
/// read, 9 room rt60, 10 room size, 11 tension, 12 heart bpm, 13 breath, 14 room switches,
/// 15 composers on, 16 music low-pass Hz, 17 music reverb rt60.
#[no_mangle]
pub extern "C" fn info(k: u32) -> f32 {
    let e = eng();
    let c = if e.main >= 0 { Some(&e.comps[e.main as usize]) } else { None };
    match k {
        0 => c.map(|c| c.bpm).unwrap_or(0.0),
        1 => c.map(|c| c.scene as f32).unwrap_or(-1.0),
        2 => c.map(|c| c.theme as f32).unwrap_or(-1.0),
        3 => e.pool.v.iter().filter(|v| v.on).count() as f32,
        4 => e.sv.iter().filter(|v| v.on).count() as f32,
        5 => e.em.iter().filter(|v| v.on).count() as f32,
        6 => e.lp.iter().filter(|v| v.on).count() as f32,
        7 => {
            let g = e.lim.gr_min;
            e.lim.gr_min = 1.0;
            g
        }
        8 => {
            let p = e.peak;
            e.peak = 0.0;
            p
        }
        9 => e.room.rt(),
        10 => e.room.size(),
        11 => c.map(|c| c.tens).unwrap_or(0.0),
        12 => e.heart.bpm,
        13 => e.breath.x,
        14 => e.room.switches as f32,
        15 => e.comps.iter().filter(|c| c.on).count() as f32,
        16 => {
            if e.mlp_log < 14.0 {
                m::exp2(e.mlp_log)
            } else {
                20000.0
            }
        }
        17 => e.rt,
        _ => 0.0,
    }
}
