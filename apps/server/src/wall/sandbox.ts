import { mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Reach, Wall } from "./index.ts";
import { succeeds } from "./run.ts";

const ownProcesses = `
(deny process-info* (target others))
(allow process-info* (target same-sandbox))
(deny signal)
(allow signal (target same-sandbox))
`;

export function computerProfile() {
  return `(version 1)
(allow default)
(deny file-read* file-write* (subpath (param "DATA")))
(allow file-read-metadata (literal (param "DATA")) (literal (param "AGENTS")))
(allow file-read* file-write* (subpath (param "OWN")))
(deny job-creation)
${ownProcesses}`;
}

export function ownProfile() {
  return `(version 1)
(deny default)
(import "system.sb")
(allow process-fork process-exec)
(allow sysctl-read)
(allow pseudo-tty)
(allow network*)
(allow system-socket)
(allow ipc-posix-shm* ipc-posix-sem*)
(allow file-read-metadata)
(allow file-read*
  (literal "/")
  (subpath "/Applications") (subpath "/Library") (subpath "/System") (subpath "/bin") (subpath "/sbin")
  (subpath "/usr") (subpath "/opt") (subpath "/private/etc") (subpath "/private/var/db") (subpath "/private/var/select")
  (subpath "/dev") (subpath (param "PROGRAM")) (subpath (param "SERVER")))
(allow file-write* (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty") (regex #"^/dev/ttys[0-9]+$") (literal "/dev/ptmx"))
(allow file-ioctl (literal "/dev/null") (literal "/dev/tty") (regex #"^/dev/ttys[0-9]+$") (literal "/dev/ptmx"))
(deny file-read* file-write* (subpath (param "DATA")))
(allow file-read-metadata (literal (param "DATA")) (literal (param "AGENTS")))
(allow file-read* file-write* (subpath (param "OWN")))
(allow mach-lookup
  (global-name "com.apple.SecurityServer")
  (global-name "com.apple.SystemConfiguration.DNSConfiguration")
  (global-name "com.apple.SystemConfiguration.configd")
  (global-name "com.apple.dnssd.service")
  (global-name "com.apple.networkd")
  (global-name "com.apple.nsurlsessiond")
  (global-name "com.apple.ocspd")
  (global-name "com.apple.trustd")
  (global-name "com.apple.trustd.agent")
  (global-name "com.apple.system.opendirectoryd.libinfo")
  (global-name "com.apple.system.opendirectoryd.membership")
  (global-name "com.apple.cfprefsd.agent")
  (global-name "com.apple.cfprefsd.daemon"))
${ownProcesses}`;
}

export async function openSandbox(directory: string): Promise<Wall | undefined> {
  const data = await realpath(directory);
  const agents = join(data, "agents");
  const program = dirname(await realpath(process.execPath));
  const server = dirname(fileURLToPath(import.meta.url));

  function within(agent: string, reach: Reach, command: string[]) {
    const values = {
      DATA: data,
      AGENTS: agents,
      OWN: join(agents, agent),
      PROGRAM: program,
      SERVER: server,
    };
    return [
      "/usr/bin/sandbox-exec",
      ...Object.entries(values).flatMap(([name, value]) => [
        "-D",
        `${name}=${value}`,
      ]),
      "-p",
      reach === "own" ? ownProfile() : computerProfile(),
      ...command,
    ];
  }

  async function provesSeparate(reach: Reach) {
    const own = join(agents, ".check");
    const other = join(agents, ".check-other");
    const read = (path: string) =>
      succeeds(
        within(".check", reach, [
          "/bin/cat",
          join(path, "file"),
        ]),
      );
    try {
      for (const path of [
        own,
        other,
      ]) {
        await mkdir(path, {
          recursive: true,
        });
        await writeFile(join(path, "file"), "private");
      }
      return (await read(own)) && !(await read(other));
    } finally {
      await Promise.all(
        [
          own,
          other,
        ].map((path) =>
          rm(path, {
            recursive: true,
            force: true,
          }),
        ),
      );
    }
  }

  if (!(await provesSeparate("own")) || !(await provesSeparate("computer"))) return undefined;

  return {
    separates: true,
    enter: async (agent, reach, command) => within(agent, reach, command),
    leave: async () => undefined,
    isolate: (command) => command,
  };
}
