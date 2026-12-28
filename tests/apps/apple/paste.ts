import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { $ } from "bun";

const checks = 9;
const bundle = "app.homeward.PasteProbe";
const folder = mkdtempSync(join(tmpdir(), "paste-"));
const sources = [
  ...new Bun.Glob("apps/apple/Homeward/**/*.swift").scanSync(),
  "tests/apps/apple/PasteProbe.swift",
].filter((path) => !path.endsWith("/HomewardApp.swift"));

type Element = {
  AXLabel: string | null;
  frame: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  children: Element[];
};

async function find(device: string, text: string) {
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    const screen = await $`axe describe-ui --udid ${device}`.nothrow().quiet();
    const nodes: Element[] = screen.exitCode === 0 ? screen.json() : [];
    for (const node of nodes) nodes.push(...node.children);
    const match = nodes.find((node) => node.AXLabel === text);
    if (match) return match.frame;
    await Bun.sleep(200);
  }
  return assert.fail(`${text} did not appear`);
}

async function capture(device: string, name: string) {
  if (process.env.SCREENSHOTS)
    await $`xcrun simctl io ${device} screenshot ${join(process.env.SCREENSHOTS, `${name}.png`)}`.quiet();
}

async function results(command: string[]) {
  const child = Bun.spawn(command, {
    stdout: "pipe",
    stderr: "inherit",
  });
  const timeout = setTimeout(() => child.kill(), 90000);
  let output = "";
  for await (const chunk of child.stdout.pipeThrough(new TextDecoderStream())) {
    output += chunk;
    if (output.includes("Paste checks finished")) break;
  }
  clearTimeout(timeout);
  child.kill();
  console.log(output);
  assert.equal(output.match(/PASS /g)?.length, checks);
}

async function info(path: string, extra: object) {
  await Bun.write(
    path,
    JSON.stringify({
      CFBundleIdentifier: bundle,
      CFBundleName: "PasteProbe",
      CFBundleExecutable: "PasteProbe",
      CFBundlePackageType: "APPL",
      ...extra,
    }),
  );
  await $`plutil -convert binary1 ${path}`;
}

async function mac() {
  const app = join(folder, "Mac/PasteProbe.app/Contents");
  const packages = join(folder, "packages");
  await info(`${app}/Info.plist`, {});
  await $`xcodebuild -resolvePackageDependencies -project apps/apple/Homeward.xcodeproj -scheme Homeward -clonedSourcePackagesDirPath ${packages}`.quiet();
  const [framework] = new Bun.Glob("artifacts/**/macos-*/Sparkle.framework").scanSync({
    cwd: packages,
    onlyFiles: false,
  });
  assert(framework, "Sparkle is missing");
  const frameworks = join(packages, framework, "..");
  await $`mkdir -p ${app}/MacOS`;
  await $`xcrun --sdk macosx swiftc -parse-as-library -j 3 -swift-version 6 -target arm64-apple-macos26.0 -F ${frameworks} -Xlinker -rpath -Xlinker ${frameworks} ${sources} -o ${app}/MacOS/PasteProbe`;
  await results([
    `${app}/MacOS/PasteProbe`,
    "-check",
    "YES",
  ]);
}

async function phone(type: string) {
  const app = join(folder, "Phone/PasteProbe.app");
  const sdk = (await $`xcrun --sdk iphonesimulator --show-sdk-path`.text()).trim();
  await info(`${app}/Info.plist`, {
    UIDeviceFamily: [
      1,
      2,
    ],
    UILaunchScreen: {},
  });
  await $`xcrun --sdk iphonesimulator swiftc -parse-as-library -j 3 -swift-version 6 -sdk ${sdk} -target arm64-apple-ios18.0-simulator ${sources} -o ${app}/PasteProbe`;

  const device = (await $`xcrun simctl create PasteProbe ${type}`.text()).trim();
  try {
    await $`xcrun simctl boot ${device}`;
    await $`xcrun simctl bootstatus ${device}`.quiet();
    await $`xcrun simctl install ${device} ${app}`;
    await results([
      "xcrun",
      "simctl",
      "launch",
      "--console-pty",
      device,
      bundle,
      "-check",
      "YES",
    ]);

    const copied = join(folder, "copied.png");
    await $`xcrun simctl io ${device} screenshot ${copied}`.quiet();
    await $`osascript -e ${`set the clipboard to (read (POSIX file "${copied}") as «class PNGf»)`}`;
    await $`xcrun simctl pbsync host ${device}`;
    await $`xcrun simctl launch --terminate-running-process ${device} ${bundle}`;
    const field = await find(device, "Message");
    const x = Math.round(field.x + field.width / 2);
    const y = Math.round(field.y + field.height / 2);
    await $`axe tap --udid ${device} -x ${x} -y ${y} --post-delay 1.5`;
    const focused = await find(device, "Message");
    await $`axe tap --udid ${device} -x ${x} -y ${Math.round(focused.y + focused.height / 2)} --hold 1 --post-delay 1`;
    await capture(device, "menu");
    const paste = await find(device, "Paste");
    await $`axe tap --udid ${device} -x ${Math.round(paste.x + paste.width / 2)} -y ${Math.round(paste.y + paste.height / 2)} --post-delay 2`;
    await capture(device, "pasted");
    await find(device, "Remove Photo.jpg");
  } finally {
    await $`xcrun simctl delete ${device}`;
  }
}

try {
  if (process.argv[2] === "mac") await mac();
  else await phone(process.argv[2] ?? "com.apple.CoreSimulator.SimDeviceType.iPhone-17");
  console.log("Paste checks passed");
} finally {
  rmSync(folder, {
    recursive: true,
    force: true,
  });
}
