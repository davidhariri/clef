import type { ServerResponse } from "node:http";

export function openResponses() {
  const responses = new Map<string, Set<ServerResponse>>();

  return {
    hold(device: string, response: ServerResponse) {
      const open = responses.get(device) ?? new Set();
      responses.set(device, open.add(response));
      response.once("close", () => {
        open.delete(response);
        if (!open.size && responses.get(device) === open) responses.delete(device);
      });
    },
    end(device: string, except?: ServerResponse) {
      for (const response of responses.get(device) ?? [])
        if (response !== except) response.destroy();
    },
  };
}

export type OpenResponses = ReturnType<typeof openResponses>;
