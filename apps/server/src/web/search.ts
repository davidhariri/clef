import { publicPage } from "./download.ts";

type ExaResult = {
  url: string;
  title: string;
  content: string;
};
type Exa = {
  searchWithExa(
    query: string,
    options: {
      numResults: number;
      includeContent: true;
      signal: AbortSignal;
    },
  ): Promise<{
    inlineContent?: ExaResult[];
  }>;
};

function result(page: ExaResult) {
  if (
    typeof page?.url !== "string" ||
    typeof page.title !== "string" ||
    typeof page.content !== "string"
  ) {
    return [];
  }

  try {
    return [
      {
        url: publicPage(page.url).href,
        title: page.title.slice(0, 300),
        text: page.content.trim().slice(0, 600),
      },
    ];
  } catch {
    return [];
  }
}

export async function searchPages(query: string, signal: AbortSignal) {
  process.env.PI_CODING_AGENT_DIR = "/dev/null";
  delete process.env.EXA_API_KEY;
  const exa: Exa = await import(import.meta.resolve("pi-web-access/exa.ts"));
  const deadline = AbortSignal.any([
    signal,
    AbortSignal.timeout(10_000),
  ]);
  const response = await exa
    .searchWithExa(query, {
      numResults: 6,
      includeContent: true,
      signal: deadline,
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : "";
      if (/rate limit|429/i.test(message)) {
        throw new Error("Exa search rate limit reached. Try again later.");
      }
      if (message === "Request limit reached") {
        throw error;
      }
      throw new Error("Exa search unavailable. Try again later.");
    });

  const results = response.inlineContent?.flatMap(result).slice(0, 6);
  if (!results?.length) {
    throw new Error("No readable search results. Try different keywords.");
  }

  return results;
}
