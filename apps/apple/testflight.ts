import { sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";

type Item = {
  id: string;
  attributes: Record<string, unknown>;
};

const service = "https://api.appstoreconnect.apple.com/v1";
const [bundleId, build, group, notesPath] = process.argv.slice(2);

if (!bundleId || !build || !group || !notesPath) {
  throw new Error("usage: testflight.ts <bundle id> <build> <internal group> <notes file>");
}

const notes = readFileSync(notesPath, "utf8").trim().slice(0, 4_000);

function setting(name: string): string {
  const value = process.env[name];

  if (!value) {
    throw new Error(`${name} is required`);
  }

  return value;
}

function encode(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function token(): string {
  const now = Math.floor(Date.now() / 1_000);
  const header = encode({
    alg: "ES256",
    kid: setting("APPLE_KEY_ID"),
    typ: "JWT",
  });
  const claims = encode({
    iss: setting("APPLE_ISSUER_ID"),
    iat: now,
    exp: now + 600,
    aud: "appstoreconnect-v1",
  });
  const signature = sign("sha256", Buffer.from(`${header}.${claims}`), {
    key: setting("APPLE_KEY"),
    dsaEncoding: "ieee-p1363",
  });
  return `${header}.${claims}.${signature.toString("base64url")}`;
}

async function request(
  method: string,
  path: string,
  data?: object,
  attempts = 10,
): Promise<Item[]> {
  const response = await fetch(`${service}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token()}`,
      "content-type": "application/json",
    },
    ...(data && {
      body: JSON.stringify({
        data,
      }),
    }),
  });
  const text = await response.text();

  if (response.status === 404 && attempts > 1) {
    await wait(30_000);
    return request(method, path, data, attempts - 1);
  }

  if (!response.ok) {
    throw new Error(`${method} ${path.split("?")[0]} failed: ${response.status} ${text}`);
  }

  const found = text ? (JSON.parse(text).data as Item | Item[]) : [];
  return Array.isArray(found)
    ? found
    : [
        found,
      ];
}

function only(items: Item[], name: string): Item {
  const [item] = items;

  if (!item || items.length > 1) {
    throw new Error(`Expected one ${name}, found ${items.length}`);
  }

  return item;
}

async function processed(appId: string): Promise<Item> {
  const query = new URLSearchParams({
    "filter[app]": appId,
    "filter[version]": String(build),
    "filter[preReleaseVersion.platform]": "IOS",
  });
  const deadline = Date.now() + 45 * 60_000;

  while (Date.now() < deadline) {
    const [found] = await request("GET", `/builds?${query}`);
    const state = found?.attributes.processingState;

    if (found && state === "VALID") {
      return found;
    }

    if (state === "FAILED" || state === "INVALID") {
      throw new Error(`Apple could not process build ${build}: ${state}`);
    }

    await wait(30_000);
  }

  throw new Error(`Apple did not finish build ${build} in 45 minutes`);
}

async function describe(buildId: string): Promise<void> {
  const existing = await request("GET", `/builds/${buildId}/betaBuildLocalizations`);
  const english = existing.find((item) => item.attributes.locale === "en-US");

  if (english) {
    await request("PATCH", `/betaBuildLocalizations/${english.id}`, {
      type: "betaBuildLocalizations",
      id: english.id,
      attributes: {
        whatsNew: notes,
      },
    });
    return;
  }

  await request("POST", "/betaBuildLocalizations", {
    type: "betaBuildLocalizations",
    attributes: {
      locale: "en-US",
      whatsNew: notes,
    },
    relationships: {
      build: {
        data: {
          type: "builds",
          id: buildId,
        },
      },
    },
  });
}

const app = only(await request("GET", `/apps?filter[bundleId]=${bundleId}`), "app");
const groups = await request("GET", `/apps/${app.id}/betaGroups?limit=200`);
const testers = only(
  groups.filter((item) => item.attributes.name === group && item.attributes.isInternalGroup),
  `internal group named ${group}`,
);
const uploaded = await processed(app.id);

await describe(uploaded.id);
await request("POST", `/builds/${uploaded.id}/relationships/betaGroups`, [
  {
    type: "betaGroups",
    id: testers.id,
  },
]);
process.stdout.write(`Build ${build} is in TestFlight for ${group}\n`);
