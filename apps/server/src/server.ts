import type { AddressInfo } from "node:net";
import { createAccess } from "./access/index.ts";
import { createApp } from "./app.ts";
import { defaultModel } from "./config.ts";
import { openConversations } from "./conversations/index.ts";

export type ServerOptions = {
  dataDirectory: string;
  host: string;
  modelId?: string;
  additionalModelIds?: readonly string[];
  port: number;
  token: string;
};

export type RunningServer = {
  url: URL;
  close(): Promise<void>;
};

export async function startServer(options: ServerOptions): Promise<RunningServer> {
  const access = createAccess(options.token);
  const conversations = await openConversations({
    dataDirectory: options.dataDirectory,
    modelId: options.modelId ?? defaultModel,
    additionalModelIds: options.additionalModelIds ?? [],
  });
  const app = createApp(access, conversations);

  try {
    await new Promise<void>((resolve, reject) => {
      app.once("error", reject);
      app.listen(options.port, options.host, () => {
        app.off("error", reject);
        resolve();
      });
    });
  } catch (error) {
    await conversations.close();
    throw error;
  }

  const address = app.address() as AddressInfo;

  return {
    url: new URL(`http://${options.host}:${address.port}`),
    async close() {
      const closed = new Promise<void>((resolve, reject) => {
        app.close((error) => {
          if (error) {
            reject(error);
            return;
          }

          resolve();
        });
      });
      app.closeAllConnections();
      await closed;
      await conversations.close();
    },
  };
}
