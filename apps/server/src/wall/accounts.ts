import { chmod, lchown, lstat, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { logWarning } from "../log/index.ts";
import type { Wall } from "./index.ts";
import { run, succeeds } from "./run.ts";

const firstAccount = 20_000;
const lastAccount = 59_999;
const nobody = 65_534;
const usersFile = "/etc/passwd";

function as(account: number, command: string[]) {
  return [
    "/usr/bin/setpriv",
    `--reuid=${account}`,
    `--regid=${account}`,
    "--clear-groups",
    "--inh-caps=-all",
    "--no-new-privs",
    "--",
    ...command,
  ];
}

function give(account: number, path: string) {
  return run([
    "/bin/chown",
    "-RhP",
    `${account}:${account}`,
    path,
  ]);
}

async function keepServerFiles(directory: string) {
  const names = (await readdir(directory)).filter((name) => name !== "agents");
  for (const name of names) {
    const path = join(directory, name);
    const file = await lstat(path);
    if (file.isSymbolicLink()) continue;
    if (file.uid !== 0) await give(0, path);
    await chmod(path, file.mode & 0o700);
  }
  await lchown(directory, 0, 0);
  await chmod(directory, 0o711);
}

async function provesSeparate(agents: string) {
  const path = join(agents, ".check");
  try {
    await writeFile(path, "private", {
      mode: 0o600,
    });
    await lchown(path, firstAccount, firstAccount);
    const read = [
      "/bin/cat",
      path,
    ];
    return (
      (await succeeds(as(firstAccount, read))) && !(await succeeds(as(firstAccount + 1, read)))
    );
  } finally {
    await rm(path, {
      force: true,
    });
  }
}

async function nameAccounts(accounts: Map<string, number>, agents: string) {
  try {
    const users = (await readFile(usersFile, "utf8"))
      .split("\n")
      .filter((line) => line && !line.startsWith("agent"));
    const own = [
      ...accounts,
    ].map(
      ([agent, account]) =>
        `agent${account}:x:${account}:${account}::${join(agents, agent, "home")}:/bin/bash`,
    );
    const partial = `${usersFile}.partial`;
    await writeFile(partial, `${users.concat(own).join("\n")}\n`);
    await chmod(partial, 0o644);
    await rename(partial, usersFile);
  } catch (error) {
    logWarning("Could not name the accounts of agents", error);
  }
}

export async function openAccounts(directory: string): Promise<Wall | undefined> {
  const agents = join(directory, "agents");
  const counter = join(agents, ".last-account");
  const accounts = new Map<string, number>();
  const entering = new Map<string, Promise<number>>();

  process.umask(0o077);
  await keepServerFiles(directory);
  await lchown(agents, 0, 0);
  await chmod(agents, 0o711);
  if (!(await provesSeparate(agents))) return undefined;

  let last = Number(await readFile(counter, "utf8").catch(() => firstAccount + 1));
  const taken = new Set<number>();
  for (const agent of await readdir(agents)) {
    const { uid } = await lstat(join(agents, agent));
    if (uid <= firstAccount + 1 || uid > lastAccount || taken.has(uid)) continue;
    taken.add(uid);
    accounts.set(agent, uid);
    last = Math.max(last, uid);
  }

  async function assign(agent: string) {
    const account = last + 1;
    if (account > lastAccount) throw new Error("No account is left for a new agent");
    last = account;
    await writeFile(counter, String(account), {
      mode: 0o600,
    });
    const own = join(agents, agent);
    for (const name of await readdir(own)) await give(account, join(own, name));
    await lchown(own, account, account);
    accounts.set(agent, account);
    await nameAccounts(accounts, agents);
    return account;
  }

  async function accountOf(agent: string) {
    const known = accounts.get(agent);
    if (known) return known;

    const pending =
      entering.get(agent) ??
      assign(agent).finally(() => {
        entering.delete(agent);
      });
    entering.set(agent, pending);
    return pending;
  }

  await nameAccounts(accounts, agents);

  return {
    separates: true,
    async enter(agent, _reach, command) {
      return as(await accountOf(agent), command);
    },
    async leave(agent) {
      const account = accounts.get(agent);
      if (!account) return;
      accounts.delete(agent);
      await run(
        as(account, [
          "/bin/sh",
          "-c",
          "kill -KILL -1; exit 0",
        ]),
      );
    },
    isolate: (command) => as(nobody, command),
  };
}
