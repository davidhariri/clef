import { homedir } from "node:os";
import { join } from "node:path";
import { startServer } from "./server.ts";

const token = process.env.CLEF_TOKEN;

if (token === undefined) {
  throw new Error("CLEF_TOKEN is required");
}

const server = await startServer({
  dataDirectory: process.env.CLEF_HOME ?? join(homedir(), ".clef"),
  host: process.env.CLEF_HOST ?? "127.0.0.1",
  port: Number(process.env.CLEF_PORT ?? "8787"),
  token,
});

process.stdout.write(`Clef server listening at ${server.url.toString()}\n`);

for (const signal of [
  "SIGINT",
  "SIGTERM",
] as const) {
  process.once(signal, async () => {
    await server.close();
    process.exitCode = 0;
  });
}
