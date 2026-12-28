import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  type CodemodeTool,
  InlineCodemodeSandbox,
  loadQuickJSWasm,
} from "@earendil-works/pi-codemode";
import quickjs from "quickjs-wasi/quickjs.wasm" with { type: "file" };
import {
  countRequest,
  download,
  downloadIcon,
  downloadLinkPictures,
  downloadPicture,
  searchRequest,
} from "./download.ts";
import {
  type SearchAnswer,
  type SearchRequest,
  type SearchResults,
  searchPages,
} from "./search.ts";

const maximumPage = 30_000;
const maximumOutput = 50_000;
globalThis.fetch = Object.assign(searchRequest, globalThis.fetch);

function argument(args: unknown, key: string, limit: number) {
  if (
    args &&
    typeof args === "object" &&
    Object.keys(args).length === 1 &&
    Object.hasOwn(args, key)
  ) {
    const value = Reflect.get(args, key);
    if (typeof value === "string" && value.trim() && value.length <= limit) {
      return value.trim();
    }
  }

  throw new Error(`Provide a single ${key} of at most ${limit} characters`);
}

let asked = 0;

function askServer(query: string) {
  countRequest();
  const id = ++asked;
  return new Promise<SearchResults>((resolve, reject) => {
    function receive(answer: SearchAnswer) {
      if (answer.id !== id) return;

      process.off("message", receive);
      if (answer.results) resolve(answer.results);
      else reject(new Error(answer.error));
    }

    process.on("message", receive);
    process.send?.({
      id,
      query,
    } satisfies SearchRequest);
  });
}

const search: CodemodeTool = {
  name: "search",
  async execute(args, { signal }) {
    const query = argument(args, "query", 300);
    return process.connected ? askServer(query) : searchPages(query, signal);
  },
};

const read: CodemodeTool = {
  name: "read",
  async execute(args, { signal }) {
    const page = argument(args, "url", 2048);
    const { text, type, url } = await download(page, 2_000_000, signal);
    if (type === "text/html" || type === "application/xhtml+xml") {
      const { article } = await import("./article.ts");
      return article(text, url).slice(0, maximumPage);
    }

    return text.slice(0, maximumPage);
  },
};

async function run(code: string) {
  const sandbox = new InlineCodemodeSandbox({
    wasm: await loadQuickJSWasm(fileURLToPath(new URL(quickjs, import.meta.url))),
    tools: [
      search,
      read,
    ],
    interruptBudget: 10000,
    memoryLimitBytes: 8 * 1024 * 1024,
    timeoutMs: 40_000,
  });

  try {
    const result = await sandbox.execute(code);
    if (!result.ok) {
      process.exitCode = 1;
      return `Web task failed: ${result.error.message}`;
    }

    const output = result.output.flatMap((item) =>
      item.type === "text"
        ? [
            item.text,
          ]
        : [],
    );
    if (result.value !== undefined) {
      output.push(typeof result.value === "string" ? result.value : JSON.stringify(result.value));
    }

    return output.join("\n") || "No output. Return a value.";
  } finally {
    await sandbox.close();
  }
}

const input = JSON.parse(readFileSync(0, "utf8"));
if (typeof input.links === "string") {
  try {
    const found = await downloadLinkPictures(JSON.parse(input.links));
    const list = found.map(
      (picture) =>
        picture && {
          ...picture,
          bytes: picture.bytes.length,
        },
    );
    process.stdout.write(
      Buffer.concat([
        Buffer.from(`${JSON.stringify(list)}\n`),
        ...found.flatMap((picture) => picture?.bytes ?? []),
      ]),
    );
  } catch {
    process.exitCode = 1;
  }
} else if (typeof input.icon === "string") {
  try {
    process.stdout.write(await downloadIcon(input.icon));
  } catch {
    process.exitCode = 1;
  }
} else if (typeof input.picture === "string") {
  try {
    const { bytes, ...info } = await downloadPicture(input.picture);
    process.stdout.write(`${JSON.stringify(info)}\n`);
    process.stdout.write(bytes);
  } catch (error) {
    process.exitCode = 1;
    process.stdout.write(error instanceof Error ? error.message : "Picture unavailable");
  }
} else {
  const result = await run(input.code);
  process.stdout.write(result.slice(0, maximumOutput));
  if (process.connected) process.disconnect?.();
}
