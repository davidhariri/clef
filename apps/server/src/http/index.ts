import type { IncomingMessage, ServerResponse } from "node:http";
import { logWarning } from "../log/index.ts";

const maximumBodyBytes = 64 * 1024;

export class HttpError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.code = code;
    this.statusCode = statusCode;
  }
}

export async function readJson(
  request: IncomingMessage,
  limit = maximumBodyBytes,
): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;

  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.byteLength;

    if (size > limit) {
      throw new HttpError(413, "body_too_large", "Request body is too large");
    }

    chunks.push(buffer);
  }

  try {
    return JSON.parse(
      new TextDecoder("utf-8", {
        fatal: true,
      }).decode(Buffer.concat(chunks)),
    );
  } catch {
    throw new HttpError(400, "invalid_json", "Request body must contain valid JSON");
  }
}

export function sendJson(response: ServerResponse, statusCode: number, value: unknown): void {
  response.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
  });
  response.end(JSON.stringify(value));
}

export function sendIcon(response: ServerResponse, bytes: Buffer): void {
  response.writeHead(200, {
    "content-type": bytes[0] === 0 ? "image/x-icon" : "image/png",
    "content-length": bytes.length,
    "x-content-type-options": "nosniff",
  });
  response.end(bytes);
}

export function sendEmpty(response: ServerResponse, statusCode: number): void {
  response.writeHead(statusCode);
  response.end();
}

export function sendError(response: ServerResponse, error: unknown): void {
  if (!(error instanceof HttpError)) logWarning("Request failed", error);

  if (response.headersSent) {
    response.destroy();
    return;
  }

  if (error instanceof HttpError) {
    sendJson(response, error.statusCode, {
      error: error.code,
      message: error.message,
    });
    return;
  }

  sendJson(response, 500, {
    error: "internal_error",
    message: "The server could not complete the request",
  });
}
