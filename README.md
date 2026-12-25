# Clef

Clef is a self-hosted personal agent. The server runs on a Mac or Linux computer that the user controls. Native clients connect directly to that server.

The project is being rebuilt from the architecture in [ARCHITECTURE.md](ARCHITECTURE.md).

## Development

Use Node 24 and npm.

```sh
npm install
npm run check
```

Start the server with a private token of at least 32 characters:

```sh
CLEF_TOKEN=replace-with-a-private-token-of-at-least-32-characters npm run dev
```

The server listens on `127.0.0.1:8787` by default. Set `CLEF_HOME`, `CLEF_HOST`, or `CLEF_PORT` to change the local configuration.
