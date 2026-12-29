import type { IncomingMessage, ServerResponse } from "node:http";
import { HttpError, readJson, sendIcon, sendJson } from "../http/index.ts";
import { type Right, requireOwner, type Viewer } from "../people/index.ts";
import { searchAccount } from "../web/index.ts";
import { connectionEndpoint, connectionName, connectionSite } from "./input.ts";
import type { ConnectionManager } from "./manager.ts";
import type { SavedConnection } from "./store.ts";

export type ConnectionRequests = ConnectionManager & {
  resume(agent: string, connection: SavedConnection): void;
  icon(site: string, agent: string | undefined): Promise<Buffer>;
};

const path =
  /^\/v1\/connections(?:\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(\/sign-in|\/icon)?|\?agent=([1-9]\d*))?$/;

function record(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new HttpError(400, "invalid_connection", "Check the connection");
  return value as Record<string, unknown>;
}

function methodNotAllowed() {
  return new HttpError(405, "method_not_allowed", "Method is not allowed");
}

function summary({ headers, client, agent, signIn, ...rest }: SavedConnection) {
  return {
    ...rest,
    site: connectionSite(rest.url),
    usesKey: Object.keys(headers).length > 0,
  };
}

function requestingAgent(viewer: Viewer, value: unknown, right: Right = "manage") {
  if (value === undefined) return;
  if (typeof value !== "string")
    throw new HttpError(404, "not_found", "Conversation was not found");
  viewer.require(right, value);
  return value;
}

function visible(connections: ConnectionRequests, viewer: Viewer, id: string) {
  const connection = connections.required(id);
  if (connection.agent && !viewer.can("chat", connection.agent))
    throw new HttpError(404, "connection_not_found", "Reload the connections and try again");
  return connection;
}

function requireChange(connections: ConnectionRequests, viewer: Viewer, id: string) {
  const { agent } = visible(connections, viewer, id);
  if (agent) viewer.require("manage", agent);
  else requireOwner(viewer.person);
}

async function handleSignIn(
  connections: ConnectionRequests,
  viewer: Viewer,
  id: string,
  request: IncomingMessage,
): Promise<unknown> {
  if (request.method === "DELETE") return summary(await connections.signOut(id));
  if (request.method === "POST") {
    const { agent } = record(await readJson(request));
    const requester = requestingAgent(viewer, agent);
    const resume = (connection: SavedConnection) => {
      if (requester && connection.status === "ready") connections.resume(requester, connection);
    };
    const page = await connections.startSignIn(id, resume);
    const connection = connections.required(id);
    if (!page) resume(connection);
    return {
      ...summary(connection),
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
  const requester = requestingAgent(viewer, agent);
  const connection = await connections.finishSignIn(id, callback);
  if (requester && connection.status === "ready") connections.resume(requester, connection);
  return summary(connection);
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
  viewer: Viewer,
  owner: string | undefined,
  request: IncomingMessage,
): Promise<unknown> {
  if (request.method === "GET")
    return {
      connections: connections.list(requestingAgent(viewer, owner, "chat")).map(summary),
      search: {
        ...searchAccount,
        site: connectionSite(searchAccount.url),
      },
    };
  if (request.method !== "POST") throw methodNotAllowed();

  const { name, url, agent, signIn } = record(await readJson(request));
  const requester = requestingAgent(viewer, agent);
  const endpoint = connectionEndpoint(url);
  if (endpoint.url === searchAccount.url) requireOwner(viewer.person);
  const connection = await connections.add(
    requestingAgent(viewer, owner) ?? requester,
    endpoint,
    connectionName(name),
  );
  const waits = signIn === true && connection.canSignIn && !connection.signedIn;
  if (requester && connection.status === "ready" && !waits)
    connections.resume(requester, connection);
  return summary(connection);
}

export async function handleConnectionRequest(
  connections: ConnectionRequests,
  viewer: Viewer,
  request: IncomingMessage,
  response: ServerResponse,
) {
  const route = path.exec(request.url ?? "");
  if (!route) return false;

  response.setHeader("cache-control", "no-store");
  const [, id, action, agent] = route;
  if (id && action === "/icon") {
    if (request.method !== "GET") throw methodNotAllowed();
    const { url, agent } = visible(connections, viewer, id);
    sendIcon(response, await connections.icon(connectionSite(url), agent));
    return true;
  }

  if (id) requireChange(connections, viewer, id);
  let result: unknown;
  if (!id) result = await handleList(connections, viewer, agent, request);
  else if (action) result = await handleSignIn(connections, viewer, id, request);
  else result = await handleConnection(connections, id, request);
  sendJson(response, 200, result);
  return true;
}
