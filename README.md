# Clef

Clef is a self-hosted personal agent. The server runs on a Mac or Linux computer that the user controls. Clients connect through an authenticated JSON and Server-Sent Events API.

> [!WARNING]
> Clef is under active development and is not ready for use. APIs, storage formats, and setup may change without notice.

See [ARCHITECTURE.md](ARCHITECTURE.md) for the system design.

## Run locally

Install [Bun](https://bun.com/docs/installation) 1.5.0. Run these commands from the repository root.

```sh
bun install --frozen-lockfile --ignore-scripts
CLEF_TOKEN=replace-with-a-private-token-of-at-least-32-characters \
OPENAI_API_KEY=replace-with-an-openai-api-key \
bun start
```

The server listens on `127.0.0.1:8787` by default. On Linux and macOS, it keeps `config.env` and `conversations.sqlite` together in `~/.config/clef/`. If `XDG_CONFIG_HOME` is an absolute path, Clef uses `$XDG_CONFIG_HOME/clef/` instead. Set `CLEF_HOME` to override the entire directory. Docker uses `/data`.

On first start, Clef creates `config.env` with default settings. Edit `CLEF_HOST`, `CLEF_PORT`, or `CLEF_MODEL` in this file and restart the server. Environment variables take priority. Supply `CLEF_TOKEN` and `OPENAI_API_KEY` only through the process environment.

If you used the previous default directory, stop Clef and set `CLEF_HOME="$HOME/.clef"` to keep your history. To use the new location, move the old directory there while Clef is stopped. Do not overwrite an existing directory.

To use Ollama instead of OpenAI, set `CLEF_MODEL=ollama/<model>` in `config.env`. Replace `<model>` with an installed model name from `ollama list`. Restart Clef. Omit `OPENAI_API_KEY`. Clef connects to Ollama on port `11434` and does not fall back to OpenAI.

Use `bun run dev` to restart the server when source files change.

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

For Ollama, replace `-e OPENAI_API_KEY` with `-e CLEF_MODEL=ollama/llama3.2` and use your installed model name. The container must be able to reach Ollama at `host.docker.internal:11434`.

## Chat API

Every request requires `Authorization: Bearer <token>`.

1. `GET /v1/conversations` returns the main conversation.
2. `GET /v1/conversations/:id/events` streams complete conversation snapshots.
3. `POST /v1/conversations/:id/messages` accepts `{"text":"Hello"}` and requires an `Idempotency-Key` header.
4. `POST /v1/conversations/:id/stop` stops the active response.
5. `GET /v1/conversations/:id` returns the current snapshot.
