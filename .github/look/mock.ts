import { mcpServer } from "../../tests/apps/server/fixtures/mcp.ts";

const mcp = mcpServer();
await Bun.write("/tmp/mcp-url", mcp.url);
const sse = (delta: object, finish: string) =>
  new Response(
    `data: ${JSON.stringify({
      choices: [
        {
          index: 0,
          delta: {
            role: "assistant",
            ...delta,
          },
          finish_reason: finish,
        },
      ],
    })}\n\ndata: [DONE]\n\n`,
    {
      headers: {
        "content-type": "text/event-stream",
      },
    },
  );
let last = "";
Bun.serve({
  hostname: "127.0.0.1",
  port: 11434,
  async fetch(r) {
    const p = new URL(r.url).pathname;
    if (p === "/last") return new Response(last);
    if (p === "/api/ps")
      return Response.json({
        models: [
          {
            name: "example",
            context_length: 262144,
          },
        ],
      });
    if (p === "/api/show")
      return Response.json({
        capabilities: [
          "tools",
          "completion",
        ],
      });
    if (p === "/api/tags")
      return Response.json({
        models: [
          {
            name: "example",
            model: "example",
          },
        ],
      });
    if (p === "/api/generate")
      return Response.json({
        done: true,
      });
    const { messages } = await r.json();
    const end = messages.at(-1);
    const text =
      typeof end.content === "string"
        ? end.content
        : end.content.map((c: { text?: string }) => c.text ?? "").join("\n");
    if (end.role === "tool") {
      last = text;
      return sse(
        {
          content: "Done",
        },
        "stop",
      );
    }
    const m = /RUN:(\w+) ([\s\S]*?):END/.exec(text);
    if (m)
      return sse(
        {
          tool_calls: [
            {
              index: 0,
              id: crypto.randomUUID(),
              type: "function",
              function: {
                name: m[1],
                arguments: m[2].startsWith("{")
                  ? m[2]
                  : JSON.stringify({
                      command: m[2],
                    }),
              },
            },
          ],
        },
        "tool_calls",
      );
    return sse(
      {
        content: "Hello from the model",
      },
      "stop",
    );
  },
});
