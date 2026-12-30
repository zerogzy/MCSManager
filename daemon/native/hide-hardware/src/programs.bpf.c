// SPDX-License-Identifier: GPL-2.0-only
//
// What a process inside a registered container is told by the kernel about
// memory, cores and swap space. Every program ends at once for all others.
//
// With full preemption the kernel skips a program that is already active on the
// same core, so this object can be attached several times (see main.c). Every
// program therefore works from what the kernel holds, not from what an earlier
// copy wrote, and running it twice changes nothing.
#include "kernel.h"
#include <bpf/bpf_helpers.h>
#include <bpf/bpf_core_read.h>
#include <bpf/bpf_tracing.h>
#include "shared.h"

char LICENSE[] SEC("license") = "GPL";

#define EACCES 13
#define ENOMEM 12
#define EINVAL 22
#define EOPNOTSUPP 95
#define PAGE_SIZE 4096ULL
#define min(a, b) ((a) < (b) ? (a) : (b))

struct {
	__uint(type, BPF_MAP_TYPE_HASH);
	__uint(max_entries, MAX_BOXES);
	__type(key, struct box_key);
	__type(value, struct box);
} boxes SEC(".maps");

// The container is found by the name of its cgroup: "docker-<id>.scope" with the
// systemd driver, "<id>" with cgroupfs.
static __always_inline struct box *box_of_caller(void)
{
	struct task_struct *task = (struct task_struct *)bpf_get_current_task();
	struct cgroup *cg = BPF_CORE_READ(task, cgroups, dfl_cgrp);
	char name[80];

	for (int i = 0; i < 12 && cg; i++) {
		long n = bpf_probe_read_kernel_str(name, sizeof(name), BPF_CORE_READ(cg, kn, name));
		struct box *b = NULL;

		if (n == 78 && name[0] == 'd' && name[6] == '-')
			b = bpf_map_lookup_elem(&boxes, &name[7]);
		else if (n == 65)
			b = bpf_map_lookup_elem(&boxes, &name[0]);
		if (b)
			return b;
		struct cgroup_subsys_state *parent = BPF_CORE_READ(cg, self.parent);
		cg = parent ? container_of(parent, struct cgroup, self) : NULL;
	}
	return NULL;
}

// The number of the system call the caller is in.
static __always_inline __u64 syscall_of_caller(struct pt_regs **regs, bool *compat)
{
	struct task_struct *task = bpf_get_current_task_btf();

	*regs = (struct pt_regs *)bpf_task_pt_regs(task);
	*compat = task->thread_info.status & 2; // TS_COMPAT
	return BPF_CORE_READ(*regs, orig_ax) & 0x3fffffff;
}

// ---- sysinfo ----

// Java takes a limit equal to the total as "no limit", hence one page more.
static __always_inline __u64 shown_total(struct box *b, __u64 real)
{
	return b->limit ? b->limit + PAGE_SIZE : real;
}

#define ARG32(regs, reg) ((void *)(BPF_CORE_READ(regs, reg) & 0xffffffff))
#define ARG64(regs, reg) ((void *)BPF_CORE_READ(regs, reg))

#define REWRITE_SYSINFO(type, dst, largest)                                    \
	({                                                                     \
		struct box *b;                                                 \
		type si;                                                       \
		if (ret == 0 && (b = box_of_caller()) &&                       \
		    !bpf_probe_read_user(&si, sizeof(si), dst)) {              \
			__u64 unit = si.mem_unit ? si.mem_unit : 1;            \
			__u64 total = shown_total(b, si.totalram * unit);      \
			__u64 used = min(b->used, total);                      \
			if (total / unit > (largest))                          \
				unit = PAGE_SIZE;                              \
			si.mem_unit = unit;                                    \
			si.totalram = total / unit;                            \
			si.freeram = (total - used) / unit;                    \
			si.sharedram = si.bufferram = 0;                       \
			si.totalswap = si.freeswap = 0;                        \
			si.totalhigh = si.freehigh = 0;                        \
			si.loads[0] = b->load[0];                              \
			si.loads[1] = b->load[1];                              \
			si.loads[2] = b->load[2];                              \
			si.procs = b->processes;                               \
			bpf_probe_write_user(dst, &si, sizeof(si));            \
		}                                                              \
		0;                                                             \
	})

SEC("fexit/__x64_sys_sysinfo")
int BPF_PROG(sysinfo64, const struct pt_regs *regs, long ret)
{
	return REWRITE_SYSINFO(struct sysinfo, ARG64(regs, di), ~0ULL);
}

SEC("fexit/__ia32_compat_sys_sysinfo")
int BPF_PROG(sysinfo32, const struct pt_regs *regs, long ret)
{
	return REWRITE_SYSINFO(struct sysinfo32, ARG32(regs, bx), 0xffffffffULL);
}

// ---- cores a process may use ----

// The mask of a 32-bit caller can end in the middle of a word.
#define WORD_SIZE(length, i) ((length) - (i) * 8 < 8 ? 4 : 8)

static __always_inline int trim_mask(void *dst, long ret)
{
	struct box *b;
	__u64 any = 0;

	if (ret <= 0 || !(b = box_of_caller()))
		return 0;
	for (int i = 0; i < MASK_WORDS && i * 8 < ret; i++) {
		__u64 v = 0;

		if (bpf_probe_read_user(&v, WORD_SIZE(ret, i), dst + i * 8))
			break;
		any |= v & b->mask[i];
	}
	for (int i = 0; i < MASK_WORDS && i * 8 < ret; i++) {
		__u64 v = 0;

		// Bound to none of the shown cores: no program expects to have no core.
		if (any && bpf_probe_read_user(&v, WORD_SIZE(ret, i), dst + i * 8))
			break;
		v = any ? v & b->mask[i] : b->mask[i];
		bpf_probe_write_user(dst + i * 8, &v, WORD_SIZE(ret, i));
	}
	return 0;
}

