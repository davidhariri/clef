import { constants, existsSync } from "node:fs";
import { cp, lstat, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { logWarning } from "../log/index.ts";

const caches = new Set([
  ".cache",
  ".npm",
  join(".bun", "install", "cache"),
  join("Library", "Caches"),
]);

export function agentFolders(directory: string, agent: string) {
  const own = join(directory, "agents", agent);
  return {
    workspace: join(own, "workspace"),
    home: join(own, "home"),
    pi: join(own, "pi"),
    sessions: join(own, "pi-sessions"),
    temporary: join(own, "tmp"),
  };
}

async function copyFolder(shared: string, own: string) {
  if (!existsSync(shared) || existsSync(own)) return;

  const partial = `${own}.partial`;
  const remove = () =>
    rm(partial, {
      recursive: true,
      force: true,
    });
  await remove();
  try {
    await cp(shared, partial, {
      recursive: true,
      verbatimSymlinks: true,
      preserveTimestamps: true,
      mode: constants.COPYFILE_FICLONE,
      async filter(source) {
        if (caches.has(relative(shared, source))) return false;
        const file = await lstat(source);
        return file.isFile() || file.isDirectory() || file.isSymbolicLink();
      },
    });
    await rename(partial, own);
  } catch (error) {
    await remove();
    logWarning("Could not copy a shared folder to an agent", error);
  }
}

export async function divideSharedFolders(directory: string, agents: string[]) {
  const shared = {
    home: join(directory, "home"),
    pi: join(directory, "pi"),
    sessions: join(directory, "pi-sessions"),
  };
  const divided = join(shared.home, ".divided");
  if (!existsSync(shared.home) || existsSync(divided)) return;

  for (const agent of agents) {
    const own = agentFolders(directory, agent);
    await mkdir(join(directory, "agents", agent), {
      recursive: true,
      mode: 0o700,
    });
    await copyFolder(shared.home, own.home);
    await copyFolder(shared.pi, own.pi);
    await copyFolder(shared.sessions, own.sessions);
  }
  await writeFile(divided, "");
}
