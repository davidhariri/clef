import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { $ } from "bun";

const agent = {
  id: "1",
  title: "Homeward",
  status: "idle",
};
const command = {
  id: "3",
  role: "toolCall",
  state: "complete",
  name: "bash",
  text: '{"command":"pwd"}',
  result: "/workspace/project",
};
const compaction = {
  id: "8",
  role: "compaction",
  state: "complete",
  text: "Context compacted. A summary replaced older history.",
};
const answer =
  "The route is ready. The last ferry leaves at six, and the walk to the dock takes ten minutes.";
const usage = {
  input: 22828,
  output: 91,
  cached: 22770,
  tokensPerSecond: 57.5,
  turnLatencyMs: 1583,
};
const messages = [
  {
    id: "1",
    role: "user",
    state: "complete",
    text: "Check the route and the ferry times.",
    delivery: "seen",
  },
  {
    id: "2",
    role: "thinking",
    state: "complete",
    text: "Check the route before confirming the departure.",
  },
  command,
  {
    id: "4",
    role: "toolCall",
    state: "complete",
    name: "bash",
    text: '{"command":"ls"}',
    result: "route.txt",
  },
  {
    id: "5",
    role: "usage",
    state: "complete",
    text: "",
    ...usage,
  },
  {
    id: "6",
    role: "toolCall",
    state: "complete",
    name: "codemode",
    text: 'return await tools.search({query: "ferry times"})',
    result: "Last ferry: 18:00",
  },
  {
    id: "7",
    role: "usage",
    state: "complete",
    text: "",
    ...usage,
  },
  compaction,
  {
    id: "9",
    role: "cacheBreak",
    state: "complete",
    text: "",
    previous: 22770,
    cached: 2623,
  },
  {
    id: "10",
    role: "assistant",
    state: "complete",
    text: answer,
  },
  {
    id: "11",
    role: "usage",
    state: "complete",
    text: "",
    ...usage,
  },
];
const subscribers = new Set<ReadableStreamDefaultController<Uint8Array>>();
function publish() {
  const data = new TextEncoder().encode(
    `data: ${JSON.stringify({
      ...agent,
      messages,
    })}\n\n`,
  );
  for (const subscriber of subscribers) subscriber.enqueue(data);
}

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  idleTimeout: 60,
  fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === "/v1/conversations")
      return Response.json({
        conversations: [
          agent,
        ],
      });
    if (path !== "/v1/conversations/1/events")
      return new Response(null, {
        status: 404,
      });
    let subscriber: ReadableStreamDefaultController<Uint8Array>;
    return new Response(
      new ReadableStream({
        start(controller) {
          subscriber = controller;
          subscribers.add(controller);
          publish();
        },
        cancel() {
          subscribers.delete(subscriber);
        },
      }),
      {
        headers: {
          "Content-Type": "text/event-stream",
        },
      },
    );
  },
});

async function build(folder: string) {
  const app = join(folder, "NerdProbe.app");
  const sdk = (await $`xcrun --sdk iphonesimulator --show-sdk-path`.text()).trim();
  const sources = [
    ...new Bun.Glob("apps/apple/Homeward/**/*.swift").scanSync(),
  ].filter((path) => !path.endsWith("/HomewardApp.swift"));
  await Bun.write(
    `${app}/Info.plist`,
    JSON.stringify({
      CFBundleIdentifier: "app.homeward.NerdProbe",
      CFBundleName: "NerdProbe",
      CFBundleExecutable: "NerdProbe",
      CFBundlePackageType: "APPL",
      CFBundleVersion: "1",
      UIDeviceFamily: [
        1,
        2,
      ],
      UILaunchScreen: {},
    }),
  );
  await $`plutil -convert binary1 ${app}/Info.plist`;
  await $`xcrun --sdk iphonesimulator swiftc -parse-as-library -j 3 -swift-version 6 -sdk ${sdk} -module-cache-path ${folder}/modules -target arm64-apple-ios18.0-simulator ${sources} tests/apps/apple/ScrollProbe.swift -o ${app}/NerdProbe`;
  return app;
}

type Element = {
  AXLabel: string;
  AXValue: string | number | null;
  type: string;
  children: Element[];
  frame: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
};

async function inspect(device: string) {
  const deadline = Date.now() + 90000;
  while (true) {
    const screen = await $`axe describe-ui --udid ${device}`.nothrow().quiet();
    if (screen.exitCode === 0) {
      const nodes: Element[] = screen.json();
      for (const node of nodes) nodes.push(...node.children);
      return nodes;
    }
    assert(Date.now() < deadline, screen.stderr.toString());
    await Bun.sleep(500);
  }
}

function find(nodes: Element[], text: string) {
  const match = nodes.find(
    (node) =>
      node.AXLabel?.includes(text) ||
      (typeof node.AXValue === "string" && node.AXValue.includes(text)),
  );
  assert(match, `Missing ${text}`);
  return match;
}

