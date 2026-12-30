#!/bin/sh
# Component tests. Needs Linux x86_64, root, Docker (for the build), python3,
# iproute2, ethtool and procps. Arguments are passed to the tests, for example
# "Tests.test_uptime".
set -eu
here=$(cd "$(dirname "$0")" && pwd)
sh "$here/build.sh"
# The same sources under an older version number, to test both side by side.
older=$(mktemp -d)
trap 'rm -rf "$older"' EXIT
cp -r "$here/src" "$here/Makefile" "$here/Dockerfile" "$here/build.sh" "$here/deps.sha256" "$older"
echo 0.9.0 > "$older/VERSION"
sh "$older/build.sh" "$here/out/older"
# Two directories, one result.
cp "$here/VERSION" "$older/VERSION"
sh "$older/build.sh" "$here/out/again"
cmp "$here/out/hide_hardware_linux_x64" "$here/out/again/hide_hardware_linux_x64"
docker run --rm --network none -u "$(id -u):$(id -g)" -v "$here:/src" -w /src \
  "mcsm-hide-hardware-build:$(sha256sum "$here/Dockerfile" | cut -c1-12)" \
  gcc -m32 -O1 -ffreestanding -nostdlib -static -no-pie -fno-stack-protector -fno-pic -o out/probe32 tests/probe32.c
python3 "$here/tests/component_test.py" "$here/out/hide_hardware_linux_x64" "$here/out/probe32" "$@"
