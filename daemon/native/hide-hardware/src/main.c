// SPDX-License-Identifier: GPL-2.0-only
//
// Loads the programs, keeps them in the kernel, and writes what the daemon says
// about its containers. One JSON object per line on stdin, one answer per line
// on stdout, in the same order. Everything stays in force when this process
// ends: links and maps are pinned below the directory given with --pins.
#define _GNU_SOURCE
#include <bpf/bpf.h>
#include <bpf/libbpf.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mount.h>
#include <sys/stat.h>
#include <sys/statfs.h>
#include <unistd.h>

#include "shared.h"
#include "json.h"
#include "programs.skel.h"
#include "selftest.h"

#define MAX_LINE (8 * 1024 * 1024)
#define MAX_COPIES 4
#define MAX_VERSIONS 32
#define BPF_FS "/sys/fs/bpf"
#define BPF_FS_MAGIC 0xcafe4a11
#define LARGEST_LIMIT (1ULL << 50)

static const char *pins;
static const char *preempt_file = "/sys/kernel/debug/sched/preempt";
static const char *lockdown_file = "/sys/kernel/security/lockdown";

/* The map of every version that is still pinned, this one's included. */
static struct pinned {
	char version[32];
	int boxes;
	__u32 value_size;
} versions[MAX_VERSIONS];
static int version_count;

static char last_message[512];

static int on_message(enum libbpf_print_level level, const char *format, va_list args)
{
	char text[512];

	if (level == LIBBPF_DEBUG || level == LIBBPF_INFO)
		return 0;
	va_list again;
	va_copy(again, args);
	int n = vsnprintf(text, sizeof(text), format, args);
	vfprintf(stderr, format, again);
	va_end(again);
	/* The first line says what is wrong, the ones after it only what followed. */
	if (n > 0 && !*last_message)
		snprintf(last_message, sizeof(last_message), "%s", text);
	return n;
}

/* ---- answers ---- */

static void put_text(const char *text)
{
	putchar('"');
	for (; *text; text++) {
		unsigned char c = *text;

		if (c == '"' || c == '\\')
			putchar('\\');
		putchar(c < 32 || c > 126 ? ' ' : c);
	}
	putchar('"');
}

__attribute__((format(printf, 2, 3))) static void refuse(const char *reason, const char *format, ...)
{
	char text[768];
	va_list args;

	va_start(args, format);
	vsnprintf(text, sizeof(text), format, args);
	va_end(args);
	fputs("{\"ok\":false", stdout);
	if (reason) {
		fputs(",\"reason\":", stdout);
		put_text(reason);
	}
	fputs(",\"error\":", stdout);
	put_text(text);
	puts("}");
}

static void accept_request(void)
{
	puts("{\"ok\":true}");
}

/* ---- pins ---- */

static void remove_dir(const char *path)
{
	DIR *dir = opendir(path);
	struct dirent *e;

	if (!dir)
		return;
	while ((e = readdir(dir))) {
		char inner[600];
		struct stat st;

		if (!strcmp(e->d_name, ".") || !strcmp(e->d_name, ".."))
			continue;
		snprintf(inner, sizeof(inner), "%s/%s", path, e->d_name);
		if (!lstat(inner, &st) && S_ISDIR(st.st_mode))
			remove_dir(inner);
		else
			unlink(inner);
	}
	closedir(dir);
	rmdir(path);
}

static bool valid_version(const char *text, size_t length)
{
	return length > 0 && length < sizeof(versions->version) && strspn(text, "0123456789.") >= length;
}

/* The BPF file system does not allow dots in names. */
static void version_dir(char *path, size_t size, const char *version, size_t length)
{
	snprintf(path, size, "%s/v%.*s", pins, (int)length, version);
	for (char *p = path + strlen(pins); *p; p++)
		if (*p == '.')
			*p = '_';
}

static struct pinned *find_version(const char *version)
{
	for (int i = 0; i < version_count; i++)
		if (!strcmp(versions[i].version, version))
			return &versions[i];
	return NULL;
}

