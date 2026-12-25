import { homedir } from "node:os";
import { join } from "node:path";
import { startServer } from "./server.ts";

const token = process.env.CLEF_TOKEN;

if (token === undefined) {
  throw new Error("CLEF_TOKEN is required");
}

const port = Number(process.env.CLEF_PORT ?? "8787");

if (!Number.isInteger(port) || port < 0 || port > 65_535) {
  throw new Error("CLEF_PORT must be an integer between 0 and 65535");
}

const server = await startServer({
  dataDirectory: process.env.CLEF_HOME ?? join(homedir(), ".clef"),
  host: process.env.CLEF_HOST ?? "127.0.0.1",
  modelId: process.env.CLEF_MODEL ?? "gpt-4.1-mini",
  port,
  token,
});

process.stdout.write(`Clef server listening at ${server.url.toString()}\n`);

let closing = false;

for (const signal of [
  "SIGINT",
  "SIGTERM",
] as const) {
  process.once(signal, async () => {
    if (closing) {
      return;
    }

    closing = true;
    await server.close();
    process.exitCode = 0;
  });
}
