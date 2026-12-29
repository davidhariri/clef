import { randomUUID } from "node:crypto";
import { type CallToolResult, McpHttpError } from "@earendil-works/pi-mcp";
import { HttpError } from "../http/index.ts";
import type { SecretStore } from "../secrets/index.ts";
import { searchAccount } from "../web/index.ts";
import { connectionClients, needsSignIn } from "./client.ts";
import { searchDirectory, siteIn, usualAddresses } from "./directory.ts";
import type { ConnectionClient, ConnectionOffer } from "./input.ts";
import { connectionSignIn } from "./sign-in.ts";
import {
  type ConnectionStatus,
  connectionStore,
  type SavedConnection,
  signInDisabled,
} from "./store.ts";

export type Endpoint = {
  url: string;
  headers?: Record<string, string>;
  client?: ConnectionClient | undefined;
};

export type ConnectionOptions = {
  directory: string;
  agents: string[];
  secrets: Pick<SecretStore, "forCommand" | "vault">;
  internet: (agent: string | undefined) => AbortSignal;
};

const askTimeout = 6000;

const unsaved = {
  headers: {},
  status: "ready",
  canSignIn: false,
  signedIn: false,
  signIn: "",
} satisfies Partial<SavedConnection>;

function serviceMessage(body: string) {
  try {
    const message: unknown = JSON.parse(body).error.message;
    return typeof message === "string" ? message : undefined;
  } catch {
    return;
  }
}

function unreachable(error: unknown) {
  const reason = error instanceof Error ? error.message.slice(0, 200) : "";
  return new HttpError(
    502,
    "connection_failed",
    `Could not connect. Check that this is the address of a remote MCP server. ${reason}`.trim(),
  );
}

