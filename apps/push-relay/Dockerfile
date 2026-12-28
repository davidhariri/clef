FROM oven/bun:1.5.0-slim AS build

WORKDIR /app
COPY package.json bun.lock ./
COPY apps/server/package.json apps/server/package.json
COPY apps/push-relay/package.json apps/push-relay/package.json

RUN bun install --frozen-lockfile --production --ignore-scripts --filter @homeward/push-relay

FROM oven/bun:1.5.0-slim

WORKDIR /app
COPY --from=build /app/node_modules node_modules
COPY apps/push-relay/src src

ENV NODE_ENV=production
ENV HOST=0.0.0.0

USER bun
CMD ["bun", "--no-env-file", "src/main.ts"]