SEC("fexit/__x64_sys_sched_getaffinity")
int BPF_PROG(affinity64, const struct pt_regs *regs, long ret)
{
	return trim_mask(ARG64(regs, dx), ret);
}

SEC("fexit/__ia32_compat_sys_sched_getaffinity")
int BPF_PROG(affinity32, const struct pt_regs *regs, long ret)
{
	return trim_mask(ARG32(regs, dx), ret);
}

// Binding to cores that are not shown fails, as on a machine without them.
SEC("fmod_ret/security_task_setscheduler")
int BPF_PROG(bind_cores, struct task_struct *p, int ret)
{
	struct pt_regs *regs;
	struct box *b;
	__u64 seen = 0;
	bool compat;

	if (ret)
		return ret;
	__u64 nr = syscall_of_caller(&regs, &compat);
	if (nr != (compat ? 241 : 203) || !(b = box_of_caller()))
		return 0;
	void *mask = compat ? ARG32(regs, dx) : ARG64(regs, dx);
	__u32 len = compat ? BPF_CORE_READ(regs, cx) : BPF_CORE_READ(regs, si);
	for (int i = 0; i < MASK_WORDS && i * 8 < len; i++) {
		__u64 v = 0;

		if (bpf_probe_read_user(&v, WORD_SIZE(len, i), mask + i * 8))
			break;
		seen |= v & b->mask[i];
	}
	return seen ? 0 : -EINVAL;
}

// ---- the time slice of an ordinary process: the kernel derives it from the number of cores ----

// struct sched_attr: size, policy, flags, nice, priority, then the slice. Before
// Linux 6.12 it was 0 here, which means "the default" when it is set again.
static __always_inline int hide_slice(void *attr, long ret)
{
	__u64 slice = 0;
	__u32 policy;

	if (ret || bpf_probe_read_user(&policy, sizeof(policy), attr + 4) ||
	    (policy != 0 && policy != 3 && policy != 5) || !box_of_caller()) // normal, batch, idle
		return 0;
	bpf_probe_write_user(attr + 24, &slice, sizeof(slice));
	return 0;
}

SEC("fexit/__x64_sys_sched_getattr")
int BPF_PROG(slice64, const struct pt_regs *regs, long ret)
{
	return hide_slice(ARG64(regs, si), ret);
}

SEC("fexit/__ia32_sys_sched_getattr")
int BPF_PROG(slice32, const struct pt_regs *regs, long ret)
{
	return hide_slice(ARG32(regs, cx), ret);
}

// The same in whole ticks of the clock. It is at most 3 ms; the slice of a
// real-time process is much longer and says nothing.
#define HIDE_INTERVAL(type, dst)                                               \
	({                                                                     \
		type t[2]; /* seconds, nanoseconds */                          \
		if (!ret && !bpf_probe_read_user(t, sizeof(t), dst) && !t[0] && \
		    t[1] && t[1] <= 4000000 && box_of_caller()) {              \
			t[1] = 0;                                              \
			bpf_probe_write_user(dst, t, sizeof(t));               \
		}                                                              \
		0;                                                             \
	})

SEC("fexit/__x64_sys_sched_rr_get_interval")
int BPF_PROG(interval64, const struct pt_regs *regs, long ret)
{
	return HIDE_INTERVAL(__u64, ARG64(regs, si));
}

SEC("fexit/__ia32_sys_sched_rr_get_interval_time32")
int BPF_PROG(interval32, const struct pt_regs *regs, long ret)
{
	return HIDE_INTERVAL(__u32, ARG32(regs, cx));
}

SEC("fexit/__ia32_sys_sched_rr_get_interval")
int BPF_PROG(interval32_64, const struct pt_regs *regs, long ret)
{
	return HIDE_INTERVAL(__u64, ARG32(regs, cx));
}

// ---- size of a tmpfs mounted without one: half of the memory ----

#define TMPFS_MAGIC 0x01021994
#define SHOWN_FILES 65536

// Under /proc and /sys a tmpfs is one of our mounts or a mask: shown as empty,
// df then leaves it out.
static __always_inline bool on_kernel_path(const void *path)
{
	char p[7] = {};

	if (!path || bpf_probe_read_user_str(p, sizeof(p), path) < 0 || p[0] != '/')
		return false;
	return (p[1] == 'p' && p[2] == 'r' && p[3] == 'o' && p[4] == 'c' && (!p[5] || p[5] == '/')) ||
	       (p[1] == 's' && p[2] == 'y' && p[3] == 's' && (!p[4] || p[4] == '/'));
}

#define REWRITE_STATFS(type, dst, path)                                        \
	({                                                                     \
		struct box *b;                                                 \
		type st;                                                       \
		if (ret == 0 && !bpf_probe_read_user(&st, sizeof(st), dst) &&  \
		    st.f_type == TMPFS_MAGIC && (b = box_of_caller())) {       \
			if (on_kernel_path(path) || st.f_blocks == b->tmpfs)   \
				st.f_blocks = st.f_bfree = st.f_bavail = 0;    \
			if (st.f_files == b->tmpfs) {                          \
				__u64 files = st.f_files - st.f_ffree;         \
				st.f_ffree = SHOWN_FILES - min(files, SHOWN_FILES); \
				st.f_files = SHOWN_FILES;                      \
			}                                                      \
			bpf_probe_write_user(dst, &st, sizeof(st));            \
		}                                                              \
		0;                                                             \
	})

