import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";

export type AgentRuntime = {
  close(): Promise<void>;
};

export async function openAgentRuntime(dataDirectory: string): Promise<AgentRuntime> {
  await mkdir(dataDirectory, {
    recursive: true,
    mode: 0o700,
  });

  const storage = await openNodeSqliteStorage(join(dataDirectory, "agent.sqlite"));
  const harness = await Harness.open(
    storage,
    {
      models: createModels(),
      registry: createRegistry(),
    },
    BACKGROUND_CONTEXT,
  );
  harness.resume();

  return {
    async close() {
      await harness.close(BACKGROUND_CONTEXT);
    },
  };
}
