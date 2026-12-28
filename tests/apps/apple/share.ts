import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { $ } from "bun";

type Message = {
  text: string;
  attachments?: {
    type: string;
  }[];
};

type Element = {
  AXLabel: string | null;
  AXValue: string | null;
  frame: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  children: Element[];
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

async function elements(device: string) {
  const reading = await $`axe describe-ui --udid ${device}`.quiet().nothrow();
  const nodes: Element[] = reading.exitCode === 0 ? reading.json() : [];
  for (const node of nodes) nodes.push(...node.children);
  return nodes;
}

async function act(device: string, input: string[]) {
  for (let attempt = 1; ; attempt++) {
    const result = await $`axe ${input} --udid ${device}`.quiet().nothrow();
    if (result.exitCode === 0) return;

    const reason = result.stderr.toString();
    assert(attempt < 10 && reason.includes("No input was sent"), reason);
    await Bun.sleep(3000);
  }
}

async function type(device: string, text: string) {
  if (await look(device, /^Speed up your typing/, 2)) await tap(device, /^Continue$/);
  await act(device, [
    "type",
    text,
  ]);
}

async function look(device: string, pattern: RegExp, seconds = 20) {
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    const match = (await elements(device)).find(
      (node) => pattern.test(node.AXLabel ?? "") || pattern.test(node.AXValue ?? ""),
    );
    if (match) return match.frame;
    await Bun.sleep(300);
  }
}

async function find(device: string, pattern: RegExp) {
  const frame = await look(device, pattern);
  if (frame) return frame;

  await capture(device, "missing");
  const labels = (await elements(device)).map((node) => node.AXLabel ?? node.AXValue);
  return assert.fail(`${pattern} did not appear among ${JSON.stringify(labels)}`);
}

async function tap(device: string, pattern: RegExp) {
  const { x, y, width, height } = await find(device, pattern);
  await act(device, [
    "tap",
    "-x",
    `${Math.round(x + width / 2)}`,
    "-y",
    `${Math.round(y + height / 2)}`,
    "--post-delay",
    "1.5",
  ]);
}

async function capture(device: string, name: string) {
  if (process.env.SCREENSHOTS)
    await $`xcrun simctl io ${device} screenshot ${join(process.env.SCREENSHOTS, `${name}.png`)}`.quiet();
}

async function build() {
  await $`xcodebuild build -project apps/apple/Homeward.xcodeproj -scheme Homeward -configuration Debug -destination ${"generic/platform=iOS Simulator"} -derivedDataPath ${folder}/build -packageAuthorizationProvider netrc -quiet ARCHS=arm64`;
  return `${folder}/build/Build/Products/Debug-iphonesimulator/Homeward.app`;
}

async function boot(device: string) {
  await $`xcrun simctl boot ${device}`;
  await $`xcrun simctl bootstatus ${device}`.quiet();
  while ((await $`axe displays --udid ${device}`.quiet().nothrow()).exitCode !== 0)
    await Bun.sleep(1000);
}

async function connect(device: string, address: string) {
  assert(await look(device, /^Server address$/, 120), "Homeward did not open");
  await tap(device, /^Server address$/);
  await type(device, address);
  await tap(device, /^Access token$/);
  await type(device, "fixture");
  await tap(device, /^Connect$/);
}

async function chat(device: string) {
  await find(device, /^Ready when you are\.$/);
  for (let attempt = 1; !(await look(device, /^Hello$/, 1)); attempt++) {
    assert(attempt < 5, "The message field did not accept text");
    await tap(device, /^Message$/);
    await type(device, "Hello");
  }
  await tap(device, /^Send$/);
  const allow = await look(device, /^(Allow|Don.t Allow)$/, 5);
  if (allow) await tap(device, /^Don.t Allow$/);
  await capture(device, "chat");
  assert.equal(sent["2"]?.at(-1)?.text, "Hello");
}

async function openShareSheet(device: string, page: string) {
  await $`xcrun simctl openurl ${device} ${page}`;
  await find(device, /^refresh$/);
  await Bun.sleep(3000);
  await tap(device, /^Page Menu$/);
  await capture(device, "page-menu");
  await tap(device, /^Share/);
  await Bun.sleep(3000);
}

async function shareFromApp(device: string, page: string) {
  await openShareSheet(device, page);
  await capture(device, "share-sheet");
  await tap(device, /^Homeward$/);
  await find(device, /^Send to Agent$/);
  await capture(device, "homeward");
  await tap(device, /^Chief$/);
  await tap(device, /^Add a message$/);
  await type(device, "Plan this");
  await capture(device, "ready");
  await tap(device, /^Send$/);
  await Bun.sleep(2000);
  assert.deepEqual(
    sent["1"]?.map((message) => message.text),
    [
      `Plan this\n\n${page}`,
    ],
  );
}

async function shareFromSuggestion(device: string, page: string) {
  await openShareSheet(device, page);
  await capture(device, "suggestions");
  await tap(device, /^Scout/);
  await find(device, /^Send to Agent$/);
  await capture(device, "suggested");
  await tap(device, /^Send$/);
  await Bun.sleep(2000);
  assert.equal(sent["2"]?.at(-1)?.text, page);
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
  await $`xcrun simctl launch ${device} app.clef.chat`;

  const address = `https://localhost:${server.port}`;
  await connect(device, address);
  await find(device, /^Ready when you are\.$/);
  const at = async (x: number, y: number, name: string, wait = 3000) => {
    await act(device, [
      "tap",
      "-x",
      `${x}`,
      "-y",
      `${y}`,
    ]);
    await Bun.sleep(wait);
    await capture(device, name);
  };
  const probe = async (name: string) => {
    const all = (await elements(device))
      .map((node) => node.AXLabel ?? node.AXValue)
      .filter(Boolean);
    console.log("PROBE", name, JSON.stringify(all));
    for (const y of [
      85,
      200,
      300,
      400,
      500,
      600,
    ]) {
      const found = await $`axe describe-ui --udid ${device} --point ${`200,${y}`}`
        .quiet()
        .nothrow();
      console.log(
        "PROBE",
        name,
        y,
        (found.stdout.toString() + found.stderr).replace(/\s+/g, " ").slice(0, 300),
      );
    }
  };
  const page = `${address}/walks`;
  await openShareSheet(device, page);
  await at(332, 657, "homeward", 8000);
  await probe("homeward");
  await at(362, 95, "sent", 4000);
  console.log("PROBE sent", JSON.stringify(sent));
  await $`xcrun simctl launch --terminate-running-process ${device} app.clef.chat`;
  await chat(device).catch((error) => console.log("PROBE chat", String(error).slice(0, 300)));
  console.log("PROBE sent", JSON.stringify(sent));
  await openShareSheet(device, page);
  await capture(device, "suggestions");
  await at(62, 657, "suggested", 8000);
  await probe("suggested");
} finally {
  server.stop(true);
  if (device) await $`xcrun simctl delete ${device}`;
  rmSync(folder, {
    recursive: true,
    force: true,
  });
}
