#!/usr/bin/env bash
# Builds the committed TinyASR binaries: build.sh web|android|ios. Needs rustup; Android also needs
# ANDROID_NDK_HOME (r28c), iOS needs Xcode. .github/scripts/tinyasr-binaries.sh checks the result.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
root="$(cd ../.. && pwd)"
module="$root/apps/mobile/modules/t3-voice-transcription"
./fetch-upstream.sh
# Installs the pinned toolchain, which the parallel builds below would each try to do.
cargo --version > /dev/null

# Builder paths would end up in panic messages and make every machine's output different.
remap="--remap-path-prefix=$PWD=/tinyasr --remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}=/cargo"
build() { RUSTFLAGS="$remap $2" cargo build --quiet --locked --release --target "$1" --target-dir "target/${3:-lib}"; }

case "${1:-}" in
  web)
    out="$root/apps/web/src/speech/vendor"
    mkdir -p "$out"
    build wasm32-unknown-unknown "-C target-feature=+simd128" web &
    plain=$!
    build wasm32-unknown-unknown "-C target-feature=+simd128,+relaxed-simd" web-relaxed &
    relaxed=$!
    wait "$plain"
    wait "$relaxed"
    cp target/web/wasm32-unknown-unknown/release/t3_tinyasr.wasm "$out/tinyasr.wasm"
    # About 1.5 times as fast, where the browser has relaxed SIMD.
    cp target/web-relaxed/wasm32-unknown-unknown/release/t3_tinyasr.wasm "$out/tinyasr-relaxed.wasm"
    chmod 644 "$out"/*.wasm
    ;;
  android)
    bin="$(echo "$ANDROID_NDK_HOME"/toolchains/llvm/prebuilt/*/bin)"
    for pair in arm64-v8a:aarch64-linux-android x86_64:x86_64-linux-android; do
      target="${pair#*:}"
      variable="CARGO_TARGET_$(tr 'a-z-' 'A-Z_' <<< "$target")_LINKER"
      export "$variable=$bin/${target}24-clang"
      # 16 KB pages are required by Google Play.
      build "$target" "-C link-arg=-Wl,-z,max-page-size=16384"
      mkdir -p "$module/android/src/main/jniLibs/${pair%%:*}"
      cp "target/lib/$target/release/libt3_tinyasr.so" "$module/android/src/main/jniLibs/${pair%%:*}/"
    done
    ;;
  ios)
    export IPHONEOS_DEPLOYMENT_TARGET=17.0
    out="$module/ios/Vendor/TinyAsr.xcframework"
    arguments=()
    for target in aarch64-apple-ios aarch64-apple-ios-sim; do
      build "$target" ""
      arguments+=(-library "target/lib/$target/release/libt3_tinyasr.a" -headers include)
    done
    rm -rf "$out"
    mkdir -p "$(dirname "$out")"
    xcodebuild -create-xcframework "${arguments[@]}" -output "$out"
    ;;
  *)
    echo "usage: build.sh web|android|ios" >&2
    exit 2
    ;;
esac
