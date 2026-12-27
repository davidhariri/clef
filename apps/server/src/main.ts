import { watchFile } from "node:fs";
import manifest from "../package.json" with { type: "json" };
import { loadConfig } from "./config.ts";
import { logInfo } from "./log/index.ts";
import { startServer } from "./server.ts";

process.umask(0o077);
const server = await startServer(loadConfig());

logInfo(`Clef ${manifest.version} listening at ${server.url.toString()}`);

let closing = false;

async function stop() {
  if (closing) {
    return;
  }

  closing = true;
  await server.close();
  logInfo("Clef stopped");
  process.exitCode = 0;
}

for (const signal of [
  "SIGINT",
  "SIGTERM",
] as const) {
  process.once(signal, stop);
}

const program = process.argv[1];

if (process.env.CLEF_STOP_WHEN_REPLACED === "1" && program) {
  watchFile(
    program,
    {
      interval: 2_000,
      persistent: false,
    },
    async (current) => {
      if (current.ino === 0) {
        return;
      }

      logInfo("Clef was updated");
      await stop();
    },
  );
}
