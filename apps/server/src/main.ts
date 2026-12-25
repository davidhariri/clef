import { loadConfig } from "./config.ts";
import { startServer } from "./server.ts";

process.umask(0o077);
const server = await startServer(loadConfig());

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
