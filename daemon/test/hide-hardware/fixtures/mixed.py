"""Reads a file until <file>.done exists. Prints how often, and how often it was cut off or a line had moved."""
import os, re, sys

path = sys.argv[1]
reads = broken = 0
print("started")
while not os.path.exists(path + ".done"):
    with open(path) as f:
        lines = f.read().split("\n")
    reads += 1
    broken += len(lines) != 41 or any(
        len(v) != 120 or not re.fullmatch(rf"line{i} [\d ]+", v) for i, v in enumerate(lines[:-1])
    )
print(reads, broken)
