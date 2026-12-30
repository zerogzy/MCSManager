# hide-hardware

The component behind the node setting "Hide host hardware": eBPF programs that
tell the processes of a Docker instance its own memory, cores and swap space
instead of the machine's, and the small program that loads them. What is hidden
and why: `docs/hide-host-hardware.md`.

It runs as a process of its own next to the daemon and speaks JSON lines on
stdin and stdout, see `src/main.c`.

- `build.sh` builds `out/hide_hardware_linux_x64` in a pinned container image.
  The same sources always give the same file.
- `sudo ./test.sh` builds it and runs the component tests on this machine.

## Changing it

1. Change the sources and raise `VERSION`. In `src/shared.h` only append fields:
   instances keep running on the version they were started with.
2. Run `sudo ./test.sh`. CI builds the sources too and tests the daemon with them.
3. Record the build with `node scripts/fetch-hide-hardware.mjs --record <file>`,
   commit that, and publish the version with the workflow `hide-hardware.yml`. It
   refuses a build that is not the recorded one.

## License

The files in this directory are licensed under GPL-2.0-only (`LICENSE`), because
the kernel offers the functions they need to GPL programs only. The rest of
MCSManager stays under its own license. The libraries that are linked into the
binary are listed in `NOTICE`.