SEC("fexit/__x64_sys_statfs")
int BPF_PROG(statfs64, const struct pt_regs *regs, long ret)
{
	return REWRITE_STATFS(struct statfs, ARG64(regs, si), ARG64(regs, di));
}

SEC("fexit/__x64_sys_fstatfs")
int BPF_PROG(fstatfs64, const struct pt_regs *regs, long ret)
{
	return REWRITE_STATFS(struct statfs, ARG64(regs, si), NULL);
}

SEC("fexit/__ia32_compat_sys_statfs")
int BPF_PROG(statfs32, const struct pt_regs *regs, long ret)
{
	return REWRITE_STATFS(struct statfs32, ARG32(regs, cx), ARG32(regs, bx));
}

SEC("fexit/__ia32_compat_sys_fstatfs")
int BPF_PROG(fstatfs32, const struct pt_regs *regs, long ret)
{
	return REWRITE_STATFS(struct statfs32, ARG32(regs, cx), NULL);
}

SEC("fexit/__ia32_compat_sys_statfs64")
int BPF_PROG(statfs32_64, const struct pt_regs *regs, long ret)
{
	return REWRITE_STATFS(struct statfs32_64, ARG32(regs, dx), ARG32(regs, bx));
}

SEC("fexit/__ia32_compat_sys_fstatfs64")
int BPF_PROG(fstatfs32_64, const struct pt_regs *regs, long ret)
{
	return REWRITE_STATFS(struct statfs32_64, ARG32(regs, dx), NULL);
}

// ---- one memory request larger than the machine that is shown ----

// A fork asks again for every area of the parent, and neighbouring areas are one
// area to the kernel: together they may be larger than any request was.
static __always_inline bool is_fork(void)
{
	struct pt_regs *regs;
	bool compat;
	__u64 nr = syscall_of_caller(&regs, &compat);

	return nr == 435 || (compat ? nr == 2 || nr == 120 || nr == 190 : nr >= 56 && nr <= 58);
}

SEC("fmod_ret/security_vm_enough_memory_mm")
int BPF_PROG(request_limit, struct mm_struct *mm, long pages, int ret)
{
	struct box *b;

	if (ret || pages < 16384) // nobody learns anything from less than 64 MB
		return ret;
	b = box_of_caller();
	return b && b->limit && (__u64)pages > b->limit / PAGE_SIZE && !is_fork() ? -ENOMEM : 0;
}

// ---- text files ----
//
// The seq_file keeps the whole text in the kernel. A program takes it from
// there, changes it without changing its length, and writes the part this read
// returned back to the reader. Numbers live in the map and are volatile, which
// keeps them out of the verifier's state: it then checks each loop once.

#define TEXT 4096
#define CHUNK 256
#define AT(i) ((i) & (TEXT - 1))

struct text {
	char t[2 * TEXT];           // the text, or the last TEXT bytes of a longer one
	volatile __u64 base;        // where t starts in the file
	volatile __u64 value, kb, over;
	volatile __u32 length;      // of t
	volatile __u32 from, to;    // the number found last: its field and its end
	volatile __u32 digits, old, spaces;
	volatile __u32 rss, hwm, anon, swap, swap_pss, mask, mask_end, list, list_end, core, stop;
	volatile __u32 at[6];
	// copied from the container: the verifier does not let a function check a
	// map entry that holds a lock on its own
	__u32 cores, first, last;
	__u64 limit;
	__u64 shown[MASK_WORDS];
};

#define SCRATCH(name)                                                          \
	struct {                                                               \
		__uint(type, BPF_MAP_TYPE_PERCPU_ARRAY);                       \
		__uint(max_entries, 1);                                        \
		__type(key, __u32);                                            \
		__type(value, struct text);                                    \
	} name SEC(".maps")

// One per program: a program can be interrupted by another one on the same core.
SCRATCH(process_text);
SCRATCH(uptime_text);

static __always_inline struct text *scratch(void *map)
{
	__u32 zero = 0;

	return bpf_map_lookup_elem(map, &zero);
}

static __always_inline bool load_text(struct text *s, struct seq_file *m, struct box *b)
{
	__u64 all = BPF_CORE_READ(m, from) + BPF_CORE_READ(m, count);

	// The read that takes the rest of the text also resets both. All these files
	// have one record, so what was read until now is the whole text.
	if (!all)
		all = BPF_CORE_READ(m, read_pos);
	__u64 base = all > TEXT ? all - TEXT : 0, length = all - base;

	barrier_var(length);
	if (length < 1 || length > TEXT ||
	    bpf_probe_read_kernel(s->t, length, BPF_CORE_READ(m, buf) + base))
		return false;
	s->base = base;
	s->length = length;
	s->t[length] = 0; // t is larger than TEXT
	s->cores = b->cores;
	s->first = b->first;
	s->last = b->last;
	s->limit = b->limit;
	__builtin_memcpy(s->shown, b->mask, sizeof(s->shown));
	return true;
}

// The read returned the bytes before `end`; they are in the reader's memory at `user`.
static __always_inline void store_text(struct text *s, char *user, __u64 end, long ret)
{
	__u64 start = end - ret, base = s->base, a = start < base ? base : start;
	__u64 stop = base + s->length;

	if (stop > end)
		stop = end;
	if (a >= stop)
		return;
	__u64 off = a - base, last = stop - a - 1;
	barrier_var(off);
	barrier_var(last);
	off &= TEXT - 1;
	last &= TEXT - 1;
	bpf_probe_write_user(user + (a - start), &s->t[off], last + 1);
}

// ---- the memory of a reader, which can be in several parts (readv, recvmsg) ----

#define PARTS 8

struct parts {
	char *base[PARTS]; // the last part first
	__u32 start[PARTS], length[PARTS];
	__u32 count;
};

