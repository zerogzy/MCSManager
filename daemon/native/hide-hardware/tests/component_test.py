# SPDX-License-Identifier: GPL-2.0-only
"""Component tests: python3 component_test.py <component> <probe32>, as root.

A container is only the name of its cgroup to the component, so these tests need
no Docker: they run ordinary commands in cgroups with such names.
"""
import errno, json, os, re, resource, secrets, shutil, signal, subprocess, sys, tempfile, time, unittest

COMPONENT, PROBE32 = (os.path.abspath(p) for p in sys.argv[1:3])
MB = 1 << 20
CORES = os.cpu_count()
CG = "/sys/fs/cgroup"


def read(path):
    with open(path) as f:
        return f.read()


def write(path, text):
    with open(path, "w") as f:
        f.write(text)


INFO = {k: int(v.split()[0]) * 1024 for k, v in (l.split(":") for l in read("/proc/meminfo").splitlines())}
FAKE = tempfile.mkdtemp(prefix="hide-hardware-test-")


def fake(name, text):
    path = f"{FAKE}/{name}"
    write(path, text)
    return path


class Component:
    def __init__(self, pins=None, *args, env=None, binary=COMPONENT):
        self.pins = pins or "/sys/fs/bpf/mcsm-test" + secrets.token_hex(4)
        self.p = subprocess.Popen([binary, "--pins", self.pins, *args], text=True, bufsize=1, stdin=subprocess.PIPE,
                                  stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env={**os.environ, **(env or {})})

    def raw(self, line):
        self.p.stdin.write(line + "\n")
        return json.loads(self.p.stdout.readline())

    def ask(self, op, **fields):
        return self.raw(json.dumps({"op": op, **fields}))

    def ok(self, op, **fields):
        answer = self.ask(op, **fields)
        assert answer["ok"], answer
        return answer

    def close(self):
        self.p.stdin.close()
        code = self.p.wait(5)
        self.p.stdout.close()
        return code

    def end(self):
        if self.p.poll() is None:
            self.ask("sweep", versions=self.ok("list")["versions"])
            self.close()


class Box:
    """A cgroup that looks like the one of a container."""

    def __init__(self, scope=True, inner=""):
        self.id = secrets.token_hex(32)
        self.dir = f"{CG}/docker-{self.id}.scope" if scope else f"{CG}/{self.id}"
        self.inner = self.dir + inner
        os.makedirs(self.inner)

    def enter(self):
        write(f"{self.inner}/cgroup.procs", "0")

    def run(self, cmd, ok=True, **kw):
        r = subprocess.run(cmd, shell=isinstance(cmd, str), capture_output=True, text=True, preexec_fn=self.enter,
                           env={**os.environ, "LC_ALL": "C"}, timeout=30, **kw)
        assert not ok or r.returncode == 0, r
        return r.stdout if ok else r

    def py(self, code):
        return self.run([sys.executable, "-c", code])

    def end(self):
        for d in [d for d, _, _ in os.walk(self.dir, topdown=False)]:
            for _ in range(200):
                try:
                    os.rmdir(d)
                except FileNotFoundError:
                    break
                except OSError:
                    time.sleep(0.01)
                    continue
                break


SYSINFO = """
import ctypes, os
class S(ctypes.Structure):
    _fields_ = [("uptime", ctypes.c_long), ("loads", ctypes.c_ulong * 3)] + [(n, ctypes.c_ulong) for n in
        ("total", "free", "shared", "buffer", "swap", "freeswap")] + [("procs", ctypes.c_ushort), ("pad", ctypes.c_ushort),
        ("high", ctypes.c_ulong), ("freehigh", ctypes.c_ulong), ("unit", ctypes.c_uint)]
s = S(); ctypes.CDLL(None).sysinfo(ctypes.byref(s))
"""
TOTAL = SYSINFO + "print(s.total * s.unit)"
LARGEST = """
import mmap
lo, hi = 0, 1 << 24
while hi - lo > 1:
    mid = (lo + hi) // 2
    try: mmap.mmap(-1, mid << 20, flags=mmap.MAP_PRIVATE | mmap.MAP_ANONYMOUS).close(); lo = mid
    except (OSError, ValueError, OverflowError): hi = mid
print(lo)
"""


