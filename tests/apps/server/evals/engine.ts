import { modelEngine } from "../../../../apps/server/src/local-models/engine.ts";

export async function prepareEngine(path: string, folder: string, model: string, context: number) {
  const engine = modelEngine(path);
  const { address, release } = await engine.use(model, folder, context);

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    async fetch(request) {
      const { pathname } = new URL(request.url);
      if (pathname === "/api/ps")
        return Response.json({
          models: [
            {
              name: model,
              context_length: context,
            },
          ],
        });
      if (pathname === "/api/show")
        return Response.json({
          capabilities: [
            "completion",
            "tools",
          ],
        });
      return fetch(`${address.baseUrl}${pathname.replace("/v1", "")}`, {
        method: request.method,
        headers: {
          authorization: `Bearer ${address.token}`,
          "content-type": "application/json",
        },
        body: await request.arrayBuffer(),
        signal: request.signal,
      });
    },
  });

  return {
    name: model,
    context,
    port: Number(server.port),
    async close() {
      release();
      await server.stop(true);
      await engine.stop();
    },
  };
}
