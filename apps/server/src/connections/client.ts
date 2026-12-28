import {
  McpClient,
  McpError,
  type McpFetch,
  McpHttpError,
  McpSessionExpiredError,
  StreamableHttpTransport,
  type Tool,
} from "@earendil-works/pi-mcp";
import { McpOAuthAuthorizationRequiredError } from "@earendil-works/pi-mcp/oauth";
import manifest from "../../package.json" with { type: "json" };
import type { ConnectionSignIn } from "./sign-in.ts";
import type { SavedConnection } from "./store.ts";

type Session = {
  client: McpClient;
  tools: Tool[];
  instructions: string | undefined;
};

const connectTimeoutMs = 15_000;
const requestTimeoutMs = 60_000;
const idleTime = 5 * 60_000;
const maxMessageBytes = 4_000_000;

const withoutRedirects: McpFetch = (input, init) =>
  fetch(input, {
    ...init,
    redirect: "error",
  });

export function needsSignIn(error: unknown) {
  return (
    error instanceof McpOAuthAuthorizationRequiredError ||
    (error instanceof McpHttpError && error.status === 401)
  );
}

export function connectionClients(
  signIn: Pick<ConnectionSignIn, "provider">,
  headersFor: (connection: SavedConnection) => Record<string, string>,
) {
  const sessions = new Map<string, Promise<Session>>();
  const timers = new Map<string, NodeJS.Timeout>();

  async function open(connection: SavedConnection): Promise<Session> {
    const headers = headersFor(connection);
    const client = new McpClient({
      name: "Homeward",
      version: manifest.version,
      connectTimeoutMs,
      requestTimeoutMs,
    });
    try {
      await client.connect(
        new StreamableHttpTransport({
          url: connection.url,
          headers,
          fetch: withoutRedirects,
          openGetStream: false,
          maxMessageBytes,
          ...(!Object.keys(headers).length && {
            authProvider: signIn.provider(connection),
          }),
        }),
      );
      return {
        client,
        tools: await client.listTools(),
        instructions: client.instructions,
      };
    } catch (error) {
      await client.close().catch(() => undefined);
      throw error;
    }
  }

  function drop(id: string) {
    clearTimeout(timers.get(id));
    timers.delete(id);
    const session = sessions.get(id);
    sessions.delete(id);
    void session?.then(({ client }) => client.close()).catch(() => undefined);
  }

  async function session(connection: SavedConnection) {
    const { id } = connection;
    clearTimeout(timers.get(id));
    timers.set(id, setTimeout(drop, idleTime, id).unref());

    const current = sessions.get(id) ?? open(connection);
    sessions.set(id, current);
    try {
      return await current;
    } catch (error) {
      if (sessions.get(id) === current) drop(id);
      throw error;
    }
  }

  async function run<T>(
    connection: SavedConnection,
    work: (session: Session) => Promise<T>,
  ): Promise<T> {
    try {
      return await work(await session(connection));
    } catch (error) {
      if (!(error instanceof McpError)) drop(connection.id);
      if (!(error instanceof McpSessionExpiredError)) throw error;
      return work(await session(connection));
    }
  }

  return {
    async probe(connection: SavedConnection) {
      const { client } = await open(connection);
      await client.close().catch(() => undefined);
    },
    describe: (connection: SavedConnection) =>
      run(connection, async ({ tools, instructions }) => ({
        tools,
        instructions,
      })),
    call: (
      connection: SavedConnection,
      tool: string,
      input: Record<string, unknown>,
      signal: AbortSignal,
    ) =>
      run(connection, ({ client }) =>
        client.callTool(tool, input, {
          signal,
        }),
      ),
    drop,
    close() {
      for (const id of Array.from(sessions.keys())) drop(id);
    },
  };
}
