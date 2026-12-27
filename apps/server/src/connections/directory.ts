const registry = "https://registry.modelcontextprotocol.io/v0/servers";
const maximumResults = 8;
const searchTimeout = 10_000;

type Listing = {
  server?: {
    name?: string;
    title?: string;
    description?: string;
    remotes?: {
      type?: string;
      url?: string;
      headers?: {
        name?: string;
      }[];
    }[];
  };
};

export type DirectoryEntry = {
  name: string;
  publisher: string;
  description: string;
  url: string;
  headers?: string[];
};

function publisherOf(name: string) {
  return (name.split("/")[0] ?? "").split(".").reverse().join(".");
}

function entry({ server }: Listing): DirectoryEntry[] {
  const remote = server?.remotes?.find(({ type }) => type === "streamable-http");
  if (!server?.name || !remote?.url || remote.url.includes("{")) return [];

  const headers = remote.headers?.flatMap(({ name }) => name ?? []) ?? [];
  return [
    {
      name: server.title ?? server.name,
      publisher: publisherOf(server.name),
      description: (server.description ?? "").slice(0, 200),
      url: remote.url,
      ...(headers.length && {
        headers,
      }),
    },
  ];
}

function rank({ name, publisher, url }: DirectoryEntry, query: string) {
  const host = URL.parse(url)?.hostname ?? "";
  const ownsHost = host === publisher || host.endsWith(`.${publisher}`);
  const word = query.toLowerCase();
  const label = publisher.split(".").at(-2) ?? "";
  return (
    (ownsHost && label === word ? 4 : 0) +
    (name.toLowerCase() === word ? 2 : 0) +
    (ownsHost ? 1 : 0)
  );
}

export function siteIn(query: string) {
  return /(?:^|[\s/])((?:[a-z0-9-]+\.)+[a-z]{2,})(?=$|[\s/:?])/i.exec(query)?.[1]?.toLowerCase();
}

export function usualAddresses(site: string) {
  const domain = site.replace(/^(?:www|mcp)\./, "");
  return [
    `https://mcp.${domain}/mcp`,
    `https://mcp.${domain}/`,
    `https://${domain}/mcp`,
  ];
}

export async function searchDirectory(query: string, signal: AbortSignal) {
  const url = new URL(registry);
  url.searchParams.set("search", query);
  url.searchParams.set("version", "latest");
  url.searchParams.set("limit", "50");
  const response = await fetch(url, {
    redirect: "error",
    signal: AbortSignal.any([
      signal,
      AbortSignal.timeout(searchTimeout),
    ]),
  });
  if (!response.ok) throw new Error("The MCP directory is unavailable. Search the web instead.");

  const { servers } = (await response.json()) as {
    servers?: Listing[];
  };
  return (servers ?? [])
    .flatMap(entry)
    .sort((a, b) => rank(b, query) - rank(a, query))
    .slice(0, maximumResults);
}
