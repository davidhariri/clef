import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { logInfo, logWarning } from "../log/index.ts";
import { openSandbox } from "./sandbox.ts";

export type Reach = "own" | "computer";

export type Wall = {
  separates: boolean;
  enter(agent: string, reach: Reach, command: string[]): Promise<string[]>;
  isolate(command: string[]): string[];
};

export const noWall: Wall = {
  separates: false,
  enter: async (_agent, _reach, command) => command,
  isolate: (command) => command,
};

export async function openWall(directory: string, port: number, enabled: boolean): Promise<Wall> {
  await mkdir(join(directory, "agents"), {
    recursive: true,
    mode: 0o700,
  });
  if (!enabled || process.platform !== "darwin") return noWall;

  try {
    const wall = await openSandbox(directory, port);
    if (!wall) logInfo("Agents are not kept apart, so this server is for one person");
    return wall ?? noWall;
  } catch (error) {
    logWarning("Could not separate the agents from each other", error);
    return noWall;
  }
}
