import type { StatusResponse } from "@clef/protocol";

export function getStatus(): StatusResponse {
  return {
    status: "ok",
    version: 1,
  };
}
