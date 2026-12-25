# Clef

Clef is a self-hosted personal agent. The server runs on a Mac or Linux computer that the user controls. Clients connect through an authenticated JSON and Server-Sent Events API.

> [!WARNING]
> Clef is under active development and is not ready for use. APIs, storage formats, and setup may change without notice.

See [ARCHITECTURE.md](ARCHITECTURE.md) for the system design.

## Run locally

Use Node 24 and npm.

```sh
npm ci
CLEF_TOKEN=replace-with-a-private-token-of-at-least-32-characters \
OPENAI_API_KEY=replace-with-an-openai-api-key \
npm start
```

The server listens on `127.0.0.1:8787`. It stores conversations under `~/.clef`. Set `CLEF_HOME`, `CLEF_HOST`, `CLEF_PORT`, or `CLEF_MODEL` to change these defaults.

Use `npm run dev` to restart the server when source files change.

## Run with Docker

```sh
docker build -t clef .
docker run --rm \
  -p 127.0.0.1:8787:8787 \
  -v clef-data:/data \
  -e CLEF_TOKEN \
  -e OPENAI_API_KEY \
  clef
```

## Chat API

Every request requires `Authorization: Bearer <token>`.

1. `GET /v1/conversations` returns the main conversation.
2. `GET /v1/conversations/:id/events` streams complete conversation snapshots.
3. `POST /v1/conversations/:id/messages` accepts `{"text":"Hello"}` and requires an `Idempotency-Key` header.
4. `POST /v1/conversations/:id/stop` stops the active response.
5. `GET /v1/conversations/:id` returns the current snapshot.