// Where the `total` bytes went that were just copied through `iter`.
static __always_inline void find_parts(struct parts *p, struct iov_iter *iter, __u32 total)
{
	__u64 off = iter->iov_offset;
	struct iovec v;

	if (iter->iter_type == bpf_core_enum_value(enum iter_type, ITER_UBUF)) {
		p->base[0] = (char *)iter->ubuf + off - total;
		p->length[0] = total;
		p->count = 1;
		return;
	}
	if (iter->iter_type != bpf_core_enum_value(enum iter_type, ITER_IOVEC) ||
	    !bpf_core_field_exists(iter->__iov))
		return;
	// It points behind the last byte: go back from there.
	const struct iovec *iov = iter->__iov;
	for (int i = 0; i < 2 * PARTS && total && p->count < PARTS; i++) {
		if (!off) {
			iov--;
			if (bpf_probe_read_kernel(&v, sizeof(v), iov))
				return;
			off = v.iov_len;
			continue;
		}
		if (bpf_probe_read_kernel(&v, sizeof(v), iov))
			return;
		__u32 k = p->count & (PARTS - 1), length = min(off, total);
		total -= length;
		p->base[k] = (char *)v.iov_base + off - length;
		p->start[k] = total;
		p->length[k] = length;
		p->count = k + 1;
		off = 0;
	}
}

// The number in a field that starts at p, with blanks in front of it.
__noinline int read_number(struct text *s, __u32 p)
{
	if (!s)
		return 0;
	s->value = 0;
	s->old = 0;
	s->from = s->to = p;
	for (int i = 0; i < 32; i++) {
		char c = s->t[AT(p + i)];

		if (c >= '0' && c <= '9') {
			s->value = s->value * 10 + (c - '0');
			s->old = s->old + 1;
		} else if (c != ' ' || s->old) {
			s->to = p + i;
			break;
		}
	}
	return 0;
}

// Puts s->value into the field read last, aligned to the right; nines if it does not fit.
__noinline int write_number(struct text *s, char fill)
{
	if (!s)
		return 0;
	for (int i = 1; i <= 32; i++) {
		__u32 p = s->to - i;
		__u64 v = s->value;

		if (p < s->from || p >= TEXT)
			break;
		s->t[AT(p)] = v || i == 1 ? '0' + v % 10 : fill;
		s->value = v / 10;
	}
	if (s->value) {
		for (int i = 1; i <= 32; i++) {
			__u32 p = s->to - i;

			if (p < s->from || p >= TEXT)
				break;
			s->t[AT(p)] = '9';
		}
	}
	return 0;
}

__noinline int count_digits(struct text *s)
{
	__u64 v;

	if (!s)
		return 0;
	v = s->value;
	s->digits = 1;
	for (int i = 0; i < 20; i++) {
		v /= 10;
		if (!v)
			break;
		s->digits = s->digits + 1;
	}
	return 0;
}

// The number read last grows to s->value. t[.., s->stop) after it ends with a
// number nobody shows, which gives up its last digits for that.
__noinline int grow_number(struct text *s)
{
	__u32 shift, tail = 0;

	if (!s)
		return 0;
	count_digits(s);
	if (s->digits <= s->old)
		return write_number(s, '0');
	shift = s->digits - s->old;
	for (int i = 1; i < 24; i++) {
		char c = s->t[AT(s->stop - i)];

		if (c < '0' || c > '9')
			break;
		tail++;
	}
	if (shift >= tail) // no room, take the largest number that fits
		return write_number(s, '0');
	for (__u32 i = 1; i < 96; i++) {
		__u32 p = s->stop - i;

		if (p < s->to + shift)
			break;
		s->t[AT(p)] = s->t[AT(p - shift)];
	}
	s->to = s->to + shift;
	return write_number(s, '0');
}

// ---- the parts of /proc/<pid>/status that show cores ----

// Character i of the shortened mask, s->digits characters long.
__noinline int trim_mask_character(struct text *s, __u32 i)
{
	char c = ' ';

	if (!s)
		return 0;
	if (i < s->digits) {
		__u32 right = s->digits - 1 - i;

		c = s->t[AT(s->mask_end - 1 - right)];
		if (c != ',') {
			__u32 k = right - right / 9;
			__u32 v = c >= 'a' ? c - 'a' + 10 : c - '0';

			v &= s->shown[(k / 16) & (MASK_WORDS - 1)] >> ((k % 16) * 4);
			v &= 15;
			c = v > 9 ? 'a' + v - 10 : '0' + v;
		}
	}
	s->t[AT(s->mask + i)] = c;
	return 0;
}

// "ffff": keep the digits up to the highest shown core, blank the rest.
__noinline int trim_mask_text(struct text *s)
{
	if (!s)
		return 0;
	s->digits = s->last / 4 + 1;
	s->digits = s->digits + (s->digits - 1) / 8; // a comma after every eight digits
	if (s->digits > s->mask_end - s->mask)
		return 0;
	for (__u32 i = 0; i < 512; i++) {
		if (s->mask + i >= s->mask_end)
			break;
		trim_mask_character(s, i);
	}
	return 0;
}

