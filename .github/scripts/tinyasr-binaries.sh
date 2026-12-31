#!/usr/bin/env bash
# Fails unless the committed TinyASR binaries are what native/tinyasr builds: web, android or ios
# (macOS only).
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

if [[ "$1" == android ]] && ! grep -qs '^Pkg.Revision = 28\.2\.13676358$' "${ANDROID_NDK_HOME:-}/source.properties"; then
  scratch="$(mktemp -d)"
  trap 'rm -rf "$scratch"' EXIT
  curl -fsSL --retry 3 https://dl.google.com/android/repository/android-ndk-r28c-linux.zip -o "$scratch/ndk.zip"
  # SHA-1 is what Google publishes for it (dl.google.com/android/repository/repository2-3.xml).
  echo "a7b54a5de87fecd125a17d54f73c446199e72a64  $scratch/ndk.zip" | sha1sum -c -
  unzip -q "$scratch/ndk.zip" -d "$scratch"
  export ANDROID_NDK_HOME="$scratch/android-ndk-r28c"
fi

native/tinyasr/build.sh "$1"

# xcodebuild writes Info.plist, which differs between Xcode versions.
changed="$(git status --porcelain -- apps/web/src/speech/vendor apps/mobile/modules/t3-voice-transcription ':(exclude)*/Info.plist')"
if [[ -n "$changed" ]]; then
  echo "::error::The committed TinyASR binaries are not what native/tinyasr builds. Run native/tinyasr/build.sh $1."
  echo "$changed"
  exit 1
fi
