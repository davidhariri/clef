FROM oven/bun:1.5.0-slim

WORKDIR /app
COPY src src

ENV NODE_ENV=production
ENV HOST=0.0.0.0

USER bun
CMD ["bun", "--no-env-file", "src/main.ts"]
