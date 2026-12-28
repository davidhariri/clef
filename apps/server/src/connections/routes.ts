import type { IncomingMessage, ServerResponse } from "node:http";
import { HttpError, readJson, sendIcon, sendJson } from "../http/index.ts";
import { searchAccount } from "../web/index.ts";
import { connectionEndpoint, connectionName, connectionSite } from "./input.ts";
import type { ConnectionManager } from "./manager.ts";
import type { SavedConnection } from "./store.ts";

export type ConnectionRequests = ConnectionManager & {
  agentName(id: string): string | undefined;
  resume(agent: string, connection: SavedConnection): void;
  icon(site: string): Promise<Buffer>;
};

const path =
  /^\/v1\/connections(?:\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(\/sign-in|\/icon)?)?$/;

function record(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new HttpError(400, "invalid_connection", "Check the connection");
  return value as Record<string, unknown>;
}

function methodNotAllowed() {
  return new HttpError(405, "method_not_allowed", "Method is not allowed");
}

function summary(connections: ConnectionRequests, connection: SavedConnection) {
  const { headers, client, addedBy, ...rest } = connection;
  const name = addedBy && connections.agentName(addedBy);
  return {
    ...rest,
    site: connectionSite(connection.url),
    usesKey: Object.keys(headers).length > 0,
    ...(name && {
      addedBy: {
        id: addedBy,
        name,
      },
    }),
  };
}

function requestingAgent(connections: ConnectionRequests, value: unknown) {
  if (value === undefined) return;
  if (typeof value !== "string" || connections.agentName(value) === undefined)
    throw new HttpError(404, "not_found", "Conversation was not found");
  return value;
}

async function handleSignIn(
  connections: ConnectionRequests,
  id: string,
  request: IncomingMessage,
): Promise<unknown> {
  if (request.method === "DELETE") return summary(connections, await connections.signOut(id));
  if (request.method === "POST") {
    const { agent } = record(await readJson(request));
    const requester = requestingAgent(connections, agent);
    const resume = (connection: SavedConnection) => {
      if (requester && connection.status === "ready") connections.resume(requester, connection);
    };
    const page = await connections.startSignIn(id, resume);
    const connection = connections.required(id);
    if (!page) resume(connection);
    return {
      ...summary(connections, connection),
      ...(page && {
        signInUrl: page.url,
        signInReturns: page.returns,
      }),
    };
  }
  if (request.method !== "PUT") throw methodNotAllowed();

  const { callback, agent } = record(await readJson(request));
  if (typeof callback !== "string")
    throw new HttpError(400, "invalid_connection", "Send the sign-in result");
  const requester = requestingAgent(connections, agent);
  const connection = await connections.finishSignIn(id, callback);
  if (requester && connection.status === "ready") connections.resume(requester, connection);
  return summary(connections, connection);
}

async function handleConnection(
  connections: ConnectionRequests,
  id: string,
  request: IncomingMessage,
): Promise<unknown> {
  if (request.method === "DELETE") {
    connections.remove(id);
    return {};
  }
  if (request.method !== "PATCH") throw methodNotAllowed();

  const { name, url } = record(await readJson(request));
  const current = connections.required(id);
  const endpoint = url === undefined ? undefined : connectionEndpoint(url);
  const moved = endpoint && endpoint.url !== current.url;
  return summary(
    connections,
    await connections.change(
      id,
      name === undefined ? undefined : connectionName(name),
      moved
        ? {
            ...endpoint,
            headers: current.headers,
          }
        : undefined,
    ),
  );
}

async function handleList(
  connections: ConnectionRequests,
  request: IncomingMessage,
): Promise<unknown> {
  if (request.method === "GET")
    return {
      connections: connections.list().map((connection) => summary(connections, connection)),
      search: {
        ...searchAccount,
        site: connectionSite(searchAccount.url),
      },
    };
  if (request.method !== "POST") throw methodNotAllowed();

  const { name, url, agent, signIn } = record(await readJson(request));
  const requester = requestingAgent(connections, agent);
  const connection = await connections.add(connectionEndpoint(url), connectionName(name));
  const waits = signIn === true && connection.canSignIn && !connection.signedIn;
  if (requester && connection.status === "ready" && !waits)
    connections.resume(requester, connection);
  return summary(connections, connection);
}

export async function handleConnectionRequest(
  connections: ConnectionRequests,
  request: IncomingMessage,
  response: ServerResponse,
) {
  const route = path.exec(request.url ?? "");
  if (!route) return false;

  response.setHeader("cache-control", "no-store");
  const [, id, action] = route;
  if (id && action === "/icon") {
    if (request.method !== "GET") throw methodNotAllowed();
    sendIcon(response, await connections.icon(connectionSite(connections.required(id).url)));
    return true;
  }

  let result: unknown;
  if (!id) result = await handleList(connections, request);
  else if (action) result = await handleSignIn(connections, id, request);
  else result = await handleConnection(connections, id, request);
  sendJson(response, 200, result);
  return true;
}
