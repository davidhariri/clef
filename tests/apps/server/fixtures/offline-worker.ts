import { spyOn } from "bun:test";
import * as childProcess from "node:child_process";

export function offlineWorker() {
  const spawn = childProcess.spawn;
  return spyOn(childProcess, "spawn").mockImplementation(((
    file: string,
    args: string[],
    options: childProcess.SpawnOptions,
  ) =>
    spawn(
      file,
      [
        "--preload",
        "./tests/apps/server/fixtures/pages.ts",
        ...args,
      ],
      options,
    )) as typeof spawn);
}
