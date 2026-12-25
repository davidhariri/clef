import { createServer, type ServerResponse } from "node:http";
import type { Access } from "./access/index.js";
import { getStatus } from "./status/index.js";

export function createApp(access: Access) {
  return createServer((request, response) => {
    if (request.method === "GET" && request.url === "/v1/status") {
      if (!access.authorizes(request)) {
        sendJson(response, 401, {
          error: "unauthorized",
        });

        return;
      }

      sendJson(response, 200, getStatus());

      return;
    }

    sendJson(response, 404, {
      error: "not_found",
    });
  });
}

function sendJson(response: ServerResponse, statusCode: number, value: unknown): void {
  response.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
  });
  response.end(JSON.stringify(value));
}
