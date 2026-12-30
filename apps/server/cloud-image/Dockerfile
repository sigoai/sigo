FROM node:26-bookworm-slim AS verify
ARG TARGETARCH
ARG SIGO_RUNTIME_RELEASE_VERSION
ARG SIGO_RUNTIME_PUBLIC_KEY
ARG SIGO_HC_SHA256
WORKDIR /release
COPY --from=release /verify-runtime-artifact.mjs /manifest.json /sigo-linux-x64 /hc ./
RUN set -eu; \
    test "$TARGETARCH" = amd64; \
    SIGO_RUNTIME_PUBLIC_KEY="$SIGO_RUNTIME_PUBLIC_KEY" node ./verify-runtime-artifact.mjs "$SIGO_RUNTIME_RELEASE_VERSION" manifest.json sigo-linux-x64; \
    printf '%s  hc\n' "$SIGO_HC_SHA256" | sha256sum --strict --check -

FROM debian:bookworm-slim
ARG SIGO_RUNTIME_RELEASE_VERSION
LABEL org.opencontainers.image.version=$SIGO_RUNTIME_RELEASE_VERSION
ENV container=oci
RUN set -eu; \
    apt-get update; \
    apt-get install -y --no-install-recommends ca-certificates systemd systemd-sysv; \
    apt-get clean; \
    groupadd --gid 10001 sigo; \
    useradd --uid 10001 --gid sigo --create-home --shell /bin/bash sigo; \
    install -d -m 0700 -o sigo -g sigo /var/lib/sigo /workspace; \
    truncate -s 0 /etc/machine-id
COPY --chmod=0755 --from=verify /release/hc /usr/local/bin/hc
RUN --mount=type=bind,from=verify,source=/release/sigo-linux-x64,target=/tmp/sigo-release \
    set -eu; \
    install -m 0755 /tmp/sigo-release /tmp/sigo-bootstrap; \
    runuser -u sigo -- env HOME=/home/sigo SIGO_STATE_DIR=/var/lib/sigo/host /tmp/sigo-bootstrap update --bootstrap; \
    test "$(readlink -f /home/sigo/.sigo-host/runtime/current)" = "/home/sigo/.sigo-host/runtime/versions/$SIGO_RUNTIME_RELEASE_VERSION"; \
    cmp /tmp/sigo-bootstrap /home/sigo/.sigo-host/runtime/current/sigo; \
    ln -s /home/sigo/.sigo-host/runtime/current/sigo /usr/local/bin/sigo; \
    rm /tmp/sigo-bootstrap
COPY sigo-cloud-core.service sigo-cloud-daemon.service sigo-cloud-restore.path /etc/systemd/system/
RUN systemctl --root=/ enable sigo-cloud-daemon.service sigo-cloud-restore.path
STOPSIGNAL SIGRTMIN+3
ENTRYPOINT ["/sbin/init"]
