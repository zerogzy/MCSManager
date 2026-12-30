// SPDX-License-Identifier: GPL-2.0-only
//
// Attaching a program does not prove that it works: another kernel may serve a
// file through another function. So a child process looks at itself from inside
// a registered cgroup and compares what it is told.
#define _GNU_SOURCE
#include "selftest.h"

#include <arpa/inet.h>
#include <bpf/bpf.h>
#include <errno.h>
#include <fcntl.h>
#include <linux/ethtool.h>
#include <linux/genetlink.h>
#include <linux/if_link.h>
#include <linux/rtnetlink.h>
#include <linux/sockios.h>
#include <linux/veth.h>
#include <net/if.h>
#include <poll.h>
#include <sched.h>
#include <setjmp.h>
#include <signal.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <sys/mount.h>
#include <sys/random.h>
#include <sys/sendfile.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/statfs.h>
#include <sys/syscall.h>
#include <sys/sysinfo.h>
#include <sys/uio.h>
#include <sys/wait.h>
#include <unistd.h>

#include "shared.h"

#define CGROUPS "/sys/fs/cgroup"
#define TIMEOUT_MS 10000

#define MB (1024ULL * 1024)
#define LIMIT (16 * MB)
#define USED (5 * MB)
#define TOUCHED (24 * MB) /* more than the limit: the process has to be capped */
#define PROCESSES 7
#define LOAD 81920 /* 1.25 */
#define QUEUES 7

static int out;

__attribute__((noreturn, format(printf, 1, 2))) static void fail(const char *format, ...)
{
	char text[256];
	va_list args;
	int n;

	va_start(args, format);
	n = vsnprintf(text, sizeof(text), format, args);
	va_end(args);
	if (n > (int)sizeof(text) - 1)
		n = sizeof(text) - 1;
	if (write(out, text, n) < 0)
		_exit(2);
	_exit(1);
}

#define expect(ok, ...)                                                        \
	do {                                                                   \
		if (!(ok))                                                     \
			fail(__VA_ARGS__);                                     \
	} while (0)

unsigned long long default_tmpfs_pages(void)
{
	struct sysinfo si;

	if (sysinfo(&si))
		return 0;
	return (unsigned long long)si.totalram * si.mem_unit / 4096 / 2;
}

/* The whole file, read in pieces of `step` bytes. */
static ssize_t slurp(const char *path, char *buf, size_t size, size_t step)
{
	int fd = open(path, O_RDONLY | O_CLOEXEC);
	size_t have = 0;

	if (fd < 0)
		return -1;
	while (have + 1 < size) {
		size_t want = size - 1 - have;
		ssize_t n = read(fd, buf + have, want < step ? want : step);

		if (n <= 0)
			break;
		have += n;
	}
	close(fd);
	buf[have] = 0;
	return have;
}

static unsigned long long field(const char *text, const char *name)
{
	const char *p = strstr(text, name);

	return p ? strtoull(p + strlen(name), NULL, 10) : ~0ULL;
}

/* ---- calls of 32-bit programs, made from this 64-bit one ---- */

static sigjmp_buf no_ia32;

static void on_fault(int sig)
{
	(void)sig;
	siglongjmp(no_ia32, 1);
}

static long call32(long nr, unsigned long a, unsigned long b, unsigned long c)
{
	long ret;

	__asm__ volatile("int $0x80"
			 : "=a"(ret)
			 : "a"(nr), "b"(a), "c"(b), "d"(c)
			 : "r8", "r9", "r10", "r11", "memory", "cc");
	return (int)ret;
}

struct sysinfo_ia32 {
	int uptime;
	unsigned loads[3];
	unsigned totalram, freeram, sharedram, bufferram, totalswap, freeswap;
	unsigned short procs, pad;
	unsigned totalhigh, freehigh, mem_unit;
	char _f[8];
};

static bool has_ia32(void)
{
	struct sigaction act = { .sa_handler = on_fault }, old_segv, old_ill;
	bool ok = false;

	sigaction(SIGSEGV, &act, &old_segv);
	sigaction(SIGILL, &act, &old_ill);
	if (!sigsetjmp(no_ia32, 1))
		ok = call32(20, 0, 0, 0) > 0; /* getpid */
	sigaction(SIGSEGV, &old_segv, NULL);
	sigaction(SIGILL, &old_ill, NULL);
	return ok;
}

