FROM alpine:3.25.0@sha256:69447917796609cfd4bc55d0e4989e311549510ca3c5ee4eb768e25dce5f78bc

RUN apk add --no-cache rsync \
    && adduser -D -u 1001 -G root nonroot \
    && mkdir -p /app \
    && chown 1001:0 /app \
    && chmod g=u /app \
    && rsync --version

WORKDIR /app

USER 1001

CMD ["rsync", "--version"]
