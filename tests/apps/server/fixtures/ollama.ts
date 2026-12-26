export function mockOllama(
  reply: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
  original: typeof fetch,
) {
  const loaded = new Set<string>();
  return Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.port !== "11434") return reply(input, init);

    if (url.pathname === "/api/ps") {
      return Response.json({
        models: Array.from(loaded, (name) => ({
          name,
          context_length: 262144,
        })),
      });
    }
    if (url.pathname === "/api/generate") {
      const { model } = await request.json();
      loaded.add(model);
      return Response.json({
        done: true,
      });
    }
    return reply(input, init);
  }, original);
}