/* f_blocks and f_files of a tmpfs, in both layouts */
static bool shows_size(const unsigned *fs, bool wide, unsigned long long size)
{
	const unsigned long long *big = (const void *)(fs + 2);

	return wide ? big[0] == size || big[3] == size : fs[2] == size || fs[5] == size;
}

/* The largest one that is hidden, where the kernel lets a process choose it (Linux 6.12). */
#define SLICE 4000000

struct slice {
	unsigned size, policy;
	unsigned long long flags;
	int nice;
	unsigned priority;
	unsigned long long runtime, deadline, period;
};

static void check_slice(void)
{
	struct slice s = { .size = sizeof(s), .runtime = SLICE };
	struct timespec t;

	(void)syscall(SYS_sched_setattr, 0, &s, 0);
	s.runtime = SLICE;
	expect(!syscall(SYS_sched_getattr, 0, &s, sizeof(s), 0) && !s.runtime, "sched_getattr");
	expect(!sched_rr_get_interval(0, &t) && !t.tv_nsec, "sched_rr_get_interval");
}

static void check_ia32(int cores, unsigned long long tmpfs, bool device)
{
	char *low = mmap(NULL, 8192, PROT_READ | PROT_WRITE,
			 MAP_PRIVATE | MAP_ANONYMOUS | MAP_32BIT, -1, 0);
	unsigned long at = (unsigned long)low;
	struct sysinfo_ia32 *si = (void *)low;
	unsigned *fs = (void *)(low + 512);
	long n;
	int fd;

	if (low == MAP_FAILED)
		fail("no memory for the 32-bit calls");
	expect(!call32(116, at, 0, 0), "sysinfo32 failed");
	expect((unsigned long long)si->totalram * si->mem_unit == LIMIT + 4096, "sysinfo32 total");
	expect((unsigned long long)si->freeram * si->mem_unit == LIMIT + 4096 - USED, "sysinfo32 free");
	expect(!si->totalswap && !si->freeswap && si->procs == PROCESSES, "sysinfo32 swap or processes");

	memset(low, 0, 8192);
	n = call32(242, 0, 128, at);
	expect(n > 0, "sched_getaffinity32 failed");
	for (int i = 0; i < n; i++)
		expect(low[i] == (i ? 0 : 1), "sched_getaffinity32");
	if (cores > 1) {
		low[0] = 2;
		expect(call32(241, 0, 4, at) == -EINVAL, "sched_setaffinity32");
	}
	memset(low, 0xff, 16);
	if (call32(242, 0, 4, at) == 4) /* only on machines with at most 32 cores */
		expect(low[0] == 1 && low[4] == (char)0xff, "sched_getaffinity32 with a short mask");
	memset(low, 0, 16);

	struct slice *s = (void *)low;
	s->runtime = SLICE;
	expect(!call32(352, 0, at, sizeof(*s)) && !s->runtime, "sched_getattr32");
	unsigned *interval = (void *)low;
	interval[1] = interval[2] = SLICE;
	expect(!call32(161, 0, at, 0) && !interval[1], "sched_rr_get_interval32");
	expect(!call32(423, 0, at, 0) && !interval[2], "sched_rr_get_interval32_64");
	memset(low, 0, 64);

	strcpy(low, "/tmp");
	expect(!call32(99, at, at + 512, 0) && !shows_size(fs, false, tmpfs), "statfs32");
	expect(!call32(268, at, 84, at + 512) && !shows_size(fs, true, tmpfs), "statfs32_64");
	fd = open("/tmp", O_RDONLY | O_DIRECTORY | O_CLOEXEC);
	expect(!call32(100, fd, at + 512, 0) && !shows_size(fs, false, tmpfs), "fstatfs32");
	expect(!call32(269, fd, 84, at + 512) && !shows_size(fs, true, tmpfs), "fstatfs32_64");
	close(fd);

	memset(low, 0, 8192);
	strcpy(low, "probe0"); /* struct ifreq with a 32-bit pointer */
	*(unsigned *)(low + 16) = at + 512;
	*(unsigned *)(low + 512) = ETHTOOL_GCHANNELS;
	fd = socket(AF_INET, SOCK_DGRAM | SOCK_CLOEXEC, 0);
	if (device)
		expect(call32(54, fd, SIOCETHTOOL, at) == -EOPNOTSUPP, "ethtool -l of 32-bit programs");
	close(fd);
	munmap(low, 8192);
}

