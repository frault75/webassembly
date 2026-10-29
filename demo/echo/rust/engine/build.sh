#!/bin/sh
# Builds the engine to demo/echo/echo.wasm: 32-bit memory, SIMD on (Safari 16.4+).
set -e
cd "$(dirname "$0")"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-/tmp/echo-engine-target}"
RUSTFLAGS="-C target-feature=+simd128" cargo build --release --target wasm32-unknown-unknown
cp "$CARGO_TARGET_DIR/wasm32-unknown-unknown/release/echo_engine.wasm" ../../echo.wasm
ls -l ../../echo.wasm
