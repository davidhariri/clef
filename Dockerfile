FROM node:24-bookworm-slim

ENV NODE_ENV=production
ENV CLEF_HOME=/data
ENV CLEF_HOST=0.0.0.0
ENV CLEF_PORT=8787

WORKDIR /app

COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/package.json

RUN npm ci --omit=dev --ignore-scripts

COPY apps/server/src apps/server/src

RUN mkdir -p /data && chown -R node:node /app /data

USER node

EXPOSE 8787
VOLUME ["/data"]

CMD ["npm", "start"]
