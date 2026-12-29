FROM oven/bun:1.5.0-slim

ENV NODE_ENV=production
ENV HOMEWARD_HOME=/data
ENV HOMEWARD_HOST=0.0.0.0
ENV HOMEWARD_SEPARATE_AGENTS=1
ENV HOMEWARD_OLLAMA_HOST=host.docker.internal

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl file gh git jq poppler-utils python3 python3-pip python3-venv ripgrep unzip zip \
  && rm -rf /var/lib/apt/lists/* \
  && printf '[global]\nbreak-system-packages = true\n' > /etc/pip.conf

WORKDIR /app

COPY package.json bun.lock ./
COPY apps/server/package.json apps/server/package.json
COPY apps/push-relay/package.json apps/push-relay/package.json

RUN --mount=type=cache,target=/root/.bun/install/cache bun install --frozen-lockfile --production --ignore-scripts --filter @homeward/server

COPY apps/server/src apps/server/src

RUN mkdir -m 700 /data && chown bun:bun /data

EXPOSE 8787
VOLUME ["/data"]

CMD ["bun", "--no-env-file", "apps/server/src/main.ts"]
