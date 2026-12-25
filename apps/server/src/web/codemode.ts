import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Type } from "@earendil-works/pi-ai";
import { defineTool } from "@earendil-works/pi-durable";
import type { Permissions } from "./index.ts";

const worker = fileURLToPath(new URL("./worker.ts", import.meta.url));
let running = 0;

function execute(code: string, access: Permissions, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  if (running >= 3) {
    throw new Error("Web access is busy. Try again later.");
  }

  running++;
  return new Promise<string>((resolve, reject) => {
    const child = execFile(
      process.execPath,
      [
        "--no-env-file",
        worker,
      ],
      {
        env: {},
        signal,
        timeout: 18_000,
        killSignal: "SIGKILL",
        maxBuffer: 65_536,
      },
      (error, output) => {
        if (error || !output) {
          reject(new Error("Web request stopped or timed out"));
        } else {
          resolve(output);
        }
      },
    );

    child.stdin?.end(
      JSON.stringify({
        code,
        access,
      }),
    );
  }).finally(() => {
    running--;
  });
}

export function codeMode(access: Permissions, permission: AbortSignal) {
  const tools = [
    access.webSearch &&
      'return await tools.search({query: "..."}) returns an array of {url,title,text}',
    access.webRead &&
      'return await tools.read({url: "https://..."}) returns Markdown text directly, not HTML. No DOM or DOMParser',
  ]
    .filter(Boolean)
    .join("; ");

  return defineTool({
    name: "codemode",
    description: `Run a JavaScript function body in a restricted sandbox. Use return to provide results. Only available: ${tools}. At most three calls. No fetch, imports, filesystem, or secrets.`,
    parameters: Type.Object(
      {
        code: Type.String({
          minLength: 1,
          maxLength: 4096,
        }),
      },
      {
        additionalProperties: false,
      },
    ),
    replay: "unsafe",
    async execute({ code }, _api, context) {
      const signal = context.abortSignal
        ? AbortSignal.any([
            permission,
            context.abortSignal,
          ])
        : permission;
      const output = await execute(code, access, signal);

      return {
        content: [
          {
            type: "text",
            text: output,
          },
        ],
      };
    },
  });
}