// "0-15" or "2,5-7": the shown cores are the lowest ones, so cut the list after the last.
__noinline int trim_list_text(struct text *s)
{
	__u32 cut = 0;

	if (!s)
		return 0;
	s->value = 0;
	s->from = s->list; // start of the current number
	s->kb = 0;         // the number before a '-'
	for (__u32 i = 0; i < 1024; i++) {
		__u32 p = s->list + i;
		char c = s->t[AT(p)];

		if (c >= '0' && c <= '9') {
			s->value = s->value * 10 + (c - '0');
			continue;
		}
		if (s->value > s->last) {
			cut = s->from;
			if (cut == s->list || s->t[AT(cut - 1)] == ',') {
				if (cut > s->list)
					cut--;
			} else if (s->kb == s->last) {
				cut--;
			} else {
				s->value = s->last;
				count_digits(s);
				cut += s->digits;
				s->to = cut;
				write_number(s, '0');
			}
			break;
		}
		if (p >= s->list_end)
			break;
		s->kb = s->value;
		s->value = 0;
		s->from = p + 1;
	}
	if (!cut)
		return 0;
	for (__u32 i = 0; i < 1024; i++) {
		if (cut + i >= s->list_end)
			break;
		s->t[AT(cut + i)] = ' ';
	}
	return 0;
}

#define WORD(a, b, c, d, e, f, g, h)                                           \
	((__u64)(a) | (__u64)(b) << 8 | (__u64)(c) << 16 | (__u64)(d) << 24 |  \
	 (__u64)(e) << 32 | (__u64)(f) << 40 | (__u64)(g) << 48 | (__u64)(h) << 56)

// Notes where the interesting lines are. A piece at a time, so the verifier
// checks one piece instead of the whole text.
__noinline int scan_status(struct text *s, __u32 base)
{
	if (!s)
		return 1;
	for (__u32 i = 0; i < CHUNK; i++) {
		__u32 at = AT(base + i);
		char c = s->t[at];

		if (!c)
			return 1;
		if (c != '\n')
			continue;
		if (s->mask && !s->mask_end)
			s->mask_end = at;
		if (s->list && !s->list_end)
			s->list_end = at;
		at++;
		__u64 w = *(__u64 *)&s->t[at];
		if (w == WORD('V', 'm', 'S', 'w', 'a', 'p', ':', '\t'))
			s->swap = at + 8;
		else if (w << 8 == WORD(0, 'V', 'm', 'R', 'S', 'S', ':', '\t'))
			s->rss = at + 7;
		else if (w << 8 == WORD(0, 'V', 'm', 'H', 'W', 'M', ':', '\t'))
			s->hwm = at + 7;
		else if (w == WORD('R', 's', 's', 'A', 'n', 'o', 'n', ':'))
			s->anon = at + 9;
		else if (w == WORD('C', 'p', 'u', 's', '_', 'a', 'l', 'l')) {
			if (s->t[at + 12] == ':')
				s->mask = at + 14;
			else
				s->list = at + 19;
		}
	}
	return 0;
}

// "Name:" and blanks up to column 16, then a number.
__noinline int scan_rollup(struct text *s, __u32 base)
{
	if (!s)
		return 1;
	for (__u32 i = 0; i < CHUNK; i++) {
		__u32 at = AT(base + i);
		char c = s->t[at];

		if (!c)
			return 1;
		if (c != '\n')
			continue;
		at++;
		__u64 w = *(__u64 *)&s->t[at];
		if (w == WORD('S', 'w', 'a', 'p', ':', ' ', ' ', ' '))
			s->swap = at + 16;
		else if (w == WORD('S', 'w', 'a', 'p', 'P', 's', 's', ':'))
			s->swap_pss = at + 16;
		else if (w == WORD('R', 's', 's', ':', ' ', ' ', ' ', ' '))
			s->at[0] = at + 16;
		else if (w == WORD('A', 'n', 'o', 'n', 'y', 'm', 'o', 'u'))
			s->at[1] = at + 16;
		else if (w == WORD('P', 'r', 'i', 'v', 'a', 't', 'e', '_')) {
			if (s->t[at + 8] == 'D')
				s->at[2] = at + 16;
		} else if (w == WORD('P', 's', 's', ':', ' ', ' ', ' ', ' '))
			s->at[3] = at + 16;
		else if (w == WORD('P', 's', 's', '_', 'D', 'i', 'r', 't'))
			s->at[4] = at + 16;
		else if (w == WORD('P', 's', 's', '_', 'A', 'n', 'o', 'n'))
			s->at[5] = at + 16;
	}
	return 0;
}

// The fields after the last ')', the command may contain anything.
__noinline int scan_stat(struct text *s)
{
	if (!s)
		return 0;
	for (__u32 i = 0; i < 1024; i++) {
		char c = s->t[i];

		if (!c)
			break;
		if (c == ')')
			s->spaces = 0;
		if (c != ' ')
			continue;
		__u32 k = s->spaces + 1;
		s->spaces = k;
		if (k == 22) // rss, followed by its limit
			s->rss = i + 1;
		else if (k == 24)
			s->stop = i;
		else if (k == 37)
			s->core = i + 1;
	}
	return 0;
}

// size resident shared text lib data dt
__noinline int scan_statm(struct text *s)
{
	if (!s)
		return 0;
	for (__u32 i = 0; i < 160; i++) {
		char c = s->t[i];

		if (!c)
			break;
		if (c != ' ')
			continue;
		__u32 k = s->spaces + 1;
		s->spaces = k;
		if (k == 1)
			s->rss = i + 1;
		else if (k == 6)
			s->stop = i;
	}
	return 0;
}

__noinline int edit_status(struct text *s)
{
	__u64 limit;

	if (!s)
		return 0;
	limit = s->limit / 1024;
	for (__u32 k = 0; k < TEXT / CHUNK; k++)
		if (scan_status(s, k * CHUNK))
			break;
	if (s->swap && s->rss) {
		read_number(s, s->swap);
		s->kb = s->value;
		s->value = 0;
		write_number(s, ' ');

		read_number(s, s->rss);
		s->value = s->value + s->kb;
		s->over = 0;
		if (limit && s->value > limit) {
			s->over = s->value - limit;
			s->value = limit;
		}
		__u64 rss = s->value;
		write_number(s, ' ');
		if (s->anon) {
			read_number(s, s->anon);
			__u64 v = s->value + s->kb;
			s->value = v > s->over ? v - s->over : 0;
			write_number(s, ' ');
		}
		if (s->hwm) {
			read_number(s, s->hwm);
			if (s->value < rss)
				s->value = rss;
			if (limit && s->value > limit)
				s->value = limit;
			write_number(s, ' ');
		}
	}
	if (s->mask && s->mask_end)
		trim_mask_text(s);
	if (s->list && s->list_end)
		trim_list_text(s);
	return 0;
}

