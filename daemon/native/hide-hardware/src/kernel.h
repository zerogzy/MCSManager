/* SPDX-License-Identifier: GPL-2.0-only */
/*
 * The kernel types the programs use, reduced to the fields they read. libbpf
 * adapts every offset to the running kernel, so neither the order nor the
 * missing fields matter.
 */
#ifndef HIDE_HARDWARE_KERNEL_H
#define HIDE_HARDWARE_KERNEL_H

typedef signed char __s8;
typedef unsigned char __u8;
typedef short __s16;
typedef unsigned short __u16;
typedef int __s32;
typedef unsigned int __u32;
typedef long long __s64;
typedef unsigned long long __u64;
typedef __u16 __be16;
typedef __u32 __be32;
typedef __u32 __wsum;
typedef __u16 __sum16;
typedef __u8 u8;
typedef __u16 u16;
typedef __u32 u32;
typedef __u64 u64;
typedef _Bool bool;
typedef unsigned long size_t;
typedef long ssize_t;
#define false 0
#define true 1
#define NULL ((void *)0)

/* The parts of the interface to programs that would come from <linux/bpf.h>. */
enum { BPF_MAP_TYPE_HASH = 1, BPF_MAP_TYPE_PERCPU_ARRAY = 6 };
struct bpf_spin_lock {
	__u32 val;
};

#pragma clang attribute push(__attribute__((preserve_access_index)), apply_to = record)

struct pt_regs {
	unsigned long r15, r14, r13, r12, bp, bx, r11, r10, r9, r8, ax, cx, dx, si, di, orig_ax, ip;
	unsigned long cs, flags, sp, ss;
};

struct kernfs_node {
	const char *name;
};

struct cgroup;
struct cgroup_subsys_state {
	struct cgroup *cgroup;
	struct cgroup_subsys_state *parent;
};

struct cgroup {
	struct cgroup_subsys_state self;
	struct kernfs_node *kn;
};

struct css_set {
	struct cgroup *dfl_cgrp;
};

struct thread_info {
	u32 status;
};

struct hlist_node {
	struct hlist_node *next;
};

struct hlist_head {
	struct hlist_node *first;
};

struct signal_struct {
	short oom_score_adj;
};

struct percpu_counter {
	__s64 count;
};

enum { MM_FILEPAGES, MM_ANONPAGES, MM_SWAPENTS, MM_SHMEMPAGES };

struct mm_struct {
	struct percpu_counter rss_stat[4];
};

struct task_struct {
	struct thread_info thread_info;
	struct css_set *cgroups;
	struct mm_struct *mm;
	struct signal_struct *signal;
	struct hlist_node pid_links[4];
};

struct pid {
	struct hlist_head tasks[4];
};

struct super_block {
	unsigned long s_magic;
};

struct inode {
	struct super_block *i_sb;
};

struct qstr {
	const unsigned char *name;
};

struct dentry {
	struct qstr d_name;
};

struct path {
	struct dentry *dentry;
};

struct file_operations;

struct file {
	const struct file_operations *f_op;
	struct inode *f_inode;
	void *private_data;
	struct path f_path;
};

struct seq_file;

struct seq_operations {
	int (*show)(struct seq_file *m, void *v);
};

struct seq_file {
	char *buf;
	size_t from;
	size_t count;
	long long read_pos;
	const struct seq_operations *op;
	void *private;
};

union proc_op {
	int (*proc_show)(void);
};

struct proc_dir_entry {
	struct proc_dir_entry *parent;
	char *name;
	int (*single_show)(struct seq_file *, void *);
};

struct proc_inode {
	struct pid *pid;
	union proc_op op;
	struct proc_dir_entry *pde;
	struct inode vfs_inode;
};

struct kiocb {
	struct file *ki_filp;
};

enum iter_type { ITER_UBUF, ITER_IOVEC };

struct iovec;

struct iov_iter {
	u8 iter_type;
	size_t iov_offset;
	void *ubuf;
	const struct iovec *__iov;
};

struct msghdr {
	struct iov_iter msg_iter;
};

struct sock {
	u16 sk_protocol;
};

struct socket {
	struct sock *sk;
};

struct sk_buff {
	unsigned char *data;
	unsigned int len;
};

struct genl_family {
	int id;
};

#pragma clang attribute pop

/* Layouts of the interface to user space: these never change. */

struct iovec {
	void *iov_base;
	__u64 iov_len;
};

struct sysinfo {
	__s64 uptime;
	__u64 loads[3];
	__u64 totalram, freeram, sharedram, bufferram, totalswap, freeswap;
	__u16 procs, pad;
	__u64 totalhigh, freehigh;
	__u32 mem_unit;
};

struct sysinfo32 {
	__s32 uptime;
	__u32 loads[3];
	__u32 totalram, freeram, sharedram, bufferram, totalswap, freeswap;
	__u16 procs, pad;
	__u32 totalhigh, freehigh, mem_unit;
	char _f[8];
};

struct statfs {
	__s64 f_type, f_bsize;
	__u64 f_blocks, f_bfree, f_bavail, f_files, f_ffree;
};

struct statfs32 {
	__u32 f_type, f_bsize, f_blocks, f_bfree, f_bavail, f_files, f_ffree;
};

struct statfs32_64 {
	__u32 f_type, f_bsize;
	__u64 f_blocks, f_bfree, f_bavail, f_files, f_ffree;
} __attribute__((packed));

struct nlmsghdr {
	__u32 nlmsg_len;
	__u16 nlmsg_type, nlmsg_flags;
	__u32 nlmsg_seq, nlmsg_pid;
};

struct nlattr {
	__u16 nla_len, nla_type;
};

#endif
