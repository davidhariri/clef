import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { defineTool } from "@earendil-works/pi-durable";

const worker = fileURLToPath(new URL("./worker.ts", import.meta.url));
let running = 0;

function execute(code: string, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  if (running >= 3) {
    throw new Error("Internet access is busy. Try again later.");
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
        if (error?.code === 1 && output) {
          reject(new Error(output));
        } else if (error || !output) {
          reject(new Error("Web request stopped or timed out"));
        } else {
          resolve(output);
        }
      },
    );

    child.stdin?.end(
      JSON.stringify({
        code,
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
      const output = await execute(input.code, signal);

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