__noinline int edit_rollup(struct text *s)
{
	__u64 limit, swap, swap_pss;

	if (!s)
		return 0;
	limit = s->limit / 1024;
	for (__u32 k = 0; k < TEXT / CHUNK; k++)
		if (scan_rollup(s, k * CHUNK))
			break;
	if (!s->swap)
		return 0;
	read_number(s, s->swap);
	swap = swap_pss = s->value;
	s->value = 0;
	write_number(s, ' ');
	if (s->swap_pss) {
		read_number(s, s->swap_pss);
		swap_pss = s->value;
		s->value = 0;
		write_number(s, ' ');
	}
	for (int i = 0; i < 6; i++) {
		if (!s->at[i])
			continue;
		read_number(s, s->at[i]);
		s->value = s->value + (i < 3 ? swap : swap_pss);
		if (limit && s->value > limit)
			s->value = limit;
		write_number(s, ' ');
	}
	return 0;
}

// s->kb holds the pages in swap. Both files show the resident pages as one field.
__noinline int edit_pages(struct text *s)
{
	if (!s || !s->rss || !s->stop)
		return 0;
	read_number(s, s->rss);
	s->value = s->value + s->kb;
	if (s->limit && s->value > s->limit / PAGE_SIZE)
		s->value = s->limit / PAGE_SIZE;
	return grow_number(s);
}

__noinline int edit_core(struct text *s)
{
	if (!s || !s->core)
		return 0;
	read_number(s, s->core);
	__u64 v = s->value;
	if (v < MAX_CORES && (s->shown[(v / 64) & (MASK_WORDS - 1)] >> (v % 64) & 1))
		return 0;
	s->value = s->first;
	return write_number(s, '0');
}

// (1000 + adjustment + share of all memory and swap of the machine) * 2 / 3:
// shown without the share.
__noinline int edit_score(struct text *s, __u32 score)
{
	if (!s)
		return 0;
	read_number(s, 0);
	s->value = score;
	count_digits(s);
	if (s->digits > s->to)
		return 0;
	__u32 end = s->to;
	s->to = s->digits;
	write_number(s, '0');
	for (__u32 i = 0; i < 8; i++)
		if (i >= s->digits && i < end)
			s->t[i] = ' ';
	return 0;
}

extern const void proc_single_file_operations __ksym;
extern const void proc_pid_smaps_rollup_operations __ksym;
extern const void proc_pid_status __ksym;
extern const void proc_tgid_stat __ksym;
extern const void proc_tid_stat __ksym;
extern const void proc_pid_statm __ksym;
extern const void proc_oom_score __ksym;

static __always_inline struct task_struct *task_of(struct inode *inode)
{
	struct pid *pid = BPF_CORE_READ(container_of(inode, struct proc_inode, vfs_inode), pid);
	void *link = BPF_CORE_READ(pid, tasks[0].first);

	return link ? link - bpf_core_field_offset(struct task_struct, pid_links) : NULL;
}

SEC("fexit/seq_read")
int BPF_PROG(process_files, struct file *file, char *buf, size_t size, long long *ppos, ssize_t ret)
{
	const void *ops = file->f_op, *show = NULL;
	struct seq_file *m = file->private_data;
	struct inode *inode = NULL;
	struct task_struct *task = NULL;
	struct text *s;
	struct box *b;

	if (ret <= 0)
		return 0;
	if (ops == &proc_single_file_operations) {
		inode = BPF_CORE_READ(m, private);
		show = BPF_CORE_READ(container_of(inode, struct proc_inode, vfs_inode), op.proc_show);
		if (show != &proc_pid_status && show != &proc_tgid_stat && show != &proc_tid_stat &&
		    show != &proc_pid_statm && show != &proc_oom_score)
			return 0;
	} else if (ops != &proc_pid_smaps_rollup_operations) {
		return 0;
	}
	if (!(b = box_of_caller()) || !(s = scratch(&process_text)) || !load_text(s, m, b))
		return 0;
	s->rss = s->hwm = s->anon = s->swap = s->swap_pss = 0;
	s->mask = s->mask_end = s->list = s->list_end = 0;
	s->core = s->stop = s->spaces = 0;
	s->kb = 0;
	for (int i = 0; i < 6; i++)
		s->at[i] = 0;

	if (!show) {
		edit_rollup(s);
	} else if (show == &proc_pid_status) {
		edit_status(s);
	} else {
		task = task_of(inode);
		if (show == &proc_oom_score) {
			short adj = task ? BPF_CORE_READ(task, signal, oom_score_adj) : 0;

			edit_score(s, (__u32)(1000 + adj) * 2 / 3);
		} else {
			struct mm_struct *mm = task ? BPF_CORE_READ(task, mm) : NULL;
			__s64 swapped = mm ? BPF_CORE_READ(mm, rss_stat[MM_SWAPENTS].count) : 0;

			s->kb = swapped > 0 ? swapped : 0;
			if (show == &proc_pid_statm) {
				scan_statm(s);
				edit_pages(s);
			} else {
				scan_stat(s);
				edit_core(s);
				edit_pages(s);
			}
		}
	}
	store_text(s, buf, BPF_CORE_READ(m, read_pos), ret);
	return 0;
}

