import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { $ } from "bun";

const long =
  "Do you mean the **bedtime** part or the nap part? Tell me how he slept last night and how he seems today.\n\nAnd if there's a specific part that sounded wrong, just point at it.";
const message = (id: string, role: string, text: string, replyTo?: string) => ({
  id,
  role,
  state: "complete",
  text,
  replyTo,
});
const agent = {
  id: "1",
  title: "Harbour",
  status: "idle",
  tint: 0xb54258,
  shape: "home",
};
const messages = [
  message("1", "assistant", long),
  message("2", "user", "Look at the first part of your message. Re read it", "1"),
  message("3", "assistant", "You're right, I mixed up the two. Naps first, then bedtime."),
  message("4", "user", "Actually, just fix the naps", "2"),
  message("5", "assistant", "Done."),
];
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 8799,
  idleTimeout: 60,
  fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === "/v1/conversations")
      return Response.json({
        conversations: [
          agent,
        ],
      });
    if (path === "/v1/conversations/1/events")
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(
              new TextEncoder().encode(
                `data: ${JSON.stringify({
                  ...agent,
                  messages,
                })}\n\n`,
              ),
            );
          },
        }),
        {
          headers: {
            "Content-Type": "text/event-stream",
          },
        },
      );
    return new Response(null, {
      status: 404,
    });
  },
});
const folder = mkdtempSync(join(tmpdir(), "look-"));
const shots = process.env.SCREENSHOTS;
const { existsSync } = await import("node:fs");
let device = "";
async function boot() {
  if (device) await $`xcrun simctl delete ${device}`.nothrow();
  await $`killall -9 com.apple.CoreSimulator.CoreSimulatorService`.nothrow().quiet();
  await Bun.sleep(5000);
  device = (
    await $`xcrun simctl create Look com.apple.CoreSimulator.SimDeviceType.iPhone-17`.text()
  ).trim();
  await $`xcrun simctl boot ${device}`;
  await $`xcrun simctl bootstatus ${device}`.quiet();
  await Bun.sleep(90000);
  await $`xcrun simctl install ${device} ${process.env.APP}`;
}
async function test(look: string) {
  await $`xcrun simctl ui ${device} appearance ${look}`;
  await $`xcodebuild test -project tests/apps/apple/ShareTest.xcodeproj -scheme ShareTest -destination id=${device} -derivedDataPath ${folder}/test`
    .env({
      ...process.env,
      TEST_RUNNER_ADDRESS: server.url.origin,
      TEST_RUNNER_SCREENSHOTS: shots,
      TEST_RUNNER_LOOK: look,
    })
    .nothrow();
}
for (const look of ["light", "dark"])
  for (let attempt = 1; attempt <= 3 && !existsSync(`${shots}/6-failed-${look}.png`); attempt++)
    try {
      if (attempt > 1 || !device) await boot();
      await test(look);
    } catch (error) {
      console.log(`ATTEMPT ${look} ${attempt} ${error}`);
    }
await $`xcrun simctl spawn ${device} log show --last 10m --info --predicate ${'category == "notifications"'}`.nothrow();
if (process.env.MAC)
  for (const look of [
    "light",
    "dark",
  ]) {
    await $`osascript -e ${`tell application "System Events" to tell appearance preferences to set dark mode to ${look === "dark"}`}`.nothrow();
    await $`open -n ${process.env.MAC} --args -address ${server.url.origin} -ApplePersistenceIgnoreState YES`.nothrow();
    await Bun.sleep(12000);
    await $`screencapture -x ${shots}/8-mac-${look}.png`.nothrow();
    await $`pkill -x Homeward`.nothrow();
    await Bun.sleep(2000);
  }
await $`xcrun simctl delete ${device}`.nothrow();
process.exit(0);
