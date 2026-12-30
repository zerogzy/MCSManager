"""Runs in a container: prints everything a customer can read about the machine, as JSON."""
import ctypes, json, mmap, os, re, resource, signal, stat, subprocess, sys


class Late(Exception):
    pass


def late(*_):
    raise Late()


signal.signal(signal.SIGALRM, late)
SKIP = re.compile(r"^/proc/(\d+|self|thread-self|kmsg|kcore|sysrq-trigger|kallsyms)$|^/proc/1/(fd|fdinfo|task|map_files|root|cwd|exe|mem|ns|environ|auxv|pagemap)$|^/sys/kernel/btf|/trace_pipe$")


def read(path, step=65536):
    signal.alarm(2)
    f = None
    try:
        f = os.open(path, os.O_RDONLY | os.O_NONBLOCK)
        text = b""
        while len(text) < 65536 and (part := os.read(f, step)):
            text += part
        return text.decode("latin1")
    except (OSError, Late):
        return None
    finally:
        signal.alarm(0)
        if f is not None:
            os.close(f)


files, folders = {}, {}


def walk(path):
    if SKIP.search(path):
        return
    try:
        mode = os.lstat(path).st_mode
        if stat.S_ISDIR(mode):
            names = sorted(os.listdir(path))
            folders[path] = names
            for name in names:
                walk(f"{path}/{name}")
        elif stat.S_ISREG(mode):
            if (text := read(path)) is not None:
                files[path] = text
    except OSError:
        pass


walk("/proc")
for name in os.listdir("/proc/1"):
    walk(f"/proc/1/{name}")
walk("/sys")
# The C library reads 1024 bytes at a time, so the end of a text comes with a later read.
for name in ("status", "stat", "statm", "oom_score", "smaps_rollup"):
    files[f"/proc/1/{name} in pieces"] = read(f"/proc/1/{name}", 1024) or ""
files["/proc/uptime in pieces"] = read("/proc/uptime", 10) or ""

libc = ctypes.CDLL(None, use_errno=True)
info = ctypes.create_string_buffer(256)
libc.sysinfo(info)
word = lambda at: int.from_bytes(info.raw[at:at + 8], "little")
calls = {
    "sysinfo": {"load": [word(8), word(16), word(24)], "total": word(32), "free": word(40), "swap": word(64), "unit": int.from_bytes(info.raw[104:108], "little")},
    "affinity": sorted(os.sched_getaffinity(0)),
    "sigpending": resource.getrlimit(resource.RLIMIT_SIGPENDING)[0],
}
attr = ctypes.create_string_buffer(64)
interval = (ctypes.c_long * 2)()
libc.syscall(315, 0, attr, 64, 0)
libc.sched_rr_get_interval(0, interval)
calls["time slice"] = [int.from_bytes(attr.raw[24:32], "little"), interval[1]]
mine = os.sched_getaffinity(0)
bound = []
for core in range(256):
    try:
        os.sched_setaffinity(0, {core})
        bound.append(core)
    except OSError:
        pass
os.sched_setaffinity(0, mine)
calls["bindable"] = bound
low, high = 0, 1 << 24
while high - low > 1:
    middle = (low + high) // 2
    try:
        mmap.mmap(-1, middle << 20, flags=mmap.MAP_PRIVATE | mmap.MAP_ANONYMOUS).close()
        low = middle
    except (OSError, ValueError, OverflowError):
        high = middle
calls["largest request MB"] = low
if os.path.exists("/t/probe32"):
    total, free, swap, unit, mask = map(int, subprocess.run("/t/probe32", capture_output=True, text=True).stdout.split()[:5])
    calls["32 bit"] = {"total": total * unit, "swap": swap, "mask": mask}

COMMANDS = ["free -b", "nproc", "lscpu", "lscpu -p", "getconf _PHYS_PAGES", "getconf _NPROCESSORS_ONLN", "busybox free", "busybox cat /proc/uptime",
            "cat /proc/uptime", "swapon --show", "top -b -n1", "ps aux", "ip -d link show", "ethtool -l eth0",
            "python3 -c 'import os;print(os.cpu_count())'", "ulimit -i", "cat /proc/1/smaps", "cat /proc/1/numa_maps", "cat /proc/net/softnet_stat"]
commands = {}
for command in COMMANDS:
    try:
        done = subprocess.run(["bash", "-c", command], capture_output=True, text=True, errors="replace", timeout=10,
                              env={**os.environ, "LC_ALL": "C", "COLUMNS": "200"})
        commands[command] = done.stdout
    except subprocess.TimeoutExpired:
        commands[command] = ""
json.dump({"files": files, "folders": folders, "calls": calls, "commands": commands}, sys.stdout)
