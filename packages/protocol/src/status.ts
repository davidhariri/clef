export type StatusResponse = {
  status: "ok";
  version: 1;
};

export function parseStatusResponse(value: unknown): StatusResponse {
  if (
    typeof value !== "object" ||
    value === null ||
    !("status" in value) ||
    value.status !== "ok" ||
    !("version" in value) ||
    value.version !== 1
  ) {
    throw new TypeError("Invalid status response");
  }

  return {
    status: value.status,
    version: value.version,
  };
}
