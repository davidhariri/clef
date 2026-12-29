import { startServer } from "../../apps/server/src/index.ts";

await startServer({
  dataDirectory: "/tmp/hwdata",
  providerKey: "ab".repeat(32),
  host: "127.0.0.1",
  port: 8787,
  modelId: "ollama/example",
  token: "t".repeat(40),
});
