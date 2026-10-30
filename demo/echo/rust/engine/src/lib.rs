// Écho's engine, compiled to WebAssembly. The page writes the perks, starts a
// level, feeds the input, steps the world, then reads the arrays (the ring
// of glowing points and the part of it that changed, events, HUD, the
// creatures for the 3D sound) directly in the module's memory.

mod creatures;
mod echo;
mod level;
mod math;
mod trace;
mod world;

use world::Game;

static mut GAME: *mut Game = std::ptr::null_mut();
static mut PERKS: [f32; world::perk::N] = [0.0; world::perk::N];

fn game() -> &'static mut Game {
    unsafe {
        if GAME.is_null() {
            GAME = Box::into_raw(Box::new(Game::new(1, 0, &[], true)));
        }
        &mut *GAME
    }
}

#[no_mangle]
pub extern "C" fn perks_ptr() -> *mut f32 {
    std::ptr::addr_of_mut!(PERKS) as *mut f32
}

// seed: two 32-bit halves; depth 0..; attract = the title's wandering camera.
#[no_mangle]
pub extern "C" fn init(seed_lo: u32, seed_hi: u32, depth: u32, attract: u32) {
    let seed = (seed_hi as u64) << 32 | seed_lo as u64;
    unsafe {
        if !GAME.is_null() {
            drop(Box::from_raw(GAME));
        }
        let perks = *std::ptr::addr_of!(PERKS);
        GAME = Box::into_raw(Box::new(Game::new(seed, depth, &perks, attract != 0)));
    }
}

// Movement (strafe, forward in -1..1), look (radians to add), button presses and buttons held.
#[no_mangle]
pub extern "C" fn input(mx: f32, mz: f32, dyaw: f32, dpitch: f32, pressed: u32, held: u32) {
    let g = game();
    let p = &mut g.player;
    p.mx = mx;
    p.mz = mz;
    if g.state == 0 {
        p.yaw += dyaw;
        p.pitch = (p.pitch + dpitch).clamp(-1.25, 1.25);
    }
    p.pressed |= pressed;
    p.held = held;
}

#[no_mangle]
pub extern "C" fn step(dt: f32) -> u32 {
    let g = game();
    g.step(dt);
    (g.events.len() / 6) as u32
}

// How many rays may be traced per frame (the page lowers it on slow devices).
#[no_mangle]
pub extern "C" fn set_budget(n: u32) {
    game().budget = n.max(200);
}

#[no_mangle]
pub extern "C" fn points_ptr() -> *const f32 {
    game().points.data.as_ptr()
}
#[no_mangle]
pub extern "C" fn points_cap() -> u32 {
    echo::POINTS as u32
}
// Where the ring is written next, and how many points were ever written (it wraps at 2^32).
#[no_mangle]
pub extern "C" fn points_head() -> u32 {
    game().points.head as u32
}
#[no_mangle]
pub extern "C" fn points_total() -> u32 {
    game().points.total as u32
}
#[no_mangle]
pub extern "C" fn spans_ptr() -> *const u32 {
    game().points.spans.as_ptr()
}
#[no_mangle]
pub extern "C" fn spans_count() -> u32 {
    (game().points.spans.len() / 2) as u32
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
pub extern "C" fn creatures_ptr() -> *const f32 {
    game().cout.as_ptr()
}
#[no_mangle]
pub extern "C" fn creatures_count() -> u32 {
    (game().cout.len() / 6) as u32
}

// How far away a sound sounds (through the air, or around the walls).
#[no_mangle]
pub extern "C" fn hear_dist(x: f32, y: f32, z: f32) -> f32 {
    game().hear_dist(x, y, z)
}

// For the tests: a sound somewhere (who hears it?), a creature's state, open cells, the seals and the exit.
#[no_mangle]
pub extern "C" fn test_noise(x: f32, y: f32, z: f32, loud: f32) {
    game().sound(math::v3(x, y, z), 100, 10.0, 0, 1.0, echo::tint::WHITE, 1.0, loud, -1);
}
#[no_mangle]
pub extern "C" fn creature_state(i: u32) -> u32 {
    game().creatures.get(i as usize).map_or(99, |c| c.state as u32)
}
#[no_mangle]
pub extern "C" fn level_open(x: f32, z: f32) -> u32 {
    let g = game();
    let (i, j) = g.level.cell_of(x, z);
    g.level.open(i, j) as u32
}
#[no_mangle]
pub extern "C" fn seal_pos(i: u32, axis: u32) -> f32 {
    game().seals.get(i as usize).map_or(-1.0, |s| if axis == 0 { s.0 } else { s.1 })
}
#[no_mangle]
pub extern "C" fn path_length(x0: f32, z0: f32, x1: f32, z1: f32) -> f32 {
    let g = game();
    let mut f = Vec::new();
    g.level.flow(x0, z0, &mut f);
    let (i, j) = g.level.cell_of(x1, z1);
    g.level.idx(i, j).map_or(f32::INFINITY, |k| f[k])
}
#[no_mangle]
pub extern "C" fn walkable(x0: f32, z0: f32, x1: f32, z1: f32) -> u32 {
    game().level.walkable((x0, z0), (x1, z1)) as u32
}
#[no_mangle]
pub extern "C" fn place_player(x: f32, z: f32) {
    let g = game();
    g.player.x = x;
    g.player.z = z;
}