static void open_versions(void)
{
	DIR *dir;
	struct dirent *e;

	for (int i = 0; i < version_count; i++)
		close(versions[i].boxes);
	version_count = 0;
	if (!(dir = opendir(pins)))
		return;
	while ((e = readdir(dir)) && version_count < MAX_VERSIONS) {
		struct bpf_map_info info = {};
		__u32 size = sizeof(info);
		char path[600], version[sizeof(versions->version)];
		int fd;

		if (e->d_name[0] != 'v' || strlen(e->d_name) > sizeof(version))
			continue;
		strcpy(version, e->d_name + 1);
		for (char *p = version; *p; p++)
			if (*p == '_')
				*p = '.';
		if (!valid_version(version, strlen(version)))
			continue;
		snprintf(path, sizeof(path), "%s/%s/boxes", pins, e->d_name);
		if ((fd = bpf_obj_get(path)) < 0)
			continue;
		if (bpf_map_get_info_by_fd(fd, &info, &size) || info.key_size != sizeof(struct box_key) ||
		    info.value_size > 65536 || info.value_size < offsetof(struct box, processes) + 8) {
			close(fd);
			continue;
		}
		struct pinned *v = &versions[version_count++];
		strcpy(v->version, version);
		v->boxes = fd;
		v->value_size = info.value_size;
	}
	closedir(dir);
}

/* ---- loading ---- */

/*
 * The kernel skips a program that is already active on the same core. Only with
 * full preemption can another reader get in between, then four copies are needed.
 */
static int copies_needed(void)
{
	char text[128] = {};
	FILE *f = fopen(preempt_file, "re");

	if (f) {
		if (!fgets(text, sizeof(text), f))
			*text = 0;
		fclose(f);
	}
	return strstr(text, "(none)") || strstr(text, "(voluntary)") ? 1 : MAX_COPIES;
}

static bool locked_down(void)
{
	char text[128] = {};
	FILE *f = fopen(lockdown_file, "re");

	if (!f)
		return false;
	if (!fgets(text, sizeof(text), f))
		*text = 0;
	fclose(f);
	return *text && !strstr(text, "[none]");
}

static struct programs *load_programs(int boxes)
{
	/* For the tests: what happens when one program is missing. */
	const char *left_out = getenv("HIDE_HARDWARE_TEST_LEAVE_OUT");
	struct programs *skel;
	struct bpf_program *p;

	*last_message = 0;
	if (!(skel = programs__open()))
		return NULL;
	bpf_object__for_each_program(p, skel->obj)
		if (left_out && !strcmp(left_out, bpf_program__name(p)))
			bpf_program__set_autoload(p, false);
	if ((boxes >= 0 && bpf_map__reuse_fd(skel->maps.boxes, boxes)) || programs__load(skel)) {
		programs__destroy(skel);
		return NULL;
	}
	return skel;
}

/* Attaches one copy and pins it. The rename makes it visible only when it is complete. */
static int pin_copy(const char *dir, int number, int *boxes)
{
	char path[600], unfinished[512], done[512];
	struct programs *skel;
	struct bpf_program *p;
	int err = -1;

	snprintf(done, sizeof(done), "%s/copy%d", dir, number);
	snprintf(unfinished, sizeof(unfinished), "%s/unfinished", dir);
	remove_dir(unfinished);
	if (!(skel = load_programs(*boxes)))
		return -1;
	if (*boxes < 0) {
		snprintf(path, sizeof(path), "%s/boxes", dir);
		if (bpf_map__pin(skel->maps.boxes, path) || (*boxes = bpf_obj_get(path)) < 0)
			goto out;
	}
	if (mkdir(unfinished, 0700))
		goto out;
	bpf_object__for_each_program(p, skel->obj) {
		struct bpf_link *link;

		if (!bpf_program__autoload(p))
			continue;
		if (!(link = bpf_program__attach(p)))
			goto out;
		snprintf(path, sizeof(path), "%s/%s", unfinished, bpf_program__name(p));
		err = bpf_link__pin(link, path);
		bpf_link__destroy(link); /* the pin keeps it */
		if (err)
			goto out;
	}
	err = rename(unfinished, done);
out:
	if (err) {
		if (!*last_message)
			snprintf(last_message, sizeof(last_message), "cannot pin: %s", strerror(errno));
		remove_dir(unfinished);
		err = -1;
	}
	programs__destroy(skel);
	return err;
}

/* What makes loading impossible, before anything is tried. */
static bool refuse_kernel(void)
{
	if (locked_down()) {
		refuse("lockdown", "kernel lockdown is active");
		return true;
	}
	if (access("/sys/kernel/btf/vmlinux", R_OK)) {
		refuse("kernel", "the kernel has no type information (BTF)");
		return true;
	}
	return false;
}

static void do_check(void)
{
	struct programs *skel;

	if (refuse_kernel())
		return;
	if (!(skel = load_programs(-1))) {
		refuse("kernel", "%s", last_message);
		return;
	}
	programs__destroy(skel);
	accept_request();
}

