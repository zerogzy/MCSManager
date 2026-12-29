# The build environment. The image is pinned by digest and the packages by a
# date in the Debian archive, so the same sources give the same file.
FROM debian@sha256:4bcb9db66237237d03b55b969271728dd3d955eaaa254b9db8a3db94550b1885
RUN printf 'Types: deb\nURIs: http://snapshot.debian.org/archive/debian/20251229T000000Z\nSuites: trixie\nComponents: main\nSigned-By: /usr/share/keyrings/debian-archive-keyring.pgp\n' > /etc/apt/sources.list.d/debian.sources \
 && apt-get -o Acquire::Check-Valid-Until=false -o Acquire::Retries=5 update -qq \
 && DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=5 install -y -qq --no-install-recommends \
      bpftool clang gcc libbpf-dev libc6-dev libelf-dev libzstd-dev linux-libc-dev make zlib1g-dev >/dev/null