// ---- /proc/uptime: the idle time of all cores divided by the uptime ----

extern const void uptime_proc_show __ksym;
extern const void proc_iter_file_ops __ksym;

// "<seconds>.<hundredths> <idle seconds of all cores>.<hundredths>": shown as if
// every shown core had always been idle.
__noinline int edit_uptime(struct text *s)
{
	if (!s)
		return 0;
	s->value = 0;
	s->from = s->stop = 0;
	for (__u32 i = 0; i < 64; i++) {
		char c = s->t[i];

		if (c == '\n' || !c) {
			s->stop = i;
			break;
		}
		if (c == ' ')
			s->from = i + 1;
		else if (!s->from && c >= '0' && c <= '9')
			s->value = s->value * 10 + (c - '0');
	}
	if (!s->from || s->stop < s->from + 4)
		return 0;
	s->value = s->value * s->cores;
	count_digits(s);
	if (s->digits < 3)
		s->digits = 3;
	s->to = s->from + s->digits + 1; // with the point
	s->over = 0;
	if (s->to > s->stop) { // no room, take the most that fits
		s->to = s->stop;
		s->over = 1;
	}
	for (__u32 i = 1; i < 32; i++) {
		__u32 p = s->to - i;

		if (p < s->from)
			break;
		if (i == 3) {
			s->t[AT(p)] = '.';
			continue;
		}
		s->t[AT(p)] = s->over ? '9' : '0' + s->value % 10;
		s->value = s->value / 10;
	}
	for (__u32 i = 0; i < 32; i++) {
		__u32 p = s->to + i;

		if (p >= s->stop)
			break;
		s->t[AT(p)] = ' ';
	}
	return 0;
}

static __always_inline bool is_uptime(struct inode *inode)
{
	const void *show = BPF_CORE_READ(container_of(inode, struct proc_inode, vfs_inode), pde, single_show);

	return show == &uptime_proc_show;
}

SEC("fexit/seq_read_iter")
int BPF_PROG(uptime, struct kiocb *iocb, struct iov_iter *iter, ssize_t ret)
{
	struct file *file = iocb->ki_filp;
	struct parts parts = {};
	struct seq_file *m;
	struct text *s;
	struct box *b;

	if (ret <= 0 || (const void *)file->f_op != &proc_iter_file_ops || !is_uptime(file->f_inode))
		return 0;
	if (!(b = box_of_caller()) || !(s = scratch(&uptime_text)))
		return 0;
	m = file->private_data;
	if (!load_text(s, m, b))
		return 0;
	edit_uptime(s);
	find_parts(&parts, iter, ret);
	__u64 end = BPF_CORE_READ(m, read_pos);
	for (int i = 0; i < PARTS && i < parts.count; i++) {
		store_text(s, parts.base[i], end, parts.length[i]);
		end -= parts.length[i];
	}
	return 0;
}

// sendfile, splice and the like move the text without passing the reader's
// memory. Programs that use them (BusyBox cat) fall back to read on EINVAL.
SEC("fmod_ret/security_file_permission")
int BPF_PROG(plain_reads_only, struct file *file, int mask, int ret)
{
	struct pt_regs *regs;
	bool compat;

	if (ret || (const void *)file->f_op != &proc_iter_file_ops || !is_uptime(file->f_inode))
		return ret;
	if (!box_of_caller())
		return 0;
	__u64 nr = syscall_of_caller(&regs, &compat);
	if (compat ? nr == 3 || nr == 180 : nr == 0 || nr == 17) // read, pread64
		return 0;
	if (nr == (compat ? 145 : 19) && BPF_CORE_READ(regs, dx) <= PARTS) // readv, used by musl
		return 0;
	return -EINVAL;
}

// ---- files that cannot be read at all, one per process or network namespace ----

extern const void proc_pid_smaps_operations __ksym;
extern const void proc_pid_numa_maps_operations __ksym;
extern const void proc_pagemap_operations __ksym;
extern const void proc_pid_sched_operations __ksym __weak; // names the time slice
extern const void kernfs_file_fops __ksym;

#define PROC_MAGIC 0x9fa0

SEC("fmod_ret/security_file_open")
int BPF_PROG(refuse_open, struct file *file, int ret)
{
	const void *ops = file->f_op;
	char name[16] = {};

	if (ret)
		return ret;
	if (ops == &proc_pid_smaps_operations || ops == &proc_pid_numa_maps_operations ||
	    ops == &proc_pagemap_operations ||
	    (&proc_pid_sched_operations && ops == &proc_pid_sched_operations))
		return box_of_caller() ? -EACCES : 0;
	if (ops == &kernfs_file_fops) {
		// rps_cpus, xps_cpus, xps_rxqs; local_cpus, local_cpulist of a PCI
		// device; cpu_list of a disk queue: they name the machine's cores
		bpf_probe_read_kernel_str(name, sizeof(name), BPF_CORE_READ(file, f_path.dentry, d_name.name));
		__u32 four = *(__u32 *)name;
		if (four != 0x5f737072 /* rps_ */ && four != 0x5f737078 /* xps_ */ &&
		    *(__u64 *)name != WORD('l', 'o', 'c', 'a', 'l', '_', 'c', 'p') &&
		    *(__u64 *)name != WORD('c', 'p', 'u', '_', 'l', 'i', 's', 't'))
			return 0;
		return box_of_caller() ? -EACCES : 0;
	}
	struct inode *inode = file->f_inode;
	if (inode->i_sb->s_magic != PROC_MAGIC)
		return 0;
	struct proc_dir_entry *pde = BPF_CORE_READ(container_of(inode, struct proc_inode, vfs_inode), pde);
	if (!pde)
		return 0;
	// /proc/net/softnet_stat and /proc/net/stat/*: one line per core
	bpf_probe_read_kernel_str(name, sizeof(name), BPF_CORE_READ(pde, name));
	if (*(__u64 *)name != WORD('s', 'o', 'f', 't', 'n', 'e', 't', '_')) {
		__builtin_memset(name, 0, sizeof(name));
		bpf_probe_read_kernel_str(name, sizeof(name), BPF_CORE_READ(pde, parent, name));
		if (*(__u64 *)name != WORD('s', 't', 'a', 't', 0, 0, 0, 0))
			return 0;
	}
	return box_of_caller() ? -EACCES : 0;
}

