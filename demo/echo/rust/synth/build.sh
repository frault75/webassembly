#!/bin/sh
# Builds the Écho synthesizer and copies it next to audio.js:
#   demo/echo/audio/synth.wasm         SIMD build (Safari 16.4+, Chrome 91+, Firefox 89+)
#   demo/echo/audio/synth-nosimd.wasm  scalar fallback, picked when SIMD does not validate
# Needs Rust with the wasm32-unknown-unknown target (rustup target add wasm32-unknown-unknown).
# The cargo target directory lives outside the repository (override with CARGO_TARGET_DIR).
# Both modules use 32-bit, non-shared memory and import nothing.
set -eu
cd "$(dirname "$0")"
OUT="../../audio"
TARGET_DIR="${CARGO_TARGET_DIR:-${TMPDIR:-/tmp}/echo-synth-target}"
LINK="-C link-arg=-zstack-size=131072"

RUSTFLAGS="-C target-feature=+simd128 $LINK" \
  cargo build --release --target wasm32-unknown-unknown --target-dir "$TARGET_DIR/simd"
RUSTFLAGS="-C target-feature=-simd128 $LINK" \
  cargo build --release --target wasm32-unknown-unknown --target-dir "$TARGET_DIR/scalar"

mkdir -p "$OUT"
cp "$TARGET_DIR/simd/wasm32-unknown-unknown/release/echo_synth.wasm" "$OUT/synth.wasm"
cp "$TARGET_DIR/scalar/wasm32-unknown-unknown/release/echo_synth.wasm" "$OUT/synth-nosimd.wasm"
rm -rf target
ls -l "$OUT/synth.wasm" "$OUT/synth-nosimd.wasm"
