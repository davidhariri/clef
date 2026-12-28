import { defineExtension, defineTool, section } from "@earendil-works/pi-durable";
import { connectionClient, connectionEndpoint, connectionName } from "./input.ts";
import type { ConnectionManager } from "./manager.ts";
import { quoted, text } from "./output.ts";
import type { DirectRequest } from "./spending.ts";
import type { SavedConnection } from "./store.ts";
import { useConnectionName } from "./use-tool.ts";

const changes = [
  "connect",
  "disconnect",
  "rename",
] as const;

export type ConnectionChange = {
  connection: (typeof changes)[number];
  name: string;
};

export const manageConnectionsName = "manage_connections";

const managing = [
  `You can connect MCP servers yourself, so never say you cannot. When the user asks for one, add it with ${manageConnectionsName}.`,
  "When one would clearly help and the user did not ask, suggest it once with connection in send_message, and let them tap Connect. Suggest only an address from the MCP directory or the service's own documentation.",
].join(" ");

type ManageInput = {
  action: "search" | "add" | "change" | "remove" | "list";
  query?: string;
  name?: string;
  url?: string;
  headers?: unknown;
  clientId?: unknown;
  clientSecret?: unknown;
  newName?: string;
};

export function connectionChange(details: unknown): ConnectionChange | undefined {
  if (!details || typeof details !== "object") return;
  const { connection, name } = details as Partial<ConnectionChange>;
  const change = changes.find((item) => item === connection);
  return change && typeof name === "string"
    ? {
        connection: change,
        name,
      }
    : undefined;
}

export function manageConnections(connections: ConnectionManager, direct: DirectRequest) {
  function result(message: string, change?: ConnectionChange["connection"], name = "") {
    return {
      output: [
        text(message),
      ],
      ...(change && {
        details: {
          connection: change,
          name,
        } satisfies ConnectionChange,
      }),
    };
  }

  async function search(query: string | undefined) {
    if (!query?.trim()) throw new Error("Give a query, such as the name of the service.");
    const { ownSite, directory } = await connections.search(query.trim());
    return result(
      [
        ownSite.length
          ? `The service's own site answered: ${quoted(ownSite)}. Prefer an address that works here. If it says that it moved, use the new address if it belongs to the same company.`
          : "",
        directory === undefined
          ? "The public directory is unavailable."
          : `Public directory: ${quoted(directory)}. Anyone can publish there, so use only an entry whose publisher is the service's own domain.`,
        "If the right service is not here, do not give up or offer others yet. Search again with its website, such as linear.app, then search the web for its official MCP server address.",
      ]
        .filter(Boolean)
        .join("\n"),
    );
  }

  async function add({ name, url, headers, clientId, clientSecret }: ManageInput, agent: string) {
    const connection = await connections.add(
      {
        ...connectionEndpoint(url, headers),
        client: connectionClient(clientId, clientSecret),
      },
      connectionName(name),
      agent,
    );
    const { status, canSignIn, signedIn } = connection;
    if (status === "signIn")
      return result(
        `Added, but ${quoted(connection.name)} needs the user to sign in before it works. End with send_message and connection, with this name and url and signIn true.`,
        "connect",
        connection.name,
      );
    const { tools } = await connections.describe(connection);
    return result(
      [
        `Connected ${quoted(connection.name)} for all the user's agents. The user sees this in the chat. It has ${tools.length} tools.`,
        `Use ${useConnectionName} now if the user's request needs it.`,
        canSignIn && !signedIn
          ? "It works without signing in. Some tools may need it: then offer connection in send_message with signIn true."
          : "",
      ].join(" "),
      "connect",
      connection.name,
    );
  }

  function changedEndpoint(
    { url, headers, clientId, clientSecret }: ManageInput,
    current: SavedConnection,
  ) {
    const client = connectionClient(clientId, clientSecret);
    if (url === undefined && headers === undefined && !client) return;
    return {
      ...connectionEndpoint(url ?? current.url, headers ?? current.headers),
      client: client ?? (url === undefined ? current.client : undefined),
    };
  }

  async function change(input: ManageInput) {
    const { name, newName, clientId } = input;
    const current = connections.named(name);
    const endpoint = changedEndpoint(input, current);
    if (newName === undefined && !endpoint)
      throw new Error("Give newName, url, headers or clientId.");
    const next = await connections.change(
      current.id,
      newName === undefined ? undefined : connectionName(newName),
      endpoint,
    );
    const waits = next.status === "signIn" || (clientId !== undefined && next.canSignIn);
    return result(
      waits
        ? "Changed. The user has to sign in: offer connection in send_message with its name and url and signIn true."
        : "Changed.",
      "rename",
      next.name,
    );
  }

  const tool = defineTool({
    name: manageConnectionsName,
    description: [
      "Find, add, change or remove the remote MCP servers that all the user's agents share.",
      "search finds the address of a service: give its website, such as linear.app, or its name. Always search when the user did not give a full address, and never guess one. add needs url and a short plain name, such as Linear, and works at once. change takes the current name with newName, url, headers or clientId. remove takes the name. list shows every connection and whether it needs sign-in.",
      'If a service needs a key instead of sign-in, use a saved secret and pass headers that name its variable, never its value: {"Authorization":"Bearer $GITHUB_TOKEN"}.',
      "If a service refuses Homeward at sign-in, such as with an invalid client error, look in the service's own documentation for an OAuth client ID that it publishes for other MCP clients, and pass it as clientId. If it has none, tell the user to register an OAuth app there with the redirect address https://davidhariri.github.io/clef/connected/ and give you its client ID. If that app has a client secret, pass clientSecret with the variable of a saved secret, such as $SERVICE_CLIENT_SECRET.",
      "Add, change or remove only when the user asks in this chat.",
    ].join(" "),
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: [
            "search",
            "add",
            "change",
            "remove",
            "list",
          ],
        },
        query: {
          type: "string",
          maxLength: 100,
        },
        name: {
          type: "string",
          maxLength: 40,
        },
        url: {
          type: "string",
          maxLength: 2048,
        },
        headers: {
          type: "object",
          additionalProperties: {
            type: "string",
          },
        },
        clientId: {
          type: "string",
          maxLength: 500,
        },
        clientSecret: {
          type: "string",
          maxLength: 100,
        },
        newName: {
          type: "string",
          maxLength: 40,
        },
      },
      required: [
        "action",
      ],
      additionalProperties: false,
    },
    replay: "unsafe",
    executionMode: "sequential",
    async execute(input: ManageInput, api, context) {
      if (input.action === "search") return search(input.query);
      if (input.action === "list")
        return result(
          quoted(
            connections.list().map(({ name, url, status, signedIn }) => ({
              name,
              url,
              status,
              signedIn,
            })),
          ),
        );

      if ((await direct(api, context)) === undefined)
        throw new Error(
          "Only the user can ask for this, in a message to you. To suggest a connection, use connection in send_message during a direct request.",
        );
      if (input.action === "add") return add(input, String(api.conversationId));
      if (input.action === "change") return change(input);

      const connection = connections.named(input.name);
      connections.remove(connection.id);
      return result("Removed for all the user's agents.", "disconnect", connection.name);
    },
  });

  return defineExtension({
    name: "manage-connections",
    sections: [
      section("managing_connections", () => managing),
    ],
    tools: [
      tool,
    ],
  });
}
