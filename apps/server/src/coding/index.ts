import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { defineExtension, type EnvTarget } from "@earendil-works/pi-durable";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import {
  createBashTool,
  createEditTool,
  createReadTool,
  createWriteTool,
} from "@earendil-works/pi-durable/tools";

function inherited(name: string) {
  const value = process.env[name];
  return value
    ? {
        [name]: value,
      }
    : {};
}

export async function codingEnvironment(directory: string) {
  const home = join(directory, "home");
  const config = join(directory, "pi");
  const sessions = join(directory, "pi-sessions");
  const temporary = join(directory, "tmp");

  await Promise.all(
    [
      home,
      config,
      sessions,
      temporary,
    ].map((path) =>
      mkdir(path, {
        recursive: true,
        mode: 0o700,
      }),
    ),
  );

  const shell = {
    HOME: home,
    PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
    PI_CODING_AGENT_DIR: config,
    PI_CODING_AGENT_SESSION_DIR: sessions,
    TMPDIR: temporary,
    ...inherited("LANG"),
    ...inherited("LC_ALL"),
  };

  const extension = defineExtension({
    name: "coding",
    tools: [
      createReadTool(),
      createWriteTool(),
      createEditTool(),
      createBashTool({
        prepare(execution) {
          execution.env = shell;
          execution.inheritEnv = false;
        },
      }),
    ],
  });

  async function environment({ conversationId }: EnvTarget) {
    const workspace = join(directory, "agents", String(conversationId), "workspace");
    await mkdir(workspace, {
      recursive: true,
      mode: 0o700,
    });

    return new NodeExecutionEnv({
      cwd: workspace,
    });
  }

  return {
    environment,
    extension,
  };
}