export function openConnections({ directory, agents, secrets, internet }: ConnectionOptions) {
  const store = connectionStore(directory, secrets.vault, agents, searchAccount.url);
  const signIn = connectionSignIn(store, resolve);
  const clients = connectionClients(signIn, ({ agent, headers }) => resolveHeaders(agent, headers));

  function resolve(agent: string | undefined, template: string) {
    const values = agent ? secrets.forCommand(agent, template) : {};
    return template.replace(/\$\{?(\w+)\}?/g, (_, variable: string) => {
      const secret = values[variable];
      if (secret === undefined)
        throw new HttpError(400, "missing_secret", `There is no saved secret ${variable}`);
      return secret.trim();
    });
  }

  function resolveHeaders(agent: string | undefined, headers: Record<string, string>) {
    return Object.fromEntries(
      Object.entries(headers).map(([name, template]) => [
        name,
        resolve(agent, template),
      ]),
    );
  }

  function required(id: string) {
    const connection = store.find(id);
    if (!connection)
      throw new HttpError(404, "connection_not_found", "Reload the connections and try again");
    return connection;
  }

  function named(agent: string, name = "") {
    const connections = store.list(agent);
    const connection = connections.find((item) => item.name.toLowerCase() === name.toLowerCase());
    if (connection) return connection;
    throw new HttpError(
      404,
      "connection_not_found",
      connections.length
        ? `No connection has that name. Connected: ${connections.map((item) => item.name).join(", ")}`
        : "Nothing is connected yet",
    );
  }

  function saved(agent: string, offer: ConnectionOffer): ConnectionOffer {
    const connections = store.list(ownerOf(agent, offer.url));
    const host = new URL(offer.url).host;
    const match =
      connections.find(({ name }) => name.toLowerCase() === offer.name.toLowerCase()) ??
      (offer.signIn && connections.find(({ url }) => new URL(url).host === host));
    return match
      ? {
          ...offer,
          name: match.name,
          url: match.url,
        }
      : offer;
  }

  async function ask(url: string) {
    const connection: SavedConnection = {
      ...unsaved,
      id: randomUUID(),
      name: url,
      url,
    };
    try {
      await Promise.race([
        clients.probe(connection),
        Bun.sleep(askTimeout).then(() => {
          throw new Error("No answer");
        }),
      ]);
      return {
        url,
        works: true,
      };
    } catch (error) {
      if (needsSignIn(error))
        return {
          url,
          works: true,
          needsSignIn: true,
        };
      const says = error instanceof McpHttpError && serviceMessage(error.body);
      return says
        ? {
            url,
            says: says.slice(0, 300),
          }
        : undefined;
    }
  }

  async function probed(connection: SavedConnection): Promise<ConnectionStatus> {
    try {
      await clients.probe(connection);
      return "ready";
    } catch (error) {
      if (error instanceof HttpError) throw error;
      if (!needsSignIn(error)) throw unreachable(error);
      return "signIn";
    }
  }

  async function check(connection: SavedConnection): Promise<{
    status: ConnectionStatus;
    canSignIn: boolean;
  }> {
    internet(connection.agent);
    const usesKey = Object.keys(connection.headers).length > 0;
    const status = await probed(connection);
    const offersSignIn = !usesKey && (await signIn.offered(connection));
    if (status === "signIn" && offersSignIn && !store.canSeal) throw signInDisabled();

    const canSignIn = offersSignIn && store.canSeal;
    if (status === "signIn" && !canSignIn)
      throw new HttpError(
        502,
        "key_required",
        usesKey
          ? "The service did not accept this key"
          : "This service needs a key. Save it as a secret and pass a header that names its variable.",
      );
    return {
      status,
      canSignIn,
    };
  }

  async function used<T>(connection: SavedConnection, work: () => Promise<T>): Promise<T> {
    try {
      const result = await work();
      if (connection.status !== "ready") store.setStatus(connection.id, "ready");
      return result;
    } catch (error) {
      if (!needsSignIn(error)) throw error;

      store.setStatus(connection.id, connection.canSignIn ? "signIn" : "error");
      throw new HttpError(
        401,
        "sign_in_required",
        connection.canSignIn
          ? `${connection.name} needs the user to sign in. Offer connection in send_message with its name and url and signIn true.`
          : `${connection.name} no longer accepts its key.`,
      );
    }
  }

  async function signedIn(connection: SavedConnection) {
    const { id } = connection;
    clients.drop(id);
    try {
      await clients.probe(connection);
      store.setStatus(id, "ready");
    } catch (error) {
      store.setStatus(id, needsSignIn(error) ? "signIn" : "error");
    }
    return required(id);
  }

  function ownerOf(agent: string | undefined, url: string) {
    if (url === searchAccount.url) return;
    if (!agent)
      throw new HttpError(400, "invalid_connection", "Choose an agent for the connection");
    return agent;
  }

  function at(agent: string | undefined, url: string) {
    return store.list(agent).find((connection) => connection.url === url);
  }

  return {
    canSignIn: store.canSeal,
    list: store.list,
    required,
    named,
    saved,
    async add(
      requester: string | undefined,
      { url, headers = {}, client }: Endpoint,
      name: string,
    ) {
      const agent = ownerOf(requester, url);
      const existing = at(agent, url);
      if (existing) return existing;

      store.checkName(agent, name);
      const connection: SavedConnection = {
        ...unsaved,
        id: randomUUID(),
        agent,
        name,
        url,
        headers,
        client,
      };
      store.add({
        ...connection,
        ...(await check(connection)),
      });
      return required(connection.id);
    },
    async change(id: string, name: string | undefined, endpoint?: Endpoint) {
      const connection = required(id);
      const { agent } = connection;
      if (name !== undefined) store.checkName(agent, name, id);
      if (endpoint) {
        const { url, headers = {}, client } = endpoint;
        if (at(agent, url) && url !== connection.url)
          throw new HttpError(409, "duplicate_connection", "This address is already connected");
        const next = {
          url,
          headers,
          client,
        };
        const checked = await check({
          ...connection,
          ...next,
          id: randomUUID(),
          signIn: unsaved.signIn,
        });
        clients.drop(id);
        signIn.forget(id);
        store.setEndpoint(id, {
          ...next,
          ...checked,
        });
      }
      if (name !== undefined) store.rename(id, name);
      return required(id);
    },
    remove(id: string) {
      required(id);
      clients.drop(id);
      signIn.forget(id);
      store.remove(id);
    },
    forget(agent: string) {
      for (const { id } of store.list(agent)) {
        clients.drop(id);
        signIn.forget(id);
      }
      store.forget(agent);
    },
    async startSignIn(id: string, approved: (connection: SavedConnection) => void) {
      const connection = required(id);
      const allowed = internet(connection.agent);
      await clients.probe(connection).catch(() => undefined);
      const page = await signIn.start(connection, allowed, async () =>
        approved(await signedIn(connection)),
      );
      if (!page) {
        clients.drop(id);
        store.setStatus(id, "ready");
      }
      return page;
    },
    async finishSignIn(id: string, callback: string) {
      const connection = required(id);
      internet(connection.agent);
      await signIn.finish(connection, callback);
      return signedIn(connection);
    },
    async signOut(id: string) {
      required(id);
      clients.drop(id);
      signIn.forget(id);
      store.clearCredentials(id);
      const { status } = await check(required(id)).catch(() => ({
        status: "signIn" as const,
      }));
      store.setStatus(id, status);
      return required(id);
    },
    async search(agent: string, query: string) {
      const permission = internet(agent);
      const site = siteIn(query);
      const word = site?.replace(/^(?:www|mcp)\./, "").split(".")[0];
      const [listed, answers] = await Promise.all([
        searchDirectory(word ?? query, permission).catch(() => undefined),
        Promise.all((site ? usualAddresses(site) : []).map(ask)),
      ]);
      return {
        ownSite: answers.flatMap((answer) => answer ?? []),
        directory: listed,
      };
    },
    describe(connection: SavedConnection) {
      internet(connection.agent);
      return used(connection, () => clients.describe(connection));
    },
    call(
      connection: SavedConnection,
      tool: string,
      input: Record<string, unknown>,
      signal?: AbortSignal,
    ): Promise<CallToolResult> {
      const allowed = internet(connection.agent);
      return used(connection, () =>
        clients.call(
          connection,
          tool,
          input,
          signal
            ? AbortSignal.any([
                allowed,
                signal,
              ])
            : allowed,
        ),
      );
    },
    close() {
      signIn.close();
      clients.close();
      store.close();
    },
  };
}

export type ConnectionManager = ReturnType<typeof openConnections>;
