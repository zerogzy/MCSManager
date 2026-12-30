# What the tests look around with, inside the containers under test.
FROM debian:trixie-slim
RUN apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends \
    busybox ethtool iproute2 procps python3-minimal python3 util-linux >/dev/null
