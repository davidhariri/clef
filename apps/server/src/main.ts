import manifest from "../package.json" with { type: "json" };
import { loadConfig } from "./config.ts";
import { logInfo } from "./log/index.ts";
import { startServer } from "./server.ts";

process.umask(0o077);
const server = await startServer(loadConfig());

logInfo(`Homeward ${manifest.version} listening at ${server.url.toString()}`);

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
    logInfo("Homeward stopped");
    process.exitCode = 0;
  });
}
