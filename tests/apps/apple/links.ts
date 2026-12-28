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
const visits: string[] = [];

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
    if (path === "/v1/conversations/1/events") {
      const stream = new ReadableStream({
        start(controller) {
          const snapshot = JSON.stringify({
            ...agent,
            messages,
          });
          controller.enqueue(new TextEncoder().encode(`data: ${snapshot}\n\n`));
        },
      });
      return new Response(stream, {
        headers: {
          "Content-Type": "text/event-stream",
        },
      });
    }
    if (!path.startsWith("/pages/"))
      return new Response(null, {
        status: 404,
      });

    visits.push(path);
    return new Response(
      '<meta name="viewport" content="width=device-width"><h1>Harbour office</h1>',
      {
        headers: {
          "Content-Type": "text/html",
        },
      },
    );
  },
});

const reply = {
  role: "assistant",
  state: "complete",
};
const sentence = "Before you leave, read the ferry timetable and the full list of harbour walks.";
const messages = [
  {
    ...reply,
    id: "1",
    text: `[Ferry timetable](${server.url}pages/timetable)`,
  },
  {
    ...reply,
    id: "2",
    text: sentence.replace(
      "the full list of harbour walks",
      `[the full list of harbour walks](${server.url}pages/walks)`,
    ),
  },
  {
    ...reply,
    id: "3",
    text: "Two ferry pages.",
    rich: {
      links: [
        "Tickets",
        "Parking",
      ].map((title) => ({
        url: `https://example.org/${title}`,
        title,
        description: "Harbour office",
      })),
    },
  },
];

async function build(folder: string) {
  const app = join(folder, "LinkProbe.app");
  const sdk = (await $`xcrun --sdk iphonesimulator --show-sdk-path`.text()).trim();
  const sources = [
    ...new Bun.Glob("apps/apple/Homeward/**/*.swift").scanSync(),
  ].filter((path) => !path.endsWith("/HomewardApp.swift"));
  await Bun.write(
    `${app}/Info.plist`,
    JSON.stringify({
      CFBundleIdentifier: "app.homeward.LinkProbe",
      CFBundleName: "LinkProbe",
      CFBundleExecutable: "LinkProbe",
      CFBundlePackageType: "APPL",
      UIDeviceFamily: [
        1,
        2,
      ],
      UILaunchScreen: {},
    }),
  );
  await $`plutil -convert binary1 ${app}/Info.plist`;
  await $`xcrun --sdk iphonesimulator swiftc -parse-as-library -j 3 -swift-version 6 -sdk ${sdk} -module-cache-path ${folder}/modules -target arm64-apple-ios18.0-simulator ${sources} tests/apps/apple/ScrollProbe.swift -o ${app}/LinkProbe`;
  return app;
}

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

async function elements(device: string) {
  const screen = await $`axe describe-ui --udid ${device}`.nothrow().quiet();
  const nodes: Element[] = screen.exitCode === 0 ? screen.json() : [];
  for (const node of nodes) nodes.push(...node.children);
  return nodes;
}

async function find(device: string, text: string, patience = 60000) {
  const deadline = Date.now() + patience;
  while (Date.now() < deadline) {
    const match = (await elements(device)).find(
      (node) => node.AXLabel === text || node.AXValue === text,
    );
    if (match) return match.frame;
    await Bun.sleep(200);
  }
  const labels = (await elements(device)).map((node) => node.AXLabel).filter(Boolean);
  await capture(device, "failure");
  return assert.fail(`${text} did not appear among ${labels.join(" | ")}`);
}

async function missing(device: string, text: string) {
  const nodes = await elements(device);
  assert(nodes.length > 0, "Could not read the screen");
  assert(!nodes.some((node) => node.AXLabel === text), `${text} should not appear`);
}

async function capture(device: string, name: string) {
  if (process.env.SCREENSHOTS)
    await $`xcrun simctl io ${device} screenshot ${join(process.env.SCREENSHOTS, `${name}.png`)}`.quiet();
}

