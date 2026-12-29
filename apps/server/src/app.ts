import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { Access } from "./access/index.ts";
import { handleConnectionRequest } from "./connections/index.ts";
import { type Conversations, handleConversationRequest } from "./conversations/index.ts";
import { handleCustomInstructionsRequest } from "./custom-instructions/index.ts";
import { handleDeviceRequest } from "./devices/index.ts";
import { sendError, sendJson } from "./http/index.ts";
import type { LocalModels } from "./local-models/index.ts";
import { handleNotificationRequest } from "./notifications/index.ts";
import {
  handleJoinRequest,
  handlePeopleRequest,
  openResponses,
  type People,
  requireOwner,
  type Session,
  viewer,
} from "./people/index.ts";
import type { Providers } from "./providers/index.ts";
import { handleSecretRequest, type SecretStore } from "./secrets/index.ts";
import { getStatus } from "./status/index.ts";

export type AppServices = {
  access: Access;
  people: People;
  separates: boolean;
  conversations: Conversations;
  providers: Providers;
  localModels: LocalModels;
  secrets: SecretStore;
};

const ownerPaths = /^\/v1\/(?:providers?|local-models)(?:[/?]|$)/;

export function createApp(services: AppServices) {
  const responses = openResponses();

  return createServer((request, response) => {
    void handleRequest(services, responses, request, response).catch((error: unknown) => {
      sendError(response, error);
    });
  });
}

async function handleRequest(
  { access, people, separates, conversations, providers, localModels, secrets }: AppServices,
  responses: ReturnType<typeof openResponses>,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  if (await handleJoinRequest(people, conversations, request, response)) return;

  const session = access.session(request);
  if (!session) {
    sendJson(response, 401, {
      error: "unauthorized",
      message: "A valid bearer token is required",
    });
    return;
  }

  const { person, device } = session;
  if (device) responses.hold(device, response);

  if (request.method === "GET" && request.url === "/v1/status") {
    sendJson(response, 200, getStatus());
    return;
  }

  const context = {
    people,
    events: conversations,
    responses,
    separates,
    self: person,
    device,
    request,
    response,
  };
  if (await handlePeopleRequest(context)) return;

  if (ownerPaths.test(request.url ?? "")) requireOwner(person);

  if (await providers.handle(request, response)) return;

  if (await localModels.handle(request, response)) return;

  if (
    await handleAgents(
      {
        conversations,
        secrets,
      },
      session,
      request,
      response,
    )
  )
    return;

  sendJson(response, 404, {
    error: "not_found",
    message: "Route was not found",
  });
}

async function handleAgents(
  { conversations, secrets }: Pick<AppServices, "conversations" | "secrets">,
  session: Session,
  request: IncomingMessage,
  response: ServerResponse,
) {
  const { person, device } = session;
  const signedIn = {
    person: person.id,
    device,
  };
  if (await handleNotificationRequest(conversations.push, signedIn, request, response)) return true;

  const view = viewer(session, conversations.can);
  if (
    await handleCustomInstructionsRequest(conversations.customInstructions, view, request, response)
  )
    return true;

  if (await handleConversationRequest(conversations.as(view), request, response)) return true;

  if (await handleConnectionRequest(conversations.connections, view, request, response))
    return true;

  if (await handleDeviceRequest(conversations.devices, view, request, response)) return true;

  return handleSecretRequest(secrets, view, request, response);
}
