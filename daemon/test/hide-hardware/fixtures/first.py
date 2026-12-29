"""The first second of a container: which totals and cores it is told. Prints the distinct values."""
import ctypes, json, os, time

libc = ctypes.CDLL(None)
info = ctypes.create_string_buffer(256)
seen = {"meminfo": set(), "sysinfo": set(), "cores": set(), "online": set()}
end = time.time() + 1
while time.time() < end:
    seen["meminfo"].add(open("/proc/meminfo").readline().split()[1])
    libc.sysinfo(info)
    seen["sysinfo"].add(int.from_bytes(info.raw[32:40], "little"))
    seen["cores"].add(len(os.sched_getaffinity(0)))
    seen["online"].add(open("/sys/devices/system/cpu/online").read().strip())
print("SEEN", json.dumps({k: sorted(v) for k, v in seen.items()}), flush=True)
time.sleep(3600)
