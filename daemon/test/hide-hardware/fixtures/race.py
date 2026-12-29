"""Many processes read every covered place again and again. Usage: race.py <reads per place> <processes>
Prints {place: [reads, real values]} for an instance that is shown 1536 MB and cores 0-1."""
import ctypes, json, os, re, sys

reads, processes = int(sys.argv[1]), int(sys.argv[2])
LIMIT = 1536 << 20
libc = ctypes.CDLL(None)
info = ctypes.create_string_buffer(256)


def read(path):
    f = os.open(path, os.O_RDONLY)
    try:
        return os.read(f, 8192)
    finally:
        os.close(f)


def refused(path):
    try:
        os.close(os.open(path, os.O_RDONLY))
        return False
    except PermissionError:
        return True


def sysinfo():
    libc.sysinfo(info)
    return int.from_bytes(info.raw[32:40], "little") == LIMIT + 4096 and not int.from_bytes(info.raw[64:72], "little")


def status():
    text = read("/proc/1/status")
    return b"\nVmSwap:\t       0 kB" in text and re.search(rb"\nCpus_allowed_list:\t0-1 *\n", text) is not None


def uptime():
    up, idle = map(float, read("/proc/uptime").split())
    return idle <= up * 2.01


def meminfo():
    lines = read("/proc/meminfo").split(b"\n")
    return lines[0].split() == [b"MemTotal:", b"1572864", b"kB"] and all(re.fullmatch(rb"[^:]+: +\d+( kB)?", v) for v in lines[:-1])


PLACES = {
    "sysinfo": sysinfo,
    "affinity": lambda: os.sched_getaffinity(0) == {0, 1},
    "status": status,
    "stat": lambda: int(read("/proc/1/stat").rsplit(b")", 1)[1].split()[36]) < 2,
    "oom_score": lambda: read("/proc/1/oom_score").strip() == b"666",
    "uptime": uptime,
    "smaps": lambda: refused("/proc/1/smaps"),
    "softnet_stat": lambda: refused("/proc/net/softnet_stat"),
    "meminfo": meminfo,
}
share = -(-reads // processes)
pipes = []
for _ in range(processes):
    mine, its = os.pipe()
    if os.fork() == 0:
        bad = dict.fromkeys(PLACES, 0)
        for _ in range(share):
            for name, look in PLACES.items():
                bad[name] += not look()
        os.write(its, json.dumps(bad).encode())
        os._exit(0)
    os.close(its)
    pipes.append(mine)
answers = []
for pipe in pipes:
    with os.fdopen(pipe) as f:
        answers.append(json.load(f))
print(json.dumps({name: [share * processes, sum(v[name] for v in answers)] for name in PLACES}))