/* ---- network devices ---- */

struct request {
	struct nlmsghdr h;
	char body[512];
};

static struct nlattr *add(struct request *r, int type, const void *data, int size)
{
	struct nlattr *a = (void *)((char *)r + NLMSG_ALIGN(r->h.nlmsg_len));

	a->nla_type = type;
	a->nla_len = NLA_HDRLEN + size;
	if (size)
		memcpy((char *)a + NLA_HDRLEN, data, size);
	r->h.nlmsg_len = NLMSG_ALIGN(r->h.nlmsg_len) + NLA_ALIGN(a->nla_len);
	return a;
}

static void end(struct request *r, struct nlattr *nest)
{
	nest->nla_len = (char *)r + r->h.nlmsg_len - (char *)nest;
}

static int netlink(int protocol)
{
	struct sockaddr_nl addr = { .nl_family = AF_NETLINK };
	struct timeval wait = { .tv_sec = 2 };
	int fd = socket(AF_NETLINK, SOCK_RAW | SOCK_CLOEXEC, protocol);

	if (fd < 0 || bind(fd, (void *)&addr, sizeof(addr)))
		return -1;
	setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &wait, sizeof(wait));
	return fd;
}

/* A device with a known number of queues, in a network namespace of its own. */
static bool create_device(void)
{
	struct request r = {
		.h = { .nlmsg_len = NLMSG_LENGTH(sizeof(struct ifinfomsg)),
		       .nlmsg_type = RTM_NEWLINK,
		       .nlmsg_flags = NLM_F_REQUEST | NLM_F_CREATE | NLM_F_EXCL | NLM_F_ACK }
	};
	unsigned queues = QUEUES;
	char answer[1024];
	int fd = netlink(NETLINK_ROUTE);
	struct nlmsghdr *h = (void *)answer;
	struct nlattr *info;

	add(&r, IFLA_IFNAME, "probe0", 7);
	add(&r, IFLA_NUM_TX_QUEUES, &queues, 4);
	add(&r, IFLA_NUM_RX_QUEUES, &queues, 4);
	info = add(&r, IFLA_LINKINFO, NULL, 0);
	add(&r, IFLA_INFO_KIND, "veth", 5);
	end(&r, info);
	bool ok = fd >= 0 && send(fd, &r, r.h.nlmsg_len, 0) > 0 &&
		  recv(fd, answer, sizeof(answer), 0) >= (ssize_t)NLMSG_LENGTH(sizeof(struct nlmsgerr)) &&
		  h->nlmsg_type == NLMSG_ERROR && !((struct nlmsgerr *)NLMSG_DATA(h))->error;
	close(fd);
	return ok;
}

static void check_links(void)
{
	struct request r = {
		.h = { .nlmsg_len = NLMSG_LENGTH(sizeof(struct ifinfomsg)),
		       .nlmsg_type = RTM_GETLINK,
		       .nlmsg_flags = NLM_F_REQUEST | NLM_F_DUMP }
	};
	static char answer[65536];
	int fd = netlink(NETLINK_ROUTE), seen = 0;

	expect(fd >= 0 && send(fd, &r, r.h.nlmsg_len, 0) > 0, "cannot ask for the network devices");
	for (bool more = true; more;) {
		/* like iproute2: ask for the size first */
		ssize_t n = recv(fd, NULL, 0, MSG_PEEK | MSG_TRUNC);

		expect(n > 0, "no answer about the network devices");
		n = recv(fd, answer, sizeof(answer), 0);
		expect(n > 0, "no answer about the network devices");
		for (struct nlmsghdr *h = (void *)answer; NLMSG_OK(h, n); h = NLMSG_NEXT(h, n)) {
			if (h->nlmsg_type != RTM_NEWLINK) {
				more = false;
				break;
			}
			struct rtattr *a = IFLA_RTA(NLMSG_DATA(h));
			int left = IFLA_PAYLOAD(h);

			for (; RTA_OK(a, left); a = RTA_NEXT(a, left)) {
				if (a->rta_type != IFLA_NUM_TX_QUEUES && a->rta_type != IFLA_NUM_RX_QUEUES)
					continue;
				expect(*(unsigned *)RTA_DATA(a) == 1, "queues of a network device");
				seen++;
			}
		}
	}
	expect(seen >= 2, "no network device was listed");
	close(fd);
}

