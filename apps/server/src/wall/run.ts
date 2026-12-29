import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execute = promisify(execFile);

export async function run([program = "", ...args]: string[]) {
  const { stdout } = await execute(program, args, {
    cwd: "/",
    env: {
      PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    },
    timeout: 600_000,
  });
  return stdout;
}

export async function succeeds(command: string[]) {
  return run(command).then(
    () => true,
    () => false,
  );
}
