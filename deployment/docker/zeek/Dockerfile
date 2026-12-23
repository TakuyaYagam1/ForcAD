# syntax=docker/dockerfile:1.29.0@sha256:572cebbc2b15e6f84c077742952674889cb63cd5e9b80abdffcbe587b6f19183
# Digests from the signed security:zeek xUbuntu_26.04 package index.
FROM scratch AS package-amd64
ADD --checksum=sha256:5cdfe83ebd76719b5ed7f00c084630db18223176554f40a82bc6bf624e8e4c86 https://download.opensuse.org/repositories/security:/zeek/xUbuntu_26.04/amd64/zeek-9.0-core_9.0.2-0_amd64.deb /zeek.deb

FROM scratch AS package-arm64
ADD --checksum=sha256:252f2514b6faed19021680bf8020d21c8088784639e3ba4d08a3b8bade70de9b https://download.opensuse.org/repositories/security:/zeek/xUbuntu_26.04/arm64/zeek-9.0-core_9.0.2-0_arm64.deb /zeek.deb

FROM package-${TARGETARCH} AS package
FROM ubuntu:26.04@sha256:a8417def3fc37c2d8cf513fe69ef871d415a45a27847779fae461c5047710edd
# The Ubuntu base carries Pebble, but this image runs Zeek directly.
RUN --mount=from=package,source=/zeek.deb,target=/tmp/zeek.deb \
    apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get upgrade -y --no-install-recommends \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends /tmp/zeek.deb curl \
    && rm -f /usr/bin/pebble \
    && rm -rf /var/lib/apt/lists/*
ENV PATH="/opt/zeek/bin:${PATH}"
USER 10001:10001
ENTRYPOINT ["/opt/zeek/bin/zeek"]
