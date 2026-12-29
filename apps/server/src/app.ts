import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { Access } from "./access/index.ts";
import { handleConnectionRequest } from "./connections/index.ts";
import { type Conversations, handleConversationRequest } from "./conversations/index.ts";
import { handleCustomInstructionsRequest } from "./custom-instructions/index.ts";
import { handleDeviceRequest } from "./devices/index.ts";
import { sendError, sendJson } from "./http/index.ts";
import type { LocalModels } from "./local-models/index.ts";
import { handleNotificationRequest } from "./notifications/index.ts";
import type { Providers } from "./providers/index.ts";
import { handleSecretRequest, type SecretStore } from "./secrets/index.ts";
import { getStatus } from "./status/index.ts";

export function createApp(
  access: Access,
  conversations: Conversations,
  providers: Providers,
  localModels: LocalModels,
  secrets: SecretStore,
) {
  return createServer((request, response) => {
    void handleRequest(
      access,
      conversations,
      providers,
      localModels,
      secrets,
      request,
      response,
    ).catch((error: unknown) => {
      sendError(response, error);
    });
  });
}

async function handleRequest(
  access: Access,
  conversations: Conversations,
  providers: Providers,
  localModels: LocalModels,
  secrets: SecretStore,
  request: IncomingMessage,
  response: ServerResponse,
): Promise<void> {
  if (!access.authorizes(request)) {
    sendJson(response, 401, {
      error: "unauthorized",
      message: "A valid bearer token is required",
    });
    return;
  }

  if (request.method === "GET" && request.url === "/v1/status") {
    sendJson(response, 200, getStatus());
    return;
  }

  if (await providers.handle(request, response)) return;

  if (await localModels.handle(request, response)) return;

  if (await handleNotificationRequest(conversations.push, request, response)) {
    return;
  }

  if (await handleCustomInstructionsRequest(conversations.customInstructions, request, response)) {
    return;
  }

  if (await handleConversationRequest(conversations, request, response)) {
    return;
  }

  if (await handleConnectionRequest(conversations.connections, request, response)) return;

  if (await handleDeviceRequest(conversations.devices, request, response)) return;

  if (await handleSecretRequest(secrets, conversations.has, request, response)) return;

  sendJson(response, 404, {
    error: "not_found",
    message: "Route was not found",
  });
}
