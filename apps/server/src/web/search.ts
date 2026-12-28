import { publicPage } from "./download.ts";
import type { ExaResult } from "./exa.js";

export const refusal = "Exa search rate limit reached";

export function refusedSearch() {
  return new Error(`${refusal}. Try again later.`);
}

export function unavailableSearch() {
  return new Error("Exa search unavailable. Try again later.");
}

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

export function searchResults(pages: readonly ExaResult[] = []) {
  const results = pages.flatMap(result).slice(0, 6);
  if (!results.length) {
    throw new Error("No readable search results. Try different keywords.");
  }

  return results;
}

export type SearchResults = ReturnType<typeof searchResults>;

export type SearchRequest = {
  id: number;
  query: string;
};

export type SearchAnswer = {
  id: number;
  results?: SearchResults;
  error?: string;
};

export async function searchPages(query: string, signal: AbortSignal) {
  process.env.PI_CODING_AGENT_DIR = "/dev/null";
  delete process.env.EXA_API_KEY;
  const exa = await import("./exa.js");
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
        throw refusedSearch();
      }
      if (message === "Request limit reached") {
        throw error;
      }
      throw unavailableSearch();
    });

  return searchResults(response.inlineContent);
}
