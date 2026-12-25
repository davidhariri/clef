import { type StatusResponse, statusResponseSchema } from "@clef/protocol";

export function getStatus(): StatusResponse {
  return statusResponseSchema.parse({
    status: "ok",
    version: 1,
  });
}