static void check_ethtool(bool device)
{
	struct ethtool_channels channels = { .cmd = ETHTOOL_GCHANNELS };
	struct ifreq ifr = { .ifr_name = "probe0", .ifr_data = (void *)&channels };
	struct request r = {
		.h = { .nlmsg_len = NLMSG_LENGTH(GENL_HDRLEN),
		       .nlmsg_type = GENL_ID_CTRL,
		       .nlmsg_flags = NLM_F_REQUEST }
	};
	struct genlmsghdr *g = NLMSG_DATA(&r.h);
	static char answer[16384];
	int fd = socket(AF_INET, SOCK_DGRAM | SOCK_CLOEXEC, 0), id = 0;
	ssize_t n;

	if (device)
		expect(ioctl(fd, SIOCETHTOOL, &ifr) && errno == EOPNOTSUPP, "ethtool -l");
	close(fd);

	fd = netlink(NETLINK_GENERIC);
	g->cmd = CTRL_CMD_GETFAMILY;
	add(&r, CTRL_ATTR_FAMILY_NAME, "ethtool", 8);
	expect(fd >= 0 && send(fd, &r, r.h.nlmsg_len, 0) > 0 && (n = recv(fd, answer, sizeof(answer), 0)) > 0,
	       "cannot ask for the ethtool family");
	struct nlmsghdr *h = (void *)answer;
	if (h->nlmsg_type == GENL_ID_CTRL) {
		char *p = (char *)NLMSG_DATA(h) + GENL_HDRLEN, *stop = answer + h->nlmsg_len;

		while (p + NLA_HDRLEN <= stop) {
			struct nlattr *a = (void *)p;

			if (a->nla_type == CTRL_ATTR_FAMILY_ID)
				id = *(unsigned short *)(p + NLA_HDRLEN);
			if (a->nla_len < NLA_HDRLEN)
				break;
			p += NLA_ALIGN(a->nla_len);
		}
	}
	if (id) {
		r.h.nlmsg_len = NLMSG_LENGTH(GENL_HDRLEN);
		r.h.nlmsg_type = id;
		g->cmd = 17; /* ETHTOOL_MSG_CHANNELS_GET */
		expect(send(fd, &r, r.h.nlmsg_len, 0) < 0 && errno == EOPNOTSUPP, "ethtool -l over netlink");
	}
	close(fd);
}

/* ---- files ---- */

/* One shown core that was always idle; nines when the real number had less digits. */
static void check_uptime(const char *text)
{
	const char *second = strchr(text, ' ');
	double up, idle;

	expect(second && sscanf(text, "%lf %lf", &up, &idle) == 2, "uptime format");
	expect(idle <= up + 1 && (idle >= up - 1 || strspn(second, " 9.\n") == strlen(second)), "uptime");
}

