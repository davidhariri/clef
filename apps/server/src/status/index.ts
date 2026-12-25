export type StatusResponse = {
  status: "ok";
  version: 1;
};

export function getStatus(): StatusResponse {
  return {
    status: "ok",
    version: 1,
  };
}
