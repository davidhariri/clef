import { startRelay } from "./index.ts";

const relay = startRelay(process.env);

function shutdown() {
  void relay.close();
}

process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