static void do_prepare(void)
{
	char dir[512], why[512];
	struct pinned *own;
	struct statfs fs;
	int needed = copies_needed(), boxes = -1;

	if (refuse_kernel())
		return;
	if (statfs(BPF_FS, &fs) || (unsigned)fs.f_type != BPF_FS_MAGIC) {
		mkdir(BPF_FS, 0700);
		if (mount("bpf", BPF_FS, "bpf", 0, "mode=0700")) {
			refuse("kernel", "cannot mount " BPF_FS ": %s", strerror(errno));
			return;
		}
	}
	version_dir(dir, sizeof(dir), VERSION, strlen(VERSION));
	mkdir(pins, 0700);
	open_versions();
	own = find_version(VERSION);
	if (own)
		boxes = dup(own->boxes);
	else
		remove_dir(dir); /* nothing in it can be used without the map */
	mkdir(dir, 0700);
	for (int i = 0; i < needed; i++) {
		char copy[600];

		snprintf(copy, sizeof(copy), "%s/copy%d", dir, i);
		if (access(copy, F_OK) && pin_copy(dir, i, &boxes)) {
			refuse("kernel", "%s", last_message);
			goto failed;
		}
	}
	if (run_selftest(boxes, why, sizeof(why))) {
		refuse("kernel", "self-test: %s", why);
		goto failed;
	}
	close(boxes);
	open_versions();
	printf("{\"ok\":true,\"copies\":%d}\n", needed);
	return;
failed:
	if (boxes >= 0)
		close(boxes);
	/* Running containers may still use what was there before. */
	if (!own) {
		remove_dir(dir);
		rmdir(pins);
	}
	open_versions();
}

/* ---- containers ---- */

static bool read_id(const struct json *values, const struct json *object, struct box_key *key)
{
	const struct json *id = json_get(values, object, "id", JSON_STRING);

	if (!id || id->length != ID_LENGTH)
		return false;
	for (int i = 0; i < ID_LENGTH; i++)
		if (!strchr("0123456789abcdef", id->text[i]) || !id->text[i])
			return false;
	memcpy(key->id, id->text, ID_LENGTH);
	return true;
}

static void do_register(const struct json *values)
{
	const struct json *cpus = json_get(values, values, "cpus", JSON_ARRAY);
	const struct json *limit = json_get(values, values, "limit", JSON_NUMBER);
	struct box box = { .processes = 1, .tmpfs = default_tmpfs_pages(), .first = MAX_CORES };
	struct pinned *own = find_version(VERSION);
	struct box_key key;

	if (!read_id(values, values, &key)) {
		refuse(NULL, "invalid id");
		return;
	}
	if (!limit || limit->number > LARGEST_LIMIT) {
		refuse(NULL, "invalid limit");
		return;
	}
	for (int i = cpus ? cpus - values + 1 : 0; cpus && i < cpus->next; i = values[i].next) {
		if (values[i].type != JSON_NUMBER || values[i].number >= MAX_CORES) {
			refuse(NULL, "invalid cpus");
			return;
		}
		unsigned core = values[i].number;
		box.mask[core / 64] |= 1ULL << (core % 64);
		if (core < box.first)
			box.first = core;
		if (core > box.last)
			box.last = core;
	}
	for (int i = 0; i < MASK_WORDS; i++)
		box.cores += __builtin_popcountll(box.mask[i]);
	if (!box.cores) {
		refuse(NULL, "invalid cpus");
		return;
	}
	box.limit = limit->number;
	if (!own) {
		refuse(NULL, "not prepared");
		return;
	}
	if (bpf_map_update_elem(own->boxes, &key, &box, BPF_ANY)) {
		refuse(NULL, "cannot register: %s", strerror(errno));
		return;
	}
	accept_request();
}

static bool read_update(const struct json *values, const struct json *item, struct box_key *key,
			struct box *box)
{
	const struct json *used = json_get(values, item, "used", JSON_NUMBER);
	const struct json *processes = json_get(values, item, "processes", JSON_NUMBER);
	const struct json *load = json_get(values, item, "load", JSON_ARRAY);

	if (!read_id(values, item, key) || !used || !processes || !load || load->next - (load - values) != 4)
		return false;
	for (int i = 0; i < 3; i++) {
		if (load[i + 1].type != JSON_NUMBER)
			return false;
		box->load[i] = load[i + 1].number;
	}
	box->used = used->number;
	box->processes = processes->number > 65535 ? 65535 : processes->number;
	return true;
}

