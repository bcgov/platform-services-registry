FROM alpine:3.25.0

RUN apk add --no-cache rsync \
    && adduser -D -u 1001 -G root nonroot \
    && mkdir -p /app \
    && chown 1001:0 /app \
    && chmod g=u /app \
    && rsync --version

WORKDIR /app

USER 1001

CMD ["rsync", "--version"]
