#!/bin/bash
# Starts virtual machines that differ only in memory, cores or swap space, runs a
# hidden instance in each and compares everything it can read (compare.mjs).
#
# Usage: compare.sh debian-13|ubuntu-24.04 <work folder>
# Needs qemu-system-x86, qemu-utils, cloud-image-utils, Docker, node, a daemon with its
# dependencies, a built common and a component that is recorded in component_release.json.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../../../.." && pwd)
system=$1
mkdir -p "$2" && cd "$2"
case $system in
  debian-13) image=https://cloud.debian.org/images/cloud/trixie/latest/debian-13-genericcloud-amd64.qcow2 ;;
  ubuntu-24.04) image=https://cloud-images.ubuntu.com/releases/noble/release/ubuntu-24.04-server-cloudimg-amd64.img ;;
  *) echo "unknown system $system" >&2; exit 2 ;;
esac
accel=tcg
[ -w /dev/kvm ] && accel=kvm
echo "running with $accel"

# What the machines need: node, the daemon sources, the image the scan runs in.
docker build --network host -q -t mcsm-hide-hardware-probe:test - < "$here/../fixtures/Dockerfile"
mkdir -p payload
docker save mcsm-hide-hardware-probe:test -o payload/probe.tar
cp "$(readlink -f "$(command -v node)")" payload/node
cat > payload/scan.sh <<'SCAN'
#!/bin/bash
# Runs at the second start. The machine is told its swap space on the third disk.
[ -e /hh/prepared ] || exit 0
swap=$(head -c 16 /dev/vdc | tr -d '\0')
mkswap /dev/vdd $((swap * 1024)) && swapon /dev/vdd
for _ in $(seq 60); do docker info >/dev/null 2>&1 && break; sleep 1; done
echo "SCAN $(nproc) cores, $(free -m | awk '/Mem|Swap/{printf "%s ", $2}')MB, $(uname -r), Docker $(docker info -f '{{.ServerVersion}}')"
cd /hh/repo/daemon
export PATH=/hh:$PATH NO_COLOR=1 MCSM_SCAN_OUT=/hh/out/scan.json
node node_modules/vitest/vitest.mjs run --config vitest.hide-hardware.config.mts vm/collect 2>&1 | grep -v INFO | tail -40
tar -cf /dev/vdc -C /hh/out scan.json
sync
poweroff
SCAN
tar -cf payload.tar -C payload . \
  -C "$repo" --transform 's,^\(common\|daemon\|languages\|tsconfig\),repo/\1,S' \
  --exclude=daemon/lib --exclude=daemon/data --exclude=daemon/logs \
  common daemon languages tsconfig.backend.json

cat > user-data <<'USER'
#cloud-config
write_files:
  - path: /etc/systemd/system/hh-scan.service
    content: |
      [Unit]
      After=docker.service network-online.target
      Wants=network-online.target
      [Service]
      ExecStart=/bin/bash /hh/scan.sh
      StandardOutput=journal+console
      StandardError=journal+console
      [Install]
      WantedBy=multi-user.target
runcmd:
  - |
    exec >/dev/console 2>&1
    set -e
    mkdir -p /hh/out && tar -xf /dev/vdc -C /hh
    apt-get update -qq
    DEBIAN_FRONTEND=noninteractive apt-get install -y -qq docker.io libatomic1 >/dev/null
    docker load -q -i /hh/probe.tar && rm /hh/probe.tar
    # Nothing may start on its own while an instance is read.
    systemctl disable --now apt-daily.timer apt-daily-upgrade.timer unattended-upgrades.service || true
    touch /etc/cloud/cloud-init.disabled /hh/prepared
    systemctl enable hh-scan.service
    echo PREPARED
    poweroff
USER
echo "instance-id: hh" > meta-data
cloud-localds seed.img user-data meta-data
[ -e "$system.img" ] || curl -fsSL --retry 3 -o "$system.img" "$image"
qemu-img create -q -f qcow2 -F qcow2 -b "$system.img" base.img 12G

# start <name> <memory in MB> <cores> <second disk> <third disk> [<fourth disk>]
start() {
  local name=$1 memory=$2 cores=$3; shift 3
  local disks=() disk
  for disk in "$@"; do disks+=(-drive "file=${disk%%,*},if=virtio,format=${disk##*,}"); done
  timeout 1200 qemu-system-x86_64 -accel "$accel" -cpu max -smp "$cores" -m "$memory" \
    "${disks[@]}" -nic user,model=virtio-net-pci,mac=52:54:00:12:34:56 -uuid 6d63736d-0000-4000-8000-000000000001 \
    -display none -serial "file:$name.log" -no-reboot
}
start prepare 4096 4 base.img,qcow2 seed.img,raw payload.tar,raw
grep -a PREPARED prepare.log || { tail -c 5000 prepare.log; exit 1; }

# scan <name> <memory in MB> <cores> <swap in MB>
scan() {
  qemu-img create -q -f qcow2 -F qcow2 -b base.img "$1.img"
  rm -f "$1.result" "$1.swap"
  printf %s "$4" > "$1.result"; truncate -s 200M "$1.result"
  truncate -s 1100M "$1.swap"
  start "$1" "$2" "$3" "$1.img,qcow2" seed.img,raw "$1.result,raw" "$1.swap,raw"
  mkdir -p result
  tar -xOf "$1.result" scan.json > "result/$1.json" || { tail -c 5000 "$1.log"; return 1; }
  grep -a "SCAN " "$1.log"
  rm -f "$1.img" "$1.result" "$1.swap"
}
# In turns, so that nothing that changes with the time of day looks like a difference.
turns() {
  local turn
  for turn in "$@"; do
    scan "equal-$((turn * 2 - 1))" 3072 4 512
    scan "memory-$turn" 5120 4 512
    scan "cores-$turn" 3072 3 512
    scan "swap-$turn" 3072 4 1024
    scan "equal-$((turn * 2))" 3072 4 512
  done
}
turns 1 2
node "$here/compare.mjs" result && exit
# Numbers such as the memory the instance uses can agree by chance. What the hardware
# decides is still different when as many new machines are added.
echo "comparing again with twice as many machines"
turns 3 4
node "$here/compare.mjs" result
