#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
node make-ptx.mjs
native_tmp=$(cygpath -aw .)
TMPDIR="$native_tmp" TMP="$native_tmp" TEMP="$native_tmp" g++ -std=c++20 -O2 -pipe -static -Wall -Wextra -Wpedantic gpu-physics.cpp -o gpu-physics.exe
