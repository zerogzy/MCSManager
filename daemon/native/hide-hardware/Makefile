# SPDX-License-Identifier: GPL-2.0-only
# Runs inside the image of Dockerfile, see build.sh.
OUT ?= out
VERSION := $(shell cat VERSION)
CFLAGS := -O2 -g0 -std=gnu2x -Wall -Wextra -Werror -Wno-format-truncation -ffile-prefix-map=$(CURDIR)=. -fstack-protector-strong \
	-DVERSION='"$(VERSION)"' -I$(OUT) -Isrc
LDFLAGS := -static -s -Wl,--build-id=none -Wl,-z,relro,-z,now

$(OUT)/hide_hardware_linux_x64: src/main.c src/json.c src/selftest.c src/libelf_static.c $(OUT)/programs.skel.h
	gcc $(CFLAGS) $(LDFLAGS) -o $@ $(filter %.c,$^) -lbpf -lelf -lz -lzstd

$(OUT)/programs.skel.h: $(OUT)/programs.bpf.o
	bpftool gen skeleton $< name programs > $@

$(OUT)/programs.bpf.o: src/programs.bpf.c src/kernel.h src/shared.h | $(OUT)
	clang -O2 -g -target bpf -mcpu=v3 -D__TARGET_ARCH_x86 -Wall -Werror -ffile-prefix-map=$(CURDIR)=. \
		-Isrc -c $< -o $(OUT)/full.o
	bpftool gen object $@ $(OUT)/full.o

$(OUT):
	mkdir -p $@
