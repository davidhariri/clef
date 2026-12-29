import { mkdir } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { createAccess } from "./access/index.ts";
import { createApp } from "./app.ts";
import { defaultModel } from "./config.ts";
import { openConversations } from "./conversations/index.ts";
import { type LocalModelOptions, openLocalModels } from "./local-models/index.ts";
import { peopleStore } from "./people/index.ts";
import { openProviders } from "./providers/index.ts";
import { secretStore } from "./secrets/index.ts";
import { openWall } from "./wall/index.ts";

export type ServerOptions = {
  providerKey?: string | undefined;
  dataDirectory: string;
  host: string;
  modelId?: string;
  additionalModelIds?: readonly string[];
  localModels?: LocalModelOptions | undefined;
  port: number;
  token: string;
  separateAgents?: boolean;
};

export type RunningServer = {
  url: URL;
  close(): Promise<void>;
};

export async function startServer(options: ServerOptions): Promise<RunningServer> {
  if (options.providerKey?.toLowerCase() === options.token.toLowerCase()) {
    throw new Error("Use a separate HOMEWARD_PROVIDER_KEY");
  }

  await mkdir(options.dataDirectory, {
    recursive: true,
    mode: 0o700,
  });
  const people = peopleStore(options.dataDirectory);
  const access = createAccess(options.token, people);
  const wall = await openWall(options.dataDirectory, options.separateAgents === true);
  if (!wall.separates && people.all().length > 1) {
    people.close();
    throw new Error(
      "Several people use this server, but it cannot keep their agents apart here. Run it from the Docker image or the Mac app.",
    );
  }

  const providers = openProviders(options.dataDirectory, options.providerKey);
  const secrets = secretStore(options.dataDirectory, options.providerKey);
  const localModels = await openLocalModels(options.dataDirectory, options.localModels);
  const closeModels = () => localModels.close().finally(providers.close).finally(people.close);
  const conversations = await openConversations({
    secrets,
    providers,
    localModels,
    wall,
    people,
    dataDirectory: options.dataDirectory,
    modelId: options.modelId ?? defaultModel,
    additionalModelIds: options.additionalModelIds ?? [],
  }).catch(async (error: unknown) => {
    await closeModels();
    throw error;
  });
  const app = createApp({
    access,
    people,
    separates: wall.separates,
    conversations,
    providers,
    localModels,
    secrets,
  });
  const close = () => conversations.close().finally(closeModels);

  try {
    await new Promise<void>((resolve, reject) => {
      app.once("error", reject);
      app.listen(options.port, options.host, () => {
        app.off("error", reject);
        resolve();
      });
    });
  } catch (error) {
    await close();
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
      await close();
    },
  };
}