async function tap(device: string, text: string) {
  const { frame } = find(await inspect(device), text);
  await $`axe tap --udid ${device} -x ${frame.x + frame.width / 2} -y ${frame.y + frame.height / 2} --post-delay 0.6`.quiet();
}

async function check(device: string, folder: string) {
  let before = await inspect(device);
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline && !before.some((node) => node.AXLabel?.includes(answer))) {
    await Bun.sleep(500);
    before = await inspect(device);
  }
  await Bun.write(`${folder}/initial-ui.json`, JSON.stringify(before, null, 2));
  await $`xcrun simctl io ${device} screenshot ${folder}/phone.png`.quiet();
  find(before, "Ran 2 commands · Called 1 tool");
  find(before, "Context compacted");
  find(before, "Cache break");
  assert(
    !before.some((node) => node.AXLabel === "Thinking"),
    "Individual thinking row escaped its group",
  );

  await tap(device, "Ran 2 commands · Called 1 tool");
  const activity = await inspect(device);
  find(activity, "Thinking");
  find(activity, "1.6 s");
  assert.equal(activity.filter((node) => node.AXLabel === "Command").length, 2);
  find(activity, "pwd");
  find(activity, command.result);
  await tap(device, "Copy Input");
  assert.equal((await $`xcrun simctl pbpaste ${device}`.text()).trim(), "pwd");
  command.result = "/workspace/updated";
  publish();
  await Bun.sleep(400);
  find(await inspect(device), command.result);
  await tap(device, "Copy Result");
  assert.equal((await $`xcrun simctl pbpaste ${device}`.text()).trim(), command.result);
  await $`xcrun simctl io ${device} screenshot ${folder}/details.png`.quiet();
  await tap(device, "Done");
  assert.deepEqual(find(await inspect(device), answer).frame, find(before, answer).frame);

  await tap(device, "57.5 tok/s · 1.6 s · 99.7% cached");
  const stats = await inspect(device);
  find(stats, "57.5 tok/s");
  find(stats, "1.6 s");
  find(stats, "91 tokens");
  find(stats, "22.8K of 22.8K input tokens came from the cache");
  await tap(device, "Done");
  await tap(device, "Cache break");
  const cache = await inspect(device);
  find(cache, "22,770 cached tokens");
  find(cache, "2,623 cached tokens");
  await tap(device, "Done");

  compaction.state = "streaming";
  compaction.text = "Compacting history in the background…";
  publish();
  await Bun.sleep(400);
  find(await inspect(device), "Compacting context in background");
  compaction.text = "Compacting history before continuing…";
  publish();
  await Bun.sleep(400);
  find(await inspect(device), "Compacting context before reply");
  compaction.state = "complete";
  publish();
  await Bun.sleep(400);
  find(await inspect(device), "Context compacted");
  command.state = "error";
  publish();
  await Bun.sleep(400);
  find(await inspect(device), "Ran 2 commands · Called 1 tool · 1 failed");
  command.state = "complete";
  publish();

  await $`xcrun simctl ui ${device} appearance dark`;
  await $`xcrun simctl ui ${device} content_size accessibility-medium`;
  await Bun.sleep(600);
  await $`xcrun simctl io ${device} screenshot ${folder}/large-dark.png`.quiet();
  const large = await inspect(device);
  const compactionFrame = find(large, "Context compacted").frame;
  assert(compactionFrame.height > find(before, "Context compacted").frame.height);
  await tap(device, "Ran 2 commands · Called 1 tool");
  await tap(device, "Done");
}

const folder = mkdtempSync(join(tmpdir(), "nerd-mode-"));
let device = "";
try {
  const deviceType = process.argv[2] ?? "com.apple.CoreSimulator.SimDeviceType.iPhone-17";
  device = (await $`xcrun simctl create NerdProbe ${deviceType}`.text()).trim();
  const app = await build(folder);
  await $`xcrun simctl boot ${device}`;
  await $`xcrun simctl bootstatus ${device}`.quiet();
  await $`xcrun simctl install ${device} ${app}`;
  await $`xcrun simctl launch ${device} app.homeward.NerdProbe ${JSON.stringify({
    server: server.url,
    token: "fixture",
  })} -nerdMode YES`;
  await check(device, folder);
  console.log("Nerd Mode interaction checks passed", folder);
} catch (error) {
  if (device) {
    await Bun.write(`${folder}/failure-ui.json`, JSON.stringify(await inspect(device), null, 2));
    await $`xcrun simctl io ${device} screenshot ${folder}/failure.png`.quiet();
  }
  console.log("Nerd Mode failure artifacts", folder);
  throw error;
} finally {
  server.stop(true);
  if (device) await $`xcrun simctl delete ${device}`;
  if (process.env.KEEP_RECORDINGS !== "1")
    rmSync(folder, {
      recursive: true,
      force: true,
    });
}
