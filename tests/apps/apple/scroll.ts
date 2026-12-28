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
function transcript() {
  const messages: object[] = [];

  function add(role: string, text: string, fields = {}) {
    messages.push({
      id: String(messages.length + 1),
      role,
      text,
      state: "complete",
      ...fields,
    });
  }

  for (let i = 1; i <= 55; i++) {
    add("user", `Question ${i}?`, {
      delivery: "seen",
    });
    add(
      "assistant",
      `**Review ${i}**\n\n${"The route follows the river, then turns through a quiet forest. ".repeat(1 + (i % 4))}`,
    );
    add("usage", "", {
      input: i * 334,
      output: 209,
      cached: 800,
    });
  }

  add("user", "How does it work?", {
    delivery: "seen",
  });
  const steps = Array.from(
    {
      length: 4,
    },
    (_, i) =>
      `${i + 1}. **Step ${i + 1}**: The quick fox walks past a series of tall trees and a red garden wall, reaching a gate.`,
  );
  add(
    "assistant",
    [
      "We can walk through the steps. This one has several lines to read.",
      ...steps,
      "Which part?",
    ].join("\n\n"),
  );
  add("usage", "", {
    input: 18823,
    output: 232,
    cached: 14932,
    tokensPerSecond: 89.9,
    turnLatencyMs: 4200,
  });
  add("compaction", "Compacting history in the background…", {
    state: "streaming",
  });
  return messages;
}

function serve(write: (send: (messages: object[]) => void) => Promise<void>) {
  return Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 60,
    fetch(request) {
      if (new URL(request.url).pathname === "/v1/conversations")
        return Response.json({
          conversations: [
            agent,
          ],
        });
      const events = new ReadableStream({
        async start(controller) {
          await write((messages) => {
            if (request.signal.aborted) return;
            const data = JSON.stringify({
              ...agent,
              messages,
            });
            controller.enqueue(new TextEncoder().encode(`data: ${data}\n\n`));
          });
        },
      });
      return new Response(events, {
        headers: {
          "Content-Type": "text/event-stream",
        },
      });
    },
  });
}

function newChat() {
  const text = "The route follows the river, then turns through a quiet forest. ";
  const replies = [
    text.repeat(34),
    text.repeat(21),
  ];

  return Array.from(
    {
      length: 13,
    },
    (_, i) => ({
      id: String(i + 1),
      role: i % 2 ? "user" : "assistant",
      state: "complete",
      text: i % 2 ? `Question ${i}?` : (replies[i / 2 - 1] ?? `Answer ${i}.`),
    }),
  );
}

