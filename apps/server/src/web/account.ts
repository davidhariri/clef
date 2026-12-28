import type { ConnectionManager } from "../connections/index.ts";
import { HttpError } from "../http/index.ts";
import { refusedSearch, searchResults, unavailableSearch } from "./search.ts";

const tool = "web_search_advanced_exa";

export const searchAccount = {
  name: "Exa",
  url: `https://mcp.exa.ai/mcp?login&tools=${tool}`,
};

function signedIn(connections: ConnectionManager) {
  return connections
    .list()
    .find(
      ({ url, signedIn, status }) => url === searchAccount.url && signedIn && status === "ready",
    );
}

function failure(reason: string) {
  if (/credit|payment|budget|402/i.test(reason))
    return new Error("The Exa account has no searches left. Tell the user to check it with Exa.");
  return /rate limit|429/i.test(reason) ? refusedSearch() : unavailableSearch();
}

function pages(text: string) {
  try {
    const { results } = JSON.parse(text);
    return Array.isArray(results) ? results : [];
  } catch {
    return [];
  }
}

export function accountSearch(connections: ConnectionManager) {
  const account = signedIn(connections);
  if (!account) return;

  return async (query: string, signal: AbortSignal) => {
    const answer = await connections
      .call(
        account,
        tool,
        {
          query,
          type: "auto",
          numResults: 6,
          textMaxCharacters: 600,
        },
        AbortSignal.any([
          signal,
          AbortSignal.timeout(10_000),
        ]),
      )
      .catch((error: unknown) => {
        if (error instanceof HttpError) throw error;
        throw failure(error instanceof Error ? error.message : "");
      });
    const text = answer.content
      .flatMap((part) => (part.type === "text" ? part.text : []))
      .join("\n");
    if (answer._meta?.["ai.exa/rateLimited"] === true) throw refusedSearch();
    if (answer.isError) throw failure(text);

    return searchResults(
      pages(text).map((page) => ({
        url: page?.url,
        title: page?.title,
        content: page?.text,
      })),
    );
  };
}

export function signInOffer(connections: ConnectionManager) {
  if (!connections.canSignIn || signedIn(connections)) return;

  const { name, url } = searchAccount;
  return `Searches without an account are limited. If the user is waiting for this and has not declined it, tell them, and offer connection in send_message with name ${name}, url ${url}, reason Free account, more searches, and signIn true. After they sign in, you can search again.`;
}
