import type { AddressInfo } from "node:net";
import { createAccess } from "./access/index.js";
import { openAgentRuntime } from "./agent/index.js";
import { createApp } from "./app.js";

export type ServerOptions = {
  dataDirectory: string;
  host: string;
  port: number;
  token: string;
};

export type RunningServer = {
  url: URL;
  close(): Promise<void>;
};

export async function startServer(options: ServerOptions): Promise<RunningServer> {
  const agent = await openAgentRuntime(options.dataDirectory);
  const app = createApp(createAccess(options.token));

  try {
    await new Promise<void>((resolve, reject) => {
      app.once("error", reject);
      app.listen(options.port, options.host, () => {
        app.off("error", reject);
        resolve();
      });
    });
  } catch (error) {
    await agent.close();
    throw error;
  }

  const address = app.address() as AddressInfo;

  return {
    url: new URL(`http://${options.host}:${address.port}`),
    async close() {
      await new Promise<void>((resolve, reject) => {
        app.close((error) => {
          if (error) {
            reject(error);
            return;
          }

          resolve();
        });
      });
      await agent.close();
    },
  };
}
