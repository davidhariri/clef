import { mkdtempSync, readFileSync } from "node:fs";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { $ } from "bun";
import { handleDeviceRequest, openDevices } from "../../apps/server/src/devices/index.ts";
import { sendError } from "../../apps/server/src/http/index.ts";

const folder = mkdtempSync(join(tmpdir(), "look-"));
const key = join(folder, "key.pem");
const certificate = join(folder, "certificate.pem");
await $`openssl req -x509 -newkey rsa:2048 -nodes -days 30 -keyout ${key} -out ${certificate} -subj /CN=localhost -addext subjectAltName=DNS:localhost -addext extendedKeyUsage=serverAuth`.quiet();
const devices = openDevices(folder, () => true, 15000);
const settings = {
  tint: 0x00728b,
  shape: "home",
  provider: "openai",
  model: "gpt-6",
  thinkingLevel: "medium",
  imageModel: null,
  internet: true,
  models: [
    {
      provider: "openai",
      model: "gpt-6",
      displayName: "GPT-6",
      thinkingLevels: [
        "off",
        "medium",
      ],
      supportsTools: true,
    },
  ],
};
const server = createServer(
  {
    key: readFileSync(key),
    cert: readFileSync(certificate),
  },
  async (request, response) => {
    console.log("HTTP", request.method, request.url);
    try {
      if (await handleDeviceRequest(devices, request, response)) return;
    } catch (error) {
      console.log("ERROR", String(error));
      return sendError(response, error);
    }
    const body = request.url?.endsWith("/settings")
      ? settings
      : request.url === "/v1/conversations"
        ? {
            conversations: [],
          }
        : undefined;
    response
      .writeHead(body ? 200 : 404, {
        "content-type": "application/json",
      })
      .end(JSON.stringify(body ?? {}));
  },
);
await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
const address = `https://localhost:${
  (
    server.address() as {
      port: number;
    }
  ).port
}`;
const day = (offset: number) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
let round = 0;
const asking = setInterval(async () => {
  round++;
  for (const { name, read } of devices.available("1"))
    for (const capability of read) {
      const long =
        capability === "health" && round % 2
          ? {
              from: day(-60),
              to: day(0),
            }
          : {};
      const started = Date.now();
      await devices
        .ask(
          "1",
          undefined,
          {
            read: capability,
            ...long,
          },
          undefined,
        )
        .then(
          ({ answer }) =>
            console.log(
              "ANSWER",
              round,
              name,
              capability,
              `${Date.now() - started}ms`,
              JSON.stringify(answer).slice(0, 2500),
            ),
          (error) => console.log("NO ANSWER", round, capability, error.message),
        );
    }
}, 20000);
const device = (
  await $`xcrun simctl create Look com.apple.CoreSimulator.SimDeviceType.iPhone-17`.text()
).trim();
await $`xcrun simctl boot ${device}`;
await $`xcrun simctl bootstatus ${device}`.quiet();
await Bun.sleep(90000);
await $`xcrun simctl keychain ${device} add-root-cert ${certificate}`;
await $`xcrun simctl location ${device} set 43.6426,-79.3871`;
await $`xcrun simctl install ${device} ${process.env.APP}`;
await $`xcodebuild test -project tests/apps/apple/ShareTest.xcodeproj -scheme ShareTest -destination id=${device} -derivedDataPath ${folder}/test`
  .env({
    ...process.env,
    TEST_RUNNER_ADDRESS: address,
    TEST_RUNNER_SCREENSHOTS: process.env.SCREENSHOTS,
  })
  .nothrow();
clearInterval(asking);
if (process.env.MAC) {
  Bun.serve({
    port: 8799,
    fetch: (request) =>
      Response.json(
        request.url.endsWith("/settings")
          ? settings
          : request.url.includes("/agents/")
            ? {
                capabilities: [
                  "calendar",
                ],
              }
            : {
                conversations: [],
              },
      ),
  });
  await $`open -n ${process.env.MAC} --args -address http://127.0.0.1:8799 -direct YES -ApplePersistenceIgnoreState YES`.nothrow();
  await Bun.sleep(20000);
  await $`osascript -e ${'tell application "System Events" to get name of windows of process "Homeward"'}`.nothrow();
  await $`screencapture -x ${process.env.SCREENSHOTS}/mac.png`.nothrow();
}
await $`xcrun simctl delete ${device}`.nothrow();
process.exit(0);