static void do_update(const struct json *values)
{
	const struct json *boxes = json_get(values, values, "boxes", JSON_ARRAY);
	static _Alignas(struct box) char value[65536];
	int updated = 0;

	if (!boxes) {
		refuse(NULL, "invalid boxes");
		return;
	}
	for (int i = boxes - values + 1; i < boxes->next; i = values[i].next) {
		struct box_key key;
		struct box box;

		if (!read_update(values, &values[i], &key, &box)) {
			refuse(NULL, "invalid box");
			return;
		}
		for (int v = 0; v < version_count; v++) {
			struct box *b = (void *)value;

			if (bpf_map_lookup_elem_flags(versions[v].boxes, &key, value, BPF_F_LOCK))
				continue;
			b->used = box.used;
			b->processes = box.processes;
			memcpy(b->load, box.load, sizeof(b->load));
			/* In place, so a program that is reading never sees another container. */
			if (!bpf_map_update_elem(versions[v].boxes, &key, value, BPF_EXIST | BPF_F_LOCK))
				updated++;
		}
	}
	printf("{\"ok\":true,\"updated\":%d}\n", updated);
}

static void do_unregister(const struct json *values)
{
	struct box_key key;

	if (!read_id(values, values, &key)) {
		refuse(NULL, "invalid id");
		return;
	}
	for (int v = 0; v < version_count; v++)
		bpf_map_delete_elem(versions[v].boxes, &key);
	accept_request();
}

static void do_list(void)
{
	bool first = true;

	fputs("{\"ok\":true,\"boxes\":[", stdout);
	for (int v = 0; v < version_count; v++) {
		struct box_key key, next;
		bool any = false;

		while (!bpf_map_get_next_key(versions[v].boxes, any ? &key : NULL, &next)) {
			printf("%s{\"id\":\"%.*s\",\"version\":\"%s\"}", first ? "" : ",", ID_LENGTH, next.id,
			       versions[v].version);
			first = false;
			any = true;
			key = next;
		}
	}
	fputs("],\"versions\":[", stdout);
	for (int v = 0; v < version_count; v++)
		printf("%s\"%s\"", v ? "," : "", versions[v].version);
	puts("]}");
}

static void do_sweep(const struct json *values)
{
	const struct json *list = json_get(values, values, "versions", JSON_ARRAY);

	if (!list) {
		refuse(NULL, "invalid versions");
		return;
	}
	for (int i = list - values + 1; i < list->next; i = values[i].next) {
		if (values[i].type != JSON_STRING || !valid_version(values[i].text, values[i].length)) {
			refuse(NULL, "invalid versions");
			return;
		}
	}
	for (int i = list - values + 1; i < list->next; i = values[i].next) {
		char dir[512];

		version_dir(dir, sizeof(dir), values[i].text, values[i].length);
		remove_dir(dir);
	}
	rmdir(pins); /* fails while a version is left */
	open_versions();
	accept_request();
}

static void answer(const char *line, size_t length)
{
	struct json *values;
	int count = json_parse(line, length, &values);
	const struct json *op = count > 0 ? json_get(values, values, "op", JSON_STRING) : NULL;

	if (!op)
		refuse(NULL, "invalid request");
	else if (json_is(op, "check"))
		do_check();
	else if (json_is(op, "prepare"))
		do_prepare();
	else if (json_is(op, "register"))
		do_register(values);
	else if (json_is(op, "update"))
		do_update(values);
	else if (json_is(op, "unregister"))
		do_unregister(values);
	else if (json_is(op, "list"))
		do_list();
	else if (json_is(op, "sweep"))
		do_sweep(values);
	else
		refuse(NULL, "unknown request");
	free(values);
	fflush(stdout);
}

int main(int argc, char **argv)
{
	char *line = NULL;
	size_t room = 0;
	ssize_t n;

	for (int i = 1; i < argc; i++) {
		if (!strcmp(argv[i], "--version")) {
			puts(VERSION);
			return 0;
		}
		if (i + 1 < argc && !strcmp(argv[i], "--pins"))
			pins = argv[++i];
		else if (i + 1 < argc && !strcmp(argv[i], "--preempt-file"))
			preempt_file = argv[++i];
		else if (i + 1 < argc && !strcmp(argv[i], "--lockdown-file"))
			lockdown_file = argv[++i];
		else
			pins = NULL, i = argc;
	}
	if (!pins || strncmp(pins, BPF_FS "/mcsm-", sizeof(BPF_FS "/mcsm-") - 1) || strlen(pins) > 200 ||
	    strstr(pins, "..") || strchr(pins + sizeof(BPF_FS), '/')) {
		fprintf(stderr, "usage: %s --version | --pins " BPF_FS "/mcsm-<name>\n", argv[0]);
		return 2;
	}
	libbpf_set_print(on_message);
	umask(077);
	open_versions();
	while ((n = getline(&line, &room, stdin)) > 0) {
		if (n > MAX_LINE) {
			refuse(NULL, "request too long");
			fflush(stdout);
			continue;
		}
		answer(line, n);
	}
	free(line);
	return 0;
}
