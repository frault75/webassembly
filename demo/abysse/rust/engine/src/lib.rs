// Abysse's engine, compiled to WebAssembly. The page writes the sub's stats,
// starts a dive, feeds the input, steps the world, prepares the frame, then
// reads the arrays (sprites, lights, sonar waves, the cave's distance field,
// the silt, events, HUD, cargo) directly in the module's memory.

mod draw;
mod fluid;
mod life;
mod math;
mod sprites;
mod sub;
mod terrain;
mod world;

use world::Game;

static mut GAME: *mut Game = std::ptr::null_mut();
static mut STATS: [f32; sub::stat::N] = [0.0; sub::stat::N];

fn game() -> &'static mut Game {
    unsafe {
        if GAME.is_null() {
            GAME = Box::into_raw(Box::new(Game::new(1, &[], true)));
        }
        &mut *GAME
    }
}

// The chosen sub and its upgrades, written by the page before `init`.
#[no_mangle]
pub extern "C" fn stats_ptr() -> *mut f32 {
    std::ptr::addr_of_mut!(STATS) as *mut f32
}

// seed: two 32-bit halves; attract = the surface scene behind the menus.
#[no_mangle]
pub extern "C" fn init(seed_lo: u32, seed_hi: u32, attract: u32) {
    let seed = (seed_hi as u64) << 32 | seed_lo as u64;
    unsafe {
        if !GAME.is_null() {
            drop(Box::from_raw(GAME));
        }
        let stats = *std::ptr::addr_of!(STATS);
        GAME = Box::into_raw(Box::new(Game::new(seed, &stats, attract != 0)));
    }
}

// Thrust (-1..1), where the lamp aims (0, 0 = ahead), button presses and buttons held.
#[no_mangle]
pub extern "C" fn input(ax: f32, ay: f32, aim_x: f32, aim_y: f32, pressed: u32, held: u32) {
    let s = &mut game().sub;
    s.ax = ax;
    s.ay = ay;
    s.aim_x = aim_x;
    s.aim_y = aim_y;
    s.buttons |= pressed;
    s.held = held;
}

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

macro_rules! buffer {
    ($ptr:ident, $count:ident, $field:ident, $stride:expr) => {
        #[no_mangle]
        pub extern "C" fn $ptr() -> *const f32 {
            game().$field.as_ptr()
        }
        #[no_mangle]
        pub extern "C" fn $count() -> u32 {
            (game().$field.len() / $stride) as u32
        }
    };
}

buffer!(lit_ptr, lit_count, lit, 16);
buffer!(add_ptr, add_count, add, 16);
buffer!(back_ptr, back_count, back, 16);
buffer!(light_ptr, light_count, light_out, 8);
buffer!(wave_ptr, wave_count, wave_out, 4);
buffer!(cargo_ptr, cargo_count, cargo, 3);

#[no_mangle]
pub extern "C" fn events_ptr() -> *const f32 {
    game().events.as_ptr()
}
#[no_mangle]
pub extern "C" fn hud_ptr() -> *const f32 {
    game().hud.as_ptr()
}

// The cave for the GPU: a ring of rows (RGBA8 per cell) and the spans that changed this frame.
#[no_mangle]
pub extern "C" fn ring_ptr() -> *const u8 {
    game().terrain.ring.as_ptr()
}
#[no_mangle]
pub extern "C" fn spans_ptr() -> *const u32 {
    game().terrain.spans.as_ptr()
}
#[no_mangle]
pub extern "C" fn spans_count() -> u32 {
    (game().terrain.spans.len() / 2) as u32
}
#[no_mangle]
pub extern "C" fn cave_w() -> u32 {
    terrain::CW as u32
}
#[no_mangle]
pub extern "C" fn cave_ring() -> u32 {
    terrain::RING as u32
}
#[no_mangle]
pub extern "C" fn cave_cell() -> f32 {
    terrain::CELL
}

// The silt for the GPU.
#[no_mangle]
pub extern "C" fn silt_ptr() -> *const u8 {
    game().fluid.tex.as_ptr()
}
#[no_mangle]
pub extern "C" fn silt_w() -> u32 {
    fluid::NX as u32
}
#[no_mangle]
pub extern "C" fn silt_h() -> u32 {
    fluid::NY as u32
}
#[no_mangle]
pub extern "C" fn silt_cell() -> f32 {
    fluid::CELL
}

#[no_mangle]
pub extern "C" fn names_ptr() -> *const u8 {
    sprites::SPRITE_NAMES.as_ptr()
}
#[no_mangle]
pub extern "C" fn names_len() -> u32 {
    sprites::SPRITE_NAMES.len() as u32
}

// For the tests and previews: the sub jumps to a depth, in the open water of the shaft.
#[no_mangle]
pub extern "C" fn teleport(m: f32) {
    let g = game();
    let y = m * terrain::UNITS_PER_M;
    g.terrain.ensure(y, 3);
    let x = g.terrain.cx_at(y);
    g.sub.x = x;
    g.sub.y = y;
    g.sub.vx = 0.0;
    g.sub.vy = 0.0;
    g.cam_x = x;
    g.cam_y = y;
}

// The pause menu's emergency ascent: the battery is cut, the buoy takes the sub up.
#[no_mangle]
pub extern "C" fn emergency() {
    let g = game();
    if g.state == 0 {
        g.sub.energy = 0.0;
    }
}

// For the tests and the bots: the nearest thing that can be picked up (x, y), or (-1, -1).
static mut NEAREST: [f32; 2] = [-1.0, -1.0];
#[no_mangle]
pub extern "C" fn nearest_pickup(range: f32) -> *const f32 {
    let g = game();
    let (x, y) = (g.sub.x, g.sub.y);
    let mut best = (-1.0, -1.0, range);
    for p in g.props.iter() {
        if !p.alive || !(p.kind == 1 || (p.kind == 2 && p.open < 1.0) || (p.kind == 5 && p.open < 1.0)) {
            continue;
        }
        let d = math::len(p.x - x, p.y - y);
        if d < best.2 {
            best = (p.x, p.y - p.h * 0.4, d);
        }
    }
    unsafe {
        NEAREST = [best.0, best.1];
        std::ptr::addr_of!(NEAREST) as *const f32
    }
}

// For the tests: the signed distance to the rock at a point.
#[no_mangle]
pub extern "C" fn cave_sdf(x: f32, y: f32) -> f32 {
    game().terrain.sdf(x, y)
}

#[no_mangle]
pub extern "C" fn species_count() -> u32 {
    life::SPECIES.len() as u32
}