static void check_files(int score)
{
	static const char *const refused[] = { "/proc/self/smaps", "/proc/self/numa_maps",
					       "/proc/self/pagemap", "/proc/net/softnet_stat",
					       "/proc/self/sched",
					       "/sys/class/net/lo/queues/rx-0/rps_cpus" };
	static const size_t steps[] = { 65536, 1024, 100, 10, 1 };
	static char text[65536];
	unsigned long long limit_kb = LIMIT / 1024, pages = LIMIT / 4096;

	for (size_t i = 0; i < sizeof(steps) / sizeof(*steps); i++) {
		const char *p;

		expect(slurp("/proc/self/status", text, sizeof(text), steps[i]) > 0, "no status");
		expect(field(text, "\nVmSwap:") == 0, "status VmSwap");
		expect(field(text, "\nVmRSS:") == limit_kb, "status VmRSS");
		expect(field(text, "\nVmHWM:") == limit_kb, "status VmHWM");
		p = strstr(text, "\nCpus_allowed:\t");
		expect(p && strtoull(p + 15, NULL, 16) == 1 && strchr(" \n", p[16]), "status Cpus_allowed");
		p = strstr(text, "\nCpus_allowed_list:\t0");
		expect(p && strchr(" \n", p[21]), "status Cpus_allowed_list");

		expect(slurp("/proc/self/stat", text, sizeof(text), steps[i]) > 0, "no stat");
		p = strrchr(text, ')');
		for (int k = 0; p && k < 22; k++)
			p = strchr(p + 1, ' ');
		expect(p && strtoull(p, NULL, 10) == pages, "stat rss");

		expect(slurp("/proc/self/statm", text, sizeof(text), steps[i]) > 0, "no statm");
		p = strchr(text, ' ');
		expect(p && strtoull(p, NULL, 10) == pages, "statm resident");

		expect(slurp("/proc/self/smaps_rollup", text, sizeof(text), steps[i]) > 0, "no smaps_rollup");
		expect(field(text, "\nSwap:") == 0 && field(text, "\nRss:") == limit_kb, "smaps_rollup");

		expect(slurp("/proc/self/oom_score", text, sizeof(text), steps[i]) > 0, "no oom_score");
		expect(atoi(text) == score, "oom_score");

		expect(slurp("/proc/uptime", text, sizeof(text), steps[i]) > 0, "no uptime");
		check_uptime(text);
	}
	int fd = open("/proc/uptime", O_RDONLY | O_CLOEXEC), pipes[2];
	expect(fd >= 0 && !pipe2(pipes, O_CLOEXEC), "no uptime");
	memset(text, 0, 128);
	expect(readv(fd, (struct iovec[]){ { text, 9 }, { text + 9, 100 } }, 2) > 0, "uptime through readv");
	check_uptime(text);
	lseek(fd, 0, SEEK_SET);
	expect(sendfile(pipes[1], fd, NULL, 64) < 0 && errno == EINVAL, "uptime through sendfile");
	close(fd);
	for (size_t i = 0; i < sizeof(refused) / sizeof(*refused); i++) {
		if (access(refused[i], F_OK))
			continue;
		expect(open(refused[i], O_RDONLY | O_CLOEXEC) < 0 && errno == EACCES, "%s", refused[i]);
	}
}

/* Before the process may run on the shown core again, see child(). */
static void check_core(void)
{
	static char text[4096];
	const char *p;

	expect(slurp("/proc/self/stat", text, sizeof(text), sizeof(text)) > 0, "no stat");
	p = strrchr(text, ')');
	for (int k = 0; p && k < 37; k++)
		p = strchr(p + 1, ' ');
	expect(p && strtoull(p, NULL, 10) == 0, "stat processor");
}

