import { readFileSync } from "node:fs";
import { isIP } from "node:net";
import {
  type CodemodeTool,
  InlineCodemodeSandbox,
  loadQuickJSWasm,
} from "@earendil-works/pi-codemode";
import type { Permissions } from "./index.ts";

const maximumOutput = 12_000;
let remaining = 3;

function argument(args: unknown, key: string, limit: number) {
  if (--remaining < 0) {
    throw new Error("Request limit reached");
  }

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

function publicPage(value: string) {
  const url = new URL(value);
  const host = url.hostname.replace(/\.$/, "");
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    isIP(host) ||
    !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host) ||
    /(?:^|\.)(?:localhost|local|internal|home|lan|arpa|onion|test|invalid|ts\.net)$/.test(host)
  ) {
    throw new Error("Use a public HTTPS page without credentials or a custom port");
  }

  url.hash = "";
  return url.href;
}

async function download(url: URL, limit: number, signal: AbortSignal) {
  const response = await fetch(url, {
    signal: AbortSignal.any([
      signal,
      AbortSignal.timeout(10_000),
    ]),
    redirect: "error",
    credentials: "omit",
  });
  if (!response.ok || !response.body) {
    throw new Error("Web service unavailable");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let result = "";
  try {
    while (result.length < limit) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }

      result += decoder.decode(value.subarray(0, limit * 4), {
        stream: true,
      });
    }
  } finally {
    await reader.cancel();
  }

  return (result + decoder.decode()).slice(0, limit);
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

const search: CodemodeTool = {
  name: "search",
  async execute(args, { signal }) {
    const url = new URL("https://api.mwmbl.org/search/");
    url.searchParams.set("s", argument(args, "query", 300));
    const results: unknown = JSON.parse(await download(url, 512_000, signal));
    if (!Array.isArray(results)) {
      throw new Error("Search unavailable");
    }

    return results.slice(0, 6).flatMap((page) => {
      if (typeof page?.url !== "string" || !/^https?:\/\//.test(page.url)) {
        return [];
      }

      return [
        {
          url: page.url.slice(0, 2048),
          title: fragments(page.title),
          text: fragments(page.extract),
        },
      ];
    });
  },
};

const read: CodemodeTool = {
  name: "read",
  async execute(args, { signal }) {
    const page = publicPage(argument(args, "url", 2048));
    return download(new URL(`https://r.jina.ai/${page}`), maximumOutput, signal);
  },
};

async function run(code: string, access: Permissions) {
  const tools = [];
  if (access.webSearch === true) {
    tools.push(search);
  }
  if (access.webRead === true) {
    tools.push(read);
  }

  const sandbox = new InlineCodemodeSandbox({
    wasm: await loadQuickJSWasm(),
    tools,
    interruptBudget: 10000,
    memoryLimitBytes: 8 * 1024 * 1024,
    timeoutMs: 15_000,
  });

  try {
    const result = await sandbox.execute(code);
    if (!result.ok) {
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
const result = await run(input.code, input.access);
process.stdout.write(result.slice(0, maximumOutput));