async function press(device: string, x: number, y: number, hold = 0.05) {
  await $`axe tap --udid ${device} -x ${Math.round(x)} -y ${Math.round(y)} --hold ${hold} --post-delay 1`;
}

async function loadPage(device: string, name: string) {
  const deadline = Date.now() + 60000;
  while (visits.length === 0 && Date.now() < deadline) await Bun.sleep(200);
  assert.deepEqual(visits.splice(0), [
    "/pages/timetable",
  ]);
  await Bun.sleep(1500);
  await capture(device, name);
}

async function closePage(device: string, name: string) {
  await loadPage(device, name);
  await press(device, 38, 87);
}

async function check(device: string) {
  const link = await find(device, "Ferry timetable");
  const middle = {
    x: link.x + link.width / 2,
    y: link.y + link.height / 3,
  };
  await press(device, middle.x, middle.y);
  await closePage(device, "page");
  assert.deepEqual(await find(device, "Ferry timetable"), link);

  await press(device, middle.x, middle.y, 0.8);
  await find(device, "Open in Browser");
  await missing(device, "Reply");
  await capture(device, "link-menu");
  await $`axe tap --udid ${device} --label 'Share…' --post-delay 2`;
  await find(device, "Copy");
  await capture(device, "share");
}

async function checkSwipe(device: string) {
  const link = await find(device, "Ferry timetable");
  const y = Math.round(link.y + link.height / 3);
  await $`axe swipe --udid ${device} --start-x 60 --end-x 260 --start-y ${y} --end-y ${y} --duration 0.4 --post-delay 1`;
  await capture(device, "swipe");
  assert.deepEqual(visits, []);
  await find(device, "Cancel reply");
}

const folder = mkdtempSync(join(tmpdir(), "links-"));
let device = "";
try {
  device = (
    await $`xcrun simctl create LinkProbe com.apple.CoreSimulator.SimDeviceType.iPhone-17`.text()
  ).trim();
  await $`xcrun simctl boot ${device}`;
  const app = await build(folder);
  await $`xcrun simctl bootstatus ${device}`.quiet();
  await $`xcrun simctl install ${device} ${app}`;
  const launch = () =>
    $`xcrun simctl launch --terminate-running-process ${device} app.homeward.LinkProbe ${JSON.stringify(
      {
        server: server.url,
        token: "fixture",
      },
    )}`;
  await launch();
  await find(device, "Ferry timetable", 180000);
  await check(device);

  await launch();
  await checkSwipe(device);

  await launch();
  const text = await find(device, sentence);
  await press(device, text.x + 40, text.y + 20, 0.8);
  await find(device, "Reply");
  await missing(device, "Open in Browser");
  await capture(device, "message-menu");

  await launch();
  const card = await find(device, "Two ferry pages.");
  await press(device, card.x + 60, card.y + card.height + 40, 0.8);
  await find(device, "Open in Browser");
  await capture(device, "card-menu");

  await launch();
  const field = await find(device, "Message");
  await press(device, field.x + field.width / 2, field.y + field.height / 2);
  await $`axe type Draft --udid ${device}`;
  await Bun.sleep(600);
  const typing = await find(device, "Message");
  const row = await find(device, "1 link");
  await press(device, row.x + row.width / 2, row.y + row.height / 2);
  const title = await find(device, "1 Link");
  await press(device, title.x + title.width / 2, title.y + 90);
  await closePage(device, "sheet-page");
  await find(device, "1 Link");
  await capture(device, "sheet");
  await $`axe tap --udid ${device} --label Done --post-delay 1.2`;
  assert.deepEqual(await find(device, "Message"), typing);
  await capture(device, "draft");

  await launch();
  const target = await find(device, "Ferry timetable");
  await press(device, target.x + target.width / 2, target.y + target.height / 3, 0.8);
  await $`axe tap --udid ${device} --label 'Open in Browser'`;
  await loadPage(device, "browser");
  await missing(device, "Message");
} finally {
  server.stop(true);
  if (device) await $`xcrun simctl delete ${device}`;
  rmSync(folder, {
    recursive: true,
    force: true,
  });
}
