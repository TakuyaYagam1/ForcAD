FROM nats:2.15.4-alpine3.25@sha256:fa092d225d8f01cf6a2e8dd0cb51f2dc9457a4cabc47996c18eb1c0bd79aa523

# Alpine security fixes for CVE-2026-124709 and CVE-2026-140044.
RUN apk add --no-cache --upgrade \
        'libcrypto3>=3.5.9-r2' 'libssl3>=3.5.9-r2' \
        'busybox>=1.37.0-r21' 'busybox-binsh>=1.37.0-r21' 'ssl_client>=1.37.0-r21' \
    && addgroup -g 10001 forcad \
    && adduser -D -H -u 10001 -G forcad forcad \
    && mkdir -p /data/jetstream \
    && chown -R 10001:10001 /data
COPY --chmod=0444 deployment/docker/nats/nats.conf /etc/nats/forcad.conf
USER 10001:10001
CMD ["nats-server", "--config", "/etc/nats/forcad.conf"]