static void check_all(int cores, unsigned long long tmpfs, bool device, int score)
{
	cpu_set_t set;
	struct sysinfo si;
	struct statfs fs;
	void *p;
	int fd;

	expect(!sysinfo(&si), "sysinfo failed");
	expect(si.totalram * si.mem_unit == LIMIT + 4096, "sysinfo total");
	expect(si.freeram * si.mem_unit == LIMIT + 4096 - USED, "sysinfo free");
	expect(!si.totalswap && !si.freeswap, "sysinfo swap");
	expect(si.loads[0] == LOAD && si.procs == PROCESSES, "sysinfo load or processes");

	expect(!sched_getaffinity(0, sizeof(set), &set), "sched_getaffinity failed");
	expect(CPU_COUNT(&set) == 1 && CPU_ISSET(0, &set), "sched_getaffinity");
	CPU_ZERO(&set);
	CPU_SET(1, &set);
	expect(sched_setaffinity(0, sizeof(set), &set) && errno == EINVAL, "sched_setaffinity");

	check_slice();

	expect(!statfs("/tmp", &fs) && fs.f_blocks != tmpfs && fs.f_files != tmpfs, "statfs");
	fd = open("/tmp", O_RDONLY | O_DIRECTORY | O_CLOEXEC);
	expect(!fstatfs(fd, &fs) && fs.f_blocks != tmpfs && fs.f_files != tmpfs, "fstatfs");
	close(fd);
	expect(!statfs("/proc", &fs), "statfs of /proc failed");

	p = mmap(NULL, 128 * MB, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
	expect(p == MAP_FAILED && errno == ENOMEM, "size of one memory request");
	p = mmap(NULL, 128 * MB, PROT_NONE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_NORESERVE, -1, 0);
	expect(p != MAP_FAILED, "address space cannot be reserved");
	munmap(p, 128 * MB);

	check_files(score);
	if (device)
		check_links();
	check_ethtool(device);
	if (has_ia32())
		check_ia32(cores, tmpfs, device);
}

__attribute__((noreturn)) static void child(const char *cgroup, unsigned long long tmpfs)
{
	int cores = sysconf(_SC_NPROCESSORS_ONLN), adjustment;
	char path[128], text[32], *memory;
	cpu_set_t set;
	bool device;
	int fd;

	if (unshare(CLONE_NEWNS | CLONE_NEWNET) || mount(NULL, "/", NULL, MS_REC | MS_PRIVATE, NULL) ||
	    mount("tmpfs", "/tmp", "tmpfs", 0, NULL))
		fail("cannot prepare the self-test: %s", strerror(errno));
	device = create_device();
	if (!device)
		fprintf(stderr, "self-test: no network device could be created, queues are not checked\n");
	memory = mmap(NULL, TOUCHED, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
	if (memory == MAP_FAILED)
		fail("no memory for the self-test");
	memset(memory, 1, TOUCHED);

	/* The settings of the service that runs the daemon are inherited. */
	if (slurp("/proc/self/oom_score_adj", text, sizeof(text), sizeof(text)) <= 0)
		fail("no oom_score_adj");
	adjustment = atoi(text);
	/* On another core than the one that will be shown, where there is one. */
	memset(&set, 0xff, sizeof(set));
	CPU_CLR(0, &set);
	sched_setaffinity(0, sizeof(set), &set);

	snprintf(path, sizeof(path), "%s/cgroup.procs", cgroup);
	fd = open(path, O_WRONLY | O_CLOEXEC);
	if (fd < 0 || write(fd, "0", 1) != 1)
		fail("cannot enter the cgroup of the self-test: %s", strerror(errno));
	close(fd);
	check_core();
	memset(&set, 0xff, sizeof(set));
	expect(!sched_setaffinity(0, sizeof(set), &set), "sched_setaffinity to all cores");
	check_all(cores, tmpfs, device, (1000 + adjustment) * 2 / 3);
	_exit(0);
}

int run_selftest(int boxes, char *why, size_t size)
{
	unsigned long long tmpfs = default_tmpfs_pages();
	struct box box = {
		.cores = 1, .mask = { 1 }, .limit = LIMIT, .tmpfs = tmpfs, .used = USED,
		.load = { LOAD, LOAD, LOAD }, .processes = PROCESSES
	};
	unsigned char random[ID_LENGTH / 2];
	char cgroup[128];
	struct box_key key;
	int pipes[2], status = 0, result = -1;
	pid_t pid;

	*why = 0;
	if (getrandom(random, sizeof(random), 0) != sizeof(random))
		return -1;
	for (int i = 0; i < ID_LENGTH; i++)
		key.id[i] = "0123456789abcdef"[(random[i / 2] >> (i % 2 * 4)) & 15];
	snprintf(cgroup, sizeof(cgroup), CGROUPS "/%.*s", ID_LENGTH, key.id);
	if (pipe2(pipes, O_CLOEXEC))
		return -1;
	if (mkdir(cgroup, 0755)) {
		snprintf(why, size, "cannot create a cgroup: %s", strerror(errno));
	} else if (bpf_map_update_elem(boxes, &key, &box, BPF_ANY)) {
		snprintf(why, size, "cannot register the self-test: %s", strerror(errno));
	} else if ((pid = fork()) < 0) {
		snprintf(why, size, "cannot start the self-test: %s", strerror(errno));
	} else if (!pid) {
		close(pipes[0]);
		out = pipes[1];
		child(cgroup, tmpfs);
	} else {
		struct pollfd wait = { .fd = pipes[0], .events = POLLIN };

		close(pipes[1]);
		pipes[1] = -1;
		if (poll(&wait, 1, TIMEOUT_MS) == 1) {
			ssize_t n = read(pipes[0], why, size - 1);

			why[n > 0 ? n : 0] = 0;
		} else {
			kill(pid, SIGKILL);
			snprintf(why, size, "the self-test took too long");
		}
		waitpid(pid, &status, 0);
		if (status && !*why)
			snprintf(why, size, "the self-test ended with status %d", status);
		result = status || *why ? -1 : 0;
	}
	close(pipes[0]);
	if (pipes[1] >= 0)
		close(pipes[1]);
	bpf_map_delete_elem(boxes, &key);
	for (int i = 0; rmdir(cgroup) && errno == EBUSY && i < 100; i++)
		usleep(10000);
	return result;
}
