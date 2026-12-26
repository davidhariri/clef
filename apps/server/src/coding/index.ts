import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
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

  async function environment({ conversationId }: Pick<EnvTarget, "conversationId">) {
    const workspace = join(directory, "agents", String(conversationId), "workspace");
    await mkdir(workspace, {
      recursive: true,
      mode: 0o700,
    });

    return new NodeExecutionEnv({
      cwd: workspace,
    });
  }

  async function preflight(
    conversationId: EnvTarget["conversationId"],
    script: string,
    signal: AbortSignal,
  ) {
    const workspace = await environment({
      conversationId,
    });
    let bytes = 0;
    const result = await workspace.exec(
      script,
      {
        env: shell,
        inheritEnv: false,
        timeout: 3,
        onOutput(text) {
          bytes += Buffer.byteLength(text);
          if (bytes > 16_384) throw new Error("Preflight output limit exceeded");
        },
      },
      withAbortSignal(signal, BACKGROUND_CONTEXT),
    );

    if (!result.ok) {
      if (result.error.code === "timeout") return "timeout";
      if (result.error.code === "callback_error") return "outputLimit";
      return "scriptError";
    }
    if (result.value.exitCode === 0) return "pass";
    return result.value.exitCode === 1 ? "skip" : "scriptError";
  }

  return {
    environment,
    extension,
    preflight,
  };
}

export type Preflight = Awaited<ReturnType<typeof codingEnvironment>>["preflight"];