// ---- network devices: a queue per core ----

#define RTM_NEWLINK 16
#define RTM_DELLINK 17
#define IFLA_NUM_TX_QUEUES 31
#define IFLA_NUM_RX_QUEUES 32
#define NETLINK_ROUTE 0
#define NETLINK_GENERIC 16

struct link_walk {
	struct parts parts;
	__u32 length, at, end, cores;
};

// The four bytes at `off`; NULL when they are not in one piece, which ends the walk.
static __always_inline char *word_at(struct link_walk *w, __u32 off)
{
	for (int i = 0; i < PARTS && i < w->parts.count; i++) {
		__u32 start = w->parts.start[i];

		if (off < start)
			continue;
		return off - start + 4 > w->parts.length[i] ? NULL : w->parts.base[i] + (off - start);
	}
	return NULL;
}

// One message header or one attribute.
static long walk_link(__u32 i, struct link_walk *w)
{
	if (w->at >= w->end) {
		__u32 off = (w->end + 3) & ~3U, length = 0;
		__u16 type = 0;

		if (off + sizeof(struct nlmsghdr) > w->length ||
		    bpf_probe_read_user(&length, sizeof(length), word_at(w, off)) ||
		    bpf_probe_read_user(&type, sizeof(type), word_at(w, off + 4)))
			return 1;
		if (length < sizeof(struct nlmsghdr) || length > w->length - off)
			return 1;
		w->end = off + length;
		w->at = type == RTM_NEWLINK || type == RTM_DELLINK ? off + 32 : w->end;
		return 0;
	}
	struct nlattr a;
	if (w->at + sizeof(a) > w->length || bpf_probe_read_user(&a, sizeof(a), word_at(w, w->at)) ||
	    a.nla_len < sizeof(a))
		return 1;
	if ((a.nla_type == IFLA_NUM_TX_QUEUES || a.nla_type == IFLA_NUM_RX_QUEUES) && a.nla_len == 8)
		bpf_probe_write_user(word_at(w, w->at + 4), &w->cores, sizeof(w->cores));
	w->at += (a.nla_len + 3) & ~3U;
	return 0;
}

SEC("fexit/netlink_recvmsg")
int BPF_PROG(link_queues, struct socket *sock, struct msghdr *msg, size_t len, int flags, int ret)
{
	struct link_walk w = {};
	struct box *b;

	if (ret < 32 || sock->sk->sk_protocol != NETLINK_ROUTE || !(b = box_of_caller()))
		return 0;
	// With MSG_TRUNC `ret` is more than what was copied.
	w.length = min((__u64)ret, len);
	find_parts(&w.parts, &msg->msg_iter, w.length);
	w.cores = b->cores;
	bpf_loop(16384, walk_link, &w, 0);
	return 0;
}

// "ethtool -l" and the number of receive rings, through the old interface.
#define SIOCETHTOOL 0x8946
#define ETHTOOL_GRXRINGS 0x2d
#define ETHTOOL_GCHANNELS 0x3c

static __always_inline int refuse_ethtool(unsigned int cmd, unsigned long arg, bool compat)
{
	void *data = NULL;
	__u32 sub = 0;

	if (cmd != SIOCETHTOOL)
		return 0;
	if (bpf_probe_read_user(&data, compat ? 4 : 8, (void *)arg + 16) ||
	    bpf_probe_read_user(&sub, sizeof(sub), data))
		return 0;
	if (sub != ETHTOOL_GCHANNELS && sub != ETHTOOL_GRXRINGS)
		return 0;
	return box_of_caller() ? -EOPNOTSUPP : 0;
}

SEC("fmod_ret/security_file_ioctl")
int BPF_PROG(ethtool64, struct file *file, unsigned int cmd, unsigned long arg, int ret)
{
	return ret ? ret : refuse_ethtool(cmd, arg, false);
}

SEC("fmod_ret/security_file_ioctl_compat")
int BPF_PROG(ethtool32, struct file *file, unsigned int cmd, unsigned long arg, int ret)
{
	return ret ? ret : refuse_ethtool(cmd, arg, true);
}

// ... and through the new one.
#define ETHTOOL_MSG_CHANNELS_GET 17

extern const void ethtool_genl_family __ksym;

SEC("fmod_ret/security_netlink_send")
int BPF_PROG(ethtool_netlink, struct sock *sk, struct sk_buff *skb, int ret)
{
	struct {
		struct nlmsghdr h;
		__u8 cmd;
	} q = {};
	int id = 0;

	if (ret || sk->sk_protocol != NETLINK_GENERIC)
		return ret;
	bpf_core_read(&id, sizeof(id), &((struct genl_family *)&ethtool_genl_family)->id);
	if (bpf_probe_read_kernel(&q, sizeof(q.h) + 1, skb->data) || q.h.nlmsg_type != id ||
	    q.cmd != ETHTOOL_MSG_CHANNELS_GET)
		return 0;
	return box_of_caller() ? -EOPNOTSUPP : 0;
}
