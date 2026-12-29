import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { logInfo, logWarning } from "../log/index.ts";
import { openAccounts } from "./accounts.ts";
import { openSandbox } from "./sandbox.ts";

export type Reach = "own" | "computer";

export type Wall = {
  separates: boolean;
  enter(agent: string, reach: Reach, command: string[]): Promise<string[]>;
  leave(agent: string): Promise<void>;
  isolate(command: string[]): string[];
};

export const noWall: Wall = {
  separates: false,
  enter: async (_agent, _reach, command) => command,
  leave: async () => undefined,
  isolate: (command) => command,
};

function openPlatformWall(directory: string) {
  if (process.platform === "darwin") return openSandbox(directory);
  if (process.platform === "linux" && process.getuid?.() === 0) return openAccounts(directory);
  return undefined;
}

export async function openWall(directory: string, enabled: boolean): Promise<Wall> {
  await mkdir(join(directory, "agents"), {
    recursive: true,
    mode: 0o700,
  });
  if (!enabled) return noWall;

  try {
    const wall = await openPlatformWall(directory);
    if (!wall) logInfo("Agents share one account, so this server is for one person");
    return wall ?? noWall;
  } catch (error) {
    logWarning("Could not separate the agents from each other", error);
    return noWall;
  }
}
