import { readFileSync } from "node:fs";
import {
  type CodemodeTool,
  InlineCodemodeSandbox,
  loadQuickJSWasm,
} from "@earendil-works/pi-codemode";
import { download, publicPage } from "./download.ts";

const maximumOutput = 12_000;
let remaining = 3;

function consume() {
  if (--remaining < 0) {
    throw new Error("Request limit reached");
  }
}

function argument(args: unknown, key: string, limit: number) {
  consume();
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

function fragments(value: unknown) {
  if (!Array.isArray(value)) {
    return "";
  }

  return value
    .map((part) => (typeof part?.value === "string" ? part.value : ""))
    .join("")
    .slice(0, 600);
}

async function lookup(query: string, signal: AbortSignal) {
  const url = new URL("https://api.mwmbl.org/search/");
  url.searchParams.set("s", query);
  const { text } = await download(url, 512_000, signal, consume);
  const results: unknown = JSON.parse(text);
  if (!Array.isArray(results)) {
    throw new Error("Search unavailable");
  }

  return results.flatMap((page) => {
    if (typeof page?.url !== "string" || page.url.length > 2048) {
      return [];
    }

    try {
      return [
        {
          url: publicPage(page.url).href,
          title: fragments(page.title),
          text: fragments(page.extract),
        },
      ];
    } catch {
      return [];
    }
  });
}

const search: CodemodeTool = {
  name: "search",
  async execute(args, { signal }) {
    const query = argument(args, "query", 300);
    const keywords = query
      .split(/[\s,?!]+/)
      .filter(
        (word) =>
          word && !/^(a|an|the|of|for|in|on|is|what(['’]s)?|now|today|latest|current)$/i.test(word),
      )
      .slice(0, 2);
    const shorter = keywords.join(" ");
    const matches = (page: { title: string }) =>
      keywords.every((word) => page.title.toLowerCase().includes(word.toLowerCase()));

    let pages = await lookup(query, signal);
    if (remaining > 0 && keywords.length === 2 && shorter !== query && !pages.some(matches)) {
      consume();
      const retry = await lookup(shorter, signal);
      if (!pages.length || retry.some(matches)) {
        pages = retry;
      }
    }

    if (!pages.length) {
      throw new Error("No readable search results. Try different keywords.");
    }

    return pages.sort((a, b) => Number(matches(b)) - Number(matches(a))).slice(0, 6);
  },
};

const read: CodemodeTool = {
  name: "read",
  async execute(args, { signal }) {
    const page = argument(args, "url", 2048);
    const { text, type, url } = await download(new URL(page), 2_000_000, signal, consume);
    if (type === "text/html" || type === "application/xhtml+xml") {
      const { article } = await import("./article.ts");
      return article(text, url).slice(0, maximumOutput);
    }

    return text.slice(0, maximumOutput);
  },
};

async function run(code: string) {
  const sandbox = new InlineCodemodeSandbox({
    wasm: await loadQuickJSWasm(),
    tools: [
      search,
      read,
    ],
    interruptBudget: 10000,
    memoryLimitBytes: 8 * 1024 * 1024,
    timeoutMs: 15_000,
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
const result = await run(input.code);
process.stdout.write(result.slice(0, maximumOutput));
