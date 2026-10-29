#!/bin/sh
# Builds the engine to demo/abysse/abysse.wasm: 32-bit memory, SIMD on (Safari 16.4+).
set -e
cd "$(dirname "$0")"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-/tmp/abysse-engine-target}"
RUSTFLAGS="-C target-feature=+simd128" cargo build --release --target wasm32-unknown-unknown
cp "$CARGO_TARGET_DIR/wasm32-unknown-unknown/release/abysse_engine.wasm" ../../abysse.wasm
ls -l ../../abysse.wasm
