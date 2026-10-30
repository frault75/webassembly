// Nébula's engine, compiled to WebAssembly. The page calls these exports:
// init a run, feed the input, step the world, prepare the frame, then read
// the arrays (sprites, lights, shockwaves, the gas texture, events, HUD)
// directly in the module's memory.

mod bosses;
mod director;
mod draw;
mod enemies;
mod fluid;
mod math;
mod player;
mod world;

use world::Game;

// Photosensitive mode: no strobing, softer hit flashes. Kept outside the Game so a new run keeps it.
pub static SAFE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

static mut GAME: *mut Game = std::ptr::null_mut();

fn game() -> &'static mut Game {
    unsafe {
        if GAME.is_null() {
            GAME = Box::into_raw(Box::new(Game::new(1, 0, 0, true)));
        }
        &mut *GAME
    }
}

// seed: two 32-bit halves; ship 0..3; sector to start at; attract = title screen mode.
#[no_mangle]
pub extern "C" fn init(seed_lo: u32, seed_hi: u32, ship: u32, sector: u32, attract: u32) {
    let seed = (seed_hi as u64) << 32 | seed_lo as u64;
    unsafe {
        if !GAME.is_null() {
            drop(Box::from_raw(GAME));
        }
        GAME = Box::into_raw(Box::new(Game::new(seed, ship as u8, sector as usize, attract != 0)));
    }
}

// mode 0: (x, y) is where the ship should go; mode 1: (x, y) is a direction in -1..1.
// buttons: bit 0 bomb, bit 1 overdrive (presses, not holds).
#[no_mangle]
pub extern "C" fn input(mode: u32, x: f32, y: f32, buttons: u32) {
    let p = &mut game().player;
    p.mode = mode as u8;
    if mode == 0 {
        p.tx = x;
        p.ty = y;
    } else {
        p.dx = x;
        p.dy = y;
    }
    if buttons & 1 != 0 {
        p.bomb_pressed = true;
    }
    if buttons & 2 != 0 {
        p.od_pressed = true;
    }
}

// Advances the world by `dt` seconds of real time; returns the number of events.
#[no_mangle]
pub extern "C" fn step(dt: f32) -> u32 {
    let g = game();
    g.step(dt);
    (g.events.len() / 5) as u32
}

#[no_mangle]
pub extern "C" fn prepare() {
    game().prepare();
}

#[no_mangle]
pub extern "C" fn set_time_scale(x: f32) {
    game().time_scale = x;
}

#[no_mangle]
pub extern "C" fn apply_upgrade(id: u32) {
    player::apply(game(), id as usize);
}

#[no_mangle]
pub extern "C" fn upgrade_level(id: u32) -> u32 {
    game().player.lv.get(id as usize).copied().unwrap_or(0) as u32
}

#[no_mangle]
pub extern "C" fn upgrade_max(id: u32) -> u32 {
    player::MAX_LEVEL.get(id as usize).copied().unwrap_or(0) as u32
}

// After a sector is cleared: the next one (after the tenth, a harder loop).
#[no_mangle]
pub extern "C" fn next_sector() {
    let g = game();
    let mut s = g.sector + 1;
    if s >= world::SECTORS {
        s = 0;
        g.loop_n += 1;
    }
    g.start_sector(s);
}

// For tests and previews: skip the waves, the boss comes now.
#[no_mangle]
pub extern "C" fn skip_to_boss() {
    let g = game();
    if g.state == 0 && g.dir.phase == 0 {
        g.dir.wave = g.dir.waves;
        g.dir.phase = 1;
        g.dir.warn_t = 0.05;
    }
}

// The ending: the ship leaves for hyperspace and is no longer drawn.
#[no_mangle]
pub extern "C" fn hide_player(on: u32) {
    game().player.hidden = on != 0;
}

#[no_mangle]
pub extern "C" fn set_safe(on: u32) {
    SAFE.store(on != 0, std::sync::atomic::Ordering::Relaxed);
}

// For tests: the lasers on screen and which way each one sweeps.
#[no_mangle]
pub extern "C" fn laser_count() -> u32 {
    game().lasers.len() as u32
}
#[no_mangle]
pub extern "C" fn laser_sweep(i: u32) -> f32 {
    game().lasers.get(i as usize).map_or(0.0, |l| l.sweep)
}

// For tests: sets the boss's life to a fraction of its maximum.
#[no_mangle]
pub extern "C" fn boss_life(frac: f32) {
    let g = game();
    if g.boss_slot >= 0 {
        if let Some(e) = g.enemies.get_mut(g.boss_slot as usize) {
            if e.alive && e.boss {
                e.hp = e.max_hp * frac;
            }
        }
    }
}

#[no_mangle]
pub extern "C" fn lit_ptr() -> *const f32 {
    game().lit.as_ptr()
}
#[no_mangle]
pub extern "C" fn lit_count() -> u32 {
    (game().lit.len() / 12) as u32
}
#[no_mangle]
pub extern "C" fn add_ptr() -> *const f32 {
    game().add.as_ptr()
}
#[no_mangle]
pub extern "C" fn add_count() -> u32 {
    (game().add.len() / 12) as u32
}
#[no_mangle]
pub extern "C" fn under_ptr() -> *const f32 {
    game().under.as_ptr()
}
#[no_mangle]
pub extern "C" fn under_count() -> u32 {
    (game().under.len() / 12) as u32
}
#[no_mangle]
pub extern "C" fn light_ptr() -> *const f32 {
    game().light_out.as_ptr()
}
#[no_mangle]
pub extern "C" fn light_count() -> u32 {
    (game().light_out.len() / 8) as u32
}
#[no_mangle]
pub extern "C" fn wave_ptr() -> *const f32 {
    game().wave_out.as_ptr()
}
#[no_mangle]
pub extern "C" fn wave_count() -> u32 {
    (game().wave_out.len() / 4) as u32
}
#[no_mangle]
pub extern "C" fn fluid_ptr() -> *const u8 {
    game().fluid.rgba.as_ptr()
}
#[no_mangle]
pub extern "C" fn fluid_w() -> u32 {
    fluid::NX as u32
}
#[no_mangle]
pub extern "C" fn fluid_h() -> u32 {
    fluid::NY as u32
}
#[no_mangle]
pub extern "C" fn events_ptr() -> *const f32 {
    game().events.as_ptr()
}
#[no_mangle]
pub extern "C" fn hud_ptr() -> *const f32 {
    game().hud.as_ptr()
}
#[no_mangle]
pub extern "C" fn names_ptr() -> *const u8 {
    world::SPRITE_NAMES.as_ptr()
}
#[no_mangle]
pub extern "C" fn names_len() -> u32 {
    world::SPRITE_NAMES.len() as u32
}
