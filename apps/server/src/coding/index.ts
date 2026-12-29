import { mkdir } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import { defineExtension, section } from "@earendil-works/pi-durable";
import {
  createBashTool,
  createEditTool,
  createReadTool,
  createWriteTool,
} from "@earendil-works/pi-durable/tools";
import type { AgentOf } from "../conversations/index.ts";
import type { SecretStore } from "../secrets/index.ts";
import { SecretExecutionEnv } from "./environment.ts";
import { agentFolders } from "./folders.ts";

export { divideSharedFolders } from "./folders.ts";

function inherited(name: string) {
  const value = process.env[name];
  return value
    ? {
        [name]: value,
      }
    : {};
}

export function codingEnvironment(
  directory: string,
  secrets: SecretStore["forCommand"],
  agentOf: AgentOf,
) {
  function shell(agent: string) {
    const { home, pi, sessions, temporary } = agentFolders(directory, agent);
    return {
      HOME: home,
      PATH: [
        process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
        join(home, ".local", "bin"),
        join(home, ".bun", "bin"),
      ].join(delimiter),
      PI_CODING_AGENT_DIR: pi,
      PI_CODING_AGENT_SESSION_DIR: sessions,
      TMPDIR: temporary,
      ...inherited("LANG"),
      ...inherited("LC_ALL"),
    };
  }

  const userHome = process.env.HOMEWARD_USER_HOME;
  const extension = defineExtension({
    name: "coding",
    sections: userHome
      ? [
          section(
            "user_files",
            () =>
              `The user's own files, such as Desktop, Documents and Downloads, are in ${userHome}. Your shell's HOME is a separate folder for your tools, so use the full path for the user's files.`,
          ),
        ]
      : [],
    tools: [
      createReadTool(),
      createWriteTool(),
      createEditTool(),
      createBashTool({
        async prepare(execution, api, context) {
          execution.env = shell(await agentOf(api, api.conversationId, context));
          execution.inheritEnv = false;
        },
      }),
    ],
  });

  async function environment(agent: string) {
    const folders = agentFolders(directory, agent);
    await Promise.all(
      Object.values(folders).map((path) =>
        mkdir(path, {
          recursive: true,
          mode: 0o700,
        }),
      ),
    );

    return new SecretExecutionEnv(folders.workspace, (command) => secrets(agent, command));
  }

  async function preflight(agent: string, script: string, signal: AbortSignal) {
    const workspace = await environment(agent);
    let bytes = 0;
    let output = "";
    const result = await workspace.exec(
      script,
      {
        env: shell(agent),
        inheritEnv: false,
        timeout: 10,
        onOutput(text, _, { stream }) {
          bytes += Buffer.byteLength(text);
          if (bytes > 16_384) throw new Error("Preflight output limit exceeded");
          if (stream === "stdout") output += text;
        },
      },
      withAbortSignal(signal, BACKGROUND_CONTEXT),
    );

    if (!result.ok) {
      if (result.error.code === "timeout")
        return {
          status: "timeout" as const,
        };
      if (result.error.code === "callback_error")
        return {
          status: "outputLimit" as const,
        };
      return {
        status: "scriptError" as const,
      };
    }
    if (result.value.exitCode === 0)
      return {
        status: "pass" as const,
        output,
      };
    if (result.value.exitCode === 1)
      return {
        status: "skip" as const,
      };
    return {
      status: "scriptError" as const,
    };
  }

  return {
    environment,
    extension,
    preflight,
  };
}

export type Preflight = ReturnType<typeof codingEnvironment>["preflight"];
