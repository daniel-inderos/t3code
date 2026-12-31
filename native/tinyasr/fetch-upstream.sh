#!/usr/bin/env bash
# Fetches the TinyASR runtime that Cargo.toml builds against. Only its source: the repository also holds
# gigabytes of models, which a Cargo git dependency would clone. The crates.io release is older and GPL-licensed.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
revision=c2e03f26442ab2e4b9e14c3919a85eede2f86d84

[[ "$(git -C upstream rev-parse HEAD 2>/dev/null)" == "$revision" && -z "$(git -C upstream status --porcelain)" ]] && exit 0
rm -rf upstream
git init -q upstream
git -C upstream remote add origin https://github.com/dkaraush/tinyasr.git
git -C upstream config remote.origin.promisor true
git -C upstream config remote.origin.partialclonefilter blob:none
git -C upstream sparse-checkout set --no-cone /src/ /include/ /Cargo.toml /LICENSE
git -C upstream fetch -q --depth 1 --filter=blob:none origin "$revision"
git -C upstream -c advice.detachedHead=false checkout -q FETCH_HEAD
