#!/usr/bin/env -S bun --no-env-file
import { appendFileSync, readdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";

const [folder = "", context] = process.argv.slice(2);
const token = process.env.HOMEWARD_ENGINE_TOKEN;
const log = join(dirname(dirname(folder)), "engine.log");

function record(entry: object) {
  appendFileSync(log, `${JSON.stringify(entry)}\n`);
}

function chunk(value: object) {
  return `data: ${JSON.stringify({
    id: "reply",
    object: "chat.completion.chunk",
    ...value,
  })}\n\n`;
}

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    if (request.headers.get("authorization") !== `Bearer ${token}`)
      return new Response(null, {
        status: 401,
      });
    const body = await request.json();
    record({
      request: body.model,
      effort: body.reasoning_effort,
      tools: body.tools?.length,
    });
    if (JSON.stringify(body.messages.at(-1)).includes("crash")) process.exit(1);
    return new Response(
      [
        chunk({
          choices: [
            {
              index: 0,
              delta: {
                content: `Hello from ${basename(folder)}`,
              },
            },
          ],
        }),
        chunk({
          choices: [
            {
              index: 0,
              delta: {},
              finish_reason: "stop",
            },
          ],
        }),
        chunk({
          choices: [],
          usage: {
            prompt_tokens: 10,
            completion_tokens: 5,
            total_tokens: 15,
          },
        }),
        "data: [DONE]\n\n",
      ].join(""),
      {
        headers: {
          "content-type": "text/event-stream",
        },
      },
    );
  },
});

record({
  started: basename(folder),
  context,
  files: readdirSync(folder, {
    recursive: true,
  }).sort(),
});
console.log(
  JSON.stringify({
    port: server.port,
  }),
);
process.stdin.on("end", () => process.exit(0)).resume();
