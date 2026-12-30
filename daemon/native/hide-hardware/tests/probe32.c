// SPDX-License-Identifier: GPL-2.0-only
//
// What a 32-bit program sees, without needing a 32-bit C library:
// "total free swap unit cores-mask" of sysinfo and sched_getaffinity, then what a
// request for four bytes of the mask returned, wrote, and left behind them.
typedef unsigned int u32;
typedef unsigned long long u64;

static int call(int nr, u32 a, u32 b, u32 c)
{
	int ret;

	__asm__ volatile("int $0x80" : "=a"(ret) : "a"(nr), "b"(a), "c"(b), "d"(c) : "memory");
	return ret;
}

static char line[128];
static int at;

static void put(u32 v, char end)
{
	char digits[10];
	int n = 0;

	do
		digits[n++] = '0' + v % 10;
	while (v /= 10);
	while (n)
		line[at++] = digits[--n];
	line[at++] = end;
}

__attribute__((noreturn, force_align_arg_pointer)) void _start(void)
{
	u32 si[16] = { 0 }, mask[32] = { 0 }, small[2] = { 0, 12345 };

	call(116, (u32)si, 0, 0);
	call(242, 0, sizeof(mask), (u32)mask);
	put(si[4], ' ');
	put(si[5], ' ');
	put(si[8], ' ');
	put(si[13], ' ');
	put(mask[0], ' ');
	put(call(242, 0, 4, (u32)small), ' ');
	put(small[0], ' ');
	put(small[1], '\n');
	call(4, 1, (u32)line, at);
	call(1, 0, 0, 0);
	for (;;)
		;
}
