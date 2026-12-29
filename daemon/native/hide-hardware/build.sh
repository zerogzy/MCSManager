#!/bin/sh
# Builds hide_hardware_linux_x64 in the pinned container image.
# Usage: build.sh [output directory]   (default: out next to this file)
set -eu
here=$(cd "$(dirname "$0")" && pwd)
mkdir -p "${1:-$here/out}"
out=$(cd "${1:-$here/out}" && pwd)
image=mcsm-hide-hardware-build:$(sha256sum "$here/Dockerfile" | cut -c1-12)
docker image inspect "$image" >/dev/null 2>&1 ||
  docker build --network host -q -t "$image" - < "$here/Dockerfile" >/dev/null
docker run --rm --network none -u "$(id -u):$(id -g)" -v "$here:/src:ro" -v "$out:/out" -w /src "$image" \
  sh -c 'sha256sum --quiet -c deps.sha256 && make --no-print-directory OUT=/out'
rm -f "$out/full.o" "$out/programs.bpf.o" "$out/programs.skel.h"
sha256sum "$out/hide_hardware_linux_x64"
