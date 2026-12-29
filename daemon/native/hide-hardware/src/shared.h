/* SPDX-License-Identifier: GPL-2.0-only */
/* What the programs in the kernel and the user space part have in common. */
#ifndef HIDE_HARDWARE_SHARED_H
#define HIDE_HARDWARE_SHARED_H

#define ID_LENGTH 64
#define MAX_CORES 1024
#define MASK_WORDS (MAX_CORES / 64)
#define MAX_BOXES 4096

struct box_key {
	char id[ID_LENGTH];
};

/*
 * One registered container. The map is pinned and outlives the component, and an
 * instance keeps the version it was started with: only append fields, never move
 * or reuse one.
 */
struct box {
	struct bpf_spin_lock lock; /* lets user space change a value in place */
	__u32 cores;               /* how many are shown */
	__u32 first, last;         /* lowest and highest shown core number */
	__u64 mask[MASK_WORDS];    /* shown core numbers */
	__u64 limit;               /* bytes, 0: no memory limit */
	__u64 tmpfs;               /* pages of a tmpfs mounted without a size */
	__u64 used;                /* bytes, refreshed by the daemon */
	__u64 load[3];             /* as in sysinfo(2), 65536 is a load of 1 */
	__u64 processes;
};

#endif
