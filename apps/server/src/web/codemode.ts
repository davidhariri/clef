import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { defineTool } from "@earendil-works/pi-durable";
import { iconLimit, pictureLimit } from "./download.ts";

const worker = fileURLToPath(new URL("./worker", import.meta.url));
const outputLimits = {
  code: 200_000,
  links: pictureLimit,
  picture: pictureLimit + 1024,
  icon: iconLimit,
};
let running = 0;

export const cardsReminder =
  "If you suggest any of these products, places or articles to the user, answer with one send_message: a short text with your pick and why, and links with the url, imageUrl, title and description of up to 5. Do not list them in the text.";

export function runWebTask(
  task: keyof typeof outputLimits,
  value: string,
  signal: AbortSignal,
): Promise<Buffer> {
  signal.throwIfAborted();
  const share = task === "icon" ? 0 : 1;
  if (share && running >= 3) {
    throw new Error("Internet access is busy. Try again later.");
  }

  running += share;
  return new Promise<Buffer>((resolve, reject) => {
    const child = execFile(
      process.execPath,
      [
        "--no-env-file",
        "--no-install",
        worker,
      ],
      {
        env: {},
        signal,
        timeout: 45_000,
        killSignal: "SIGKILL",
        encoding: "buffer",
        maxBuffer: outputLimits[task],
      },
      (error, output) => {
        if (error?.code === 1 && output?.length) {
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
    running -= share;
  });
}

export function codeMode(permission: AbortSignal) {
  return defineTool({
    name: "codemode",
    description:
      'Run restricted JavaScript. Use return to provide results. Search: return await tools.search({query: "subject keywords"}) returns an array of {url,title,text}. Open a result: return await tools.read({url: "https://..."}) returns Markdown or plain text, not HTML. Ten web requests maximum, including redirects and search retries. A page is cut at 30,000 characters and the whole result at 50,000. If Exa is rate limited, do not retry. No fetch, imports, DOM, filesystem, or secrets.',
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
        output: [
          {
            type: "text",
            text: output.toString(),
          },
          ...(output.includes("https://")
            ? [
                {
                  type: "text" as const,
                  text: cardsReminder,
                },
              ]
            : []),
        ],
      };
    },
  });
}
