import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { $ } from "bun";

const agent = {
  id: "1",
  title: "Test",
  status: "idle",
};
const answer = {
  id: "2",
  role: "assistant",
  state: "complete",
  text: "The last ferry leaves at six.",
  reaction: null as string | null,
};
const question = {
  id: "1",
  role: "user",
  state: "complete",
  text: "When does the ferry leave?",
  delivery: "seen",
  reaction: "🎉",
};
const messages: object[] = [
  question,
];
const choices: object[] = [];
const service = {
  name: "Tasks",
  url: "https://mcp.tasks.example/mcp",
};
const connections: object[] = [];
const added: object[] = [];
const pixel = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");
const requests: (string | null)[] = [];
const failure = Promise.withResolvers<void>();
let responding = true;
let publish: () => void;

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  idleTimeout: 60,
  async fetch(request) {
    const { pathname: path, searchParams } = new URL(request.url);
    if (path === "/v1/conversations")
      return Response.json({
        conversations: [
          agent,
        ],
      });
    if (path === "/v1/conversations/1/events") {
      const stream = new ReadableStream({
        start(controller) {
          publish = () => {
            const snapshot = JSON.stringify({
              ...agent,
              status: responding ? "responding" : "idle",
              messages,
            });
            controller.enqueue(new TextEncoder().encode(`data: ${snapshot}\n\n`));
          };
          publish();
        },
      });
      return new Response(stream, {
        headers: {
          "Content-Type": "text/event-stream",
        },
      });
    }
    if (path === "/v1/conversations/1/messages/10/picture")
      return new Response(pixel, {
        headers: {
          "Content-Type": "image/gif",
        },
      });
    if (path === "/v1/connections") {
      if (request.method === "GET")
        return Response.json({
          connections,
        });
      added.push({
        ...(await request.json()),
        owner: searchParams.get("agent"),
      });
      const connection = {
        ...service,
        id: "11111111-1111-4111-8111-111111111111",
        site: "tasks.example",
        status: "ready",
        canSignIn: false,
        signedIn: false,
        usesKey: false,
      };
      connections.push(connection);
      return Response.json(connection);
    }
    if (request.method === "POST" && path === "/v1/conversations/1/messages") {
      const { text, replyTo } = await request.json();
      choices.push({
        text,
        replyTo,
      });
      return new Response(null, {
        status: 202,
      });
    }
    if (request.method !== "PUT" || path !== "/v1/conversations/1/messages/2/reaction")
      return new Response(null, {
        status: 404,
      });

    const { reaction } = await request.json();
    requests.push(reaction);
    if (requests.length === 3) {
      await failure.promise;
      return new Response(null, {
        status: 503,
      });
    }
    answer.reaction = reaction;
    publish();
    return new Response(null, {
      status: 204,
    });
  },
});

async function build(folder: string) {
  const app = join(folder, "ReactionProbe.app");
  const sdk = (await $`xcrun --sdk iphonesimulator --show-sdk-path`.text()).trim();
  const sources = [
    ...new Bun.Glob("apps/apple/Homeward/**/*.swift").scanSync(),
  ].filter((path) => !path.endsWith("/HomewardApp.swift"));
  await Bun.write(
    `${app}/Info.plist`,
    JSON.stringify({
      CFBundleIdentifier: "app.homeward.ReactionProbe",
      CFBundleName: "ReactionProbe",
      CFBundleExecutable: "ReactionProbe",
      CFBundlePackageType: "APPL",
      UIDeviceFamily: [
        1,
        2,
      ],
      UILaunchScreen: {},
    }),
  );
  await $`plutil -convert binary1 ${app}/Info.plist`;
  await $`xcrun --sdk iphonesimulator swiftc -parse-as-library -j 3 -swift-version 6 -sdk ${sdk} -module-cache-path ${folder}/modules -target arm64-apple-ios18.0-simulator ${sources} tests/apps/apple/ScrollProbe.swift -o ${app}/ReactionProbe`;
  return app;
}

type Element = {
  AXLabel: string;
  AXValue: string;
  enabled: boolean;
  frame: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  custom_actions: string[];
  children: Element[];
};

async function inspect(device: string) {
  const nodes: Element[] = await $`axe describe-ui --udid ${device}`.json();
  for (const node of nodes) nodes.push(...node.children);
  return (text: string) => {
    const match = nodes.find((node) => node.AXLabel === text || node.AXValue === text);
    assert(match, `Missing ${text}`);
    return match;
  };
}

async function waitFor(device: string, label: string) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const labels = await $`axe describe-ui --udid ${device}`.text();
    if (labels.includes(JSON.stringify(label))) return;
    await Bun.sleep(200);
  }
  assert.fail(`${label} did not appear`);
}

