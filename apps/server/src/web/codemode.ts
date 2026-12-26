import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { defineTool } from "@earendil-works/pi-durable";
import { photoLimit } from "./download.ts";

const worker = fileURLToPath(new URL("./worker.ts", import.meta.url));
let running = 0;

export function runWebTask(
  task: "code" | "photo",
  value: string,
  signal: AbortSignal,
): Promise<Buffer> {
  signal.throwIfAborted();
  if (running >= 3) {
    throw new Error("Internet access is busy. Try again later.");
  }

  running++;
  return new Promise<Buffer>((resolve, reject) => {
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
        encoding: "buffer",
        maxBuffer: task === "photo" ? photoLimit : 65_536,
      },
      (error, output) => {
        if (error?.code === 1 && output?.length && task === "code") {
          reject(new Error(output.toString()));
        } else if (error || !output?.length) {
          reject(new Error("Web request stopped or timed out"));
        } else {
          resolve(output);
        }
      },
    );

    child.stdin?.end(
      JSON.stringify({
        [task]: value,
      }),
    );
  }).finally(() => {
    running--;
  });
}

export function codeMode(permission: AbortSignal) {
  return defineTool({
    name: "codemode",
    description:
      'Run restricted JavaScript. Use return to provide results. Search: return await tools.search({query: "subject keywords"}) returns an array of {url,title,text}. Open a result: return await tools.read({url: "https://..."}) returns Markdown or plain text, not HTML. Three web requests maximum, including redirects and search retries. If Exa is rate limited, do not retry. No fetch, imports, DOM, filesystem, or secrets.',
    parameters: {
      type: "object",
      properties: {
        code: {
          type: "string",
          minLength: 1,
          maxLength: 4096,
        },
      },
      required: [
        "code",
      ],
      additionalProperties: false,
    },
    replay: "unsafe",
    async execute(
      input: {
        code: string;
      },
      _api,
      context,
    ) {
      const signal = context.abortSignal
        ? AbortSignal.any([
            permission,
            context.abortSignal,
          ])
        : permission;
      const output = await runWebTask("code", input.code, signal);

      return {
        content: [
          {
            type: "text",
            text: output.toString(),
          },
        ],
      };
    },
  });
}