class Tests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.c = Component()
        cls.c.ok("prepare")

    @classmethod
    def tearDownClass(cls):
        cls.c.end()

    def box(self, cpus=(0,), limit=1536 * MB, register=True, **kw):
        b = Box(**kw)
        self.addCleanup(b.end)
        if register:
            self.c.ok("register", id=b.id, cpus=list(cpus), limit=limit)
            self.addCleanup(self.c.ask, "unregister", id=b.id)
        return b

    # ---- finding the container ----

    def test_names(self):
        for kw in ({}, {"scope": False}, {"inner": "/a/b"}):
            with self.subTest(kw):
                self.assertEqual(int(self.box(**kw).py(TOTAL)), 1536 * MB + 4096)
        self.assertEqual(int(self.box(register=False).py(TOTAL)), int(subprocess.check_output([sys.executable, "-c", TOTAL])))

    def test_neighbours_see_everything(self):
        self.box()
        b = self.box(register=False)
        self.assertIn(b.py("print(open('/proc/self/smaps').read(9)>'')"), "True\n")
        self.assertEqual(b.py("import os;print(len(os.sched_getaffinity(0)))"), f"{CORES}\n")
        up, idle = map(float, b.run(["cat", "/proc/uptime"]).split())
        self.assertAlmostEqual(idle, float(read("/proc/uptime").split()[1]), delta=CORES * 5)
        self.assertGreater(int(b.py(LARGEST)), 1536)

    # ---- pins and copies ----

    def test_copies(self):
        modes = {"(none) voluntary full": 1, "none (voluntary) full": 1, "none voluntary (full)": 4, "full (lazy)": 4, None: 4}
        for mode, copies in modes.items():
            with self.subTest(mode):
                path = fake("preempt", mode + "\n") if mode else FAKE + "/missing"
                c = Component(None, "--preempt-file", path)
                try:
                    self.assertEqual(c.ok("prepare")["copies"], copies)
                    self.assertEqual(sum(n.startswith("copy") for n in os.listdir(c.pins + "/v" + VERSION)), copies)
                finally:
                    c.end()
                self.assertFalse(os.path.exists(c.pins))

    def test_four_copies_change_values_once(self):
        c = Component(None, "--preempt-file", FAKE + "/missing")
        b = Box()
        try:
            c.ok("prepare")
            c.ok("register", id=b.id, cpus=[0], limit=0)
            c.ok("update", boxes=[{"id": b.id, "used": 300 * MB, "load": [1, 2, 3], "processes": 5}])
            total, free, swap = map(int, b.py(SYSINFO + "print(s.total * s.unit, s.free * s.unit, s.swap)").split())
            self.assertEqual((total, free, swap), (INFO["MemTotal"], INFO["MemTotal"] - 300 * MB, 0))
        finally:
            c.end()
            b.end()

    def test_second_process_reuses_the_pins(self):
        c = Component()
        c.ok("prepare")
        b = Box()
        self.addCleanup(b.end)
        c.ok("register", id=b.id, cpus=[0], limit=700 * MB)
        links = os.stat(c.pins + f"/v{VERSION}/copy0/uptime").st_ino
        self.assertEqual(c.close(), 0)  # end of stdin
        self.assertEqual(int(b.py(TOTAL)), 700 * MB + 4096)
        again = Component(c.pins)
        self.addCleanup(again.end)
        self.assertEqual([x["id"] for x in again.ok("list")["boxes"]], [b.id])
        again.ok("prepare")
        self.assertEqual(os.stat(c.pins + f"/v{VERSION}/copy0/uptime").st_ino, links)
        self.assertEqual(int(b.py(TOTAL)), 700 * MB + 4096)

    def test_older_version_side_by_side(self):
        old = Component(binary=OLDER)
        old.ok("prepare")
        a, b = Box(), Box()
        self.addCleanup(a.end)
        self.addCleanup(b.end)
        old.ok("register", id=a.id, cpus=[0], limit=600 * MB)
        old.close()
        new = Component(old.pins)
        self.addCleanup(new.end)
        new.ok("prepare")
        new.ok("register", id=b.id, cpus=[0], limit=700 * MB)
        self.assertEqual({x["id"]: x["version"] for x in new.ok("list")["boxes"]}, {a.id: "0.9.0", b.id: VERSION.replace("_", ".")})
        update = [{"id": x.id, "used": n * MB, "load": [0, 0, 0], "processes": 1} for x, n in ((a, 100), (b, 200))]
        self.assertEqual(new.ok("update", boxes=update)["updated"], 2)
        show = SYSINFO + "print((s.total - s.free) * s.unit // 1048576)"
        self.assertEqual((a.py(show), b.py(show)), ("100\n", "200\n"))
        # Both versions are attached: the text of the other one's containers stays as it was made.
        self.assertIn("Cpus_allowed_list:\t0 ", a.run(["cat", "/proc/self/status"]) + " ")
        new.ok("unregister", id=a.id)
        new.ok("sweep", versions=["0.9.0"])
        self.assertEqual(new.ok("list")["versions"], [VERSION.replace("_", ".")])
        self.assertEqual(int(b.py(TOTAL)), 700 * MB + 4096)

    # ---- calls ----

    def test_sysinfo(self):
        b = self.box()
        self.c.ok("update", boxes=[{"id": b.id, "used": 500 * MB, "load": [65536, 32768, 6553], "processes": 12}])
        got = b.py(SYSINFO + "print(s.total * s.unit, s.free * s.unit, s.swap, s.freeswap, s.procs, *s.loads)")
        self.assertEqual(got.split(), [str(v) for v in (1536 * MB + 4096, 1036 * MB + 4096, 0, 0, 12, 65536, 32768, 6553)])

    def test_32_bit(self):
        for limit in (1536 * MB, 12288 * MB):
            total, free, swap, unit, mask, size, short, behind = map(int, self.box(limit=limit).run([PROBE32]).split())
            if size == 4:  # at most 32 cores
                self.assertEqual((short, behind), (1, 12345))
            self.assertEqual((total * unit, free * unit, swap, mask), (limit + 4096, limit + 4096, 0, 1))
        total, _, _, unit = map(int, self.box(limit=0).run([PROBE32]).split()[:4])
        self.assertAlmostEqual(total * unit, INFO["MemTotal"], delta=4096)

    @unittest.skipIf(CORES < 4, "needs four cores")
    def test_pinned_cores(self):
        b = self.box(cpus=(2, 3))
        self.assertEqual(int(b.run([PROBE32]).split()[4]), 12)
        self.assertEqual(b.run(["taskset", "-c", "2,3", "nproc"]), "2\n")
        s = b.run(["taskset", "-c", "2,3", "cat", "/proc/self/status"])
        self.assertRegex(s, r"\nCpus_allowed:\tc *\n(.*\n)?Cpus_allowed_list:\t2-3 *\n")
        core = b.run(["taskset", "-c", "3", "cat", "/proc/self/stat"]).rsplit(")", 1)[1].split()[36]
        self.assertEqual(core, "3")
        self.assertEqual(b.run(["taskset", "-c", "0", "true"], ok=False).returncode, 1)
        # A C program that reads line by line takes 1024 bytes at a time.
        for step in ("1024", "1300", "200"):
            s = b.run(["taskset", "-c", "2,3", "dd", "if=/proc/self/status", "bs=" + step, "status=none"])
            self.assertRegex(s, r"\nCpus_allowed:\tc *\n(.*\n)?Cpus_allowed_list:\t2-3 *\n")
        # Bound to other cores before it became a member: it still has the shown ones.
        code = "import os; os.sched_setaffinity(0, {0, 1}); open('%s/cgroup.procs', 'w').write('0'); print(*os.sched_getaffinity(0))"
        self.assertEqual(subprocess.check_output([sys.executable, "-c", code % b.inner], text=True), "2 3\n")
        for shown, real, text in (((0, 1), "0-3", "0-1"), ((0,), "0-3", "0"), ((0, 1), "1-3", "1"), ((0, 1, 2), "0,2-3", "0,2"),
                                  ((0, 1), "0,2-3", "0"), ((1, 3), "1,3", "1,3")):
            with self.subTest(real):
                b = self.box(cpus=shown)
                s = b.run(["taskset", "-c", real, "cat", "/proc/self/status"])
                self.assertRegex(s, rf"\nCpus_allowed_list:\t{text} *\n")

    def test_binding(self):
        b = self.box()
        self.assertEqual(b.run(["taskset", "-c", "0", "nproc"]), "1\n")
        for core in (1, 500):
            r = b.run(["taskset", "-c", str(core), "true"], ok=False)
            self.assertIn("Invalid argument", r.stderr)

    def test_time_slice(self):
        code = """
import ctypes, struct
c = ctypes.CDLL(None)
a = ctypes.create_string_buffer(64)
t = (ctypes.c_long * 2)()
assert not c.syscall(315, 0, a, 64, 0) and not c.sched_rr_get_interval(0, t)
print(struct.unpack_from("Q", a, 24)[0], t[1])
if c.sched_setscheduler(0, 2, struct.pack("i", 1)): t[1] = -1  # not allowed here
else: c.sched_rr_get_interval(0, t)
print(t[1])"""
        shown, real = self.box().py(code).split(), self.box(register=False).py(code).split()
        self.assertEqual(shown[:2], ["0", "0"])
        self.assertEqual(shown[2], real[2])  # of a real-time process: nothing to hide
        self.assertEqual(real[0] != "0", CHOOSES_SLICE)

    # ---- files ----

    def parse(self, b, pid, step=65536):
        code = f"""
import os, json
def read(p):
    f = os.open(p, os.O_RDONLY); t = b""
    while (c := os.read(f, {step})): t += c
    return t.decode()
print(json.dumps([read("/proc/{pid}/" + n) for n in ("status", "stat", "statm", "smaps_rollup", "oom_score")]))"""
        status, stat, statm, rollup, score = json.loads(b.py(code))
        lines = {k: v.split() for k, v in re.findall(r"^(\S+?):(.*)$", status, re.M)}
        for k, v in re.findall(r"^(\S+):\s+(\d+) kB$", rollup, re.M):
            lines["r" + k] = v
        self.assertEqual(len(stat.rsplit(")", 1)[1].split()), 50)
        self.assertEqual(len(statm.split()), 7)
        return lines, [int(v) for v in stat.rsplit(")", 1)[1].split()[1:]], [int(v) for v in statm.split()], int(score)

    def hog(self, b, size, extra=""):
        p = subprocess.Popen([sys.executable, "-c", f"a = bytearray(b'x' * {size})\n{extra}\nprint(1, flush=True)\nimport time; time.sleep(100)"],
                             stdout=subprocess.PIPE, preexec_fn=b.enter)
        p.stdout.readline()

        def stop():
            p.kill()
            p.wait()
            p.stdout.close()

        self.addCleanup(stop)
        return p.pid

    def test_process_above_the_limit(self):
        b = self.box(limit=40 * MB)
        pid = self.hog(b, 60 * MB)
        for step in (65536, 1024, 1000, 100, 7, 1):
            lines, stat, statm, score = self.parse(b, pid, step)
            self.assertEqual((lines["VmRSS"][0], lines["VmHWM"][0], lines["VmSwap"][0]), ("40960", "40960", "0"))
            self.assertEqual((stat[20], statm[1], score), (10240, 10240, 666))
            self.assertEqual((lines["rRss"], lines["rSwap"]), ("40960", "0"))
            self.assertEqual(int(lines["VmRSS"][0]), sum(int(lines[k][0]) for k in ("RssAnon", "RssFile", "RssShmem")))
        self.assertIn("40960", b.run(["ps", "-o", "rss=", "-p", str(pid)]))
        self.assertRegex(b.run(["top", "-b", "-n1", "-p", str(pid)]), rf"\n *{pid} .* 40960 ")
        self.assertGreater(int(read(f"/proc/{pid}/statm").split()[1]), 14000)  # the host sees the real value

    def test_memory_in_swap(self):
        swap = "/var/tmp/hide-hardware-test-swap"
        with open(swap, "wb") as f:
            os.chmod(swap, 0o600)
            for _ in range(128):
                f.write(bytes(MB))
        subprocess.check_call(["mkswap", "-q", swap], stdout=subprocess.DEVNULL)
        subprocess.check_call(["swapon", swap])
        try:
            b = self.box(limit=512 * MB)
            pid = self.hog(b, 90 * MB, "import re; open('/proc/self/oom_score_adj','w').write('300')")
            before = int(read(f"/proc/{pid}/statm").split()[1])
            for text in ("80M swappiness=200", "80M"):  # the first form needs Linux 6.11
                try:
                    write(f"{b.dir}/memory.reclaim", text)
                    break
                except OSError as e:
                    if e.errno == errno.EAGAIN:  # less than asked for
                        break
            real = int(read(f"/proc/{pid}/statm").split()[1])
            self.assertLess(real, before // 2, "nothing was moved to swap")
            for step in (65536, 1):
                lines, stat, statm, score = self.parse(b, pid, step)
                self.assertEqual((lines["VmSwap"][0], lines["rSwap"], lines["rSwapPss"], score), ("0", "0", "0", 866))
                for value in (int(lines["VmRSS"][0]) // 4, stat[20], statm[1], int(lines["rRss"]) // 4):
                    self.assertAlmostEqual(value, before, delta=600)
            pid2 = self.hog(b, 30 * MB)
            self.assertIn(f"{pid2}", b.run(["ps", "-A", "-o", "pid,rss"]))
        finally:
            subprocess.check_call(["swapoff", swap])
            os.unlink(swap)

    def test_many_groups_do_not_push_lines_out(self):
        b = self.box()
        s = b.py("import os; os.setgroups(range(100000, 100900)); print(open('/proc/self/status').read())")
        self.assertGreater(len(s), 6000)
        self.assertRegex(s, r"\nCpus_allowed:\t1 *\n")

    def test_uptime(self):
        b = self.box(cpus=(0, 1) if CORES > 1 else (0,))
        n = min(CORES, 2)
        for step in ("64", "12", "10", "3", "1"):
            up, idle = map(float, b.run(["dd", "if=/proc/uptime", "bs=" + step, "status=none"]).split())
            self.assertAlmostEqual(idle / up, n, delta=0.02)
        for sizes in ((3, 64), (1, 0, 9, 64), (64, 64)):
            got = b.py(f"import os; v = [bytearray(n) for n in {sizes}]; n = os.readv(os.open('/proc/uptime', 0), v); print(b''.join(v)[:n].decode())")
            up, idle = map(float, got.split())
            self.assertAlmostEqual(idle / up, n, delta=0.02)
        r = b.py("import os; f = os.open('/proc/uptime', 0); r, w = os.pipe()\ntry: os.splice(f, w, 64)\nexcept OSError as e: print(e.errno)")
        self.assertEqual(r, "22\n")

    def test_refused_files(self):
        names = ["/proc/self/smaps", "/proc/self/numa_maps", "/proc/self/pagemap", "/proc/self/sched", "/proc/net/softnet_stat",
                 "/sys/class/net/lo/queues/rx-0/rps_cpus"] + [f"/proc/net/stat/{n}" for n in os.listdir("/proc/net/stat")]
        names += [f"{d}/{n}" for d, _, files in os.walk("/sys/devices") for n in files if n in ("local_cpus", "local_cpulist", "cpu_list")][:20]
        code = f"""
for n in {names!r}:
    try: open(n, 'rb').read(1); print('read', n)
    except PermissionError: pass"""
        self.assertEqual(self.box().py(code), "")
        self.assertEqual(self.box(register=False).py(code).count("read"), len(names))
        self.assertGreater(int(self.box().run("cat /proc/self/maps /proc/net/dev /proc/self/limits | wc -l")), 20)

    # ---- network devices ----

    @unittest.skipUnless(shutil.which("ip") and shutil.which("ethtool"), "needs iproute2 and ethtool")
    def test_network(self):
        subprocess.check_call("ip netns add hh-test && ip -n hh-test link add v0 numtxqueues 9 numrxqueues 9 type veth peer name v1", shell=True)
        self.addCleanup(subprocess.call, "ip netns del hh-test", shell=True)
        cmd = "ip netns exec hh-test sh -c 'ip -d link show v0; ethtool -l v0 2>&1'"
        seen, real = self.box().run(cmd, ok=False).stdout, subprocess.run(cmd, shell=True, capture_output=True, text=True).stdout
        self.assertIn("numtxqueues 9 numrxqueues 9", real)
        self.assertIn("numtxqueues 1 numrxqueues 1", seen)
        self.assertIn("Combined", real)
        self.assertNotIn("Combined", seen)

        code = """
import socket, struct
s = socket.socket(socket.AF_NETLINK, socket.SOCK_RAW, 0)
s.send(struct.pack("=IHHIIBxHiII", 32, 18, 0x301, 1, 0, 0, 0, 0, 0, 0))
s.settimeout(0.5)
seen = b""
try:
    while True:
        parts = [bytearray(n) for n in SIZES]
        n = s.recvmsg_into(parts)[0]
        seen += b"".join(parts)[:n]
except TimeoutError: pass
print(struct.pack("=HHI", 8, 31, 9) in seen, seen.count(struct.pack("=HHI", 8, 31, 1)) > 2)"""
        write(f"{FAKE}/links.py", code.replace("SIZES", "(16, 1000, 65536)"))
        cmd = f"ip netns exec hh-test {sys.executable} {FAKE}/links.py"
        self.assertEqual(self.box().run(cmd), "False True\n")
        self.assertEqual(self.box(register=False).run(cmd).split()[0], "True")

    # ---- one request ----

    def test_request_limit(self):
        self.assertEqual(int(self.box(limit=256 * MB).py(LARGEST)), 256)
        none = int(self.box(limit=0).py(LARGEST))
        self.assertGreater(none, INFO["MemTotal"] // MB // 2)
        self.box(limit=256 * MB).py("import mmap; mmap.mmap(-1, 1 << 33, flags=mmap.MAP_PRIVATE | mmap.MAP_ANONYMOUS | 0x4000)")

    def test_fork_above_the_limit(self):
        # Neighbouring requests become one area, and a fork copies whole areas.
        code = """
import ctypes, os
c = ctypes.CDLL(None, use_errno=True); c.mmap.restype = ctypes.c_void_p
c.mmap.argtypes = [ctypes.c_void_p, ctypes.c_size_t, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_long]
at = c.mmap(None, 600 << 20, 0, 0x4022, -1, 0)
for i in range(3): assert c.mmap(at + (i * 200 << 20), 200 << 20, 3, 0x32, -1, 0) == at + (i * 200 << 20)
pid = os.fork()
if not pid: os._exit(0)
print(os.waitpid(pid, 0)[1])"""
        self.assertEqual(self.box(limit=256 * MB).py(code), "0\n")

    # ---- protocol ----

    def test_malformed_requests(self):
        good = secrets.token_hex(32)
        for line in ("", "x", "{", "[]", '{"op":1}', '{"op":"nothing"}', '{"op":"register"}', '{"op":"list"} x', '{"op":"li\\u0073t"}',
                     '{"op":"list","x":' + "[" * 50 + "]" * 50 + "}", '{"op":"update"}', '{"op":"update","boxes":[1]}',
                     '{"op":"sweep","versions":["../x"]}', '{"op":"sweep","versions":[""]}', '{"op":"sweep","versions":[1]}',
                     json.dumps({"op": "update", "boxes": [{"id": good, "used": 1, "load": [1, 2], "processes": 1}]}),
                     *(json.dumps({"op": "register", "id": i, "cpus": [0], "limit": 0}) for i in ("", "a" * 63, "a" * 65, "A" * 64, "g" * 64, "../" + "a" * 61)),
                     *('{"op":"register","id":"%s","cpus":%s,"limit":%s}' % (good, c, l) for c, l in
                       (("[]", 0), ("[1024]", 0), ("[-1]", 0), ('["0"]', 0), ("0", 0), ("[0]", -1), ("[0]", 1 << 60), ("[0]", 1 << 70), ("[0]", "1e9")))):
            with self.subTest(line[:80]):
                self.assertFalse(self.c.raw(line)["ok"])
        self.assertNotIn(good, [b["id"] for b in self.c.ok("list")["boxes"]])
        self.assertEqual(self.c.ok("update", boxes=[{"id": good, "used": 1, "load": [0, 0, 0], "processes": 1}])["updated"], 0)

    def test_many_containers_in_one_line(self):
        ids = [secrets.token_hex(32) for _ in range(500)]
        for i in ids:
            self.c.ok("register", id=i, cpus=[0], limit=0)
        start = time.time()
        self.assertEqual(self.c.ok("update", boxes=[{"id": i, "used": 1, "load": [0, 0, 0], "processes": 1} for i in ids])["updated"], 500)
        self.assertLess(time.time() - start, 0.5)
        for i in ids:
            self.c.ok("unregister", id=i)

    def test_arguments(self):
        for args in ([], ["--pins", "/tmp/x"], ["--pins", "/sys/fs/bpf/mcsm-a/../b"], ["--pins", "/sys/fs/bpf/mcsm-a/b"]):
            self.assertEqual(subprocess.run([COMPONENT, *args], capture_output=True).returncode, 2)

    # ---- check and self-test ----

    def test_check_leaves_nothing(self):
        c = Component()
        c.ok("check")
        self.assertFalse(os.path.exists(c.pins))
        c.close()

    def test_lockdown(self):
        c = Component(None, "--lockdown-file", fake("lockdown", "none [integrity] confidentiality\n"))
        for op in ("check", "prepare"):
            self.assertEqual(c.ask(op)["reason"], "lockdown")
        c.close()
        c = Component(None, "--lockdown-file", fake("open", "[none] integrity confidentiality\n"))
        c.ok("check")
        c.close()

    def test_settings_of_the_daemon_do_not_matter(self):
        def settings():
            write("/proc/self/oom_score_adj", "-500")
            os.sched_setaffinity(0, {CORES - 1})
        old = subprocess.Popen
        subprocess.Popen = lambda *a, **k: old(*a, preexec_fn=settings, **k)
        try:
            c = Component()
        finally:
            subprocess.Popen = old
        c.ok("prepare")
        c.end()

    def test_machine_that_was_hardly_idle(self):
        # Uptime with more digits than the idle time, as after the boot of a busy machine.
        c = subprocess.run(["unshare", "-T", "--boottime", "1000000000", "--fork", COMPONENT, "--pins",
                            "/sys/fs/bpf/mcsm-test" + secrets.token_hex(4)], text=True, capture_output=True,
                           input='{"op":"prepare"}\n{"op":"sweep","versions":["%s"]}\n' % VERSION.replace("_", "."))
        self.assertTrue(json.loads(c.stdout.splitlines()[0])["ok"], c.stdout)

    def test_missing_program(self):
        for name in sorted(os.listdir(self.c.pins + f"/v{VERSION}/copy0")):
            if name.startswith(("slice", "interval")) and not CHOOSES_SLICE:
                continue  # an older kernel has nothing to hide there
            with self.subTest(name):
                c = Component(env={"HIDE_HARDWARE_TEST_LEAVE_OUT": name})
                answer = c.ask("prepare")
                self.assertEqual((answer["ok"], answer.get("reason")), (False, "kernel"))
                self.assertIn("self-test", answer["error"])
                self.assertFalse(os.path.exists(c.pins))
                c.close()


CHOOSES_SLICE = tuple(map(int, os.uname().release.split(".")[:2])) >= (6, 12)
VERSION = subprocess.check_output([COMPONENT, "--version"], text=True).strip().replace(".", "_")
OLDER = os.path.dirname(COMPONENT) + "/older/hide_hardware_linux_x64"
if __name__ == "__main__":
    # The runners of GitHub start everything at 500, which is part of every score.
    write("/proc/self/oom_score_adj", "0")
    try:
        unittest.main(argv=[sys.argv[0], *sys.argv[3:]], verbosity=1)
    finally:
        shutil.rmtree(FAKE)