async function checkHeart(device: string, badge: Element["frame"]) {
  const x = Math.round(badge.x + badge.width / 2);
  const y = Math.round(badge.y + badge.height / 2);
  const phoneWidth = 402;
  const filter = `scale=${phoneWidth}:-1,format=rgb24,crop=16:16:${x - 8}:${y - 8}`;
  const screenshot = join(folder, "reaction.png");
  await $`xcrun simctl io ${device} screenshot ${screenshot}`.quiet();
  const pixels = new Uint8Array(
    await $`ffmpeg -v error -i ${screenshot} -vf ${filter} -f rawvideo -`.arrayBuffer(),
  );
  let red = 0;
  for (let i = 0; i < pixels.length; i += 3) {
    if (pixels[i] > 160 && pixels[i] > pixels[i + 1] + 75) red++;
  }
  assert(red > 100, `Heart clipped on a newly arrived reply (${red} red pixels)`);
}

async function checkUpdates(device: string) {
  const tap = (label: string) =>
    $`axe tap --udid ${device} --label ${label} --wait-timeout 5 --post-delay 0.5`;
  responding = true;
  messages.push({
    ...question,
    id: "3",
    text: "Check the return trip too.",
    reaction: null,
  });
  const update = {
    role: "assistant",
    state: "complete",
    interim: true,
  };
  messages.push({
    ...update,
    id: "4",
    text: "Which sailing?",
    rich: {
      options: [
        "First",
        "Last",
      ],
    },
  });
  publish();
  await Bun.sleep(600);
  const field = (await inspect(device))("Message").frame;
  await $`axe tap --udid ${device} -x ${field.x + field.width / 2} -y ${field.y + field.height / 2} --post-delay 0.9`;
  await $`axe type Neither --udid ${device}`;
  await Bun.sleep(400);
  const typed = await inspect(device);
  assert.equal(typed("First").enabled, false);
  await $`axe key-sequence --udid ${device} --keycodes ${Array(7).fill(42).join(",")}`;
  await Bun.sleep(400);
  assert.equal((await inspect(device))("First").enabled, true);
  messages.push({
    ...update,
    id: "5",
    text: "I found the timetable.",
  });
  publish();
  await Bun.sleep(600);

  const active = await inspect(device);
  assert(active("Test is typing").frame.y > active("I found the timetable.").frame.y);
  assert.throws(() => active("First"), /Missing First/);
  assert.deepEqual(choices, []);
  messages.push({
    ...update,
    id: "11",
    text: "Return on which day?",
    rich: {
      options: [
        "Friday",
        "Sunday",
      ],
    },
  });
  publish();
  await Bun.sleep(600);
  await tap("Sunday");
  await tap("Don’t Allow");
  assert.deepEqual(choices, [
    {
      text: "Sunday",
      replyTo: undefined,
    },
  ]);
  const sent = await inspect(device);
  assert(sent("Sunday").frame.y > sent("Return on which day?").frame.y);
  assert.throws(() => sent("Friday"), /Missing Friday/);
  if (process.env.SCREENSHOTS)
    await $`xcrun simctl io ${device} screenshot ${join(process.env.SCREENSHOTS, "option.png")}`;

  messages.push(
    {
      ...update,
      id: "6",
      text: "Two ferry pages.",
      rich: {
        links: [
          "Timetable",
          "Tickets",
        ].map((title) => ({
          url: `https://example.org/${title}`,
          title,
          description: "Harbour office",
        })),
      },
    },
    {
      ...update,
      id: "7",
      text: "Save the ticket key here.",
      secretRequest: {
        collection: "Ferry",
        name: "Ticket key",
      },
    },
  );
  publish();
  await Bun.sleep(600);
  const cards = await inspect(device);
  const heights = [
    "Two ferry pages.",
    "Save the ticket key here.",
    "Add Secret",
    "Test is typing",
  ].map((label) => cards(label).frame.y);
  assert.deepEqual(
    heights,
    heights.toSorted((a, b) => a - b),
  );
  if (process.env.SCREENSHOTS)
    await $`xcrun simctl io ${device} screenshot ${join(process.env.SCREENSHOTS, "cards.png")}`;

  await tap("Add Secret");
  assert((await inspect(device))("New Secret"));
  messages.push({
    ...update,
    id: "8",
    text: "Still working.",
  });
  publish();
  await Bun.sleep(600);
  assert((await inspect(device))("New Secret"));
  if (process.env.SCREENSHOTS)
    await $`xcrun simctl io ${device} screenshot ${join(process.env.SCREENSHOTS, "form.png")}`;
}

async function checkConnection(device: string) {
  const update = {
    role: "assistant",
    state: "complete",
  };
  messages.splice(
    0,
    messages.length,
    {
      ...update,
      id: "9",
      text: "I can look in your tasks.",
      connection: {
        ...service,
        site: "tasks.example",
        reason: "See what is late",
      },
    },
    {
      ...update,
      id: "10",
      text: "",
      picture: {
        type: "image/gif",
        width: 400,
        height: 400,
        source: "https://pictures.example/one.gif",
      },
    },
  );
  responding = false;
  publish();
  await waitFor(device, "Connect Tasks");
  await Bun.sleep(600);
  const card = (await inspect(device))("Connect Tasks").frame;
  assert.deepEqual(added, []);
  await $`axe tap --udid ${device} --label 'Connect Tasks'`;
  await waitFor(device, "Connected Tasks");
  await Bun.sleep(600);
  assert.deepEqual((await inspect(device))("Connected Tasks").frame, card);
  assert.deepEqual(added, [
    {
      ...service,
      agent: "1",
      signIn: false,
      owner: "1",
    },
  ]);

  await $`axe tap --udid ${device} --label 'Picture from pictures.example' --hold 0.8 --wait-timeout 5`;
  await waitFor(device, "Share…");
  const menu = await inspect(device);
  const order = [
    "Reply",
    "Copy",
    "Save Image",
    "Share…",
  ].map((label) => menu(label).frame.y);
  assert.deepEqual(
    order,
    order.toSorted((a, b) => a - b),
  );
  await $`axe tap --udid ${device} --label 'Share…'`;
  await waitFor(device, "Save Image");
}

