import { type ChildProcess, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { Context } from "@earendil-works/chord";
import { defineTool, type ToolExecutionApi } from "@earendil-works/pi-durable";
import type { ConnectionManager } from "../connections/index.ts";
import type { Wall } from "../wall/index.ts";
import { accountSearch, signInOffer } from "./account.ts";
import { iconLimit, pictureLimit } from "./download.ts";
import { refusal, type SearchAnswer, type SearchRequest, type SearchResults } from "./search.ts";

const worker = fileURLToPath(new URL("./worker", import.meta.url));
const outputLimits = {
  code: 200_000,
  links: pictureLimit,
  picture: pictureLimit + 1024,
  icon: iconLimit,
};
const stopped = "Web request stopped or timed out";
let running = 0;

export const cardsReminder =
  "If you suggest any of these products, places or articles to the user, answer with one send_message: a short text with your pick and why, and links with the url, imageUrl, title and description of up to 5. Do not list them in the text.";

type Search = (query: string, signal: AbortSignal) => Promise<SearchResults>;

function answerSearches(child: ChildProcess, search: Search, signal: AbortSignal) {
  child.on("message", async ({ id, query }: SearchRequest) => {
    const answer: SearchAnswer = await search(query, signal).then(
      (results) => ({
        id,
        results,
      }),
      (error: unknown) => ({
        id,
        error: error instanceof Error ? error.message : "Search failed",
      }),
    );
    if (child.connected) child.send(answer);
  });
}

export type RunWebTask = ReturnType<typeof webTasks>;

export function webTasks(isolate: Wall["isolate"]) {
  const [program = "", ...args] = isolate([
    process.execPath,
    "--no-env-file",
    "--no-install",
    worker,
  ]);
  return (
    task: keyof typeof outputLimits,
    value: string,
    signal: AbortSignal,
    search?: Search,
  ): Promise<Buffer> => runWebTask(program, args, task, value, signal, search);
}

function runWebTask(
  program: string,
  args: string[],
  task: keyof typeof outputLimits,
  value: string,
  signal: AbortSignal,
  search?: Search,
): Promise<Buffer> {
  signal.throwIfAborted();
  const share = task === "icon" ? 0 : 1;
  if (share && running >= 3) {
    throw new Error("Internet access is busy. Try again later.");
  }

  running += share;
  return new Promise<Buffer>((resolve, reject) => {
    const child = spawn(program, args, {
      env: {},
      signal,
      timeout: 45_000,
      killSignal: "SIGKILL",
      stdio: [
        "pipe",
        "pipe",
        "ignore",
        ...(search
          ? [
              "ipc" as const,
            ]
          : []),
      ],
    });
    const parts: Buffer[] = [];
    let bytes = 0;
    child.stdout?.on("data", (part: Buffer) => {
      bytes += part.length;
      if (bytes > outputLimits[task]) child.kill("SIGKILL");
      else parts.push(part);
    });
    child.on("error", () => reject(new Error(stopped)));
    child.on("close", (code) => {
      const output = Buffer.concat(parts);
      if (code === 0 && output.length) resolve(output);
      else reject(new Error(code === 1 && output.length ? output.toString() : stopped));
    });
    if (search) answerSearches(child, search, signal);

    child.stdin?.end(
      JSON.stringify({
        [task]: value,
      }),
    );
  }).finally(() => {
    running -= share;
  });
}

export const codeModeName = "codemode";

export function codeMode(
  permit: (api: ToolExecutionApi, context: Context) => Promise<AbortSignal>,
  connections: () => ConnectionManager,
  runWebTask: RunWebTask,
) {
  return defineTool({
    name: codeModeName,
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
      api,
      context,
    ) {
      const permission = await permit(api, context);
      const signal = context.abortSignal
        ? AbortSignal.any([
            permission,
            context.abortSignal,
          ])
        : permission;
      const offer = signInOffer(connections());
      const output = await runWebTask(
        "code",
        input.code,
        signal,
        accountSearch(connections()),
      ).catch((error: Error) => {
        throw offer && error.message.includes(refusal)
          ? new Error(`${error.message}\n${offer}`)
          : error;
      });

      return {
        output: [
          {
            type: "text",
            text: output.toString(),
          },
          ...(offer && output.includes(refusal)
            ? [
                {
                  type: "text" as const,
                  text: offer,
                },
              ]
            : []),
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
