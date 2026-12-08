# syntax=docker/dockerfile:1

FROM ubuntu:24.04 AS download

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl \
    && rm -rf /var/lib/apt/lists/*

ARG TARGETARCH
ARG ANDROMEDA_VERSION=latest

RUN set -eu; \
    case "${TARGETARCH}" in \
      amd64|arm64) ;; \
      *) echo "Unsupported Linux architecture ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    case "${ANDROMEDA_VERSION}" in \
      latest) release_url="https://github.com/tryandromeda/andromeda/releases/latest/download" ;; \
      *) release_url="https://github.com/tryandromeda/andromeda/releases/download/${ANDROMEDA_VERSION}" ;; \
    esac; \
    curl --fail --location --retry 3 \
      "${release_url}/andromeda-linux-${TARGETARCH}" \
      --output /andromeda; \
    chmod 0755 /andromeda

# Match the Linux release build environment.
FROM ubuntu:24.04 AS runtime

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates libgcc-s1 libstdc++6 \
    && rm -rf /var/lib/apt/lists/*

FROM runtime AS app

COPY --from=download /andromeda /usr/local/bin/andromeda
RUN andromeda --version

ARG APP_SOURCE=examples/list-app
COPY ${APP_SOURCE} /app
WORKDIR /app

ENV PORT=8090
EXPOSE 8090

CMD ["andromeda", "run", "server.tsx"]
