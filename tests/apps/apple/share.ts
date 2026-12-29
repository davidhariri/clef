import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { $ } from "bun";

type Message = {
  text: string;
};

const agents = [
  {
    id: "2",
    title: "Scout",
    tint: 0xba471b,
    shape: "mug",
    status: "idle",
    activity: 2,
  },
  {
    id: "1",
    title: "Chief",
    tint: 0x00728b,
    shape: "home",
    status: "idle",
    activity: 1,
  },
];
const sent: Record<string, Message[]> = {
  "1": [],
  "2": [],
};
const transcript: object[] = [
  {
    id: "10",
    role: "assistant",
    state: "complete",
    text: "Ready when you are.",
  },
];
const listeners = new Set<() => void>();
const folder = mkdtempSync(join(tmpdir(), "share-"));

function events(id: string) {
  let update = () => {};
  const stream = new ReadableStream({
    start(controller) {
      update = () => {
        const agent = agents.find((item) => item.id === id);
        const messages = id === "2" ? transcript : [];
        controller.enqueue(
          new TextEncoder().encode(
            `data: ${JSON.stringify({
              ...agent,
              messages,
            })}\n\n`,
          ),
        );
      };
      update();
      listeners.add(update);
    },
    cancel() {
      listeners.delete(update);
    },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
    },
  });
}

async function receive(id: string, request: Request) {
  const message = (await request.json()) as Message;
  sent[id]?.push(message);
  transcript.push({
    id: String(10 + transcript.length),
    requestId: request.headers.get("Idempotency-Key"),
    role: "user",
    state: "complete",
    text: message.text,
  });
  for (const update of listeners) update();
  return new Response(null, {
    status: 202,
  });
}

async function serve() {
  const key = join(folder, "key.pem");
  const certificate = join(folder, "certificate.pem");
  await $`openssl req -x509 -newkey rsa:2048 -nodes -days 30 -keyout ${key} -out ${certificate} -subj /CN=localhost -addext subjectAltName=DNS:localhost -addext extendedKeyUsage=serverAuth`.quiet();

  const server = Bun.serve({
    port: 0,
    idleTimeout: 0,
    tls: {
      key: Bun.file(key),
      cert: Bun.file(certificate),
    },
    fetch(request) {
      const [, , collection, id, action] = new URL(request.url).pathname.split("/");
      if (new URL(request.url).pathname === "/walks")
        return new Response(
          '<meta name="viewport" content="width=device-width"><title>Harbour walks</title><h1>Harbour walks</h1>',
          {
            headers: {
              "Content-Type": "text/html",
            },
          },
        );
      if (collection === "conversations" && !id)
        return Response.json({
          conversations: agents,
        });
      if (action === "events" && id) return events(id);
      if (action === "messages" && id) return receive(id, request);
      return new Response(null, {
        status: 204,
      });
    },
  });
  return {
    server,
    certificate,
  };
}

async function build() {
  await $`xcodebuild build -project apps/apple/Homeward.xcodeproj -scheme Homeward -configuration Debug -destination ${"generic/platform=iOS Simulator"} -derivedDataPath ${folder}/build -packageAuthorizationProvider netrc -quiet ARCHS=arm64`;
  return `${folder}/build/Build/Products/Debug-iphonesimulator/Homeward.app`;
}

async function boot(device: string) {
  await $`xcrun simctl boot ${device}`;
  await $`xcrun simctl bootstatus ${device}`.quiet();
}

const { server, certificate } = await serve();
let device = "";
try {
  device = (
    await $`xcrun simctl create ShareProbe com.apple.CoreSimulator.SimDeviceType.iPhone-17`.text()
  ).trim();
  const [app] = await Promise.all([
    process.env.APP ?? build(),
    boot(device),
  ]);
  await $`xcrun simctl keychain ${device} add-root-cert ${certificate}`;
  await $`xcrun simctl install ${device} ${app}`;
  const address = `https://localhost:${server.port}`;
  await $`xcodebuild test -project tests/apps/apple/ShareTest.xcodeproj -scheme ShareTest -destination id=${device} -derivedDataPath ${folder}/test`.env(
    {
      ...process.env,
      TEST_RUNNER_ADDRESS: address,
      TEST_RUNNER_SCREENSHOTS: process.env.SCREENSHOTS,
    },
  );
  if (process.env.SCREENSHOTS)
    await $`perl -e ${"alarm 150; exec @ARGV"} xcrun simctl spawn ${device} log show --last 8m --style compact --predicate ${'process == "Homeward" OR process == "Share" OR (eventMessage CONTAINS[c] "app.clef.chat" AND eventMessage CONTAINS[c] "interaction")'} | grep -iE ${"donat|interaction|fatal|crash|terminat|assert"} | tail -60 | cut -c1-400 | sed ${"s/^/LOG /"}`.nothrow();
  const texts = Object.entries(sent).map(([id, messages]) => [
    id,
    messages.map((message) => message.text),
  ]);
  assert.deepEqual(Object.fromEntries(texts), {
    "1": [
      `Plan this\n\n${address}/walks`,
    ],
    "2": [
      "Hello",
    ],
  });
} finally {
  server.stop(true);
  if (device) await $`xcrun simctl delete ${device}`;
  rmSync(folder, {
    recursive: true,
    force: true,
  });
}