async function build(app: string) {
  const sdk = (await $`xcrun --sdk iphonesimulator --show-sdk-path`.text()).trim();
  const sources = [
    ...new Bun.Glob("apps/apple/Homeward/**/*.swift").scanSync(),
  ].filter((path) => !path.endsWith("/HomewardApp.swift"));
  await Bun.write(
    `${app}/Info.plist`,
    JSON.stringify({
      CFBundleIdentifier: "app.homeward.ScrollProbe",
      CFBundleName: "ScrollProbe",
      CFBundleExecutable: "ScrollProbe",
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
  await $`xcrun --sdk iphonesimulator swiftc -parse-as-library -swift-version 6 -sdk ${sdk} -target arm64-apple-ios18.0-simulator ${sources} tests/apps/apple/ScrollProbe.swift -o ${app}/ScrollProbe`;
  await $`codesign -s - --force ${app}`;
}

async function swipe(device: string, from: number, to: number, seconds: number) {
  await $`axe swipe --udid ${device} --start-x 150 --end-x 150 --start-y ${from} --end-y ${to} --duration ${seconds}`;
  await Bun.sleep(1500);
}

async function record(device: string, file: string, gesture: () => Promise<void>) {
  const video = Bun.spawn([
    "xcrun",
    "simctl",
    "io",
    device,
    "recordVideo",
    "--display=1",
    "--codec=h264",
    file,
  ]);

  try {
    await Bun.sleep(900);
    await gesture();
  } finally {
    video.kill("SIGINT");
    assert.equal(await video.exited, 0, "Could not record the simulator");
  }
}

async function launch(device: string, url: URL, ...options: string[]) {
  const connection = JSON.stringify({
    server: url,
    token: "fixture",
  });
  await $`xcrun simctl launch --terminate-running-process ${device} app.homeward.ScrollProbe ${connection} ${options}`;
}

async function checkVisible(device: string, file: string) {
  await $`xcrun simctl io ${device} screenshot --display=1 ${file}`.quiet();
  const pixels = new Uint8Array(
    await $`ffmpeg -v error -i ${file} -vf scale=233:339,format=gray,crop=166:220:14:50 -f rawvideo -`.arrayBuffer(),
  );
  assert(pixels.filter((value) => value < 180).length > 100, `Blank transcript in ${file}`);
}

async function checkNewChat(device: string, folder: string) {
  const messages = newChat();
  const growing = serve(async (send) => {
    for (let count = 1; count <= messages.length; count++) {
      send(messages.slice(0, count));
      await Bun.sleep(450);
    }
  });

  try {
    await launch(device, growing.url);
    await Bun.sleep(messages.length * 450 + 3000);
    await checkVisible(device, `${folder}/new-chat.png`);

    await $`xcrun simctl launch ${device} com.apple.Preferences`;
    await Bun.sleep(1500);
    await $`xcrun simctl launch ${device} app.homeward.ScrollProbe`;
    await Bun.sleep(messages.length * 450 + 1500);
    await checkVisible(device, `${folder}/returned.png`);
  } finally {
    growing.stop(true);
  }
}

async function positions(file: string) {
  const frames =
    await $`ffmpeg -v error -i ${file} -vf scale=233:339,format=rgb24,crop=166:260:14:30 -fps_mode passthrough -f rawvideo -`.arrayBuffer();
  const pixels = new Uint8Array(frames);
  const stride = 166 * 3;
  const results: number[] = [];

  for (let frame = 0; frame < pixels.length; frame += 260 * stride) {
    let bottom = 0;
    let ink = 0;
    for (let y = 0; y < 260; y++) {
      const row = frame + y * stride;
      for (let x = 0; x < 130; x++) {
        if (pixels[row + x * 3 + 1] < 180) ink++;
      }

      const bubble = row + 98 * 3;
      if (pixels[bubble] < 70 && pixels[bubble + 2] > 120) bottom = (y + 30) * 2;
    }
    assert(ink > 100, `Blank transcript at frame ${results.length}`);
    results.push(bottom);
  }

  assert(results.length > 60, "Insufficient recorded frames");
  return results;
}

async function check(device: string, folder: string) {
  await swipe(device, 146, 542, 0.14);
  await $`axe tap --udid ${device} --label 'Jump to latest message' --wait-timeout 5`;
  await Bun.sleep(1200);

  const drag = `${folder}/drag.mp4`;
  await record(device, drag, async () => {
    await swipe(device, 140, 515, 2.45);
    await swipe(device, 515, 140, 2.45);
  });

  const y = await positions(drag);
  const peak = Math.max(...y);
  const turn = y.indexOf(peak);
  const steps = y.slice(1).map((value, i) => (value - y[i]) * (i < turn ? 1 : -1));

  console.log({
    travel: peak - y[0],
    largestStep: Math.max(...steps),
    worstReversal: Math.min(...steps),
  });
  assert(
    peak - y[0] > 320 && Math.abs(y[0] - y[y.length - 1]) < 8,
    "Drag lost its starting position",
  );
  assert(
    Math.max(...steps) < 20 && Math.min(...steps) >= -4,
    "Message jumped or reversed during drag",
  );

  const flick = `${folder}/flick.mp4`;
  await record(device, flick, async () => {
    for (let i = 0; i < 2; i++) {
      await swipe(device, 160, 525, 0.19);
      await swipe(device, 540, 88, 0.105);
    }
  });

  const fast = await positions(flick);
  const departures = fast.filter((value, i) => !value && fast[i - 1] && fast[i + 20] === 0);
  console.log("Full flicks", departures.length, "Final displacement", fast[fast.length - 1] - y[0]);
  assert(
    departures.length >= 2 && Math.abs(fast[fast.length - 1] - y[0]) < 8,
    "Flick stopped early or missed the end",
  );
}

const folder = mkdtempSync(join(tmpdir(), "scroll-"));
const app = `${folder}/ScrollProbe.app`;
const server = serve(async (send) => send(transcript()));

let device = "";

try {
  device = (
    await $`xcrun simctl create ScrollProbe com.apple.CoreSimulator.SimDeviceType.iPhone-Duo`.text()
  ).trim();
  await $`xcrun simctl boot ${device}`;
  await build(app);
  await $`xcrun simctl bootstatus ${device}`.quiet();
  await $`xcrun simctl install ${device} ${app}`;

  await checkNewChat(device, folder);
  await launch(device, server.url, "-nerdMode", "YES");
  await Bun.sleep(3500);
  await check(device, folder);
  await $`xcrun simctl io ${device} screenshot --display=1 ${folder}/compaction.png`;
} finally {
  server.stop(true);
  if (device) await $`xcrun simctl delete ${device}`;
  if (process.env.KEEP_RECORDINGS) console.log(folder);
  else
    rmSync(folder, {
      recursive: true,
      force: true,
    });
}
