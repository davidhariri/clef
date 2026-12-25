import { readFileSync } from "node:fs";
import { isIP } from "node:net";
import {
  type CodemodeTool,
  InlineCodemodeSandbox,
  loadQuickJSWasm,
} from "@earendil-works/pi-codemode";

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
    throw new Error(`Web service returned HTTP ${response.status}. Try another source.`);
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

async function lookup(query: string, signal: AbortSignal) {
  const url = new URL("https://api.mwmbl.org/search/");
  url.searchParams.set("s", query);
  const results: unknown = JSON.parse(await download(url, 512_000, signal));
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
          url: publicPage(page.url),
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
      remaining--;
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
    const page = publicPage(argument(args, "url", 2048));
    const text = await download(new URL(`https://r.jina.ai/${page}`), maximumOutput, signal);
    const [header = "", content] = text.split("Markdown Content:", 2);
    const status =
      header.match(/^Warning: Target URL returned error (\d{3})/im) ??
      header.match(/^Title: (404|504)\b.*(?:not found|time-?out)/im);
    if (status) {
      throw new Error(`Page returned HTTP ${status[1]}. Try another search result.`);
    }

    if (
      !(content ?? text).trim() ||
      /^Warning: .*\b(captcha|timed out|timeout)\b/im.test(header) ||
      /^Title: (Just a moment|Access denied|Attention required!.*Cloudflare|Gateway timeout)/im.test(
        header,
      )
    ) {
      throw new Error("Page blocked, timed out or empty. Try another search result.");
    }

    return text;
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