async function check(device: string) {
  await $`axe tap --udid ${device} --label 'Test is typing' --wait-timeout 15`;
  messages.push(answer);
  responding = false;
  publish();
  await Bun.sleep(600);

  const tap = (label: string) =>
    $`axe tap --udid ${device} --label ${label} --wait-timeout 5 --post-delay 0.9`;
  const hold = async () => {
    await $`axe tap --udid ${device} --value ${answer.text} --hold 0.8 --wait-timeout 15`;
    await waitFor(device, "Reply");
    await Bun.sleep(600);
  };
  const original = (await inspect(device))(answer.text).frame;
  await hold();
  const menu = await inspect(device);
  const quick = menu("React with 👍").frame;
  assert(quick.y + quick.height < original.y);
  assert(quick.x < menu("React with 👎").frame.x);
  assert(menu("React with 🎉").frame.x < menu("React with 😮").frame.x);
  assert(menu("Reply").frame.y < menu("Copy").frame.y);
  await $`axe tap --udid ${device} -x 200 -y 220 --post-delay 0.9`;
  assert.deepEqual((await inspect(device))(answer.text).frame, original);
  assert.deepEqual(requests, []);
  await hold();
  await tap("React with ❤️");
  const first = await inspect(device);
  const bubble = first(answer.text).frame;
  const badge = first("Remove ❤️ reaction").frame;
  assert(Math.round(badge.width) >= 44 && Math.round(badge.height) >= 44);
  assert.deepEqual(bubble, original);
  await checkHeart(device, badge);
  assert(badge.x < bubble.x + bubble.width && badge.x + badge.width / 2 > bubble.x + bubble.width);
  assert(badge.y < bubble.y && badge.y + badge.height / 2 > bubble.y);
  assert(first(answer.text).custom_actions.includes("Remove ❤️ reaction"));
  const outgoing = first("Remove 🎉 reaction").frame;
  const sent = first(question.text).frame;
  assert(outgoing.x + outgoing.width / 2 < sent.x && outgoing.x + outgoing.width > sent.x);
  assert(outgoing.y < sent.y && outgoing.y + outgoing.height / 2 > sent.y);

  await $`axe tap --udid ${device} --label 'Remove ❤️ reaction' --hold 0.8 --post-delay 0.6`;
  await tap("React with 👍");
  const remove = "Remove 👍 reaction";
  const changed = await inspect(device);
  assert.deepEqual(changed(remove).frame, badge);
  assert.deepEqual(changed(answer.text).frame, original);
  await tap(remove);
  assert.equal((await inspect(device))(remove).enabled, false);
  await $`axe tap --udid ${device} -x ${badge.x + 4} -y ${badge.y + 4}`;
  failure.resolve();
  await $`axe tap --udid ${device} --label OK --pre-delay 0.8 --wait-timeout 5 --post-delay 0.6`;
  assert.equal((await inspect(device))(remove).enabled, true);
  assert.deepEqual(requests, [
    "❤️",
    "👍",
    null,
  ]);

  await $`axe tap --udid ${device} -x ${badge.x + 4} -y ${badge.y + 4} --post-delay 0.6`;
  assert.deepEqual(requests, [
    "❤️",
    "👍",
    null,
    null,
  ]);
  const last = await inspect(device);
  assert.deepEqual(last(question.text).frame, sent);
  assert.deepEqual(last(answer.text).frame, original);
  assert(last(answer.text).custom_actions.includes("React with 👍"));
}

const folder = mkdtempSync(join(tmpdir(), "reactions-"));
let device = "";
try {
  device = (
    await $`xcrun simctl create ReactionProbe com.apple.CoreSimulator.SimDeviceType.iPhone-17`.text()
  ).trim();
  await $`xcrun simctl boot ${device}`;
  const app = await build(folder);
  await $`xcrun simctl bootstatus ${device}`.quiet();
  await $`xcrun simctl install ${device} ${app}`;
  const connection = JSON.stringify({
    server: server.url,
    token: "fixture",
  });
  await $`xcrun simctl launch ${device} app.homeward.ReactionProbe ${connection}`;
  await check(device);
  await checkUpdates(device);
  await $`axe tap --udid ${device} --label Cancel --wait-timeout 5 --post-delay 0.9`;
  await checkConnection(device);
} finally {
  failure.resolve();
  server.stop(true);
  if (device) await $`xcrun simctl delete ${device}`;
  rmSync(folder, {
    recursive: true,
    force: true,
  });
}
