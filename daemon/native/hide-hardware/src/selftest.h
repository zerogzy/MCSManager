/* SPDX-License-Identifier: GPL-2.0-only */
#ifndef HIDE_HARDWARE_SELFTEST_H
#define HIDE_HARDWARE_SELFTEST_H

#include <stddef.h>

/*
 * Lets a child process in a registered cgroup use every covered call and file.
 * Returns 0 when none of them gave a real value, otherwise describes the first
 * one that did in `why`.
 */
int run_selftest(int boxes, char *why, size_t size);

/* Pages of a tmpfs that is mounted without a size. */
unsigned long long default_tmpfs_pages(void);

#endif
